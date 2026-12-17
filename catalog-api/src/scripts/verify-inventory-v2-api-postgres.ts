import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { Prisma, PrismaClient } from "@prisma/client";
import { createInventory, listInventory, moveInventory } from "../repositories/inventory.repository";
import { InventoryV2Error, makeInventoryV2Repository, searchSql } from "../repositories/inventory-v2.repository";
import { bulkPriceSchema, createProductSchema, createVariantSchema, groupVariantsSchema, updateProductSchema, updateVariantSchema } from "../schemas/inventory-v2.schema";

// Rehearsal of the Inventario v2 API (I-2, docs/inventory-v2-contract.md section 9.2) on a local throwaway PostgreSQL:
// every migration, two owners, categories, references with variants, grouping with copied compatibilities, the quick
// search (model, design, SKU, barcode), the bulk price (version conflict without partial application), idempotent
// retries, isolation between accounts, the published inventory routes, and EXPLAIN ANALYZE of the search with 10,000
// variants of a third owner. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-inventory-v2-api-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `inventory_v2_api_${runId}`;
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
async function expectCode(work: Promise<unknown>, code: string, details?: Record<string, unknown>) {
  try { await work; } catch (error) {
    assert.ok(error instanceof InventoryV2Error, `${code}: got ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`);
    assert.equal(error.code, code);
    if (details) assert.deepEqual(error.details, details);
    return;
  }
  assert.fail(`expected ${code}`);
}
const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });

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

  stage = "MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "inventory-v2-api-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  const root = path.resolve("prisma/migrations");
  const names = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  await cp(path.join(root, "migration_lock.toml"), path.join(folder, "migrations", "migration_lock.toml"));
  for (const name of names) await cp(path.join(root, name), path.join(folder, "migrations", name), { recursive: true });
  const deploy = spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(folder, "schema.prisma")],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  assert.equal(deploy.status, 0, `MIGRATION_DEPLOY_FAILED ${`${deploy.stdout}${deploy.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`);
  passed(`${names.length} migrations applied; I-2 adds none`);

  stage = "SETUP";
  const ownerA = randomUUID(), ownerB = randomUUID(), ownerC = randomUUID();
  for (const id of [ownerA, ownerB, ownerC]) await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${id}, ${`${id}@example.invalid`}, now())`;
  const models = async (owner: string) => {
    const brand = randomUUID(), m13 = randomUUID(), m14 = randomUUID();
    // One transaction: a brand or model needs its canonical name, checked at commit (as the compatibility API writes them).
    await db.$transaction([
      db.$executeRaw`INSERT INTO device_brands (id, "ownerId", "createdById", "updatedById", "updatedAt") VALUES (${brand}, ${owner}, ${owner}, ${owner}, now())`,
      db.$executeRaw`INSERT INTO device_brand_names (id, "ownerId", "brandId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, 'Apple', 'apple', true, now())`,
      ...([[m13, "iPhone 13 Pro", "iphone13pro"], [m14, "iPhone 14", "iphone14"]] as const).flatMap(([model, label, alias]) => [
        db.$executeRaw`INSERT INTO device_models (id, "ownerId", "brandId", "createdById", "updatedById", "updatedAt") VALUES (${model}, ${owner}, ${brand}, ${owner}, ${owner}, now())`,
        db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, ${model}, ${label}, ${label.toLowerCase()}, true, now())`,
        db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, ${model}, ${alias}, ${alias}, false, now())`,
      ]),
    ]);
    return { m13, m14 };
  };
  /** A compatibility as the compatibility API leaves it (its own set, created on first use). */
  const compatible = async (owner: string, itemId: string, model: string, status: "PENDING" | "VERIFIED" | "REJECTED") => {
    const [existing] = await db.$queryRaw<{ id: string }[]>`SELECT id FROM compatibility_sets WHERE "inventoryItemId" = ${itemId}`;
    const set = existing?.id ?? randomUUID();
    if (!existing) await db.$executeRaw`INSERT INTO compatibility_sets (id, "ownerId", "inventoryItemId", "createdById", "updatedById", "updatedAt") VALUES (${set}, ${owner}, ${itemId}, ${owner}, ${owner}, now())`;
    const id = randomUUID();
    await db.$executeRaw`INSERT INTO item_compatibilities (id, "ownerId", "setId", "modelId", status, "createdById", "updatedById", "updatedAt", "verifiedAt", "verifiedById", "evidenceType", "evidenceReference", "reviewReason")
      VALUES (${id}, ${owner}, ${set}, ${model}, ${status}::"CompatibilityStatus", ${owner}, ${owner}, now(),
        ${status === "VERIFIED" ? new Date() : null}, ${status === "VERIFIED" ? owner : null}, ${status === "VERIFIED" ? "SELLER_TEST" : null}::"CompatibilityEvidenceType",
        ${status === "VERIFIED" ? "probado en tienda" : null}, ${status === "REJECTED" ? "no encaja" : null})`;
    return { set, id };
  };
  const modelsA = await models(ownerA), modelsB = await models(ownerB);
  const v2 = makeInventoryV2Repository(db);
  passed("Three owners, each with Apple «iPhone 13 Pro» (alias «iphone13pro») and «iPhone 14»");

  stage = "CATEGORIES";
  const accesorios = (await v2.createCategory(ownerA, { ...op(), name: "Accesorios" })).result.category;
  const celulares = (await v2.createCategory(ownerA, { ...op(), name: "Celulares", icon: "phone" })).result.category;
  const temporal = (await v2.createCategory(ownerA, { ...op(), name: "Temporal" })).result.category;
  assert.deepEqual([accesorios.position, celulares.position, temporal.position], [0, 1, 2]);
  await expectCode(v2.createCategory(ownerA, { ...op(), name: "  accesorios " }), "CATEGORY_NAME_TAKEN");
  assert.equal((await v2.createCategory(ownerB, { ...op(), name: "Accesorios" })).result.category.name, "Accesorios", "names are per owner");
  const renamed = (await v2.updateCategory(ownerA, temporal.id, { ...op(), expectedVersion: 1, name: "Repuestos" })).result.category;
  assert.deepEqual([renamed.name, renamed.version], ["Repuestos", 2]);
  await expectCode(v2.updateCategory(ownerA, temporal.id, { ...op(), expectedVersion: 1, name: "Otra" }), "VERSION_CONFLICT");
  await expectCode(v2.updateCategory(ownerB, temporal.id, { ...op(), expectedVersion: 2, name: "Ajena" }), "CATEGORY_NOT_FOUND");
  const ordered = (await v2.reorderCategories(ownerA, { ...op(), ids: [celulares.id, temporal.id, accesorios.id] })).result.categories;
  assert.deepEqual(ordered.map(category => category.name), ["Celulares", "Repuestos", "Accesorios"]);
  await expectCode(v2.reorderCategories(ownerA, { ...op(), ids: [celulares.id, accesorios.id] }), "CATEGORY_LIST_CHANGED");
  passed("Categories: create (position at the end), unique name per owner ignoring case and spaces, rename with version, reorder the full list, another owner's is not found");

  stage = "CREATE_REFERENCE_WITH_VARIANTS";
  const designs = [["Transparente", "FIP13P-TR", "25000", "12000", null], ["Mármol negro", "FIP13P-MN", "35000", "17000", "7701234567890"], ["Silicona azul", "FIP13P-SA", "30000", "14500", null]] as const;
  const createInput = createProductSchema.parse({ ...op(), name: "Forro iPhone 13 Pro", categoryId: accesorios.id, brand: "Genérico",
    variant: { sku: designs[0][1], attributes: [{ name: "Diseño", value: designs[0][0] }], price: designs[0][2], cost: designs[0][3], minimumStock: 3 } });
  const created = await v2.createProduct(ownerA, createInput);
  const forro = created.result.product;
  assert.equal(created.idempotent, false);
  const replay = await v2.createProduct(ownerA, { ...createInput, requestId: randomUUID() });
  assert.equal(replay.idempotent, true); assert.equal(replay.result.product.id, forro.id, "a retry returns the same reference");
  assert.equal(await db.inventoryProduct.count({ where: { ownerId: ownerA, name: "Forro iPhone 13 Pro" } }), 1, "and creates nothing");
  await expectCode(v2.createProduct(ownerA, { ...createInput, name: "Otro nombre" }), "IDEMPOTENCY_CONFLICT");
  let version = forro.version;
  for (const [value, sku, price, cost, barcode] of designs.slice(1)) {
    const reply = await v2.createVariant(ownerA, forro.id, createVariantSchema.parse({ ...op(), variant: { sku, barcode, attributes: [{ name: "Diseño", value }], price, cost, minimumStock: 3 } }));
    assert.equal(reply.result.product.version, ++version);
  }
  const noPrice = await v2.createVariant(ownerA, forro.id, createVariantSchema.parse({ ...op(), variant: { sku: "FIP13P-MS", attributes: [{ name: "Diseño", value: "MagSafe" }], condition: "USED" } }));
  version = noPrice.result.product.version;
  const detail = (await v2.getProduct(ownerA, forro.id)).product;
  assert.deepEqual(detail.variants.map(variant => [variant.name, variant.price, variant.cost, variant.warrantyDays, variant.condition]), [
    ["Forro iPhone 13 Pro · Transparente", "25000", "12000", 0, "NEW"], ["Forro iPhone 13 Pro · Mármol negro", "35000", "17000", 0, "NEW"],
    ["Forro iPhone 13 Pro · Silicona azul", "30000", "14500", 0, "NEW"], ["Forro iPhone 13 Pro · MagSafe", null, null, 0, "USED"]]);
  assert.deepEqual([detail.kind, detail.category?.name, detail.summary.minPrice, detail.summary.maxPrice, detail.summary.withoutPrice], ["QUANTITY", "Accesorios", "25000", "35000", 1]);
  await expectCode(v2.createVariant(ownerA, forro.id, createVariantSchema.parse({ ...op(), variant: { sku: "fip13p-tr" } })), "SKU_TAKEN");
  await expectCode(v2.createVariant(ownerA, forro.id, createVariantSchema.parse({ ...op(), variant: { sku: "OTRO-1", barcode: "7701234567890" } })), "BARCODE_TAKEN");
  await expectCode(v2.createProduct(ownerA, createProductSchema.parse({ ...op(), name: "Ajeno", categoryId: (await v2.listCategories(ownerB)).categories[0]!.id, variant: { sku: "X-1" } })), "CATEGORY_NOT_FOUND");
  const mn = detail.variants[1]!;
  const edited = (await v2.updateVariant(ownerA, mn.id, updateVariantSchema.parse({ ...op(), expectedDataVersion: mn.dataVersion, warrantyDays: 30, terms: { expectedVersion: mn.termsVersion, price: "36000", cost: "17000" } }))).result.variant;
  assert.deepEqual([edited.warrantyDays, edited.price, edited.termsVersion, edited.dataVersion], [30, "36000", 2, mn.dataVersion + 1]);
  await expectCode(v2.updateVariant(ownerA, mn.id, updateVariantSchema.parse({ ...op(), expectedDataVersion: mn.dataVersion, minimumStock: 1 })), "VERSION_CONFLICT");
  await expectCode(v2.updateVariant(ownerA, mn.id, updateVariantSchema.parse({ ...op(), expectedDataVersion: edited.dataVersion, terms: { expectedVersion: 1, price: "1", cost: null } })), "TERMS_VERSION_CONFLICT");
  passed("Reference with 4 variants: names «reference · design», QUANTITY with warranty 0 (editable), price and cost per variant; retry idempotent, other body IDEMPOTENCY_CONFLICT; SKU and barcode unique; edit with dataVersion and terms version");

  stage = "GROUP_WITH_COMPATIBILITIES";
  // Four loose cases created by the published API (1:1 references), with their own compatibilities.
  const loose: Awaited<ReturnType<typeof createInventory>>[] = [];
  for (const [name, sku] of [["Forro 13 Pro rojo", "LOOSE-RO"], ["Forro 13 Pro verde", "LOOSE-VE"]] as const) loose.push(await createInventory(ownerA, { id: randomUUID(), name, sku, minimumStock: 0 }, db));
  const verified = await compatible(ownerA, loose[0]!.id, modelsA.m13, "VERIFIED");
  await compatible(ownerA, loose[1]!.id, modelsA.m14, "PENDING");
  const rejected = await compatible(ownerA, detail.variants[0]!.id, modelsA.m14, "REJECTED");
  const oldSets = await db.compatibilitySet.findMany({ where: { ownerId: ownerA }, orderBy: { id: "asc" } });
  const looseRefs = loose.map(item => item.id);
  const groupInput = groupVariantsSchema.parse({ ...op(), expectedVersion: version, variants: [
    { itemId: loose[0]!.id, expectedDataVersion: loose[0]!.dataVersion, attributes: [{ name: "Diseño", value: "Rojo" }] },
    { itemId: loose[1]!.id, expectedDataVersion: loose[1]!.dataVersion } ] });
  const grouped = await v2.groupVariants(ownerA, forro.id, groupInput);
  const after = grouped.result.product;
  assert.deepEqual(after.variants.map(variant => variant.name).sort(), ["Forro 13 Pro verde", "Forro iPhone 13 Pro · MagSafe", "Forro iPhone 13 Pro · Mármol negro",
    "Forro iPhone 13 Pro · Rojo", "Forro iPhone 13 Pro · Silicona azul", "Forro iPhone 13 Pro · Transparente"]);
  assert.deepEqual(grouped.result.archivedProducts, [...looseRefs].sort(), "the emptied 1:1 references are archived");
  assert.equal(await db.inventoryProduct.count({ where: { id: { in: looseRefs }, status: "ARCHIVED" } }), 2);
  const sets = await db.compatibilitySet.findMany({ where: { ownerId: ownerA }, include: { compatibilities: true } });
  const memberIds = after.variants.map(variant => variant.id);
  for (const id of memberIds) {
    const own = sets.find(set => set.inventoryItemId === id)!;
    const active = own.compatibilities.filter(row => row.status === "PENDING" || row.status === "VERIFIED").map(row => `${row.modelId === modelsA.m13 ? "13" : "14"}:${row.status}`).sort();
    assert.deepEqual(active, id === detail.variants[0]!.id ? ["13:VERIFIED"] : ["13:VERIFIED", "14:PENDING"], `union of compatibilities on ${id}`);
  }
  assert.deepEqual(grouped.result.compatibilities.conflicts, [{ itemId: detail.variants[0]!.id, modelId: modelsA.m14, reason: "REJECTED", sourceCompatibilityId: (await db.itemCompatibility.findFirstOrThrow({ where: { setId: sets.find(set => set.inventoryItemId === loose[1]!.id)!.id, modelId: modelsA.m14 } })).id }]);
  assert.equal((await db.itemCompatibility.findUniqueOrThrow({ where: { id: rejected.id } })).status, "REJECTED", "a rejected compatibility is reported, never overwritten");
  const copiedEvents = await db.compatibilityEvent.findMany({ where: { ownerId: ownerA, operationId: groupInput.operationId, eventType: "COPIED_FROM" } });
  assert.equal(copiedEvents.length, grouped.result.compatibilities.copied);
  assert.equal(grouped.result.compatibilities.copied, 9, "6 variants × 2 models, minus the 2 originals and the rejected one");
  assert.ok(copiedEvents.every(event => (event.after as { copiedFrom: { compatibilityId: string } }).copiedFrom.compatibilityId === verified.id
    || (event.after as { copiedFrom: { inventoryItemId: string } }).copiedFrom.inventoryItemId === loose[1]!.id), "each copy names its source");
  const verifiedCopy = await db.itemCompatibility.findFirstOrThrow({ where: { setId: sets.find(set => set.inventoryItemId === memberIds[0])!.id, modelId: modelsA.m13 } });
  assert.deepEqual([verifiedCopy.status, verifiedCopy.evidenceType, verifiedCopy.evidenceReference, verifiedCopy.verifiedById], ["VERIFIED", "SELLER_TEST", "probado en tienda", ownerA]);
  assert.ok(oldSets.every(set => sets.find(row => row.id === set.id)!.retiredAt === null), "no set is retired (owner's decision: copy without migration)");
  const eventsBefore = await db.compatibilityEvent.count({ where: { ownerId: ownerA } });
  const regroup = await v2.groupVariants(ownerA, forro.id, { ...groupInput, requestId: randomUUID() });
  assert.equal(regroup.idempotent, true); assert.equal(await db.compatibilityEvent.count({ where: { ownerId: ownerA } }), eventsBefore, "a retry writes no event");
  await expectCode(v2.groupVariants(ownerA, forro.id, groupVariantsSchema.parse({ ...op(), expectedVersion: after.version, variants: [{ itemId: loose[0]!.id, expectedDataVersion: 9 }] })), "VARIANT_ALREADY_IN_PRODUCT", { itemIds: [loose[0]!.id] });
  version = after.version;
  passed("Grouping 2 loose items: moved under the reference (attributes rename one, the other keeps its name), emptied references archived, compatibilities copied as the union (9 copies with COPIED_FROM, VERIFIED with its evidence), a REJECTED one reported and kept, no set retired; retry idempotent without events");

  stage = "SEARCH";
  await moveInventory(ownerA, detail.variants[2]!.id, { key: randomUUID(), type: "IN", quantity: 4, reason: "Compra inicial" }, db);
  const cargador = (await v2.createProduct(ownerA, createProductSchema.parse({ ...op(), name: "Cargador 20 W", categoryId: celulares.id, variant: { sku: "CRG-20W", price: "45000" } }))).result.product;
  const search = async (owner: string, q: string) => v2.search(owner, q, 20);
  for (const q of ["13pro", "iphone13pro", "iPhone 13 Pro", "marmol", "MÁRMOL"]) {
    const found = await search(ownerA, q);
    assert.equal(found.products[0]?.id, forro.id, `«${q}» finds the reference`);
  }
  const byModel = await search(ownerA, "iphone14");
  assert.deepEqual(byModel.products.map(product => product.id), [forro.id], "by compatible model only (copied compatibilities)");
  assert.ok(byModel.products[0]!.variants.length === 5, "the variant with the model rejected does not match");
  const marmol = await search(ownerA, "marmol");
  assert.deepEqual(marmol.products[0]!.variants.map(variant => variant.sku), ["FIP13P-MN"], "only the matching design");
  const thirteen = await search(ownerA, "13pro");
  assert.equal(thirteen.products[0]!.variants[0]!.sku, "FIP13P-SA", "variants with stock first");
  const bySku = await search(ownerA, "crg-20w");
  assert.deepEqual([bySku.exact?.variantId, bySku.exact?.matchedBy, bySku.products[0]?.id], [cargador.variants[0]!.id, "SKU", cargador.id]);
  const byBarcode = await search(ownerA, "7701234567890");
  assert.deepEqual([byBarcode.exact?.matchedBy, byBarcode.exact?.variantId], ["BARCODE", mn.id]);
  assert.deepEqual((await search(ownerB, "13pro")).products, [], "another owner finds nothing of A");
  assert.equal((await search(ownerA, "forro 13 pro rojo")).products[0]?.id, forro.id, "every word inside the key");
  passed("Search: «13pro», «iphone13pro», «iPhone 13 Pro», «marmol» and «MÁRMOL» find the reference; a model only by copied compatibility; exact SKU («crg-20w») and barcode as direct result; available variants first; nothing across accounts");

  stage = "LIST_FILTERS";
  const list = async (query: Record<string, unknown>) => (await v2.listProducts(ownerA, { q: "", status: "active", page: 1, ...query } as never)).products.map(product => product.name);
  assert.deepEqual(await list({}), ["Cargador 20 W", "Forro iPhone 13 Pro"]);
  assert.deepEqual(await list({ categoryId: celulares.id }), ["Cargador 20 W"]);
  assert.deepEqual(await list({ categoryId: "none" }), []);
  assert.deepEqual(await list({ condition: "USED" }), ["Forro iPhone 13 Pro"]);
  assert.deepEqual(await list({ noPrice: true }), ["Forro iPhone 13 Pro"]);
  assert.deepEqual(await list({ outOfStock: true }), ["Cargador 20 W", "Forro iPhone 13 Pro"]);
  await moveInventory(ownerA, cargador.variants[0]!.id, { key: randomUUID(), type: "IN", quantity: 2, reason: "Compra inicial" }, db);
  await v2.updateVariant(ownerA, cargador.variants[0]!.id, updateVariantSchema.parse({ ...op(), expectedDataVersion: cargador.variants[0]!.dataVersion, minimumStock: 5 }));
  assert.deepEqual(await list({ lowStock: true }), ["Cargador 20 W"]);
  assert.deepEqual(await list({ compatibleModelId: modelsA.m13 }), ["Forro iPhone 13 Pro"]);
  assert.deepEqual(await list({ compatibleModelId: modelsB.m13 }), [], "another owner's model filters nothing in");
  assert.deepEqual((await list({ status: "archived" })).length, 2);
  const page = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1 } as never)).products.find(product => product.id === forro.id)!;
  assert.deepEqual([page.variants.length, page.summary.stock, page.category?.name], [6, 4, "Accesorios"]);
  passed("List grouped by reference with its variants (price, cost, stock, condition, attributes, photo): category, none, condition, without price, out of stock, low stock, compatible with a model, archived");

  stage = "BULK_PRICE";
  const prices = async () => Object.fromEntries((await db.itemCommercialTerms.findMany({ where: { userId: ownerA, itemId: { in: memberIds } } })).map(row => [row.itemId, [row.unitSalePrice.toString(), row.version]]));
  const tr = detail.variants[0]!, sa = detail.variants[2]!;
  const termsBefore = await prices();
  const bulkInput = bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 1 }, { itemId: sa.id, expectedTermsVersion: 1 }], change: { mode: "PERCENT", percent: "10" } });
  const bulk = await v2.bulkPrice(ownerA, bulkInput);
  assert.deepEqual(bulk.result.items.map(row => [row.itemId === tr.id ? "TR" : "SA", row.previousPrice, row.price, row.termsVersion]).sort(), [["SA", "30000", "33000", 2], ["TR", "25000", "27500", 2]]);
  const retry = await v2.bulkPrice(ownerA, { ...bulkInput, requestId: randomUUID() });
  assert.equal(retry.idempotent, true);
  assert.deepEqual((await prices())[tr.id], ["27500", 2], "a retry does not apply the 10 % twice");
  const applied = await prices();
  await expectCode(v2.bulkPrice(ownerA, bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 2 }, { itemId: sa.id, expectedTermsVersion: 1 }], change: { mode: "SET", price: "35000" } })), "PRICE_VERSION_CONFLICT", { itemIds: [sa.id] });
  assert.deepEqual(await prices(), applied, "a stale version rejects the whole operation: nothing applied");
  const magsafe = detail.variants[3]!;
  await expectCode(v2.bulkPrice(ownerA, bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 2 }, { itemId: magsafe.id, expectedTermsVersion: null }], change: { mode: "ADD", amount: "1000" } })), "PRICE_REQUIRED", { itemIds: [magsafe.id] });
  await expectCode(v2.bulkPrice(ownerA, bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 2 }], change: { mode: "ADD", amount: "-30000" } })), "PRICE_OUT_OF_RANGE", { itemIds: [tr.id] });
  assert.deepEqual(await prices(), applied);
  const fixed = await v2.bulkPrice(ownerA, bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 2 }, { itemId: magsafe.id, expectedTermsVersion: null }], change: { mode: "SET", price: "35000" } }));
  const fixedBy = Object.fromEntries(fixed.result.items.map(row => [row.itemId, [row.price, row.termsVersion, row.changed]]));
  assert.deepEqual([fixedBy[tr.id], fixedBy[magsafe.id]], [["35000", 3, true], ["35000", 1, true]], "fixed price; the variant without terms gets version 1");
  await expectCode(v2.bulkPrice(ownerB, bulkPriceSchema.parse({ ...op(), items: [{ itemId: tr.id, expectedTermsVersion: 3 }], change: { mode: "SET", price: "1" } })), "VARIANT_NOT_FOUND");
  observations.termsBefore = Object.keys(termsBefore).length;
  passed("Bulk price: +10 % rounded to whole pesos with a new terms version per variant; retry idempotent; a stale version, a missing price or a negative result reject everything without partial application; fixed price creates the missing terms; another owner's variant not found");

  stage = "ARCHIVE";
  await expectCode(v2.archiveProduct(ownerA, forro.id, { ...op(), expectedVersion: version }), "PRODUCT_HAS_STOCK", { stock: 4, damagedStock: 0, atSupplierStock: 0 });
  await expectCode(v2.deleteCategory(ownerA, accesorios.id, { ...op(), expectedVersion: (await v2.listCategories(ownerA)).categories.find(category => category.id === accesorios.id)!.version }), "CATEGORY_IN_USE", { productCount: 1 });
  await moveInventory(ownerA, cargador.variants[0]!.id, { key: randomUUID(), type: "OUT", quantity: 2, reason: "Ajuste de prueba" }, db);
  const cargadorNow = (await v2.getProduct(ownerA, cargador.id)).product;
  const archived = (await v2.archiveProduct(ownerA, cargador.id, { ...op(), expectedVersion: cargadorNow.version })).result.product;
  assert.deepEqual([archived.status, Boolean(archived.archivedAt)], ["ARCHIVED", true]);
  assert.deepEqual((await search(ownerA, "crg-20w")).products, [], "an archived reference leaves the search");
  const celularesNow = (await v2.listCategories(ownerA)).categories.find(category => category.id === celulares.id)!;
  await expectCode(v2.deleteCategory(ownerA, celulares.id, { ...op(), expectedVersion: celularesNow.version }), "CATEGORY_IN_USE", { productCount: 1 });
  const repuestos = (await v2.listCategories(ownerA)).categories.find(category => category.id === temporal.id)!;
  await v2.deleteCategory(ownerA, temporal.id, { ...op(), expectedVersion: repuestos.version });
  assert.equal(await db.inventoryCategory.count({ where: { id: temporal.id } }), 0);
  passed("Archive refused with stock (PRODUCT_HAS_STOCK with the units), allowed at 0 and out of the search; a category in use is not deleted (CATEGORY_IN_USE with how many references), an unused one is");

  stage = "SUMMARY";
  // I-3: the figures of the Inventario page, against the same data read through the list.
  const all = (await v2.listProducts(ownerA, { q: "", status: "active", page: 1 } as never)).products;
  const variantsA = all.flatMap(product => product.variants);
  const expected = {
    products: all.length, variants: variantsA.length,
    valueAtCost: variantsA.reduce((total, variant) => total + (variant.cost === null ? 0n : BigInt(variant.cost) * BigInt(variant.stock)), 0n).toString(),
    valueAtPrice: variantsA.reduce((total, variant) => total + (variant.price === null ? 0n : BigInt(variant.price) * BigInt(variant.stock)), 0n).toString(),
    withoutCost: variantsA.filter(variant => variant.stock > 0 && variant.cost === null).length, withoutPrice: variantsA.filter(variant => variant.stock > 0 && variant.price === null).length,
    lowStock: variantsA.filter(variant => variant.minimumStock > 0 && variant.stock > 0 && variant.stock <= variant.minimumStock).length, outOfStock: variantsA.filter(variant => variant.stock === 0).length,
  };
  const got = await v2.summary(ownerA) as Record<string, unknown>;
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, got[key]])), expected);
  assert.deepEqual([got.damagedUnits, got.atSupplierUnits, got.lossesThisMonth], [0, 0, "0"], "I-4 figures: nothing damaged in this rehearsal");
  assert.ok(BigInt(expected.valueAtCost) > 0n && expected.outOfStock > 0, "a meaningful sample");
  assert.deepEqual(await v2.summary(randomUUID()), { products: 0, variants: 0, valueAtCost: "0", valueAtPrice: "0", withoutCost: 0, withoutPrice: 0, lowStock: 0, outOfStock: 0,
    damagedUnits: 0, damagedValueAtCost: "0", atSupplierUnits: 0, lossesThisMonth: "0", writeOffsThisMonth: 0, writeOffsWithoutCostThisMonth: 0,
    units: { available: 0, reserved: 0, sold: 0, damaged: 0, inRepair: 0, atSupplier: 0, writtenOff: 0, inService: 0 } }, "an unknown owner sees zeros (I-5a: units too)");
  observations.summary = expected;
  passed("GET /inventory/summary: the figures match the active references and variants of the list (archived ones out); another owner sees zeros");

  stage = "ISOLATION";
  await expectCode(v2.getProduct(ownerB, forro.id), "PRODUCT_NOT_FOUND");
  await expectCode(v2.updateProduct(ownerB, forro.id, updateProductSchema.parse({ ...op(), expectedVersion: version, name: "Robado" })), "PRODUCT_NOT_FOUND");
  await expectCode(v2.updateVariant(ownerB, mn.id, updateVariantSchema.parse({ ...op(), expectedDataVersion: 1, minimumStock: 0 })), "VARIANT_NOT_FOUND");
  const forroB = (await v2.createProduct(ownerB, createProductSchema.parse({ ...op(), name: "Forro B", variant: { sku: "FIP13P-TR", barcode: "7701234567890" } }))).result.product;
  await expectCode(v2.groupVariants(ownerB, forroB.id, groupVariantsSchema.parse({ ...op(), expectedVersion: forroB.version, variants: [{ itemId: mn.id, expectedDataVersion: 1 }] })), "VARIANT_NOT_FOUND");
  await expectCode(v2.groupVariants(ownerA, forroB.id, groupVariantsSchema.parse({ ...op(), expectedVersion: forroB.version, variants: [{ itemId: mn.id, expectedDataVersion: edited.dataVersion }] })), "PRODUCT_NOT_FOUND");
  assert.deepEqual((await v2.listProducts(ownerB, { q: "", status: "all", page: 1 } as never)).products.map(product => product.name), ["Forro B"]);
  // The same operationId in two accounts are two operations.
  const shared = randomUUID();
  await v2.createCategory(ownerA, { operationId: shared, name: "Compartida" });
  assert.equal((await v2.createCategory(ownerB, { operationId: shared, name: "Compartida" })).idempotent, false);
  passed("Isolation: another owner never reads, edits, groups or prices A's references and variants; the same SKU, barcode and operationId live apart in each account");

  stage = "PUBLISHED_ROUTES_UNCHANGED";
  const legacy = await listInventory(ownerA, 1, "forro", db);
  assert.ok(legacy.items.length >= 6 && legacy.items.every(item => "imagePath" in item && typeof item.commercialTerms === "object"));
  assert.ok(legacy.items.some(item => item.id === loose[0]!.id && item.name === "Forro iPhone 13 Pro · Rojo"), "a grouped variant is still an inventory item");
  await moveInventory(ownerA, loose[0]!.id, { key: randomUUID(), type: "IN", quantity: 1, reason: "Movimiento por la ruta publicada" }, db);
  const fresh = await createInventory(ownerA, { id: randomUUID(), name: "Item del frontend publicado", sku: "OLD-FRONT", minimumStock: 0 }, db);
  assert.equal((await db.inventoryProduct.findUniqueOrThrow({ where: { id: fresh.productId } })).name, "Item del frontend publicado", "the published API still gets its 1:1 reference");
  passed("Published routes: GET /inventory/items keeps its shape plus imagePath (signed imageUrl in the route), a grouped variant still moves stock through the old route, an old-style create gets its 1:1 reference");

  stage = "EXPLAIN_10000";
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, stock, "minimumStock", "updatedAt", "attribute1Name", "attribute1Value")
    SELECT 'c-' || g, '${ownerC}', 'Forro diseño ' || g, 'C-' || g, g % 7, 0, now(), 'Diseño', CASE WHEN g % 10 = 0 THEN 'Mármol ' || g ELSE 'Liso ' || g END FROM generate_series(1, 10000) g`);
  const modelsC = await models(ownerC);
  await db.$executeRawUnsafe(`INSERT INTO compatibility_sets (id, "ownerId", "inventoryItemId", "createdById", "updatedById", "updatedAt")
    SELECT 's-' || g, '${ownerC}', 'c-' || g, '${ownerC}', '${ownerC}', now() FROM generate_series(1, 10000, 3) g`);
  await db.$executeRawUnsafe(`INSERT INTO item_compatibilities (id, "ownerId", "setId", "modelId", status, "createdById", "updatedById", "updatedAt")
    SELECT 'k-' || g, '${ownerC}', 's-' || g, '${modelsC.m13}', 'PENDING', '${ownerC}', '${ownerC}', now() FROM generate_series(1, 10000, 3) g`);
  await db.$executeRawUnsafe("ANALYZE");
  const plans: Record<string, { ms: number; rows: number; plan: string[] }> = {};
  for (const q of ["13pro", "marmol", "C-5000", "zzzz"]) {
    const sql = searchSql(ownerC, q, 20)!;
    const lines = await db.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${sql}`);
    const plan = lines.map(line => line["QUERY PLAN"]);
    const ms = Number(plan.find(line => line.startsWith("Execution Time"))?.match(/([\d.]+) ms/)?.[1]);
    plans[q] = { ms, rows: (await v2.search(ownerC, q, 20)).products.length, plan };
    assert.ok(ms < 300, `«${q}» under 300 ms (${ms} ms)`);
  }
  assert.equal(plans["13pro"]!.rows, 20); assert.equal(plans["marmol"]!.rows, 20); assert.equal(plans["zzzz"]!.rows, 0);
  const exactC = await v2.search(ownerC, "c-5000", 20);
  assert.equal(exactC.exact?.matchedBy, "SKU");
  observations.explain = plans;
  passed(`EXPLAIN ANALYZE with 10,000 variants of one owner: ${Object.entries(plans).map(([q, plan]) => `«${q}» ${plan.ms} ms`).join(", ")}`);
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 1500) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
