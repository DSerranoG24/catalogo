import "./local-db-test-guard";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { canonicalRequest } from "../services/inventory-v2";
import { inventoryTestTarget } from "./local-migrated-schema";

// Rehearsal of Catálogo C-7b (migration 20261209100000_store_operations, docs/catalog-contract.md 7) on a local throwaway PostgreSQL:
// every earlier migration, receipts of the store written as C-1b, C-6 and C-7 wrote them (names and WhatsApp included), receipts of
// Inventario and Garantías with an event, the runbook's queries before and after, a failed attempt with a receipt it cannot clean, and
// the migration. Then: the store receipts are moved without personal data, the other ones are identical, compatibility_operations is
// still protected, store_operations refuses UPDATE, and the code of C-7b answers the moved receipts. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-c-7b-migration-postgres.js
const MIGRATION = "20261209100000_store_operations";
const STORE_KINDS = ["CATALOG_DELETE", "STORE_CREATE", "STORE_PUBLICATION", "STORE_FEATURED", "STORE_CATEGORIES", "BUSINESS_PROFILE", "BUSINESS_LOGO"];
const schema = `c_7b_migration_${randomUUID().replaceAll("-", "")}`;
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
type Row = Record<string, unknown>;
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const json = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item)) as unknown;
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(String(error), pattern, `${label}: ${String(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** The hash of C-6 and C-7 (makeInventoryWrite), the same that C-7b computes. */
const storeHash = (kind: string, resourceId: string, input: unknown) => sha(canonicalRequest({ resourceKind: kind, resourceId, input }));
/** Personal data written in the sample receipts: none may be left in a receipt of the store. */
const PERSONAL = ["Celulares DSerrano", "+573001234567", "6017654321", "Calle 1 # 2-3", "dueno@example.invalid", "900.123-4", "Forros DSerrano", "Tienda vieja", "Cuenta cerrada", "+573009990000"];

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = await inventoryTestTarget(input); input = "";
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  const db = database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity?.db === "catalogo_test" && ["127.0.0.1", "::1"].includes(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;

  stage = "EARLIER_MIGRATIONS";
  const work = folder = await mkdtemp(path.join(tmpdir(), "c-7b-migration-"));
  await cp("prisma/schema.prisma", path.join(work, "schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "C-7b migration present");
  const copy = (name: string) => cp(path.join(root, name), path.join(work, "migrations", name), { recursive: true });
  for (const name of ["migration_lock.toml", ...names.slice(0, index)]) await copy(name);
  // Prisma's output may carry connection details: only its code is reported.
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, [createRequire(__filename).resolve("prisma/build/index.js"), ...args], { cwd: work, env: process.env, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { status: result.status, code: `${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? "", stdout: result.stdout, stderr: result.stderr };
  };
  const schemaFile = ["--schema", path.join(work, "schema.prisma")];
  const deploy = () => cli("migrate", "deploy", ...schemaFile);
  const applied = (attempt: ReturnType<typeof deploy>) => assert.equal(attempt.status, 0, `MIGRATION_DEPLOY_FAILED ${attempt.code}`);
  applied(deploy());
  passed(`${index} earlier migrations applied (C-2 included)`);

  stage = "SAMPLE_DATA";
  const [a, b, closed] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [a, b, closed]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  await db.$executeRaw`UPDATE users SET "closedAt" = '2026-12-08 09:00:00' WHERE id = ${closed}`;
  const storeA = randomUUID(), oldCatalog = randomUUID(), productId = randomUUID(), categoryId = randomUUID();
  await db.$executeRaw`INSERT INTO catalogs (id, "userId", name, slug, "publicId", "whatsappPhone", "updatedAt") VALUES (${storeA}, ${a}, 'Celulares DSerrano', 'celulares-ficha', 'celulares-ficha', '+573001234567', now())`;
  /** As the published API wrote it: INSERT into compatibility_operations, which the trigger allows. */
  const receipt = async (ownerId: string, kind: string, resourceId: string, requestHash: string, snapshot: unknown, operationId = randomUUID()) => {
    await db.$executeRaw`INSERT INTO compatibility_operations ("ownerId", "operationId", "resourceKind", "resourceId", "requestHash", "responseSnapshot", "createdAt")
      VALUES (${ownerId}, ${operationId}, ${kind}, ${resourceId}, ${requestHash}, ${JSON.stringify(snapshot)}::jsonb, '2026-12-08 10:00:00')`;
    return operationId;
  };
  // C-6 kept the whole store in the receipt; C-7 only its id or its state.
  const c6Store = (published: boolean) => ({ store: { id: storeA, publicId: "celulares-ficha", name: "Celulares DSerrano", slug: "celulares-ficha", description: null, logoUrl: null, nit: "900.123-4", quotationTerms: null,
    whatsappPhone: "+573001234567", whatsappMessage: null, phone: "6017654321", address: "Calle 1 # 2-3", businessHours: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, email: "dueno@example.invalid",
    mapUrl: null, template: "GRID", themePreset: null, layoutPreset: null, active: published, archivedAt: null, published, missing: [] } });
  const createInput = { link: "celulares-ficha", template: "GRID", name: "Celulares DSerrano", whatsappPhone: "+573001234567" };
  const ops = {
    create: await receipt(a, "STORE_CREATE", a, storeHash("STORE_CREATE", a, createInput), c6Store(false)),
    publishC6: await receipt(a, "STORE_PUBLICATION", a, storeHash("STORE_PUBLICATION", a, { published: true }), c6Store(true)),
    publishC7: await receipt(a, "STORE_PUBLICATION", a, storeHash("STORE_PUBLICATION", a, { published: false }), { published: false }),
    featured: await receipt(a, "STORE_FEATURED", productId, storeHash("STORE_FEATURED", productId, { productId, featured: true }), { productId, featured: true, count: 1 }),
    categories: await receipt(a, "STORE_CATEGORIES", a, storeHash("STORE_CATEGORIES", a, { categories: [{ id: categoryId, hidden: false }] }),
      { categories: [{ id: categoryId, name: "Forros DSerrano", icon: null, hidden: false, productCount: 2, visibleCount: 1 }], withoutCategory: { productCount: 0, visibleCount: 0 } }),
    profile: await receipt(a, "BUSINESS_PROFILE", a, sha("profile"), { version: 2 }),
    logo: await receipt(a, "BUSINESS_LOGO", a, sha("logo"), { version: 3 }),
    deletion: await receipt(a, "CATALOG_DELETE", oldCatalog, sha(JSON.stringify(["CATALOG_DELETE", oldCatalog, "Tienda vieja"])), { products: 3, photos: 4, categories: 1, banners: 0, reviews: 2, orders: 1, files: 6 }),
    closed: await receipt(closed, "STORE_CREATE", closed, sha("closed"), { store: { id: randomUUID(), name: "Cuenta cerrada", whatsappPhone: "+573009990000" } }),
  };
  // Inventario and Garantías keep their receipts, also with names and texts: C-7b does not touch them.
  const inventory = await receipt(a, "PRODUCT_CREATE", randomUUID(), sha("inventory"), { product: { name: "Forro Celulares DSerrano" } });
  await receipt(b, "WARRANTY_CLAIM_OPEN", randomUUID(), sha("warranty"), { claim: { customerReason: "No carga" } });
  await db.$executeRaw`INSERT INTO compatibility_events (id, "ownerId", "operationId", "entityKind", "entityId", "actorId", "eventType", after) VALUES (${randomUUID()}, ${a}, ${inventory}, 'PRODUCT', 'p-1', ${a}, 'CREATED', '{}'::jsonb)`;
  passed("Sample data: 9 store receipts of C-1b, C-6 and C-7 (3 with name and WhatsApp, one of a closed account), 2 of Inventario and Garantías and an event");

  /** The other receipts and the events, as text and only with the columns of before: they must not change. */
  const columns = async (table: string) => (await db.$queryRaw<{ name: string }[]>`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`).map(column => column.name);
  const [ofReceipts, ofEvents] = [await columns("compatibility_operations"), await columns("compatibility_events")];
  const others = async () => JSON.stringify(json([
    await db.$queryRawUnsafe(`SELECT (SELECT jsonb_object_agg(key, value) FROM jsonb_each(to_jsonb(t)) WHERE key = ANY($2::text[])) AS row FROM compatibility_operations t WHERE "resourceKind" <> ALL($1::text[]) ORDER BY "operationId"`, STORE_KINDS, ofReceipts),
    await db.$queryRawUnsafe(`SELECT (SELECT jsonb_object_agg(key, value) FROM jsonb_each(to_jsonb(t)) WHERE key = ANY($1::text[])) AS row FROM compatibility_events t ORDER BY id`, ofEvents),
  ]));
  const before = await others();
  const trigger = async () => (await db.$queryRaw<{ enabled: string }[]>`SELECT tgenabled::text AS enabled FROM pg_trigger WHERE tgname = 'compatibility_receipt_immutable' AND tgrelid = 'compatibility_operations'::regclass`)[0]?.enabled;
  assert.equal(await trigger(), "O");

  const preflightText = await readFile(path.resolve("../docs/sql/verify-c-7b-preflight.sql"), "utf8");
  const preflight = async (after: boolean) => {
    let optional = false;
    const sql = preflightText.split(/\r?\n/).map(line => {
      if (/^-- \d+b\./.test(line)) { optional = true; return ""; }
      if (!line.trim()) optional = false;
      return after && optional ? line.replace(/^-- /, "") : line.startsWith("--") ? "" : line;
    }).join("\n");
    const out: Row[][] = [];
    for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(json(await db.$queryRawUnsafe(statement)) as Row[]);
    return out;
  };

  stage = "PREFLIGHT_BEFORE";
  const pre = await preflight(false);
  assert.equal(pre.length, 7);
  const kind = (tipo: string, recibos: number, nombre = 0, whatsapp = 0, otros = 0, cerradas = 0) => ({ tipo, recibos: String(recibos), con_nombre: String(nombre), con_whatsapp: String(whatsapp), con_otros_datos: String(otros), de_cuentas_cerradas: String(cerradas) });
  assert.deepEqual(pre[0], [kind("BUSINESS_LOGO", 1), kind("BUSINESS_PROFILE", 1), kind("CATALOG_DELETE", 1), kind("STORE_CATEGORIES", 1, 1), kind("STORE_CREATE", 2, 2, 2, 1, 1), kind("STORE_FEATURED", 1), kind("STORE_PUBLICATION", 2, 1, 1, 1)]);
  assert.deepEqual([pre[1], pre[2], pre[4]], [[{ no_se_pueden_limpiar: "0" }], [{ con_eventos: "0" }], []]);
  assert.deepEqual([pre[3]![0]!.recibos, pre[3]![0]!.eventos], ["2", "1"]);
  assert.deepEqual(pre[5], [{ migracion: "20261207100000_catalog_block_schema", aplicada: true, revertida: false }]);
  assert.ok(!PERSONAL.some(value => JSON.stringify(pre).includes(value)), "the preflight shows no receipt");
  observations.preflight = { huella: pre[3]![0], transaccionesLargas: pre[6]!.length };
  passed("Preflight before: 9 store receipts by kind, 4 with a name and 3 with WhatsApp, none it cannot clean nor with events; the fingerprint of the others; C-2 applied");

  stage = "UNKNOWN_SHAPE_ABORT";
  const strange = await receipt(b, "STORE_CREATE", b, sha("strange"), { tienda: "Otra" });
  assert.deepEqual((await preflight(false))[1], [{ no_se_pueden_limpiar: "1" }], "the preflight says it");
  await copy(MIGRATION);
  const failed = deploy();
  assert.notEqual(failed.status, 0);
  const afterFailure = await preflight(false);
  assert.deepEqual([afterFailure[0]!.length, afterFailure[4], afterFailure[5]], [7, [], [...pre[5]!, { migracion: MIGRATION, aplicada: false, revertida: false }]], "nothing was left half done; Prisma notes the failed attempt");
  assert.equal(await others(), before); assert.equal(await trigger(), "O", "the trigger is still on");
  // Only here, on a throwaway database: the owner would tell the developers instead (runbook, step 4).
  await db.$transaction([db.$executeRawUnsafe(`ALTER TABLE compatibility_operations DISABLE TRIGGER compatibility_receipt_immutable`),
    db.$executeRaw`DELETE FROM compatibility_operations WHERE "ownerId" = ${b} AND "operationId" = ${strange}`, db.$executeRawUnsafe(`ALTER TABLE compatibility_operations ENABLE TRIGGER compatibility_receipt_immutable`)]);
  assert.equal(deploy().code, "P3009", "it does not retry on its own");
  assert.equal(cli("migrate", "resolve", "--rolled-back", MIGRATION, ...schemaFile).status, 0);
  passed("With a receipt it cannot clean: the preflight shows it, the migration fails and leaves nothing, the next attempt answers P3009, and migrate resolve --rolled-back allows another attempt");

  stage = "MIGRATION";
  const started = process.hrtime.bigint();
  applied(deploy());
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  if (names.length > index + 1) { for (const name of names.slice(index + 1)) await copy(name); applied(deploy()); }
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(work, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:\n${drift.stdout}`.slice(0, 2000));
  passed(`Migration in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift against schema.prisma`);

  stage = "RECEIPTS_MOVED";
  const moved = await db.storeOperation.findMany();
  const byOperation = new Map(moved.map(row => [row.operationId, row]));
  assert.equal(moved.length, 8, "the receipt of the closed account is deleted, not copied");
  assert.deepEqual(Object.fromEntries(Object.entries(ops).filter(([name]) => name !== "closed").map(([name, id]) => [name, [byOperation.get(id)?.kind, byOperation.get(id)?.result]])), {
    create: ["STORE_CREATE", { storeId: storeA }], publishC6: ["STORE_PUBLICATION", { published: true }], publishC7: ["STORE_PUBLICATION", { published: false }],
    featured: ["STORE_FEATURED", { productId, featured: true, count: 1 }], categories: ["STORE_CATEGORIES", { count: 1 }], profile: ["BUSINESS_PROFILE", { version: 2 }],
    logo: ["BUSINESS_LOGO", { version: 3 }], deletion: ["CATALOG_DELETE", { products: 3, photos: 4, categories: 1, banners: 0, reviews: 2, orders: 1, files: 6 }],
  });
  assert.ok(moved.every(row => row.ownerId === a && row.createdAt.toISOString() === "2026-12-08T10:00:00.000Z"), "owner and date kept");
  assert.equal(byOperation.get(ops.create)!.requestHash, storeHash("STORE_CREATE", a, createInput), "hash kept");
  const text = JSON.stringify(moved);
  for (const value of PERSONAL) assert.ok(!text.includes(value), `«${value}» is not kept`);
  assert.equal(await db.compatibilityOperation.count({ where: { resourceKind: { in: STORE_KINDS } } }), 0, "no store receipt is left in compatibility_operations");
  assert.equal(await others(), before, "the receipts of Inventario and Garantías and their events are identical");
  const post = await preflight(true);
  assert.equal(post.length, 10);
  assert.deepEqual([post[0], post[1], post[2], post[3]], [[], [{ no_se_pueden_limpiar: "0" }], [{ con_eventos: "0" }], pre[3]]);
  assert.equal(post[4]!.length, 7);
  assert.deepEqual(post[5]!.filter(row => row.revertida === false).map(row => [row.migracion, row.aplicada]), [["20261207100000_catalog_block_schema", true], [MIGRATION, true]]);
  const none = (tipo: string, recibos: number) => ({ tipo, recibos: String(recibos), con_nombre: "0", con_whatsapp: "0", con_otros_datos: "0" });
  assert.deepEqual(post[6], [none("BUSINESS_LOGO", 1), none("BUSINESS_PROFILE", 1), none("CATALOG_DELETE", 1), none("STORE_CATEGORIES", 1), none("STORE_CREATE", 1), none("STORE_FEATURED", 1), none("STORE_PUBLICATION", 2)]);
  assert.deepEqual([post[7], post[8]], [[{ trigger: "compatibility_receipt_immutable", activo: "O" }], [{ en_cuentas_cerradas: "0" }]]);
  passed("Receipts moved: 8 with ids, states and counts only (owner, date and hash kept), the one of the closed account deleted; Inventario and Garantías identical; the preflight after as the runbook says");

  stage = "COMPATIBILITY_STILL_PROTECTED";
  const immutable = /COMPATIBILITY_HISTORY_IMMUTABLE/;
  await rejects(() => db.$executeRaw`UPDATE compatibility_operations SET "requestHash" = ${sha("x")} WHERE "operationId" = ${inventory}`, immutable, "UPDATE of a receipt of Inventario");
  await rejects(() => db.$executeRaw`DELETE FROM compatibility_operations WHERE "operationId" = ${inventory}`, immutable, "DELETE of a receipt of Inventario");
  await rejects(() => db.$executeRaw`DELETE FROM compatibility_operations`, immutable, "DELETE of every receipt");
  await rejects(() => receipt(a, "STORE_PUBLICATION", a, sha("late"), { published: true }), /STORE_RECEIPT_MOVED/, "a store receipt written by an API of before");
  await rejects(() => receipt(a, "BUSINESS_PROFILE", a, sha("late"), { version: 9 }), /STORE_RECEIPT_MOVED/, "a receipt of «Mi negocio» written by an API of before");
  await receipt(a, "PRODUCT_UPDATE", randomUUID(), sha("still"), { product: { id: "p-1" } });
  assert.equal(await trigger(), "O");
  passed("compatibility_operations: UPDATE and DELETE still refused, its trigger on; a store receipt is refused there and Inventario still writes");

  stage = "STORE_OPERATIONS_RULES";
  const guard = /STORE_OPERATION_IMMUTABLE/, valid = /store_operations_valid/;
  await rejects(() => db.$executeRaw`UPDATE store_operations SET result = '{"published":false}'::jsonb WHERE "operationId" = ${ops.publishC6}`, guard, "UPDATE of a receipt");
  await rejects(() => db.$executeRaw`UPDATE store_operations SET "createdAt" = now() WHERE "ownerId" = ${a}`, guard, "UPDATE of a date");
  await rejects(() => db.$executeRaw`DELETE FROM store_operations WHERE "ownerId" = ${a}`, guard, "DELETE in an open account");
  const insert = (ownerId: string, kindName: string, result: unknown, hash = sha(randomUUID())) => db.$executeRaw`INSERT INTO store_operations ("ownerId", "operationId", kind, "requestHash", result) VALUES (${ownerId}, ${randomUUID()}, ${kindName}, ${hash}, ${JSON.stringify(result)}::jsonb)`;
  for (const result of [{ name: "Celulares" }, { storeId: "Celulares DSerrano" }, { whatsappPhone: "+573001234567" }, { store: { id: storeA } }, { categories: [] }, { published: null }, [], "texto"]) await rejects(() => insert(a, "STORE_CREATE", result), valid, `result ${JSON.stringify(result)}`);
  await rejects(() => insert(a, "PRODUCT_CREATE", { version: 1 }), valid, "a kind that is not of the store");
  await rejects(() => insert(a, "STORE_CREATE", { storeId: storeA }, "x"), valid, "a hash that is not sha-256");
  await rejects(() => insert(randomUUID(), "STORE_CREATE", { storeId: storeA }), /store_operations_ownerId_fkey/, "an owner that does not exist");
  await insert(b, "STORE_PUBLICATION", { published: true });
  passed("store_operations: UPDATE refused, DELETE refused while the account is open; texts, objects, other kinds and other hashes refused");

  stage = "CODE_OF_C_7B";
  process.env.SUPABASE_URL = "https://example.supabase.co"; process.env.SUPABASE_SECRET_KEY = "local-c-7b-fixture-only";
  const { makeOwnerStoreRepository } = await import("../repositories/owner-store.repository.js");
  const { deleteCatalogPermanently } = await import("../repositories/catalog-deletion.repository.js");
  const { prisma } = await import("../config/prisma.js");
  try {
    const store = makeOwnerStoreRepository(db, () => "2026-12-09");
    const count = () => db.storeOperation.count();
    const receipts = await count();
    const again = await store.create(a, { operationId: ops.create, ...createInput } as never);
    assert.deepEqual([again.idempotent, again.result.store.id, again.result.store.name], [true, storeA, "Celulares DSerrano"], "a receipt of C-6 answers again, reading the store");
    assert.equal((await store.publish(a, { operationId: ops.publishC6, published: true })).idempotent, true);
    assert.deepEqual(await deleteCatalogPermanently(a, oldCatalog, { operationId: ops.deletion, name: "Tienda vieja" }, db), { deleted: { products: 3, photos: 4, categories: 1, banners: 0, reviews: 2, orders: 1, files: 6 }, idempotent: true });
    await rejects(() => store.create(a, { operationId: ops.create, ...createInput, name: "Otro" } as never), /IDEMPOTENCY_CONFLICT/, "the same key with another body");
    assert.equal(await count(), receipts, "repeating writes nothing");
    const fresh = randomUUID();
    assert.equal((await store.publish(a, { operationId: fresh, published: false })).idempotent, false);
    assert.deepEqual((await db.storeOperation.findUniqueOrThrow({ where: { ownerId_operationId: { ownerId: a, operationId: fresh } } })).result, { published: false });
    assert.equal(await db.compatibilityOperation.count({ where: { resourceKind: { in: STORE_KINDS } } }), 0, "the new code writes nothing in compatibility_operations");
  } finally { await prisma.$disconnect(); }
  passed("The code of C-7b answers the moved receipts (C-6 and C-1b included) with the same result and writes the new ones in store_operations");

  stage = "CLOSED_ACCOUNT";
  await db.$executeRaw`UPDATE users SET "closedAt" = now() WHERE id = ${a}`;
  assert.equal(await db.$executeRaw`DELETE FROM store_operations WHERE "ownerId" = ${a}`, 9);
  assert.equal(await db.storeOperation.count({ where: { ownerId: b } }), 1, "the ones of another account stay");
  await rejects(() => db.$executeRaw`DELETE FROM store_operations WHERE "ownerId" = ${b}`, guard, "another open account");
  passed("Once the account is closed its receipts can be deleted, and only its own");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
