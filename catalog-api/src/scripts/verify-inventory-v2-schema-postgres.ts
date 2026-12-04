import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { createInventory, listInventory, moveInventory } from "../repositories/inventory.repository";

// Rehearsal of the Inventario v2 base schema (I-1, migration 20261201100000_inventory_v2_base, docs/inventory-v2-contract.md)
// on a local throwaway PostgreSQL: every earlier migration, data written with SQL in the old schema (two owners and the
// synthetic data of the diagnosis), the migration (timed with 10,000 items), then the backfill, the triggers, the CHECKs,
// the search key, the isolation between accounts and the current inventory code. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-inventory-v2-schema-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `inventory_v2_${runId}`;
const MIGRATION = "20261201100000_inventory_v2_base";
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), pattern, `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return; }
  assert.fail(`${label}: expected ${pattern}`);
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = new URL(input.trim()); input = "";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test");
  assert.ok([...target.searchParams.keys()].every(key => key === "schema"));
  assert.ok((await lookup(host, { all: true })).every(address => loopback(address.address)));
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const db = database;
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;

  stage = "EARLIER_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "inventory-v2-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  // I-1 and the migrations that came after it (I-4 onwards), applied before comparing with the current schema.prisma.
  const index = names.indexOf(MIGRATION);
  assert.ok(index >= 0, "I-1 exists");
  const later = names.slice(index + 1);
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names.slice(0, index)) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args, ...(args[1] === "diff" ? [] : ["--schema", path.join(folder!, "schema.prisma")])],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const deploy = () => { const result = cli("migrate", "deploy"); assert.equal(result.status, 0, `MIGRATION_DEPLOY_FAILED ${`${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`); };
  deploy();
  passed(`${index} earlier migrations applied`);

  // ---- Data of the published API, written with SQL in the old schema (the current client names the new columns) ----
  stage = "OLD_SCHEMA_DATA";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  const item = async (owner: string, name: string, sku: string) => {
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt") VALUES (${id}, ${owner}, ${name}, ${sku}, 5, 1, now())`;
    return id;
  };
  /** Brand «Apple» and model «iPhone 13 Pro» with the alias «iphone13pro», as the compatibility API writes them. */
  const catalogOfModels = async (owner: string) => {
    const brand = randomUUID(), model = randomUUID();
    await db.$transaction([
      db.$executeRaw`INSERT INTO device_brands (id, "ownerId", "createdById", "updatedById", "updatedAt") VALUES (${brand}, ${owner}, ${owner}, ${owner}, now())`,
      db.$executeRaw`INSERT INTO device_brand_names (id, "ownerId", "brandId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, 'Apple', 'apple', true, now())`,
      db.$executeRaw`INSERT INTO device_models (id, "ownerId", "brandId", "createdById", "updatedById", "updatedAt") VALUES (${model}, ${owner}, ${brand}, ${owner}, ${owner}, now())`,
      db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, ${model}, 'iPhone 13 Pro', 'iphone 13 pro', true, now())`,
      db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, ${model}, 'iphone13pro', 'iphone13pro', false, now())`,
    ]);
    return { brand, model };
  };
  const compatible = async (owner: string, itemId: string, model: string, status = "VERIFIED") => {
    const set = randomUUID();
    await db.$executeRaw`INSERT INTO compatibility_sets (id, "ownerId", "inventoryItemId", "createdById", "updatedById", "updatedAt") VALUES (${set}, ${owner}, ${itemId}, ${owner}, ${owner}, now())`;
    const compat = randomUUID();
    await db.$executeRaw`INSERT INTO item_compatibilities (id, "ownerId", "setId", "modelId", status, "createdById", "updatedById", "updatedAt", "verifiedAt", "verifiedById", "evidenceType", "evidenceReference")
      SELECT ${compat}, ${owner}, ${set}, ${model}, ${status}::"CompatibilityStatus", ${owner}, ${owner}, now(), v.at, v.by, v.ev::"CompatibilityEvidenceType", v.ref
      FROM (SELECT CASE WHEN ${status} = 'VERIFIED' THEN now() END AS at, CASE WHEN ${status} = 'VERIFIED' THEN ${owner} END AS by,
        CASE WHEN ${status} = 'VERIFIED' THEN 'SELLER_TEST' END AS ev, CASE WHEN ${status} = 'VERIFIED' THEN 'probado en tienda' END AS ref) v`;
    return { set, compat };
  };
  // The synthetic data of the diagnosis: a case that names the model and its design, a glass that only fits it by
  // compatibility, and an unrelated item. Owner B has the same names (isolation).
  const modelsA = await catalogOfModels(ownerA), modelsB = await catalogOfModels(ownerB);
  const forroA = await item(ownerA, "Forro iPhone 13 Pro Mármol negro", "FOR-13P-MN");
  const vidrioA = await item(ownerA, "Vidrio templado 9H", "VID-9H-01");
  const cableA = await item(ownerA, "Cable USB-C 1 m", "CAB-USBC");
  const compatA = await compatible(ownerA, vidrioA, modelsA.model);
  const forroB = await item(ownerB, "Forro iPhone 13 Pro Mármol negro", "FOR-13P-MN");
  await compatible(ownerB, await item(ownerB, "Vidrio templado 9H", "VID-9H-01"), modelsB.model);
  // 10,000 items of a third owner, a third of them compatible with a model, for the migration time.
  const modelsC = await catalogOfModels(ownerC);
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt")
    SELECT 'c-' || g, '${ownerC}', 'Forro diseño ' || g || ' Ñandú', 'C-' || g, g % 7, 0, now() FROM generate_series(1, 10000) g`);
  await db.$executeRawUnsafe(`INSERT INTO compatibility_sets (id, "ownerId", "inventoryItemId", "createdById", "updatedById", "updatedAt")
    SELECT 's-' || g, '${ownerC}', 'c-' || g, '${ownerC}', '${ownerC}', now() FROM generate_series(1, 10000, 3) g`);
  await db.$executeRawUnsafe(`INSERT INTO item_compatibilities (id, "ownerId", "setId", "modelId", status, "createdById", "updatedById", "updatedAt", "verifiedAt", "verifiedById", "evidenceType", "evidenceReference")
    SELECT 'k-' || g, '${ownerC}', 's-' || g, '${modelsC.model}', 'VERIFIED', '${ownerC}', '${ownerC}', now(), now(), '${ownerC}', 'SELLER_TEST', 'probado en tienda' FROM generate_series(1, 10000, 3) g`);
  const before = await db.$queryRaw<{ id: string; dataVersion: number; stockVersion: number; updatedAt: Date; name: string }[]>`
    SELECT id, "dataVersion", "stockVersion", "updatedAt", name FROM inventory_items WHERE "userId" IN (${ownerA}, ${ownerB}) ORDER BY id`;
  passed("Old-schema data: two owners with the diagnosis items and compatibilities (alias «iphone13pro»), plus 10,000 items of a third owner");

  // ---- The migration ----
  stage = "MIGRATION";
  await cp(path.join(root, MIGRATION), path.join(folder, "migrations", MIGRATION), { recursive: true });
  const started = process.hrtime.bigint();
  deploy();
  observations.migrationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  observations.itemsAtMigration = 10000 + before.length;
  for (const name of later) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  if (later.length) deploy();
  observations.laterMigrations = later;
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(folder, "schema.prisma"), "--script", "--exit-code");
  assert.equal(drift.status, 0, `schema.prisma and the migrated database differ:
${drift.stdout}${drift.stderr}`.slice(0, 4000));
  passed(`Migration applied over ${observations.itemsAtMigration} items in ${observations.migrationMs} ms (prisma migrate deploy, process included); no drift against schema.prisma`);

  stage = "BACKFILL_ONE_TO_ONE";
  const [counts] = await db.$queryRaw<{ items: bigint; products: bigint; linked: bigint; sameName: bigint; keyed: bigint; categories: bigint }[]>`
    SELECT (SELECT count(*) FROM inventory_items) AS items, (SELECT count(*) FROM inventory_products) AS products,
           (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId" AND p.id = i.id) AS linked,
           (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" WHERE p.name = i.name AND p.kind = 'QUANTITY' AND p.status = 'ACTIVE') AS "sameName",
           (SELECT count(*) FROM inventory_items WHERE "searchKey" IS NOT NULL) AS keyed, (SELECT count(*) FROM inventory_categories) AS categories`;
  assert.deepEqual([counts?.items, counts?.products, counts?.linked, counts?.sameName, counts?.keyed, counts?.categories].map(Number), [10005, 10005, 10005, 10005, 10005, 0]);
  const after = await db.$queryRaw<{ id: string; dataVersion: number; stockVersion: number; updatedAt: Date; name: string; condition: string; warrantyDays: number; barcode: string | null }[]>`
    SELECT id, "dataVersion", "stockVersion", "updatedAt", name, condition::text AS condition, "warrantyDays", barcode FROM inventory_items WHERE "userId" IN (${ownerA}, ${ownerB}) ORDER BY id`;
  assert.deepEqual(after.map(r => [r.id, r.dataVersion, r.stockVersion, r.updatedAt.getTime(), r.name]), before.map(r => [r.id, r.dataVersion, r.stockVersion, r.updatedAt.getTime(), r.name]),
    "no version, date or name of an existing item changes");
  assert.ok(after.every(r => r.condition === "NEW" && r.warrantyDays === 0 && r.barcode === null));
  const [nullable] = await db.$queryRaw<{ is_nullable: string }[]>`SELECT is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'inventory_items' AND column_name = 'productId'`;
  assert.equal(nullable?.is_nullable, "NO", "productId required once backfilled");
  passed("Backfill 1:1: one reference per item (same id, name, QUANTITY, ACTIVE), productId required, condition NEW, warranty 0, no barcode, a search key each, no category; versions, dates and names untouched");

  stage = "OLD_API_INSERT";
  // Exactly what the published client sends: no productId, no new column.
  const legacy = await item(ownerA, "Forro iPhone 13 Pro Azul", "FOR-13P-AZ");
  const [legacyRow] = await db.$queryRaw<{ productId: string; owner: string; name: string; kind: string; searchKey: string }[]>`
    SELECT i."productId", p."ownerId" AS owner, p.name, p.kind::text AS kind, i."searchKey" FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" WHERE i.id = ${legacy}`;
  assert.deepEqual([legacyRow?.productId, legacyRow?.owner, legacyRow?.name, legacyRow?.kind], [legacy, ownerA, "Forro iPhone 13 Pro Azul", "QUANTITY"]);
  assert.ok(legacyRow?.searchKey.includes("|forroiphone13proazul|"), legacyRow?.searchKey);
  // The current repository (no productId either) and its concurrent identical retries.
  const current = { id: randomUUID(), name: "Cargador 20W", sku: "CARG-20W", minimumStock: 2 };
  const creations = await Promise.all(Array.from({ length: 6 }, () => createInventory(ownerA, current, db)));
  assert.ok(creations.every(c => c.id === current.id));
  assert.equal(await db.inventoryProduct.count({ where: { id: current.id, ownerId: ownerA } }), 1);
  await rejects(() => createInventory(ownerB, { ...current }, db), /P2002|Unique constraint/, "another owner reusing the id");
  await moveInventory(ownerA, current.id, { key: randomUUID(), type: "IN", quantity: 3, reason: "Ensayo I-1" }, db);
  assert.equal((await listInventory(ownerA, 1, "cargador", db)).total, 1);
  passed("An item inserted like the published API (no productId) gets its 1:1 reference and key; the current repository creates, retries, moves and lists as before");

  stage = "SEARCH_KEY";
  const search = async (owner: string, term: string) => (await db.$queryRaw<{ name: string }[]>`
    SELECT name FROM inventory_items WHERE "userId" = ${owner} AND "searchKey" LIKE '%' || inventory_search_normalize(${term}) || '%' ORDER BY name`).map(r => r.name);
  assert.deepEqual(await search(ownerA, "13pro"), ["Forro iPhone 13 Pro Azul", "Forro iPhone 13 Pro Mármol negro", "Vidrio templado 9H"], "«13pro»: names and compatibility");
  assert.deepEqual(await search(ownerA, "iphone13pro"), ["Forro iPhone 13 Pro Azul", "Forro iPhone 13 Pro Mármol negro", "Vidrio templado 9H"]);
  assert.deepEqual(await search(ownerA, "marmol"), ["Forro iPhone 13 Pro Mármol negro"], "without accents");
  assert.deepEqual(await search(ownerA, "13 PRO"), await search(ownerA, "13-pro"));
  assert.deepEqual(await search(ownerA, "cab-usbc"), ["Cable USB-C 1 m"], "SKU");
  assert.equal((await search(ownerC, "nandu")).length, 10000, "Ñ without accent");
  const [vidrioKey] = await db.$queryRaw<{ key: string }[]>`SELECT "searchKey" AS key FROM inventory_items WHERE id = ${vidrioA}`;
  assert.equal(vidrioKey?.key, "|iphone13pro|vid9h01|vidriotemplado9h|", "unique sorted parts; canonical name and alias collapse");
  passed("Search key: «13pro», «iphone13pro» and «marmol» find the diagnosis items (by name, compatibility and alias, without accents or spaces); SKU; «Ñ»");

  stage = "KEY_MAINTENANCE";
  const keyOf = async (id: string) => (await db.$queryRaw<{ key: string }[]>`SELECT "searchKey" AS key FROM inventory_items WHERE id = ${id}`)[0]?.key ?? "";
  const productOf = async (id: string) => (await db.$queryRaw<{ name: string; version: number }[]>`SELECT name, version FROM inventory_products WHERE id = ${id}`)[0];
  // Rename (published API, INV1, workbook): the 1:1 reference follows, the key changes, dataVersion goes up as before.
  await db.$executeRaw`UPDATE inventory_items SET name = 'Cable USB-C 2 m' WHERE id = ${cableA}`;
  assert.equal((await productOf(cableA))?.name, "Cable USB-C 2 m");
  assert.ok((await keyOf(cableA)).includes("|cableusbc2m|") && !(await keyOf(cableA)).includes("1m"));
  // Stock only: the key is not recomputed and nothing else changes.
  const stockBefore = await keyOf(cableA);
  await db.$executeRaw`UPDATE inventory_items SET stock = stock + 1 WHERE id = ${cableA}`;
  assert.equal(await keyOf(cableA), stockBefore);
  // A new alias of the model reaches the compatible item; withdrawing the compatibility removes it.
  await db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ${modelsA.brand}, ${modelsA.model}, 'A2638', 'a2638', false, now())`;
  assert.ok((await keyOf(vidrioA)).includes("|a2638|"));
  await db.$executeRaw`UPDATE item_compatibilities SET status = 'WITHDRAWN', "verifiedAt" = NULL, "verifiedById" = NULL, "reviewReason" = 'ya no aplica', version = version + 1 WHERE id = ${compatA.compat}`;
  assert.equal(await keyOf(vidrioA), "|vid9h01|vidriotemplado9h|", "withdrawn: the model no longer finds it");
  await db.$executeRaw`UPDATE item_compatibilities SET status = 'VERIFIED', "verifiedAt" = now(), "verifiedById" = "ownerId", "reviewReason" = NULL, version = version + 1 WHERE id = ${compatA.compat}`;
  assert.ok((await keyOf(vidrioA)).includes("|iphone13pro|"));
  // Attributes, barcode and the reference's brand (no screen yet: I-2) also reach the key.
  await db.$executeRaw`UPDATE inventory_items SET "attribute1Name" = 'Diseño', "attribute1Value" = 'Mármol negro', barcode = '7701234567890' WHERE id = ${forroA}`;
  await db.$executeRaw`UPDATE inventory_products SET brand = 'Spigen' WHERE id = ${forroA}`;
  const forroKey = await keyOf(forroA);
  assert.ok(["|marmolnegro|", "|7701234567890|", "|spigen|"].every(part => forroKey.includes(part)), forroKey);
  // Every key equals its recomputation.
  const [stale] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM inventory_items WHERE "searchKey" IS DISTINCT FROM
    inventory_search_key(id, "productId", name, sku, barcode, "attribute1Value", "attribute2Value", "attribute3Value")`;
  assert.equal(Number(stale?.n), 0);
  passed("Key maintenance by triggers: rename (the 1:1 reference follows), stock changes untouched, new alias, withdrawn and restored compatibility, attributes, barcode and brand; every key equals its recomputation");

  stage = "BARCODE_PER_OWNER";
  await rejects(() => db.$executeRaw`UPDATE inventory_items SET barcode = '7701234567890' WHERE id = ${vidrioA}`, /inventory_items_userId_barcode_key|23505/, "repeated barcode in one account");
  await db.$executeRaw`UPDATE inventory_items SET barcode = '7701234567890' WHERE id = ${forroB}`;
  passed("Barcode unique per owner: repeated in one account is refused; another account may use it");

  stage = "CHECKS";
  const bad: [string, () => Promise<unknown>, RegExp][] = [
    ["attribute 2 without 1", () => db.$executeRaw`UPDATE inventory_items SET "attribute2Name" = 'Color', "attribute2Value" = 'Azul' WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["half pair", () => db.$executeRaw`UPDATE inventory_items SET "attribute1Name" = 'Color' WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["blank value", () => db.$executeRaw`UPDATE inventory_items SET "attribute1Name" = 'Color', "attribute1Value" = '  ' WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["barcode with a space", () => db.$executeRaw`UPDATE inventory_items SET barcode = '770 123' WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["negative warranty", () => db.$executeRaw`UPDATE inventory_items SET "warrantyDays" = -1 WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["warranty over 10 years", () => db.$executeRaw`UPDATE inventory_items SET "warrantyDays" = 3651 WHERE id = ${cableA}`, /inventory_items_v2_check/],
    ["no reference", () => db.$executeRaw`UPDATE inventory_items SET "productId" = NULL WHERE id = ${cableA}`, /productId|23502/],
    ["archived without date", () => db.$executeRaw`UPDATE inventory_products SET status = 'ARCHIVED' WHERE id = ${cableA}`, /inventory_products_valid_check/],
    ["blank reference name", () => db.$executeRaw`UPDATE inventory_products SET name = ' ' WHERE id = ${cableA}`, /inventory_products_valid_check/],
    ["reference id changes", () => db.$executeRaw`UPDATE inventory_products SET "ownerId" = ${ownerB} WHERE id = ${cableA}`, /INVENTORY_PRODUCT_IDENTITY|inventory_items_productId_userId_fkey|23503/],
  ];
  for (const [label, work, pattern] of bad) await rejects(work, pattern, label);
  const category = randomUUID();
  await db.$executeRaw`INSERT INTO inventory_categories (id, "ownerId", name, position, "updatedAt") VALUES (${category}, ${ownerA}, 'Forros', 0, now())`;
  await rejects(() => db.$executeRaw`INSERT INTO inventory_categories (id, "ownerId", name, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, ' forros ', now())`, /inventory_categories_owner_name_key|23505/, "category name repeated (case and spaces)");
  await db.$executeRaw`INSERT INTO inventory_categories (id, "ownerId", name, "updatedAt") VALUES (${randomUUID()}, ${ownerB}, 'Forros', now())`;
  await rejects(() => db.$executeRaw`INSERT INTO inventory_categories (id, "ownerId", name, "updatedAt") VALUES (${randomUUID()}, ${ownerA}, '', now())`, /inventory_categories_valid_check/, "blank category");
  await db.$executeRaw`UPDATE inventory_products SET "categoryId" = ${category}, status = 'ARCHIVED', "archivedAt" = now() WHERE id = ${forroA}`;
  passed("CHECKs: attribute pairs complete and in order, printable barcode, warranty 0–3650, reference required, archived ⇔ date, non-blank names, fixed identity; category names unique per owner ignoring case and spaces");

  stage = "ISOLATION";
  await rejects(() => db.$executeRaw`UPDATE inventory_products SET "categoryId" = ${category} WHERE id = ${forroB}`, /inventory_products_categoryId_ownerId_fkey|23503/, "category of another owner");
  await rejects(() => db.$executeRaw`UPDATE inventory_items SET "productId" = ${forroA} WHERE id = ${forroB}`, /inventory_items_productId_userId_fkey|23503/, "reference of another owner");
  const image = randomUUID();
  await db.$executeRaw`INSERT INTO "InventoryItemImage" (id, "inventoryItemId", "storagePath", "updatedAt") VALUES (${image}, ${forroA}, ${`inventory/${ownerA}/a.webp`}, now())`;
  await rejects(() => db.$executeRaw`UPDATE inventory_products SET "primaryImageId" = ${image} WHERE id = ${forroB}`, /INVENTORY_PRODUCT_IMAGE_INVALID/, "image of another owner");
  await db.$executeRaw`UPDATE inventory_products SET "primaryImageId" = ${image} WHERE id = ${forroA}`;
  assert.deepEqual(await search(ownerB, "13pro"), ["Forro iPhone 13 Pro Mármol negro", "Vidrio templado 9H"], "owner B finds only its own");
  assert.equal((await search(ownerB, "a2638")).length, 0, "an alias of A never reaches B");
  passed("Isolation: composite FKs refuse a category or reference of another account, the main photo must be the owner's, and searches stay inside each account");

  stage = "PRODUCT_RENAME_REFRESHES";
  await db.$executeRaw`UPDATE inventory_products SET name = 'Forro premium' WHERE id = ${forroA}`;
  assert.ok((await keyOf(forroA)).includes("|forropremium|"));
  passed("Renaming a reference refreshes its variants' keys");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 800) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    // Windows may hold the copied Prisma engine for a moment (EBUSY): retry the cleanup.
    if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
