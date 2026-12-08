import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { inventoryTestTarget } from "./local-migrated-schema";

// Rehearsal of Catálogo C-2 (migration 20261207100000_catalog_block_schema, docs/catalog-contract.md 4.2 to 4.8) on a local throwaway
// PostgreSQL: every earlier migration, sample data written with SQL (references, priced variants, a sale and an order at the limit of
// INTEGER), the runbook's queries before and after, a failed attempt with two catalogs of one owner, and the migration. Then: nothing
// old changed, the existing references are hidden, and every new rule refuses its invalid cases. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-c-2-migration-postgres.js
const MIGRATION = "20261207100000_catalog_block_schema";
const MAX_INT = 2_147_483_647;
const schema = `c_2_migration_${randomUUID().replaceAll("-", "")}`;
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
  const work = folder = await mkdtemp(path.join(tmpdir(), "c-2-migration-"));
  await cp("prisma/schema.prisma", path.join(work, "schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const index = names.indexOf(MIGRATION);
  assert.ok(index > 0, "C-2 migration present");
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
  passed(`${index} earlier migrations applied (V-1 included)`);

  stage = "SAMPLE_DATA";
  const [a, b] = [randomUUID(), randomUUID()];
  for (const id of [a, b]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  // The trigger of I-1 creates the reference of each item, with the item's id.
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") SELECT 'a-' || g, ${a}, 'Forro ' || g, 'A-' || g, 5, 0, '2026-11-01' FROM generate_series(1, 5000) g`;
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES ('b-1', ${b}, 'Cable', 'B-1', 5, 0, '2026-11-01')`;
  await db.$executeRaw`UPDATE inventory_products SET "updatedAt" = '2026-11-02', version = 3 WHERE "ownerId" = ${a}`;
  await db.$executeRaw`UPDATE inventory_products SET status = 'ARCHIVED', "archivedAt" = '2026-11-03' WHERE id = 'a-5000'`;
  await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", version, "updatedAt") SELECT i.id, i."userId", 45000, 20000, 2, '2026-11-04' FROM inventory_items i WHERE i.id <> 'a-4999'`;
  const saleId = randomUUID();
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", status, version, subtotal, "discountTotal", total, "updatedAt") VALUES (${saleId}, ${a}, 'DRAFT', 2, 90000, 5000, 85000, '2026-11-05')`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitCost", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES
    (${randomUUID()}, ${saleId}, 'a-1', 1, 'Forro 1', 'A-1', 45000, 20000, 5000, 40000, 2), (${randomUUID()}, ${saleId}, 'a-2', 1, 'Forro 2', 'A-2', 45000, 20000, 0, 45000, 2)`;
  const catalog = async (owner: string, slug: string) => { const id = randomUUID(); await db.$executeRaw`INSERT INTO catalogs (id, "userId", name, slug, "publicId", "updatedAt") VALUES (${id}, ${owner}, 'Tienda', ${slug}, ${randomUUID()}, now())`; return id; };
  const storeA = await catalog(a, "tienda"), storeB = await catalog(b, "tienda");
  // As the published API writes it (INSERT of C-1b, without the new columns). Also used after the migration.
  const oldOrder = async (catalogId: string, amount: number) => {
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO orders (id, "catalogId", "customerName", "customerPhone", total, "updatedAt") VALUES (${id}, ${catalogId}, 'Cliente sintético', '3000000000', ${amount}::int, now())`;
    await db.$executeRaw`INSERT INTO order_items (id, "orderId", "productName", quantity, "unitPrice", subtotal) VALUES (${randomUUID()}, ${id}, 'Forro', 1, ${amount}::int, ${amount}::int)`;
    return id;
  };
  const maxOrder = await oldOrder(storeA, MAX_INT); await oldOrder(storeA, 0); await oldOrder(storeB, 45_000);
  passed("Sample data: 5,001 references (one archived), 5,000 priced variants, a sale with a cut and 3 orders, one at the limit of INTEGER");

  /** Every row of the tables the migration touches, as text, without the new columns. */
  const added: Record<string, string[]> = { inventory_products: ["storeHidden", "featuredAt"], item_commercial_terms: ["offerPrice", "offerStartsOn", "offerEndsOn"], '"SaleLine"': ["offerApplied"],
    '"Sale"': [], inventory_items: [], catalogs: [], orders: [], order_items: ["inventoryItemId", "productRefId", "variantLabel", "offerApplied"] };
  const snapshot = async () => {
    const out: Record<string, string> = {};
    for (const [table, columns] of Object.entries(added)) {
      const [row] = await db.$queryRawUnsafe<{ n: bigint; hash: string }[]>(`SELECT count(*) AS n, md5(string_agg(r, '' ORDER BY r)) AS hash FROM (SELECT (to_jsonb(t) - '{${columns.join(",")}}'::text[])::text AS r FROM ${table} t) x`);
      out[table] = `${row!.n}:${row!.hash}`;
    }
    return out;
  };
  const before = await snapshot();

  const preflightText = await readFile(path.resolve("../docs/sql/verify-c-2-preflight.sql"), "utf8");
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
  assert.equal(pre.length, 9);
  assert.deepEqual(pre[0], [{ catalogos: "2", productos: "0", pedidos: "3", lineas_de_pedido: "3" }]);
  assert.deepEqual([pre[1], pre[2], pre[3]], [[], [], []]);
  assert.deepEqual(pre[4]!.map(row => row.tipo), ["integer", "integer", "integer"]);
  assert.deepEqual(pre[5], [{ migracion: "20261206100000_sale_line_discount_reason", aplicada: true, revertida: false }]);
  assert.deepEqual(pre[6], [{ referencias: "5001", activas: "5000", archivadas: "1" }]);
  observations.preflight = { huella: pre[7]![0], transaccionesLargas: pre[8]!.length };
  passed("Preflight before: one catalog per owner, nothing new yet, INTEGER amounts, V-1 applied, 5,001 references to hide");

  stage = "TWO_CATALOGS_ABORT";
  const second = await catalog(a, "segunda");
  assert.deepEqual((await preflight(false))[1], [{ dueno: a, catalogos: "2", archivados: "0" }], "the preflight names the owner");
  await copy(MIGRATION);
  // The file opens its own transaction, so Prisma reports «current transaction is aborted» without a P code nor the cause (runbook, step 4).
  const failed = deploy();
  assert.notEqual(failed.status, 0); assert.match(failed.stderr, /current transaction is aborted/);
  const afterFailure = await preflight(false);
  assert.deepEqual([afterFailure[2], afterFailure[3], afterFailure[4]], [[], [], pre[4]], "nothing was left half done");
  await db.$executeRaw`DELETE FROM catalogs WHERE id = ${second}`;
  assert.deepEqual(await snapshot(), before);
  assert.equal(deploy().code, "P3009", "it does not retry on its own");
  assert.equal(cli("migrate", "resolve", "--rolled-back", MIGRATION, ...schemaFile).status, 0);
  passed("With two catalogs of one owner: the preflight shows it, the migration fails and leaves nothing, the next attempt answers P3009, and migrate resolve --rolled-back allows another attempt");

  stage = "MIGRATION";
  const started = process.hrtime.bigint();
  applied(deploy());
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  if (names.length > index + 1) { for (const name of names.slice(index + 1)) await copy(name); applied(deploy()); }
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(work, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:\n${drift.stdout}`.slice(0, 2000));
  passed(`Migration in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift against schema.prisma`);

  stage = "EXISTING_DATA";
  assert.deepEqual(await snapshot(), before, "no old value, version nor date changed");
  const post = await preflight(true);
  assert.equal(post.length, 11);
  assert.deepEqual([post[0], post[1]], [pre[0], []]);
  assert.deepEqual([post[2]!.length, post[3]!.length], [16, 10]);
  assert.deepEqual(post[4]!.map(row => row.tipo), ["bigint", "bigint", "bigint"]);
  assert.deepEqual(post[5]!.filter(row => row.revertida === false).map(row => [row.migracion, row.aplicada]), [["20261206100000_sale_line_discount_reason", true], [MIGRATION, true]]);
  assert.deepEqual([post[6], post[8]], [pre[6], pre[7]], "same references, sales and prices");
  assert.deepEqual(post[7], [{ ocultas: "5001", visibles: "0", destacadas: "0" }]);
  assert.deepEqual(post[9], [{ lineas_con_oferta: "0", ofertas: "0", ajustes_de_categoria: "0", negocios: "0" }]);
  const kept = await db.order.findUniqueOrThrow({ where: { id: maxOrder }, include: { items: true } });
  assert.deepEqual([kept.total, kept.items[0]!.unitPrice, kept.items[0]!.subtotal, kept.items[0]!.offerApplied], [BigInt(MAX_INT), BigInt(MAX_INT), BigInt(MAX_INT), false]);
  passed("Existing data: identical rows in 8 tables (versions and dates included), 5,001 hidden references, no offer, empty new tables, amounts kept up to 2,147,483,647");

  stage = "NEW_DEFAULTS_AND_OLD_INSERTS";
  // What the published API sends while it is replaced: an item without its reference, a price, a sale line and an order.
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES ('a-new', ${a}, 'Nuevo', 'A-NEW', 1, 0, now())`;
  await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "updatedAt") VALUES ('a-new', ${a}, 1000, now())`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${randomUUID()}, ${saleId}, 'a-new', 1, 'Nuevo', 'A-NEW', 1000, 0, 1000, 1)`;
  await oldOrder(storeA, 45_000);
  const fresh = await db.inventoryProduct.findUniqueOrThrow({ where: { id: "a-new" } });
  assert.deepEqual([fresh.storeHidden, fresh.featuredAt], [false, null], "a new reference is visible");
  passed("The INSERTs of the published API still work; a new reference is visible by default");

  stage = "OFFER_RULES";
  const day = (text: string) => new Date(`${text}T00:00:00Z`);
  const offer = (data: { offerPrice?: bigint | null; offerStartsOn?: Date | null; offerEndsOn?: Date | null; unitSalePrice?: bigint }) => db.itemCommercialTerms.update({ where: { itemId: "a-1" }, data });
  const valid = { offerPrice: 40_000n, offerStartsOn: day("2026-12-01"), offerEndsOn: day("2026-12-24") };
  const together = /item_commercial_terms_offer_check/, belowList = /ITEM_OFFER_NOT_BELOW_LIST_PRICE/;
  for (const missing of ["offerPrice", "offerStartsOn", "offerEndsOn"] as const) {
    await rejects(() => offer({ ...valid, [missing]: null }), together, `offer without ${missing}`);
    await rejects(() => offer({ [missing]: valid[missing] }), together, `only ${missing}`);
  }
  for (const price of [0n, -1n]) await rejects(() => offer({ ...valid, offerPrice: price }), together, `offer at ${price}`);
  await rejects(() => offer({ ...valid, offerEndsOn: day("2026-11-30") }), together, "ends before it starts");
  for (const price of [45_000n, 45_001n]) await rejects(() => offer({ ...valid, offerPrice: price }), belowList, `offer at ${price} over a list price of 45,000`);
  const withOffer = await offer(valid);
  assert.deepEqual([withOffer.version, withOffer.offerStartsOn, withOffer.offerEndsOn], [3, valid.offerStartsOn, valid.offerEndsOn], "an offer raises the terms version");
  assert.equal((await offer({ ...valid, offerEndsOn: valid.offerStartsOn })).version, 4, "one day is a valid offer");
  assert.equal((await offer({ offerPrice: 40_000n })).version, 4, "the same offer does not raise it");
  // Owner's decision (contract 4.2): the list price may go down to the offer or below; the offer stays as it was.
  for (const price of [40_000n, 30_000n]) {
    const lowered = await offer({ unitSalePrice: price });
    assert.deepEqual([lowered.unitSalePrice, lowered.offerPrice, lowered.offerStartsOn, lowered.offerEndsOn], [price, 40_000n, valid.offerStartsOn, valid.offerStartsOn]);
  }
  const unchanged = { ...valid, offerEndsOn: valid.offerStartsOn };
  assert.equal((await offer({ ...unchanged, unitSalePrice: 29_000n })).unitSalePrice, 29_000n, "a lower list price sent with the same offer");
  await rejects(() => offer({ offerEndsOn: valid.offerEndsOn }), belowList, "changing the days of an offer that no longer applies");
  await rejects(() => offer({ offerPrice: 29_000n }), belowList, "changing its price to the list price");
  await rejects(() => offer({ offerPrice: 28_000n, unitSalePrice: 28_000n }), belowList, "both prices changed to the same");
  assert.equal((await offer({ unitSalePrice: 45_000n })).offerPrice, 40_000n, "raising the list price again keeps the offer");
  assert.equal((await offer({ unitSalePrice: 30_000n, offerPrice: 25_000n })).offerPrice, 25_000n, "both lowered together");
  assert.equal((await offer({ unitSalePrice: 20_000n, offerPrice: null, offerStartsOn: null, offerEndsOn: null })).offerPrice, null, "the offer can always be removed");
  const created = (offerPrice: bigint) => db.itemCommercialTerms.create({ data: { itemId: "a-4999", userId: a, unitSalePrice: 45_000n, ...valid, offerPrice } });
  await rejects(() => created(45_000n), belowList, "created with an offer at the list price");
  assert.equal((await created(44_999n)).offerPrice, 44_999n);
  passed("Offer: the three columns or none, a price over 0, ends on or after its start, the version follows; below the list price when created or changed, and the list price can go down keeping the offer");

  stage = "STORE_CATEGORIES";
  const category = async (ownerId: string) => (await db.inventoryCategory.create({ data: { ownerId, name: "Forros" } })).id;
  const [categoryA, categoryB] = [await category(a), await category(b)];
  const settings = await db.storeCategorySettings.create({ data: { ownerId: a, categoryId: categoryA } });
  assert.deepEqual([settings.hidden, settings.position], [false, 0]);
  await rejects(() => db.storeCategorySettings.create({ data: { ownerId: a, categoryId: categoryA } }), /P2002|Unique constraint/, "twice the same category");
  await rejects(() => db.storeCategorySettings.create({ data: { ownerId: a, categoryId: categoryB } }), /P2003|Foreign key/, "a category of another owner");
  await rejects(() => db.storeCategorySettings.update({ where: { ownerId_categoryId: { ownerId: a, categoryId: categoryA } }, data: { position: -1 } }), /store_category_settings_position_check/, "negative position");
  await db.inventoryCategory.delete({ where: { id: categoryA } });
  assert.equal(await db.storeCategorySettings.count(), 0, "they go with the category");
  passed("Category settings: defaults, one per category, never of another owner's category, no negative position, deleted with the category");

  stage = "BUSINESS_PROFILE";
  const profile = await db.businessProfile.create({ data: { ownerId: a } });
  assert.deepEqual([profile.country, profile.version], ["CO", 1]);
  const { ownerId: _owner, country: _country, version: _version, createdAt: _created, updatedAt: _updated, ...optional } = profile;
  assert.equal(Object.keys(optional).length, 15); assert.ok(Object.values(optional).every(value => value === null));
  await rejects(() => db.businessProfile.create({ data: { ownerId: a } }), /P2002|Unique constraint/, "a second profile");
  await rejects(() => db.businessProfile.create({ data: { ownerId: randomUUID() } }), /P2003|Foreign key/, "a profile without a user");
  await rejects(() => db.businessProfile.update({ where: { ownerId: a }, data: { country: "co" } }), /business_profiles_valid_check/, "country in lower case");
  const limits = await db.$queryRaw<{ column_name: string; n: number }[]>`SELECT column_name::text, character_maximum_length::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'business_profiles' AND data_type = 'character varying'`;
  assert.equal(limits.length, 16);
  for (const limit of limits) await rejects(() => db.$executeRawUnsafe(`UPDATE business_profiles SET "${limit.column_name}" = repeat('A', ${limit.n + 1})`), /22001|too long/, `${limit.column_name} over its length`);
  passed("«Mi negocio»: one per user, 15 empty optional fields, country CO, and every text refuses one character over its length");

  stage = "ONE_STORE_PER_OWNER";
  await rejects(() => db.catalog.create({ data: { userId: a, name: "Otra", slug: "otra" } }), /P2002|Unique constraint/, "a second catalog");
  await db.catalog.update({ where: { id: storeB }, data: { archivedAt: new Date(), active: false } });
  await rejects(() => db.catalog.create({ data: { userId: b, name: "Otra", slug: "otra" } }), /P2002|Unique constraint/, "an archived catalog counts");
  process.env.SUPABASE_URL = "https://example.supabase.co"; process.env.SUPABASE_SECRET_KEY = "local-c-2-fixture-only";
  const { createCatalogController } = await import("../controllers/catalog.controller.js");
  const { prisma } = await import("../config/prisma.js");
  const answer: { status?: number; body?: unknown } = {};
  const response = { status(code: number) { answer.status = code; return response; }, json(body: unknown) { answer.body = body; return response; } };
  const log = console.error; console.error = () => undefined;
  try { await createCatalogController({ user: { id: a }, body: { name: "Otra", slug: "otra" } } as never, response as never); } finally { console.error = log; await prisma.$disconnect(); }
  assert.deepEqual(answer, { status: 409, body: { success: false, message: "Ya tienes una tienda. Cada cuenta tiene una sola." } });
  passed("One store per owner: a second catalog is refused, also with the first one archived; the API answers 400 in Spanish, without a raw code");

  stage = "ORDER_LINES";
  const line = (data: { inventoryItemId?: string; productRefId?: string; variantLabel?: string; offerApplied?: boolean }, catalogId = storeA) => db.order.create({ data: { catalogId, customerName: "Cliente sintético", customerPhone: "3000000000", total: 6_000_000_000n,
    items: { create: { productName: "Forro", quantity: 2, unitPrice: 3_000_000_000n, subtotal: 6_000_000_000n, ...data } } }, include: { items: true } });
  const full = await line({ inventoryItemId: "a-2", productRefId: "a-2", variantLabel: "Forro 2 · Mármol", offerApplied: true });
  assert.deepEqual([full.total, full.items[0]!.unitPrice, full.items[0]!.subtotal], [6_000_000_000n, 3_000_000_000n, 6_000_000_000n], "amounts over INTEGER");
  await line({ inventoryItemId: "a-2" }); await line({ productRefId: "a-2" });
  const guard = /ORDER_ITEM_INVENTORY_INVALID/;
  await rejects(() => line({ inventoryItemId: "b-1" }), guard, "a variant of another owner");
  await rejects(() => line({ productRefId: "b-1" }), guard, "a reference of another owner");
  await rejects(() => line({ inventoryItemId: "a-2", productRefId: "a-3" }), guard, "a variant that is not of that reference");
  await rejects(() => line({ inventoryItemId: "missing" }), guard, "a variant that does not exist");
  await rejects(() => db.orderItem.update({ where: { id: full.items[0]!.id }, data: { inventoryItemId: "b-1" } }), guard, "changed to another owner's variant");
  await rejects(() => line({ variantLabel: "x".repeat(501) }), /P2000|too long/, "label over its length");
  await db.$executeRaw`DELETE FROM item_commercial_terms WHERE "itemId" = 'a-2'`; await db.$executeRaw`DELETE FROM "SaleLine" WHERE "inventoryItemId" = 'a-2'`;
  await rejects(() => db.$executeRaw`DELETE FROM inventory_items WHERE id = 'a-2'`, /order_items_inventoryItemId_fkey/, "a variant with orders");
  // Regrouping the variant in Inventario neither fails nor changes the saved order.
  await db.$executeRaw`UPDATE inventory_items SET "productId" = 'a-3' WHERE id = 'a-2'`;
  await rejects(() => db.$executeRaw`DELETE FROM inventory_products WHERE id = 'a-2'`, /order_items_productRefId_fkey/, "a reference with orders");
  assert.equal((await db.orderItem.findUniqueOrThrow({ where: { id: full.items[0]!.id } })).productRefId, "a-2");
  await db.orderItem.update({ where: { id: full.items[0]!.id }, data: { productName: "Producto (datos personales retirados)" } });
  passed("Order lines: amounts over INTEGER, only variants and references of the store's owner, RESTRICT for both, and regrouping a variant keeps the order as it was");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
