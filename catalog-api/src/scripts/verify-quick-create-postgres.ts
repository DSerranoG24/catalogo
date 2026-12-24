import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Inventario I-8b (docs/inventory-v2-contract.md, 9.11): quick creation of a reference with many variants, more variants for an existing
 * one and the bulk edit of price, cost and minimum stock, on real PostgreSQL through the HTTP routes. Each rule of the prompt is a stage:
 * 1, 12 and 50 rows, 100 (I-9) and 101 refused, repeated and taken SKUs, idempotency, nothing left after a failure in a middle row, UNIT and SERVICE,
 * the entry «Alta inicial» and its movement, another owner, the bulk edit with its new versions, and the 12 variants in the store.
 */
async function main() {
  const { db, close } = await createMigratedSchema("quick_create");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { findStoreReferences } = await import("../repositories/public-store.repository.js");
    const { eligibleVariants } = await import("../services/store-eligibility.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const app = express();
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, async () => new Map()));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/inventory${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const designs = ["Transparente", "Mármol negro", "Silicona azul", "Mármol blanco", "Carbono", "Glitter rosa", "Cuero café", "Antigolpes", "Mate negro", "Espejo", "Flores", "Militar"];
    type Row = { sku: string; attributes: { name: string; value: string }[]; price?: string; cost?: string; minimumStock?: number; initialStock?: number; barcode?: string; condition?: string };
    const quick = (product: object, variants: Row[], user = owner, operation = keys()) => call("POST", "/products/quick", { ...operation, product, variants }, user);
    const add = (productId: string, variants: Row[], user = owner, operation = keys()) => call("POST", `/products/${productId}/variants/bulk`, { ...operation, variants }, user);
    const counts = async (ownerId = owner) => ({ products: await db.inventoryProduct.count({ where: { ownerId } }), items: await db.inventoryItem.count({ where: { userId: ownerId } }),
      terms: await db.itemCommercialTerms.count({ where: { userId: ownerId } }), movements: await db.inventoryMovement.count({ where: { item: { userId: ownerId } } }),
      receipts: await db.compatibilityOperation.count({ where: { ownerId } }) });
    /** stock = the sum of the ledger, per variant (contract 10). */
    const ledgerMatches = async (productId: string) => {
      for (const item of await db.inventoryItem.findMany({ where: { productId }, include: { movements: true } })) assert.equal(item.stock, item.movements.reduce((total, row) => total + row.resultingStock - row.previousStock, 0), item.sku);
    };

    // ---- 1, 12 and 50 rows ----
    const one = await quick({ name: "Vidrio templado 9H", brand: "Acme" }, [{ sku: "VID-9H", attributes: [], price: "15000", cost: "4000", minimumStock: 5, initialStock: 10 }]);
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.deepEqual(one.body.result.result.product.variants.map((row: { name: string; stock: number }) => [row.name, row.stock]), [["Vidrio templado 9H", 10]], "one variant without attributes keeps the name");
    const rows12: Row[] = designs.map((value, index) => ({ sku: `FOR-13P-${index + 1}`, attributes: [{ name: "Diseño", value }], price: "35000", cost: "17000", minimumStock: 2, initialStock: 3 }));
    rows12[1] = { ...rows12[1]!, price: "39000", initialStock: 5 }; // a row adjusted before saving
    const operation12 = keys(), twelve = await quick({ name: "Forro iPhone 13 Pro" }, rows12, owner, operation12);
    assert.equal(twelve.status, 200, JSON.stringify(twelve.body));
    const created = twelve.body.result.result, forro = created.product;
    assert.equal(created.variantIds.length, 12);
    assert.deepEqual(created.totals, { variants: 12, stock: 38, valueAtCost: (38n * 17000n).toString(), entriesWithoutCost: 0 });
    assert.deepEqual(created.entries.map((entry: { sku: string; quantity: number; unitCost: string }) => [entry.sku, entry.quantity, entry.unitCost]),
      rows12.map(row => [row.sku, row.initialStock, "17000"]), "the receipt keeps the quantity and the cost of each entry");
    assert.equal(forro.variants[1].name, "Forro iPhone 13 Pro · Mármol negro");
    assert.deepEqual([forro.variants[1].price, forro.variants[1].cost, forro.variants[1].stock, forro.variants[1].minimumStock, forro.variants[1].warrantyDays], ["39000", "17000", 5, 2, 0]);
    const combos: Row[] = [];
    for (const color of ["Negro", "Blanco", "Azul", "Verde", "Rojo"]) for (const capacity of ["64 GB", "128 GB", "256 GB", "512 GB", "1 TB", "32 GB", "16 GB", "8 GB", "4 GB", "2 TB"])
      combos.push({ sku: `MEM-${combos.length}`, attributes: [{ name: "Color", value: color }, { name: "Capacidad", value: capacity }], price: "20000" });
    const fifty = await quick({ name: "Memoria" }, combos);
    assert.equal(fifty.status, 200, JSON.stringify(fifty.body));
    assert.deepEqual([fifty.body.result.result.variantIds.length, fifty.body.result.result.totals.stock], [50, 0]);
    passed.push("1, 12 and 50 rows: one transaction each, every variant with its own values and the 12 with their entries");

    // ---- The entry «Alta inicial» and its movement ----
    const movements = await db.inventoryMovement.findMany({ where: { item: { productId: forro.id } }, include: { item: { select: { sku: true } } }, orderBy: { item: { sku: "asc" } } });
    assert.equal(movements.length, 12, "one movement per variant");
    for (const movement of movements) assert.deepEqual([movement.type, movement.bucket, movement.reason, movement.previousStock, movement.origin, movement.actorUserId, movement.lossUnitCost],
      ["IN", "AVAILABLE", "Alta inicial", 0, "MANUAL", owner, null], movement.item.sku);
    await ledgerMatches(forro.id);
    const terms = await db.itemCommercialTerms.findMany({ where: { item: { productId: forro.id } } });
    assert.ok(terms.every(row => row.referenceUnitCost === 17000n && row.version === 1 && row.offerPrice === null), "the cost is the reference cost of the variant; no offer");
    const receipt = await db.compatibilityOperation.findUniqueOrThrow({ where: { ownerId_operationId: { ownerId: owner, operationId: operation12.operationId } } });
    assert.equal(receipt.resourceKind, "INVENTORY_PRODUCT_QUICK_CREATE");
    assert.doesNotMatch(JSON.stringify(receipt.responseSnapshot), /catalogo-test\.invalid|Dueña/, "the receipt has no personal data");
    passed.push("QUANTITY: an entry «Alta inicial» of the initial stock per variant, from 0, by the owner; stock = the ledger; the receipt keeps quantity and cost");

    // ---- I-9: 100 rows (the list of variants), 101 refused, idempotency of the 100 ----
    // The owner's real case: «Forros Silicona» with one variant per phone model, each with its code and stock, same price and cost.
    const hundred: Row[] = Array.from({ length: 100 }, (_, index) => ({ sku: String(228 + index).padStart(5, "0"), attributes: [{ name: "Modelo", value: `Modelo ${index + 1}` }],
      price: "25000", cost: "9000", minimumStock: 1, initialStock: (index % 5) + 1 }));
    const before100 = await counts(), operation100 = keys(), timings: number[] = [];
    let started = performance.now();
    const saved100 = await quick({ name: "Forros Silicona" }, hundred, owner, operation100);
    timings.push(Math.round(performance.now() - started));
    assert.equal(saved100.status, 200, JSON.stringify(saved100.body).slice(0, 400));
    const result100 = saved100.body.result.result;
    const stock100 = hundred.reduce((total, row) => total + row.initialStock!, 0);
    assert.deepEqual([result100.variantIds.length, result100.product.variants.length, result100.totals.stock, result100.totals.valueAtCost], [100, 100, stock100, (BigInt(stock100) * 9000n).toString()]);
    assert.equal(result100.product.variants[0].sku, "00228", "the owner's code is the SKU, zeros kept");
    const after100 = await counts();
    assert.deepEqual([after100.products - before100.products, after100.items - before100.items, after100.terms - before100.terms, after100.movements - before100.movements, after100.receipts - before100.receipts], [1, 100, 100, 100, 1]);
    await ledgerMatches(result100.product.id);
    started = performance.now();
    const replay100 = await quick({ name: "Forros Silicona" }, hundred, owner, operation100);
    timings.push(Math.round(performance.now() - started));
    assert.deepEqual([replay100.status, replay100.body.result.idempotent, replay100.body.result.result.variantIds], [200, true, result100.variantIds], "the same operation answers the same");
    assert.deepEqual(await counts(), after100, "a repetition creates nothing");
    // 100 more for a reference that already has them: «Agregar variantes» with the same limit; the names are checked against the 100.
    const more100: Row[] = hundred.map((row, index) => ({ ...row, sku: `FS-B-${index}`, attributes: [{ name: "Modelo", value: `Otro ${index + 1}` }] }));
    started = performance.now();
    const added100 = await add(result100.product.id, more100);
    timings.push(Math.round(performance.now() - started));
    assert.deepEqual([added100.status, added100.body.result?.result.product.variants.length], [200, 200], JSON.stringify(added100.body).slice(0, 400));
    const clash = await add(result100.product.id, [{ sku: "FS-C-1", attributes: [{ name: "Modelo", value: "modelo 7" }], price: "25000" }]);
    assert.deepEqual([clash.status, clash.body.error, clash.body.names], [400, "VARIANT_REPEATED", ["Forros Silicona · modelo 7"]], "a name the reference already has");
    const before101 = await counts();
    const many = await quick({ name: "Demasiadas" }, [...hundred, { ...hundred[0]!, sku: "X-100" }].map((row, index) => ({ ...row, sku: `X-${index}` })));
    assert.deepEqual([many.status, many.body.error, many.body.max, many.body.message], [400, "VARIANT_LIMIT", 100, "Puedes crear hasta 100 variantes a la vez."]);
    const many2 = await add(result100.product.id, Array.from({ length: 101 }, (_, index) => ({ sku: `Y-${index}`, attributes: [{ name: "Modelo", value: `Y ${index}` }] })));
    assert.deepEqual([many2.status, many2.body.error], [400, "VARIANT_LIMIT"]);
    assert.deepEqual(await counts(), before101);
    console.log(JSON.stringify({ i9Timings: { create100Ms: timings[0], replay100Ms: timings[1], add100To100Ms: timings[2] } }));
    passed.push(`I-9: 100 variants with codes, stock and entries in one operation (${timings[0]} ms; repetition ${timings[1]} ms; 100 more to the same reference ${timings[2]} ms); the repetition answers the same without writing; 101 refused in Spanish on both routes, nothing created`);

    // ---- Repeated and taken ----
    const repeat = await quick({ name: "Cargador" }, [{ sku: "CAR-1", attributes: [{ name: "Tipo", value: "USB" }] }, { sku: "car-1", attributes: [{ name: "Tipo", value: "USB-C" }] }]);
    assert.deepEqual([repeat.status, repeat.body.error, repeat.body.skus], [400, "SKU_REPEATED", ["CAR-1"]]);
    const taken = await quick({ name: "Cargador" }, [{ sku: "CAR-1", attributes: [{ name: "Tipo", value: "USB" }] }, { sku: "for-13p-2", attributes: [{ name: "Tipo", value: "USB-C" }] }, { sku: "vid-9h", attributes: [{ name: "Tipo", value: "Lightning" }] }]);
    assert.deepEqual([taken.status, taken.body.error, taken.body.skus], [409, "SKU_TAKEN", ["FOR-13P-2", "VID-9H"]], "every SKU taken in the account, without minding case");
    const sameName = await quick({ name: "Cargador" }, [{ sku: "CAR-1", attributes: [{ name: "Tipo", value: "USB" }] }, { sku: "CAR-2", attributes: [{ name: "Tipo", value: "usb" }] }]);
    assert.deepEqual([sameName.status, sameName.body.error], [400, "VARIANT_REPEATED"]);
    const barcodes = await quick({ name: "Cargador" }, [{ sku: "CAR-1", barcode: "7701", attributes: [{ name: "Tipo", value: "USB" }] }, { sku: "CAR-2", barcode: "7701", attributes: [{ name: "Tipo", value: "USB-C" }] }]);
    assert.deepEqual([barcodes.status, barcodes.body.error, barcodes.body.barcodes], [400, "BARCODE_REPEATED", ["7701"]]);
    const otherOwner = await quick({ name: "Cargador" }, [{ sku: "FOR-13P-2", attributes: [] }], other);
    assert.equal(otherOwner.status, 200, "SKUs are unique per owner: another account can use the same one");
    assert.deepEqual(await counts(), before101);
    passed.push("SKU repeated in the request (400) and taken in the account (409, all of them), same name or barcode twice: nothing created; another owner may use the same SKU");

    // ---- I-8c: initial stock needs its cost ----
    const noCost = await quick({ name: "Cable" }, [{ sku: "CAB-1", attributes: [{ name: "Largo", value: "1 m" }], price: "12000", initialStock: 3 },
      { sku: "cab-2", attributes: [{ name: "Largo", value: "2 m" }], price: "15000", initialStock: 1 }, { sku: "CAB-3", attributes: [{ name: "Largo", value: "3 m" }], price: "18000" }]);
    assert.deepEqual([noCost.status, noCost.body.error, noCost.body.skus], [400, "COST_REQUIRED", ["CAB-1", "CAB-2"]], "every row with stock and no cost; a row without stock may go without cost");
    assert.deepEqual(await counts(), before101, "nothing created");
    // On the other account, so the counts of the owner stay as the later stages expect.
    const zeroCost = await quick({ name: "Cable" }, [{ sku: "CAB-1", attributes: [], price: "12000", cost: "0", initialStock: 3 }], other);
    assert.equal(zeroCost.status, 200, JSON.stringify(zeroCost.body));
    assert.deepEqual(zeroCost.body.result.result.totals, { variants: 1, stock: 3, valueAtCost: "0", entriesWithoutCost: 0 }, "a cost of 0 is a cost");
    const addNoCost = await call("POST", `/products/${forro.id}/variants/bulk`, { ...keys(), variants: [{ sku: "FOR-13P-X", attributes: [{ name: "Diseño", value: "Sin costo" }], price: "35000", initialStock: 1 }] });
    assert.deepEqual([addNoCost.status, addNoCost.body.error, addNoCost.body.skus], [400, "COST_REQUIRED", ["FOR-13P-X"]]);
    assert.deepEqual(await counts(), before101);
    passed.push("I-8c: initial stock without cost refused with every SKU (also in «Agregar variantes»), nothing created; a cost of 0 counts; no stock, no cost needed");

    // ---- Idempotency ----
    const replay = await quick({ name: "Forro iPhone 13 Pro" }, rows12, owner, { operationId: operation12.operationId, requestId: randomUUID() });
    assert.deepEqual([replay.status, replay.body.result.idempotent, replay.body.result.result.variantIds], [200, true, created.variantIds]);
    const changed = await quick({ name: "Forro iPhone 13 Pro" }, rows12.slice(1), owner, operation12);
    assert.deepEqual([changed.status, changed.body.error], [409, "IDEMPOTENCY_CONFLICT"]);
    assert.deepEqual(await counts(), before101, "the replay creates nothing");
    passed.push("Idempotency: the same operation answers the same variants without creating anything; another body with that operation is refused");

    // ---- A failure in a middle row leaves nothing ----
    await db.$executeRawUnsafe(`CREATE FUNCTION quick_create_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.sku = 'FALLA-7' THEN RAISE EXCEPTION 'TEST_FAILURE'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER quick_create_test_failure BEFORE INSERT ON inventory_items FOR EACH ROW EXECUTE FUNCTION quick_create_test_failure()`);
    const failing = await quick({ name: "Funda" }, designs.map((value, index) => ({ sku: index === 6 ? "FALLA-7" : `FUN-${index}`, attributes: [{ name: "Diseño", value }], price: "20000", cost: "9000", initialStock: 4 })));
    assert.deepEqual([failing.status, failing.body.error], [500, "INVENTORY_UNAVAILABLE"]);
    assert.doesNotMatch(JSON.stringify(failing.body), /TEST_FAILURE|FALLA/, "no raw error");
    assert.deepEqual(await counts(), before101, "no reference, variant, terms, movement or receipt is left");
    await db.$executeRawUnsafe(`DROP TRIGGER quick_create_test_failure ON inventory_items`);
    passed.push("A failure on row 7 of 12 (after 6 variants, their terms and entries were written): nothing is left, and the answer has no raw error");

    // ---- UNIT and SERVICE ----
    const phonesRefused = await quick({ name: "Samsung A15", kind: "UNIT" }, [{ sku: "SAM-A15-N", attributes: [{ name: "Color", value: "Negro" }], price: "650000", initialStock: 2 }]);
    assert.deepEqual([phonesRefused.status, phonesRefused.body.error], [400, "STOCK_NOT_ALLOWED"]);
    const phones = await quick({ name: "Samsung A15", kind: "UNIT" }, [{ sku: "SAM-A15-N", attributes: [{ name: "Color", value: "Negro" }], price: "650000", cost: "520000" },
      { sku: "SAM-A15-U", attributes: [{ name: "Color", value: "Azul" }], price: "450000", condition: "USED" }]);
    assert.equal(phones.status, 200, JSON.stringify(phones.body));
    assert.deepEqual(phones.body.result.result.product.variants.map((row: { stock: number; warrantyDays: number; units: unknown }) => [row.stock, row.warrantyDays, row.units !== null]), [[0, 180, true], [0, 30, true]]);
    assert.deepEqual([phones.body.result.result.entries, await db.inventoryMovement.count({ where: { item: { productId: phones.body.result.result.product.id } } })], [[], 0]);
    // F4-7 (D12): a new service is refused, with or without a minimum; nothing is created.
    const before = await db.inventoryProduct.count();
    for (const rows of [[{ sku: "SERV-1", attributes: [], price: "80000", minimumStock: 1 }], [{ sku: "SERV-1", attributes: [{ name: "Modelo", value: "iPhone 13" }], price: "80000" }]]) {
      const refused = await quick({ name: "Cambio de pantalla", kind: "SERVICE" }, rows);
      assert.deepEqual([refused.status, refused.body.error, refused.body.message], [409, "SERVICE_KIND_RETIRED", "Los servicios se registran en Servicio técnico."]);
    }
    assert.equal(await db.inventoryProduct.count(), before);
    // One from before F4-7, written as it was then: it is still read and edited.
    const { quickCreateSchema } = await import("../schemas/inventory-v2.schema.js");
    const service = { body: { result: await makeInventoryV2Repository(db).quickCreateProduct(owner, quickCreateSchema.parse({ ...keys(), product: { name: "Cambio de pantalla", kind: "SERVICE" },
      variants: [{ sku: "SERV-1", attributes: [{ name: "Modelo", value: "iPhone 13" }], price: "80000" }] })) } } as { body: { result: { result: { product: { variants: { id: string; termsVersion: number; dataVersion: number }[] } } } } };
    passed.push("UNIT: created with stock 0 and the warranty of its condition, the IMEI come later; initial stock is refused. SERVICE (F4-7): refused with «Los servicios se registran en Servicio técnico.»");

    // ---- More variants for an existing reference ----
    const versionBefore = (await db.inventoryProduct.findUniqueOrThrow({ where: { id: forro.id } })).version;
    const extra = await add(forro.id, [{ sku: "FOR-13P-13", attributes: [{ name: "Diseño", value: "Arcoíris" }], price: "35000", cost: "17000", initialStock: 2 }, { sku: "FOR-13P-14", attributes: [{ name: "Diseño", value: "Neón" }] }]);
    assert.equal(extra.status, 200, JSON.stringify(extra.body));
    assert.deepEqual([extra.body.result.result.product.variants.length, extra.body.result.result.totals.stock, (await db.inventoryProduct.findUniqueOrThrow({ where: { id: forro.id } })).version], [14, 2, versionBefore + 1]);
    const beforeAdd = await counts();
    const foreign = await add(forro.id, [{ sku: "AJENA-1", attributes: [{ name: "Diseño", value: "Otro" }] }], other);
    assert.deepEqual([foreign.status, foreign.body.error, foreign.body.message], [404, "PRODUCT_NOT_FOUND", "No encontramos ese producto."]);
    const again = await add(forro.id, [{ sku: "FOR-13P-15", attributes: [{ name: "Diseño", value: "mármol NEGRO" }] }]);
    assert.deepEqual([again.status, again.body.error, again.body.names], [400, "VARIANT_REPEATED", ["Forro iPhone 13 Pro · mármol NEGRO"]], "a design the reference already has");
    assert.deepEqual(await counts(), beforeAdd);
    await ledgerMatches(forro.id);
    passed.push("More variants: added with their entries and the reference version raised; another owner gets 404 and a design it already has is refused, nothing created");

    // ---- Bulk edit of price, cost and minimum stock ----
    const variants = (await call("GET", `/products/${forro.id}`)).body.result.product.variants as { id: string; termsVersion: number | null; dataVersion: number; price: string | null }[];
    const chosen = variants.slice(0, 3);
    const items = (list = chosen) => list.map(row => ({ itemId: row.id, expectedTermsVersion: row.termsVersion, expectedDataVersion: row.dataVersion }));
    const stale = await call("POST", "/prices", { ...keys(), items: items().map((row, index) => index === 2 ? { ...row, expectedDataVersion: row.expectedDataVersion + 1 } : row), cost: "18000", minimumStock: 4 });
    assert.deepEqual([stale.status, stale.body.error, stale.body.itemIds], [409, "VERSION_CONFLICT", [chosen[2]!.id]]);
    const noPrice = variants.find(row => row.price === null)!;
    const withoutPrice = await call("POST", "/prices", { ...keys(), items: items([chosen[0]!, noPrice]), cost: "18000" });
    assert.deepEqual([withoutPrice.status, withoutPrice.body.error, withoutPrice.body.itemIds], [409, "COST_NEEDS_PRICE", [noPrice.id]]);
    const serviceItem = service.body.result.result.product.variants[0];
    const serviceMinimum = await call("POST", "/prices", { ...keys(), items: [{ itemId: serviceItem.id, expectedTermsVersion: serviceItem.termsVersion, expectedDataVersion: serviceItem.dataVersion }], minimumStock: 1 });
    assert.deepEqual([serviceMinimum.status, serviceMinimum.body.error], [400, "STOCK_NOT_ALLOWED"]);
    assert.ok((await db.itemCommercialTerms.findMany({ where: { itemId: { in: chosen.map(row => row.id) } } })).every(row => row.referenceUnitCost === 17000n && row.version === 1), "nothing changed");
    const edit = await call("POST", "/prices", { ...keys(), items: items(), cost: "18000", minimumStock: 4 });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.deepEqual(edit.body.result.result.items.map((row: { previousCost: string; cost: string; minimumStock: number; termsVersion: number; changed: boolean }) => [row.previousCost, row.cost, row.minimumStock, row.termsVersion, row.changed]),
      chosen.map(() => ["17000", "18000", 4, 2, true]), "each variant gets its new terms version");
    const after = await db.inventoryItem.findMany({ where: { id: { in: chosen.map(row => row.id) } }, orderBy: { id: "asc" } });
    assert.ok(after.every(row => row.minimumStock === 4 && row.dataVersion === chosen.find(item => item.id === row.id)!.dataVersion + 1), "and its new data version");
    const priceOnly = await call("POST", "/prices", { ...keys(), items: chosen.map(row => ({ itemId: row.id, expectedTermsVersion: 2 })), change: { mode: "SET", price: "36000" } });
    assert.deepEqual([priceOnly.status, priceOnly.body.result.result.changed, priceOnly.body.result.result.items[0].cost], [200, 3, "18000"], "a body of before I-8b keeps its meaning and the cost");
    passed.push("Bulk edit: cost and minimum stock of 3 variants with their new versions; a stale variant, one without price or a service change nothing; the price-only body still works");

    // ---- In the store, with a photo ----
    assert.deepEqual((await findStoreReferences(owner, db)).filter(row => row.id === forro.id && eligibleVariants(row).length).length, 0, "without a photo it is not in the store");
    const firstVariant = created.variantIds[0];
    const image = await db.inventoryItemImage.create({ data: { inventoryItemId: firstVariant, storagePath: `${owner}/inventory/${firstVariant}/${randomUUID()}.png`, isPrimary: true, position: 0 } });
    const product = (await call("GET", `/products/${forro.id}`)).body.result.product;
    const photo = await call("PATCH", `/products/${forro.id}`, { ...keys(), expectedVersion: product.version, primaryImageId: image.id });
    assert.equal(photo.status, 200, JSON.stringify(photo.body));
    const inStore = (await findStoreReferences(owner, db)).find(row => row.id === forro.id);
    assert.ok(inStore, "the reference is in the store");
    assert.equal(eligibleVariants(inStore!).length, 13, "the 12 variants and the added one with a price: the photo of the reference covers them (D6)");
    passed.push("In the store: with the photo of the first variant as the reference's photo, every variant with a price is shown, without another step");

    // ---- SKU suggestions ----
    const suggest = await call("POST", "/skus/suggest", { name: "Forro iPhone 13 Pro", rows: [{ attributes: [{ name: "Diseño", value: "Mármol negro" }] }, { attributes: [{ name: "Diseño", value: "Mármol negro" }] }, { attributes: [], sku: "for-13p-1" }] });
    await db.inventoryItem.update({ where: { id: created.variantIds[0] }, data: { sku: "FORIP13PR-MARN" } });
    const suggestAgain = await call("POST", "/skus/suggest", { name: "Forro iPhone 13 Pro", rows: [{ attributes: [{ name: "Diseño", value: "Mármol negro" }] }] });
    assert.deepEqual(suggest.body.result.rows.map((row: { sku: string; reason: string | null }) => [row.sku, row.reason]), [["FORIP13PR-MARN", null], ["FORIP13PR-MARN-2", null], ["FOR-13P-1", "TAKEN"]]);
    assert.equal(suggestAgain.body.result.rows[0].sku, "FORIP13PR-MARN-2", "a base taken in the account gets a suffix");
    assert.equal(await db.compatibilityOperation.count({ where: { resourceKind: { contains: "SKU" } } }), 0, "a read: no receipt");
    passed.push("SKU suggestions: from the name and the attributes, with a suffix when the account or the list has the base; a written one is checked");

    console.log(JSON.stringify({ success: true, stages: passed.length, passed }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
