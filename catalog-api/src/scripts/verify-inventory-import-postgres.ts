import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { inflateRawSync } from "node:zlib";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import type { ImportField } from "../schemas/inventory-import.schema";
import { createMigratedSchema } from "./local-migrated-schema";

type Values = Partial<Record<ImportField, string>>;
/** The rows of the sheet «Inventario» of a file made by the API, by the names of its columns. */
function readSheet(bytes: Buffer, columns: { field: ImportField; header: string }[]): { row: number; values: Values }[] {
  const files = new Map<string, string>(); let at = bytes.readUInt32LE(bytes.length - 6);
  for (let left = bytes.readUInt16LE(bytes.length - 12); left > 0; left--) {
    const size = bytes.readUInt32LE(at + 20), name = bytes.readUInt16LE(at + 28), offset = bytes.readUInt32LE(at + 42), start = offset + 30 + bytes.readUInt16LE(offset + 26);
    files.set(bytes.toString("utf8", at + 46, at + 46 + name), inflateRawSync(bytes.subarray(start, start + size)).toString("utf8")); at += 46 + name;
  }
  const text = (value: string) => value.replace(/&(lt|gt|quot|apos|amp);/g, (_all, name: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[name]!);
  const rows = [...files.get("xl/worksheets/sheet1.xml")!.matchAll(/<row r="(\d+)">(.*?)<\/row>/gs)].map(row => ({ row: Number(row[1]), cells: new Map([...row[2]!.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g)].map(cell => [cell[1]!, text(cell[2] ?? cell[3]!)])) }));
  const header = new Map([...rows[0]!.cells].flatMap(([column, name]) => { const known = columns.find(entry => entry.header === name); return known ? [[column, known.field] as const] : []; }));
  return rows.slice(1).map(row => ({ row: row.row, values: Object.fromEntries([...row.cells].flatMap(([column, value]) => header.has(column) ? [[header.get(column)!, value]] : [])) }));
}

/**
 * Inventario I-11 (docs/inventory-v2-contract.md, 9.19) on real PostgreSQL and through HTTP: export, edit, import and confirm; the stock
 * enters as a movement; nothing is repeated; a file cut halfway goes on; another account sees nothing; and the time of 2,000 rows.
 */
async function main() {
  const { db, close } = await createMigratedSchema("inventory_import");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [], times: Record<string, number> = {};
  try {
    process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum"; process.env.SUPABASE_URL ||= "https://example.supabase.co"; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key";
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryImportRouter } = await import("../routes/inventory-import.routes.js");
    const { makeInventoryImportRepository } = await import("../repositories/inventory-import.repository.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { IMPORT_COLUMNS } = await import("../services/inventory-import-sheet.js");
    const loaded = await import("../app.js") as unknown as { default: express.Express | { default: express.Express } }, api = typeof loaded.default === "function" ? loaded.default : loaded.default.default;
    const { generateToken } = await import("../utils/jwt.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra"), big = await account("Grande");
    const v2 = makeInventoryV2Repository(db), keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const app = express(); app.use("/inventory", makeInventoryImportRouter(makeInventoryImportRepository(db), auth, { writes: 1000, files: 1000 })); app.use("/real", api);
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); stop = async () => { server.closeAllConnections(); server.close(); };
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`${base}/inventory/imports${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const file = async (path: string, user = owner) => { const response = await fetch(`${base}/inventory/imports${path}`, { headers: { "x-test-user": user } }); return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) }; };
    const sheet = (list: Values[]) => list.map((values, index) => ({ row: index + 2, values }));
    const preview = async (rows: { row: number; values: Values }[], user = owner, updateDetails?: boolean) => { const answer = await call("POST", "/preview", { importId: randomUUID(), rows, updateDetails }, user); assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 400)); return answer.body.result; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
    const apply = (view: any, part: number, options: { acceptRepeat?: boolean; user?: string } = {}) => call("POST", `/${view.importId}/parts/${part}/apply`, { planHash: view.parts[part - 1].planHash, acceptRepeat: options.acceptRepeat ?? false }, options.user);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
    const applyAll = async (view: any, options: { acceptRepeat?: boolean; user?: string } = {}) => { const answers = []; for (const part of view.parts) { const answer = await apply(view, part.part, options); assert.equal(answer.status, 200, JSON.stringify(answer.body)); answers.push(answer.body.result); } return answers; };
    const counts = async (user = owner) => ({ products: await db.inventoryProduct.count({ where: { ownerId: user } }), items: await db.inventoryItem.count({ where: { userId: user } }), movements: await db.inventoryMovement.count({ where: { item: { userId: user } } }), batches: await db.inventoryBatch.count({ where: { userId: user } }),
      categories: await db.inventoryCategory.count({ where: { ownerId: user } }), models: await db.deviceModel.count({ where: { ownerId: user } }), compatibilities: await db.itemCompatibility.count({ where: { ownerId: user } }) });
    const item = (sku: string, user = owner) => db.inventoryItem.findFirstOrThrow({ where: { userId: user, sku }, include: { commercialTerms: true, movements: { orderBy: { createdAt: "asc" } }, product: { include: { category: true } } } });
    /** stock = the sum of the ledger, per variant (contract 10). */
    const ledger = async (user = owner) => { const [row] = await db.$queryRaw<{ wrong: number }[]>`SELECT count(*)::int AS wrong FROM inventory_items i WHERE i."userId" = ${user} AND i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id), 0)`; assert.equal(row!.wrong, 0); };
    const exported = async (user = owner, path = "/export") => readSheet((await file(path, user)).bytes, IMPORT_COLUMNS);

    // ---- A first file: the example of the template and more ----
    assert.deepEqual(readSheet((await file("/template")).bytes, IMPORT_COLUMNS), []);
    assert.deepEqual((await call("GET", "")).body.result, { current: null, previousSheet: false, export: { products: 0, variants: 0, files: 1 } });
    const models = ["Samsung A36", "Samsung A56", "iPhone 13", "iPhone 13 Pro", "Xiaomi Redmi Note 13"];
    const firstFile = sheet([...models.map((variant, index): Values => ({ product: "Forro silicona", category: "Forros", brand: "Genérico", ...(index ? {} : { description: "Suave\npor dentro", models: "Samsung A37, samsung a38" }), variant, sku: `for-${index}`, barcode: `077000${index}`, price: "25.000", cost: "9000", minimumStock: "2", entry: "5" })),
      { product: "Samsung Galaxy A36", kind: "Por unidad (IMEI)", category: "Celulares", attribute: "Color / Capacidad", variant: "Negro / 128 GB", sku: "GAL", price: "1250000", cost: "1020000", entry: "2" },
      { product: "Protector de cámara", sku: "SERV", price: "80000" }, { product: "Cable", category: "forros", price: "15000", models: "Samsung A37" }]);
    const first = await preview(firstFile);
    assert.equal(first.status, "READY"); assert.deepEqual(first.rows.map((row: { actions: string[] }) => row.actions[0]), ["CREATE_PRODUCT", "ADD_VARIANT", "ADD_VARIANT", "ADD_VARIANT", "ADD_VARIANT", "CREATE_PRODUCT", "CREATE_PRODUCT", "CREATE_PRODUCT"]);
    assert.deepEqual({ ...first.summary }, { rows: 8, withErrors: 0, withWarnings: 1, unchanged: 0, newProducts: 4, newVariants: 8, updates: 0, details: 0, moves: 0, entries: 5, units: 25, valueAtCost: "225000", compatibilities: 3, newModels: ["Samsung A37", "samsung a38"], newCategories: ["Forros", "Celulares"], repeatedEntries: 0 });
    assert.equal(first.rows[5].warnings[0].code, "UNITS_BY_IMEI"); assert.deepEqual(await counts(), { products: 0, items: 0, movements: 0, batches: 1, categories: 0, models: 0, compatibilities: 0 }, "the preview writes nothing in the inventory");
    const [applied] = await applyAll(first); assert.ok(applied.finished && !applied.idempotent); assert.deepEqual(applied.counts, { products: 4, variants: 8, updates: 0, details: 0, entries: 5, units: 25, compatibilities: 3 });
    const forro = await item("FOR-0"); assert.equal(forro.stock, 5); assert.equal(forro.name, "Forro silicona · Samsung A36"); assert.equal(forro.product.category!.name, "Forros"); assert.equal(forro.product.description, "Suave\npor dentro"); assert.equal(forro.product.storeHidden, false);
    assert.deepEqual([forro.commercialTerms!.unitSalePrice, forro.commercialTerms!.referenceUnitCost, forro.commercialTerms!.version], [25000n, 9000n, 1]); assert.equal(forro.movements.length, 1);
    assert.equal(forro.movements[0]!.type, "IN"); assert.equal(forro.movements[0]!.origin, "INVENTORY_BATCH"); assert.equal(forro.movements[0]!.actorUserId, owner); assert.match(forro.movements[0]!.reason, /^Importación del \d{2}\/\d{2}$/);
    assert.equal((await item("GAL")).stock, 0); assert.equal((await item("GAL")).warrantyDays, 180); assert.equal((await item("CAB")).product.categoryId, forro.product.categoryId, "«forros» is the same category");
    assert.deepEqual((await v2.getProduct(owner, forro.productId)).product.variants.map(variant => variant.name.split(" · ")[1]), models, "the order of the file");
    assert.equal(await db.itemCompatibility.count({ where: { ownerId: owner, status: "VERIFIED" } }), 3); assert.equal((await v2.search(owner, "a37", 10)).products.length, 2, "found by the model it also fits"); await ledger();
    passed.push("A first file: 4 products, 8 variants, categories, terms, 25 units in 5 movements «Importación del dd/mm» and 3 compatibilities; the phone and a product without stock (F4-7: a service is refused, see test:quick-service-postgres)");

    // ---- The same part again, the same file again ----
    const before = await counts(), again = await apply(first, 1); assert.equal(again.status, 200); assert.ok(again.body.result.idempotent); assert.deepEqual(again.body.result.counts, applied.counts); assert.deepEqual(await counts(), before);
    const second = await preview(firstFile); assert.equal(second.status, "READY"); assert.ok(second.repeatedFile && second.needsRepeatConfirmation); assert.deepEqual(second.summary.newVariants, 0); assert.equal(second.summary.repeatedEntries, 5); assert.deepEqual(second.rows[0].actions, ["STOCK"]);
    const refused = await apply(second, 1); assert.deepEqual([refused.status, refused.body.error], [409, "IMPORT_REPEATED"]); assert.equal((await item("FOR-0")).stock, 5);
    assert.equal((await call("POST", `/${second.importId}/discard`, {})).status, 200); assert.deepEqual(await counts(), before, "a preview never started leaves nothing");
    passed.push("The same part answers its receipt; the same file says it was already imported and does not enter without «es mercancía nueva»");

    // ---- Export, nothing changed, then edited ----
    const full = await exported(); assert.equal(full.length, 8); assert.ok(full.every(row => !row.values.entry)); assert.deepEqual(full.find(row => row.values.sku === "FOR-0")!.values.models, "Samsung A37, Samsung a38");
    assert.equal(full.find(row => row.values.sku === "FOR-0")!.values.barcode, "0770000"); const untouched = await preview(full); assert.deepEqual([untouched.status, untouched.importId, untouched.parts, untouched.summary.unchanged, untouched.summary.withWarnings], ["NOTHING", null, [], 8, 0]); assert.deepEqual(await counts(), before);
    const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10), version = (await item("FOR-1")).commercialTerms!.version;
    await v2.setOffer(owner, (await item("FOR-1")).id, { ...keys(), expectedTermsVersion: version, price: "20000", startsOn: day(-1), endsOn: day(5) } as never);
    const edit = (sku: string, values: Values) => Object.assign(full.find(row => row.values.sku === sku)!.values, values);
    edit("FOR-0", { price: "27000", entry: "3" }); edit("FOR-1", { price: "19000", cost: "8000" }); edit("FOR-2", { minimumStock: "7" }); edit("FOR-3", { models: "Samsung A37, iPhone 12" }); edit("GAL", { entry: "4" });
    const changed = await preview([...full, { row: 40, values: { product: "Forro silicona", variant: "Samsung A57", price: "25000", cost: "9000", entry: "1" } }]);
    assert.deepEqual(changed.summary, { rows: 9, withErrors: 0, withWarnings: 2, unchanged: 4, newProducts: 0, newVariants: 1, updates: 3, details: 0, moves: 0, entries: 2, units: 4, valueAtCost: "36000", compatibilities: 2, newModels: ["iPhone 12"], newCategories: [], repeatedEntries: 0 });
    assert.equal(changed.rows.find((row: { sku: string }) => row.sku === "FOR-1").warnings[0].code, "OFFER_PAUSED"); assert.equal(changed.rows.find((row: { sku: string }) => row.sku === "GAL").warnings[0].code, "UNITS_BY_IMEI");
    await applyAll(changed); const one = await item("FOR-0"); assert.equal(one.stock, 8, "the entry is added"); assert.equal(one.movements.length, 2); assert.deepEqual([one.commercialTerms!.unitSalePrice, one.commercialTerms!.version], [27000n, 2]);
    const offered = await item("FOR-1"); assert.deepEqual([offered.commercialTerms!.unitSalePrice, offered.commercialTerms!.referenceUnitCost, offered.commercialTerms!.offerPrice], [19000n, 8000n, 20000n]); assert.equal((await item("FOR-2")).minimumStock, 7); assert.equal((await item("FOR-2")).commercialTerms!.version, 1, "its terms were not touched");
    assert.equal((await item("GAL")).stock, 0); assert.equal((await preview((await exported()).map(row => row))).status, "NOTHING", "the export after it has nothing to do"); await ledger();
    passed.push("Export → edit → import → confirm: only what changed; an offer paused with a warning; the stock added; the export again has nothing to do");

    // ---- Errors: nothing is kept ----
    const kept = await counts(), wrong = await preview(sheet([{ product: "Bueno", price: "1" }, { product: "Malo", entry: "3", price: "5" }])); assert.deepEqual([wrong.status, wrong.importId, wrong.parts], ["ERRORS", null, []]); assert.equal(wrong.rows[1].errors[0].message, "falta el costo porque hay stock"); assert.deepEqual(await counts(), kept);
    passed.push("A file with an error keeps nothing");

    // ---- I-14: at most 30 models per variant in «También sirve para» (10 before), counting the ones it already has; an account of its own ----
    const thirtyOwner = await account("Treinta"), names = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `Samsung M${from + index}`).join(", ");
    const limitOf = (view: { rows: { errors: { code: string; message: string }[] }[] }) => view.rows[0]!.errors.find(error => error.code === "MODEL_LIMIT")?.message ?? "";
    const tooMany = await preview(sheet([{ product: "Forro treinta", sku: "T-30", price: "1000", models: names(0, 31) }]), thirtyOwner);
    assert.deepEqual([tooMany.status, tooMany.importId], ["ERRORS", null]); assert.match(limitOf(tooMany), /quedaría con 31 modelos en «También sirve para»\. Máximo 30 modelos por variante/);
    const thirty = await preview(sheet([{ product: "Forro treinta", sku: "T-30", price: "1000", models: names(0, 30) }]), thirtyOwner);
    assert.equal(limitOf(thirty), ""); await applyAll(thirty, { user: thirtyOwner });
    const verifiedOf = () => db.itemCompatibility.count({ where: { ownerId: thirtyOwner, status: "VERIFIED" } });
    assert.equal(await verifiedOf(), 30, "30 models in one row");
    const oneMore = await preview(sheet([{ product: "Forro treinta", sku: "T-30", models: names(30, 31) }]), thirtyOwner);
    assert.equal(oneMore.status, "ERRORS"); assert.match(limitOf(oneMore), /quedaría con 31 modelos/); assert.equal(await verifiedOf(), 30, "the 31st is refused and nothing changes");
    passed.push("I-14: a row with 30 models goes in; 31, or one more for a variant that has 30, is refused with «Máximo 30 modelos por variante»");

    // ---- Cut halfway: 450 rows, 3 parts ----
    const stocked = sheet(Array.from({ length: 450 }, (_, index) => ({ product: "Vidrio 9H", category: "Vidrios", variant: `Modelo ${index}`, sku: `VID-${index}`, price: "10000", cost: "3000", entry: "2" })));
    const cut = await preview(stocked); assert.deepEqual(cut.parts.map((part: { rows: number }) => part.rows), [200, 200, 50]); assert.equal((await apply(cut, 2)).body.error, "IMPORT_PART_ORDER"); assert.equal((await apply(cut, 1)).status, 200);
    const busy = await call("POST", "/preview", { importId: randomUUID(), rows: firstFile }); assert.deepEqual([busy.status, busy.body.error, busy.body.importId], [409, "IMPORT_IN_PROGRESS", cut.importId]);
    const resumed = (await call("GET", "")).body.result.current; assert.equal(resumed.status, "PARTIAL"); assert.equal(resumed.importId, cut.importId); assert.deepEqual(resumed.parts.map((part: { status: string }) => part.status), ["APPLIED", "PENDING", "PENDING"]); assert.equal(resumed.summary.rows, 450); assert.equal(resumed.parts[1].planHash, cut.parts[1].planHash);
    assert.equal(readSheet((await file(`/${cut.importId}/pending`)).bytes, IMPORT_COLUMNS).length, 250);
    const race = await Promise.all(Array.from({ length: 5 }, () => apply(resumed, 2))); assert.ok(race.every(answer => answer.status === 200), JSON.stringify(race.map(answer => answer.body))); assert.equal(race.filter(answer => !answer.body.result.idempotent).length, 1, "five at once: one writes");
    assert.equal(await db.inventoryItem.count({ where: { userId: owner, sku: { startsWith: "VID-" } } }), 400);
    // Something takes a SKU of the last part meanwhile: that part is refused as a whole, planned again and it says the row.
    const vidrio = (await item("VID-0")).productId; await v2.createVariant(owner, vidrio, { ...keys(), variant: { sku: "VID-420", attributes: [{ name: "Modelo", value: "Modelo 420" }], condition: "NEW", minimumStock: 0, price: "10000", cost: "3000" } } as never);
    const stale = await apply(cut, 3); assert.deepEqual([stale.status, stale.body.error], [409, "IMPORT_STALE"]); assert.equal(await db.inventoryItem.count({ where: { userId: owner, sku: { startsWith: "VID-" } } }), 401);
    const reviewed = (await call("POST", `/${cut.importId}/review`, {})).body.result; assert.equal(reviewed.status, "PARTIAL"); assert.deepEqual(reviewed.rows.find((row: { sku: string }) => row.sku === "VID-420").actions, ["STOCK"], "it exists now: only its entry is left"); assert.equal((await apply(cut, 3)).body.error, "IMPORT_STALE", "the plan of before is no longer valid");
    const last = await apply(reviewed, 3); assert.equal(last.status, 200); assert.ok(last.body.result.finished); assert.equal((await call("GET", "")).body.result.current, null);
    assert.equal(await db.inventoryProduct.count({ where: { ownerId: owner, name: "Vidrio 9H" } }), 1, "one reference for the three parts"); const [entered] = await db.$queryRaw<{ units: number; movements: number }[]>`SELECT sum(stock)::int AS units, count(*)::int AS movements FROM inventory_items WHERE "userId" = ${owner} AND sku LIKE 'VID-%'`; assert.deepEqual(entered, { units: 900, movements: 450 }); await ledger();
    passed.push("Cut after the first of 3 parts: another file waits, the parts go in order, five clicks at once write one, a SKU taken meanwhile refuses the part and it is planned again; 900 units once");

    // ---- Discard what is left ----
    const left = await preview(sheet(Array.from({ length: 210 }, (_, index) => ({ product: "Cargador", variant: `C${index}`, price: "1000" })))); await apply(left, 1); assert.equal((await call("POST", `/${left.importId}/discard`, {})).body.result.discarded, 1); assert.equal((await apply(left, 2)).body.error, "IMPORT_DISCARDED"); assert.ok((await apply(left, 1)).body.result.idempotent);
    assert.equal(await db.inventoryItem.count({ where: { userId: owner, product: { name: "Cargador" } } }), 200); assert.equal((await call("GET", "")).body.result.current, null);
    passed.push("Discarding keeps what was applied and forgets the rest");

    // ---- Prices changed between the preview and the confirmation; a failure leaves nothing ----
    const priced = await preview(sheet([{ product: "Nuevo de prueba", price: "1" }, { product: "Forro silicona", sku: "FOR-4", price: "30000", entry: "1" }])), steady = await counts();
    await v2.bulkPrice(owner, { ...keys(), items: [{ itemId: (await item("FOR-4")).id, expectedTermsVersion: 1 }], change: { mode: "SET", price: "26000" } } as never);
    assert.equal((await apply(priced, 1)).body.error, "IMPORT_STALE"); assert.deepEqual(await counts(), steady); const fresh = (await call("POST", `/${priced.importId}/review`, {})).body.result; assert.equal(fresh.rows[1].price.before, "26000"); await applyAll(fresh); assert.equal((await item("FOR-4")).commercialTerms!.unitSalePrice, 30000n);
    passed.push("A price changed after the preview refuses the part and shows the new one");

    // ---- «Actualizar también los datos de la ficha» ----
    const details: Values[] = [{ product: "Forro silicona", sku: "FOR-0", category: "Fundas", brand: "Marca Nueva", description: "Otra", barcode: "999111", warrantyDays: "15", condition: "Usado" }, { product: "Forro silicona", sku: "FOR-1", category: "Forros", brand: "Genérico" }, { product: "Forro silicona", variant: "Samsung A99", sku: "FOR-99", price: "1" }];
    const noted = await preview(sheet(details)); assert.equal(noted.summary.details, 0); assert.equal(noted.rows[0].warnings.length, 6); await applyAll(noted); const unchanged = await item("FOR-0"); assert.deepEqual([unchanged.product.brand, unchanged.product.category!.name, unchanged.barcode, unchanged.condition, unchanged.warrantyDays], ["Genérico", "Forros", "0770000", "NEW", 0], "off: nothing of the ficha changes");
    const shown = await preview(sheet(details.slice(0, 2)), owner, true); assert.equal(shown.updateDetails, true); assert.deepEqual([shown.summary.details, shown.summary.newCategories], [1, ["Fundas"]]);
    assert.deepEqual(shown.rows[0].details.map((change: { before: string; after: string }) => [change.before, change.after]), [["Forros", "Fundas"], ["Genérico", "Marca Nueva"], ["Suave\npor dentro", "Otra"], ["0770000", "999111"], ["0", "15"], ["Nuevo", "Usado"]]);
    // The brand changed in the ficha after the preview: refused, planned again with the same box, and applied once.
    await v2.updateProduct(owner, unchanged.productId, { ...keys(), expectedVersion: (await item("FOR-0")).product.version, brand: "De la ficha" } as never); assert.equal((await apply(shown, 1)).body.error, "IMPORT_STALE"); assert.equal((await item("FOR-0")).barcode, "0770000");
    const again2 = (await call("POST", `/${shown.importId}/review`, {})).body.result; assert.equal(again2.updateDetails, true); assert.equal(again2.rows[0].details[1].before, "De la ficha"); const [done] = await applyAll(again2); assert.equal(done.counts.details, 1); assert.ok((await apply(again2, 1)).body.result.idempotent);
    const now = await item("FOR-0"); assert.deepEqual([now.product.category!.name, now.product.brand, now.product.description, now.barcode, now.warrantyDays, now.condition, now.stock, now.commercialTerms!.version], ["Fundas", "Marca Nueva", "Otra", "999111", 15, "USED", unchanged.stock, unchanged.commercialTerms!.version]);
    assert.deepEqual([(await item("FOR-1")).barcode, (await item("FOR-1")).condition], ["0770001", "NEW"], "the other variants keep theirs"); assert.equal((await v2.search(owner, "marcanueva", 10)).products.length, 1, "the search follows"); assert.equal((await v2.search(owner, "999111", 10)).products.length, 1);
    // In the second part, after the first one added variants to the same reference; a barcode taken meanwhile; and the export again.
    const long = await preview(sheet([...Array.from({ length: 200 }, (_, index): Values => ({ product: "Forro silicona", variant: `Parte ${index}`, sku: `PAR-${index}`, price: "1" })), { product: "Forro silicona", sku: "FOR-2", brand: "Por partes", barcode: "999222" }]), owner, true); assert.equal((await apply(long, 1)).status, 200);
    const taker = await item("FOR-3"); await v2.updateVariant(owner, taker.id, { ...keys(), expectedDataVersion: taker.dataVersion, barcode: "999222" } as never); assert.equal((await apply(long, 2)).body.error, "IMPORT_STALE"); assert.equal((await call("POST", `/${long.importId}/review`, {})).body.result.rows.at(-1).errors[0].code, "BARCODE_TAKEN");
    const freed = await item("FOR-3"); await v2.updateVariant(owner, freed.id, { ...keys(), expectedDataVersion: freed.dataVersion, barcode: "0770003" } as never); const retaken = (await call("POST", `/${long.importId}/review`, {})).body.result; assert.equal((await apply(retaken, 2)).status, 200); assert.deepEqual([(await item("FOR-2")).product.brand, (await item("FOR-2")).barcode], ["Por partes", "999222"]);
    assert.equal((await preview(await exported(), owner, true)).status, "NOTHING", "the export has nothing to change in the ficha"); await ledger();
    passed.push("«Actualizar también los datos de la ficha»: off only notes; on, category, brand, description, barcode, warranty and condition with before and after, the search follows, a change meanwhile refuses the part, and the export changes nothing");

    // ---- Another account, and the routes of before ----
    const mine = await preview(sheet([{ product: "Solo mío", price: "1" }])), list = mine.importId;
    assert.deepEqual((await call("GET", "", undefined, other)).body.result, { current: null, previousSheet: false, export: { products: 0, variants: 0, files: 1 } }); assert.deepEqual(await exported(other), []);
    for (const [method, path, body] of [["POST", `/${list}/parts/1/apply`, { planHash: mine.parts[0].planHash }], ["POST", `/${list}/review`, {}], ["GET", `/${list}/pending`, undefined]] as const) assert.deepEqual([(await call(method, path, body, other)).status], [404], path);
    assert.equal((await call("POST", `/${list}/discard`, {}, other)).body.result.discarded, 0); assert.equal((await call("GET", "")).body.result.current.importId, list);
    const theirs = await preview(firstFile, other); assert.equal(theirs.summary.newVariants, 8); assert.equal(theirs.needsRepeatConfirmation, false, "what another account imported is not seen"); await applyAll(theirs, { user: other }); assert.equal((await item("FOR-0", other)).stock, 5); assert.equal((await item("FOR-0")).stock, 8);
    // A batch of before T-3, still in the table: it is not an import and nothing here touches it.
    const oldBatch = await db.inventoryBatch.create({ data: { id: randomUUID(), userId: owner, source: "GRID", totalRows: 1 } }), current = (await call("GET", "")).body.result.current;
    assert.equal(current.importId, list); assert.equal((await call("GET", `/${oldBatch.id}/pending`)).status, 404); assert.equal((await call("POST", `/${oldBatch.id}/parts/1/apply`, { planHash: mine.parts[0].planHash })).status, 404); assert.deepEqual(await db.inventoryBatch.findUniqueOrThrow({ where: { id: oldBatch.id } }), oldBatch);
    passed.push("Another account sees nothing; the batches of before do not mix with the imports");

    // ---- The old sheet: its document as Excel, its routes retired ----
    assert.equal((await file("/previous-sheet")).status, 404); await db.inventoryWorkbook.create({ data: { userId: owner, snapshot: JSON.stringify({ id: "b", name: "n", sheetOrder: ["s"], sheets: { s: { id: "s", name: "Mi bodega", cellData: { 0: { 0: { v: "Nota libre" } } } } } }) } });
    assert.equal((await call("GET", "")).body.result.previousSheet, true); assert.equal((await file("/previous-sheet")).status, 200); assert.equal((await file("/previous-sheet", other)).status, 404);
    const token = generateToken({ userId: owner, email: "prueba@catalogo-test.invalid", sessionVersion: 0 } as never);
    for (const [method, path] of [["GET", "workbook"], ["PUT", "workbook"], ["POST", "workbook/preview"], ["POST", "workbook/preview/apply"]] as const) { const response = await fetch(`${base}/real/api/inventory/${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" }); assert.equal(response.status, 404, `${method} ${path}`); }
    assert.equal((await fetch(`${base}/real/api/inventory/imports`, { headers: { authorization: `Bearer ${token}` } })).status, 200, "the new ones answer in the real application");
    passed.push("The document of the old sheet is downloaded as Excel by its owner only; /inventory/workbook answers 404 with a session");

    // ---- A closed account; receipts without texts (S-2) ----
    await db.user.update({ where: { id: other }, data: { closedAt: new Date() } }); for (const [method, path, body] of [["GET", "", undefined], ["POST", "/preview", { importId: randomUUID(), rows: firstFile }], ["GET", "/export", undefined]] as const) assert.equal((await call(method, path, body, other)).status, 401); assert.equal((await file("/previous-sheet", other)).status, 404);
    for (const row of await db.inventoryBatch.findMany({ where: { userId: owner, status: "APPLIED" } })) assert.ok(!/Forro|Samsung|Vidrio/.test(JSON.stringify(row.receipt)), "ids, states and amounts");
    passed.push("A closed account neither reads nor imports; the receipts hold ids, states and amounts");

    // ---- 2,000 rows ----
    const timed = async <T>(name: string, work: () => Promise<T>) => { const start = performance.now(), result = await work(); times[name] = Math.round(performance.now() - start); return result; };
    const huge = sheet(Array.from({ length: 2000 }, (_, index): Values => ({ product: `Producto ${Math.floor(index / 20)}`, kind: "Por cantidad", category: `Categoría ${Math.floor(index / 20) % 12}`, brand: "Genérico", variant: `Samsung S${index % 20}`, barcode: `77${100000 + index}`, price: "25000", cost: "9000", minimumStock: "2", entry: "5", models: `Samsung A${index % 60}, Xiaomi Note ${index % 40}` })));
    const large = await timed("preview2000NewMs", () => preview(huge, big)); assert.equal(large.parts.length, 10); assert.equal(large.summary.newVariants, 2000); assert.equal(large.summary.compatibilities, 4000); times.preview2000AnswerKb = Math.round(JSON.stringify(large).length / 1024);
    const parts: number[] = []; await timed("apply2000NewMs", async () => { for (const part of large.parts) { const start = performance.now(), answer = await apply(large, part.part, { user: big }); assert.equal(answer.status, 200, JSON.stringify(answer.body)); parts.push(performance.now() - start); } }); times.slowestPartMs = Math.round(Math.max(...parts)); await ledger(big);
    assert.deepEqual(await counts(big), { products: 100, items: 2000, movements: 2000, batches: 10, categories: 12, models: 100, compatibilities: 4000 });
    const everything = await timed("export2000Ms", () => exported(big)); assert.equal(everything.length, 2000); assert.equal((await timed("preview2000UnchangedMs", () => preview(everything, big))).status, "NOTHING");
    for (const row of everything) Object.assign(row.values, { price: "26000", cost: "9500", entry: "3" }); const update = await timed("preview2000UpdateMs", () => preview(everything, big)); assert.equal(update.summary.updates, 2000); await timed("apply2000UpdateMs", () => applyAll(update, { user: big })); await ledger(big);
    const [total] = await db.$queryRaw<{ units: number }[]>`SELECT sum(stock)::int AS units FROM inventory_items WHERE "userId" = ${big}`; assert.equal(total!.units, 16000);
    for (const row of everything) Object.assign(row.values, { entry: "", brand: "Nueva", warrantyDays: "20", barcode: `88${row.row}` }); const ficha = await timed("preview2000DetailsMs", () => preview(everything, big, true)); assert.equal(ficha.summary.details, 2000); await timed("apply2000DetailsMs", () => applyAll(ficha, { user: big })); assert.equal(await db.inventoryItem.count({ where: { userId: big, warrantyDays: 20, product: { brand: "Nueva" } } }), 2000);
    passed.push("2,000 rows in 10 parts: new, unchanged and updated, with the ledger right");

    // ---- I-14: the largest part with the new limit: 200 rows with 30 models each (6,000 compatibilities in one transaction of 30 s) ----
    const fullPart = await account("Parte llena");
    const crowded = sheet(Array.from({ length: 200 }, (_, index): Values => ({ product: `Forro ${Math.floor(index / 20)}`, kind: "Por cantidad", brand: "Genérico", variant: `Modelo ${index}`, sku: `PL-${index}`, price: "25000",
      models: Array.from({ length: 30 }, (_, at) => `Samsung P${(index + at) % 300}`).join(", ") })));
    const crowdedView = await timed("preview200x30Ms", () => preview(crowded, fullPart)); assert.deepEqual([crowdedView.status, crowdedView.parts.length, crowdedView.summary.compatibilities], ["READY", 1, 6000], JSON.stringify(crowdedView.summary));
    await timed("apply200x30Ms", () => applyAll(crowdedView, { user: fullPart }));
    assert.equal(await db.itemCompatibility.count({ where: { ownerId: fullPart, status: "VERIFIED" } }), 6000);
    assert.ok(times.apply200x30Ms! < 20000, `a part of 200 rows with 30 models each: ${times.apply200x30Ms} ms`);
    passed.push(`I-14: a part of 200 rows with 30 models each (6,000 compatibilities) in ${times.apply200x30Ms} ms`);
    console.log(JSON.stringify({ passed: passed.length, checks: passed, times, realPostgres: true, productionAccess: false }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error("FAIL", error instanceof Error ? (error.stack ?? error.message).replace(/postgres(?:ql)?:\/\/\S+/g, "[redacted]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
