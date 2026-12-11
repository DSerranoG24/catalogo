import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para», on real PostgreSQL through the HTTP routes. Each rule of
 * the prompt is a stage: an existing model, a new brand and model, taking one out and back, 100 variants and 101 refused, idempotency,
 * another account, the search key on adding and removing, «A37» in Inventario, in Vender and in the store, and never by SKU in the store.
 */
async function main() {
  const { db, close } = await createMigratedSchema("simple_compat");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  const timings: Record<string, number> = {};
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { findStoreReferences, findStoreReference } = await import("../repositories/public-store.repository.js");
    const { productPage, storePage } = await import("../services/public-store.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; next(); return undefined; };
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
    const add = (itemIds: string[], model: object, user = owner, operation = keys()) => call("POST", "/compatibilities", { ...operation, itemIds, model }, user);
    const remove = (itemId: string, modelId: string, user = owner, operation = keys()) => call("POST", `/variants/${itemId}/compatibilities/remove`, { ...operation, modelId }, user);
    const searchKey = async (id: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id }, select: { searchKey: true } })).searchKey ?? "";
    const counts = async () => ({ rows: await db.itemCompatibility.count({ where: { ownerId: owner } }), events: await db.compatibilityEvent.count({ where: { ownerId: owner } }),
      receipts: await db.compatibilityOperation.count({ where: { ownerId: owner } }), models: await db.deviceModel.count({ where: { ownerId: owner } }), brands: await db.deviceBrand.count({ where: { ownerId: owner } }) });

    // The forro of the Samsung A36 in three colors, and a glass in 101 designs for the bulk action.
    const quick = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro Samsung A36", brand: "Genérica" }, variants: ["Negro", "Azul", "Rojo"].map(color => ({ sku: `FOR-A36-${color.toUpperCase()}`, attributes: [{ name: "Color", value: color }], price: "25000" })) });
    assert.equal(quick.status, 200, JSON.stringify(quick.body));
    const forro = quick.body.result.result.product, [negro, azul, rojo] = quick.body.result.result.variantIds as [string, string, string];
    const glass = await call("POST", "/products/quick", { ...keys(), product: { name: "Vidrio templado" }, variants: Array.from({ length: 100 }, (_, index) => ({ sku: `VID-${index}`, attributes: [{ name: "Diseño", value: `D${index}` }], price: "9000" })) });
    assert.equal(glass.status, 200, JSON.stringify(glass.body));
    const glassIds = glass.body.result.result.variantIds as string[];
    const extra = await call("POST", "/products/quick", { ...keys(), product: { name: "Cargador" }, variants: [{ sku: "CAR-1", attributes: [], price: "30000" }] });
    const extraId = extra.body.result.result.variantIds[0] as string;

    // ---- A new brand and model, from «Crear "Samsung Galaxy A37"» ----
    let reply = await call("GET", `/device-models/suggest?q=${encodeURIComponent("Samsung Galaxy A37")}`);
    assert.deepEqual([reply.status, reply.body.result], [200, { models: [], proposal: { brand: "Samsung", model: "Galaxy A37", brandExists: false } }]);
    assert.ok(!(await searchKey(negro)).includes("galaxya37"));
    const created = keys(), before = await counts();
    reply = await add([negro], { brandName: "Samsung", modelName: "Galaxy A37" }, owner, created);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const result = reply.body.result.result, modelId = result.model.modelId as string;
    assert.deepEqual([result.model.name, result.model.brand, result.created, result.added, result.alreadyThere, reply.body.result.idempotent], ["Galaxy A37", "Samsung", { brand: true, model: true }, 1, 0, false]);
    assert.deepEqual(result.variants, [{ id: negro, compatibleModels: [{ modelId, name: "Galaxy A37", brand: "Samsung", pending: false }] }]);
    const row = await db.itemCompatibility.findFirstOrThrow({ where: { ownerId: owner, modelId } });
    assert.deepEqual([row.status, row.evidenceType, row.verifiedById, row.verifiedAt !== null, row.reviewReason], ["VERIFIED", "SELLER_TEST", owner, true, null], "verified by the owner, with the seller's test");
    assert.ok((await searchKey(negro)).includes("|galaxya37|"), "the search key has the new model");
    const events = await db.compatibilityEvent.findMany({ where: { ownerId: owner, operationId: created.operationId }, orderBy: { occurredAt: "asc" } });
    assert.deepEqual(events.map(event => `${event.entityKind}:${event.eventType}`).sort(), ["BRAND:CREATED", "BRAND_NAME:CANONICAL_CREATED", "COMPATIBILITY:CREATED", "MODEL:CREATED", "MODEL_NAME:CANONICAL_CREATED", "SET:CREATED"]);
    assert.deepEqual(await counts(), { rows: before.rows + 1, events: before.events + 6, receipts: before.receipts + 1, models: 1, brands: 1 });
    passed.push("A new brand and model: created with their names, the variant verified by the owner (seller's test), its events and the search key at once");

    // ---- Idempotency ----
    const afterCreate = await counts();
    reply = await add([negro], { brandName: "Samsung", modelName: "Galaxy A37" }, owner, created);
    assert.deepEqual([reply.status, reply.body.result.idempotent, reply.body.result.result.model.modelId], [200, true, modelId]);
    reply = await add([negro, azul], { brandName: "Samsung", modelName: "Galaxy A37" }, owner, created);
    assert.deepEqual([reply.status, reply.body.error], [409, "IDEMPOTENCY_CONFLICT"]);
    assert.match(reply.body.message, /otros datos/);
    assert.deepEqual(await counts(), afterCreate, "a replay or a conflict writes nothing");
    passed.push("Idempotency: the same operation answers the same without writing; the same operation with other variants is refused in Spanish");

    // ---- An existing model, by name (reused, any capitals) and by id; one already there counts apart ----
    await db.deviceModelName.create({ data: { ownerId: owner, brandId: (await db.deviceModel.findUniqueOrThrow({ where: { id: modelId } })).brandId, modelId, label: "A37", normalizedKey: "a37" } });
    reply = await add([azul], { brandName: "SAMSUNG", modelName: "galaxy  a37" });
    assert.deepEqual([reply.status, reply.body.result.result.created, reply.body.result.result.model.modelId], [200, { brand: false, model: false }, modelId], "the same brand and model by name");
    reply = await add([negro, azul, rojo], { modelId });
    assert.deepEqual([reply.status, reply.body.result.result.added, reply.body.result.result.alreadyThere], [200, 1, 2]);
    assert.deepEqual(await counts().then(value => [value.models, value.brands]), [1, 1], "nothing duplicated");
    for (const id of [negro, azul, rojo]) { const key = await searchKey(id); assert.ok(key.includes("|galaxya37|") && key.includes("|a37|"), "name and alias in the key"); }
    passed.push("An existing model: reused by name (any capitals and spaces) or by id; the ones already there are counted apart; name and alias in the search key");

    // ---- Suggestions: by name or alias, without accents nor spaces, with the brand ----
    for (const q of ["a37", "A 37", "gálaxy", "samsung a37", "SamsungGalaxyA37"]) {
      reply = await call("GET", `/device-models/suggest?q=${encodeURIComponent(q)}`);
      assert.deepEqual(reply.body.result.models.map((model: { modelId: string; name: string; brand: string }) => [model.modelId, model.name, model.brand]), [[modelId, "Galaxy A37", "Samsung"]], q);
    }
    reply = await call("GET", "/device-models/suggest?q=samsung%20a55");
    assert.deepEqual(reply.body.result, { models: [], proposal: { brand: "Samsung", model: "a55", brandExists: true } }, "an existing brand is reused");
    reply = await call("GET", "/device-models/suggest?q=samsung", undefined, other);
    assert.deepEqual(reply.body.result.models, [], "another account sees none of them");
    passed.push("Suggestions: by name, alias, without accents nor spaces and with the brand; the proposal reuses the brand; another account sees nothing");

    // ---- «A37» in Inventario and in Vender ----
    reply = await call("GET", "/products?q=A37");
    assert.equal(reply.status, 200);
    const listed = reply.body.result.products.find((product: { id: string }) => product.id === forro.id);
    assert.ok(listed, "the forro A36 is found by A37");
    assert.deepEqual(listed.variants.map((variant: { matchedModels: string[] }) => variant.matchedModels), [["Galaxy A37"], ["Galaxy A37"], ["Galaxy A37"]]);
    reply = await call("GET", "/search?q=A37");
    assert.deepEqual(reply.body.result.products.map((product: { id: string }) => product.id), [forro.id], "Vender finds it");
    assert.deepEqual(reply.body.result.products[0].variants.map((variant: { matchedModels: string[] }) => variant.matchedModels), [["Galaxy A37"], ["Galaxy A37"], ["Galaxy A37"]]);
    reply = await call("GET", "/search?q=A36");
    assert.deepEqual(reply.body.result.products[0].variants[0].matchedModels, [], "found by its own name: no «sirve para»");
    reply = await call("GET", `/products/${forro.id}`);
    assert.deepEqual(reply.body.result.product.variants.map((variant: { compatibleModels: unknown[] }) => variant.compatibleModels), Array(3).fill([{ modelId, name: "Galaxy A37", brand: "Samsung", pending: false }]));
    // The brand and the model («Samsung A37»): the search key has no brand of the models; the search reads it apart.
    for (const q of ["Samsung A37", "samsung galaxy a37", "A37 Samsung"]) {
      reply = await call("GET", `/products?q=${encodeURIComponent(q)}`);
      assert.deepEqual(reply.body.result.products.map((product: { id: string }) => product.id), [forro.id], `Inventario: ${q}`);
      assert.deepEqual(reply.body.result.products[0].variants.map((variant: { matchedModels: string[] }) => variant.matchedModels), [["Galaxy A37"], ["Galaxy A37"], ["Galaxy A37"]], q);
      reply = await call("GET", `/search?q=${encodeURIComponent(q)}`);
      assert.deepEqual(reply.body.result.products.map((product: { id: string }) => product.id), [forro.id], `Vender: ${q}`);
    }
    for (const q of ["Motorola A37", "Samsung A99", "Xiaomi Galaxy A37"]) {
      reply = await call("GET", `/search?q=${encodeURIComponent(q)}`);
      assert.deepEqual(reply.body.result.products, [], `nothing for ${q}: the brand and the model go together`);
    }
    reply = await call("GET", `/search?q=${encodeURIComponent("Samsung A37")}`, undefined, other);
    assert.deepEqual(reply.body.result.products, [], "another account");
    passed.push("«A37» and «Samsung A37» in Inventario (list) and in Vender (search) find the forro A36 with «sirve para Galaxy A37»; «Motorola A37» does not; the ficha lists it on each variant");

    // ---- Taking it out and back ----
    const removal = keys();
    reply = await remove(rojo, modelId, owner, removal);
    assert.deepEqual([reply.status, reply.body.result.result.removed, reply.body.result.result.variant.compatibleModels], [200, true, []]);
    const withdrawn = await db.itemCompatibility.findFirstOrThrow({ where: { ownerId: owner, modelId, set: { inventoryItemId: rojo } } });
    assert.deepEqual([withdrawn.status, withdrawn.verifiedAt, withdrawn.verifiedById, withdrawn.reviewReason], ["WITHDRAWN", null, null, "Quitada por el dueño en «También sirve para»."]);
    assert.ok(!(await searchKey(rojo)).includes("a37"), "out of the search key");
    reply = await remove(rojo, modelId, owner, removal);
    assert.deepEqual([reply.status, reply.body.result.idempotent], [200, true]);
    reply = await remove(rojo, modelId);
    assert.deepEqual([reply.status, reply.body.result.result.removed], [200, false], "out already: nothing changes");
    reply = await call("GET", "/search?q=A37");
    assert.deepEqual(reply.body.result.products[0].variants.map((variant: { id: string }) => variant.id).sort(), [negro, azul].sort());
    reply = await add([rojo], { modelId });
    assert.deepEqual([reply.status, reply.body.result.result.added], [200, 1]);
    const back = await db.itemCompatibility.findFirstOrThrow({ where: { id: withdrawn.id } });
    assert.deepEqual([back.status, back.reviewReason, back.verifiedById], ["VERIFIED", null, owner], "the same row comes back verified");
    assert.ok((await searchKey(rojo)).includes("|a37|"));
    reply = await call("GET", `/variants/${rojo}/compatibilities/history`);
    assert.deepEqual(reply.body.result.items.map((item: { action: string; model: string }) => `${item.action} ${item.model}`), ["ADDED Galaxy A37", "REMOVED Galaxy A37", "ADDED Galaxy A37"]);
    reply = await remove(rojo, randomUUID());
    assert.deepEqual([reply.status, reply.body.error], [404, "COMPATIBILITY_NOT_FOUND"]);
    passed.push("Taking it out: WITHDRAWN with its reason, out of the search key and of «A37»; repeated is idempotent; back again it is the same row, VERIFIED; the history keeps the three steps");

    // ---- An old PENDING one (from the old screen) becomes VERIFIED ----
    const brandId = (await db.deviceModel.findUniqueOrThrow({ where: { id: modelId } })).brandId;
    const pending = await db.$transaction(async tx => {
      const model = await tx.deviceModel.create({ data: { ownerId: owner, brandId, createdById: owner, updatedById: owner } });
      await tx.deviceModelName.create({ data: { ownerId: owner, brandId, modelId: model.id, label: "Galaxy A56", normalizedKey: "galaxy a56", isCanonical: true } });
      return model;
    });
    const set = await db.compatibilitySet.findFirstOrThrow({ where: { ownerId: owner, inventoryItemId: azul } });
    await db.itemCompatibility.create({ data: { ownerId: owner, setId: set.id, modelId: pending.id, createdById: owner, updatedById: owner } });
    reply = await call("GET", `/products/${forro.id}`);
    assert.deepEqual(reply.body.result.product.variants[1].compatibleModels.map((model: { name: string; pending: boolean }) => [model.name, model.pending]), [["Galaxy A37", false], ["Galaxy A56", true]], "a pending one is shown «sin confirmar»");
    reply = await add([azul], { modelId: pending.id });
    assert.deepEqual([reply.status, reply.body.result.result.added], [200, 1]);
    assert.equal((await db.itemCompatibility.findFirstOrThrow({ where: { setId: set.id, modelId: pending.id } })).status, "VERIFIED");
    passed.push("An old PENDING compatibility is shown «sin confirmar» in the panel and becomes VERIFIED with «Confirmar» (adding it here)");

    // ---- 100 variants in one operation; 101 refused ----
    const bulk = keys(), start = performance.now(), atBulk = await counts();
    reply = await add(glassIds, { modelId }, owner, bulk);
    timings.add100Ms = Math.round(performance.now() - start);
    assert.deepEqual([reply.status, reply.body.result.result.added, reply.body.result.result.variants.length], [200, 100, 100], JSON.stringify(reply.body).slice(0, 200));
    assert.equal(await db.itemCompatibility.count({ where: { ownerId: owner, modelId, status: "VERIFIED", set: { inventoryItemId: { in: glassIds } } } }), 100);
    assert.ok((await searchKey(glassIds[99]!)).includes("|a37|"));
    const replayStart = performance.now();
    reply = await add(glassIds, { modelId }, owner, bulk);
    timings.replay100Ms = Math.round(performance.now() - replayStart);
    assert.deepEqual([reply.status, reply.body.result.idempotent], [200, true]);
    const afterBulk = await counts();
    assert.deepEqual([afterBulk.rows - atBulk.rows, afterBulk.receipts - atBulk.receipts], [100, 1], "one operation, one receipt");
    reply = await add([...glassIds, extraId], { modelId: pending.id });
    assert.deepEqual([reply.status, reply.body.error, reply.body.max], [400, "COMPATIBILITY_LIMIT", 100]);
    assert.deepEqual(await counts(), afterBulk, "101 writes nothing");
    passed.push("100 variants in one idempotent operation (one receipt); 101 refused with its own message, nothing written");

    // ---- Another account ----
    const atOther = await counts();
    reply = await add([negro], { modelId }, other);
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    reply = await add([negro], { brandName: "Samsung", modelName: "Galaxy A99" }, other);
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    reply = await remove(negro, modelId, other);
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    reply = await call("GET", `/variants/${negro}/compatibilities/history`, undefined, other);
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    const theirs = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro ajeno" }, variants: [{ sku: "AJ-1", attributes: [], price: "1000" }] }, other);
    reply = await add([theirs.body.result.result.variantIds[0]], { modelId }, other);
    assert.deepEqual([reply.status, reply.body.error, reply.body.message], [404, "MODEL_NOT_FOUND", "No encontramos ese modelo. Búscalo de nuevo."], "a model of another account");
    reply = await call("GET", "/search?q=A37", undefined, other);
    assert.deepEqual(reply.body.result.products, []);
    assert.deepEqual(await counts(), atOther, "nothing written for the owner");
    passed.push("Another account: 404 for the owner's variants (adding, removing and the history) and for the owner's model; its search does not see them");

    // ---- The store: by the names of the models, never by SKU ----
    const photo = await db.inventoryItemImage.create({ data: { inventoryItemId: negro, storagePath: `${owner}/inventory/${negro}/${randomUUID()}.png`, isPrimary: true, position: 0 } });
    const fresh = (await call("GET", `/products/${forro.id}`)).body.result.product;
    reply = await call("PATCH", `/products/${forro.id}`, { ...keys(), expectedVersion: fresh.version, primaryImageId: photo.id });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    await remove(rojo, modelId);
    const references = await findStoreReferences(owner, db);
    const page = storePage({ banners: [], logoUrl: null } as never, references, "2026-12-11", path => path);
    const card = page.products.find(product => product.id === forro.id)!;
    assert.ok(card, "the forro is in the store");
    assert.deepEqual(card.modelNames.sort(), ["A37", "Galaxy A37", "Galaxy A56", "Samsung A37", "Samsung Galaxy A37", "Samsung Galaxy A56"]);
    const searchable = (product: typeof card) => [product.name, product.brand, product.description, product.category.name, ...product.variantLabels, ...product.modelNames].join(" ").toLowerCase();
    assert.ok(searchable(card).includes("a37"), "the store finds it by A37");
    for (const q of ["samsung a37", "samsung galaxy a37"]) assert.ok(searchable(card).includes(q), `the store finds it by ${q}`);
    const text = JSON.stringify(page);
    for (const secret of ["FOR-A36", "VID-", modelId, "VERIFIED", "WITHDRAWN", "SELLER_TEST", "searchKey"]) assert.ok(!text.includes(secret), `the store does not send ${secret}`);
    assert.ok(!searchable(card).includes("for-a36"), "never by SKU");
    const detail = productPage((await findStoreReference(owner, forro.id, db))!, "2026-12-11", path => path)!;
    assert.deepEqual(detail.variants.map(variant => [variant.label, variant.compatibleModels]), [["Negro", ["Galaxy A37"]], ["Azul", ["Galaxy A37", "Galaxy A56"]], ["Rojo", []]]);
    assert.ok(!JSON.stringify(detail).includes(modelId));
    // A PENDING one is neither searched nor shown by the store, until it is confirmed.
    const a16 = await db.$transaction(async tx => {
      const model = await tx.deviceModel.create({ data: { ownerId: owner, brandId, createdById: owner, updatedById: owner } });
      await tx.deviceModelName.create({ data: { ownerId: owner, brandId, modelId: model.id, label: "Galaxy A16", normalizedKey: "galaxy a16", isCanonical: true } });
      return model;
    });
    const negroSet = await db.compatibilitySet.findFirstOrThrow({ where: { ownerId: owner, inventoryItemId: negro } });
    await db.itemCompatibility.create({ data: { ownerId: owner, setId: negroSet.id, modelId: a16.id, createdById: owner, updatedById: owner } });
    const storeCard = async () => storePage({ banners: [], logoUrl: null } as never, await findStoreReferences(owner, db), "2026-12-11", path => path).products.find(product => product.id === forro.id)!;
    const storeDetail = async () => productPage((await findStoreReference(owner, forro.id, db))!, "2026-12-11", path => path)!;
    assert.ok(!(await storeCard()).modelNames.some(name => name.includes("A16")), "the store does not search by a pending one");
    assert.deepEqual((await storeDetail()).variants[0]!.compatibleModels, ["Galaxy A37"], "nor shows it");
    reply = await call("GET", "/search?q=A16");
    assert.deepEqual(reply.body.result.products[0].variants.map((variant: { matchedModels: string[] }) => variant.matchedModels), [["Galaxy A16"]], "the panel still finds it");
    reply = await add([negro], { modelId: a16.id });
    assert.deepEqual([reply.status, reply.body.result.result.added, reply.body.result.result.variants[0].compatibleModels.map((model: { pending: boolean }) => model.pending)], [200, 1, [false, false]]);
    assert.ok((await storeCard()).modelNames.includes("Samsung Galaxy A16"), "confirmed: the store searches by it");
    assert.deepEqual((await storeDetail()).variants[0]!.compatibleModels, ["Galaxy A37", "Galaxy A16"]);
    passed.push("The store: the card searches by the names and aliases of the models (also with the brand before them, never SKU, ids nor statuses); only verified ones (a pending one appears once confirmed); the detail shows «También sirve para» per variant");

    console.log(JSON.stringify({ success: true, stages: passed.length, passed, i10Timings: timings }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
