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
    const add = (itemIds: string[], model: object, user = owner, operation = keys()) => call("POST", "/compatibilities", { ...operation, itemIds, model }, user);
    const remove = (itemId: string, modelId: string, user = owner, operation = keys()) => call("POST", `/variants/${itemId}/compatibilities/remove`, { ...operation, modelId }, user);
    const searchKey = async (id: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id }, select: { searchKey: true } })).searchKey ?? "";
    /** I-14: the confirmed models of a variant («También sirve para»). */
    const compatibleOf = (id: string) => db.itemCompatibility.count({ where: { status: "VERIFIED", set: { inventoryItemId: id, retiredAt: null } } });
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
    // C-9b: and the search of its selector gets each model with its alias and its brand.
    assert.deepEqual(detail.variants.map(variant => variant.modelLabels.map(model => [model.name, [...model.labels].sort()])), [
      [["Galaxy A37", ["A37", "Galaxy A37", "Samsung A37", "Samsung Galaxy A37"]]],
      [["Galaxy A37", ["A37", "Galaxy A37", "Samsung A37", "Samsung Galaxy A37"]], ["Galaxy A56", ["Galaxy A56", "Samsung Galaxy A56"]]], []]);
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
    assert.deepEqual((await storeDetail()).variants[0]!.modelLabels.map(model => model.name), ["Galaxy A37"], "nor searches by it inside the page");
    reply = await call("GET", "/search?q=A16");
    assert.deepEqual(reply.body.result.products[0].variants.map((variant: { matchedModels: string[] }) => variant.matchedModels), [["Galaxy A16"]], "the panel still finds it");
    reply = await add([negro], { modelId: a16.id });
    assert.deepEqual([reply.status, reply.body.result.result.added, reply.body.result.result.variants[0].compatibleModels.map((model: { pending: boolean }) => model.pending)], [200, 1, [false, false]]);
    assert.ok((await storeCard()).modelNames.includes("Samsung Galaxy A16"), "confirmed: the store searches by it");
    assert.deepEqual((await storeDetail()).variants[0]!.compatibleModels, ["Galaxy A37", "Galaxy A16"]);
    passed.push("The store: the card searches by the names and aliases of the models (also with the brand before them, never SKU, ids nor statuses); only verified ones (a pending one appears once confirmed); the detail shows «También sirve para» per variant");

    // ---- I-10b (contract 9.16): the models at the creation, in the same operation. An account of its own, so the stages above keep their counts. ----
    const maker = await account("Tercera");
    const state = async () => ({ products: await db.inventoryProduct.count({ where: { ownerId: maker } }), items: await db.inventoryItem.count({ where: { userId: maker } }), movements: await db.inventoryMovement.count({ where: { item: { userId: maker } } }),
      sets: await db.compatibilitySet.count({ where: { ownerId: maker } }), rows: await db.itemCompatibility.count({ where: { ownerId: maker } }), events: await db.compatibilityEvent.count({ where: { ownerId: maker } }),
      receipts: await db.compatibilityOperation.count({ where: { ownerId: maker } }), models: await db.deviceModel.count({ where: { ownerId: maker } }), brands: await db.deviceBrand.count({ where: { ownerId: maker } }) });
    type Named = { modelId: string } | { brandName: string; modelName: string };
    const named = (brandName: string, modelName: string): Named => ({ brandName, modelName });
    const create = (name: string, variants: object[], rest: object = {}, operation = keys()) => call("POST", "/products/quick", { ...operation, product: { name }, variants, ...rest }, maker);
    const line = (sku: string, value: string, compatibleModels?: Named[], rest: object = {}) => ({ sku, attributes: [{ name: "Modelo", value }], price: "25000", cost: "9000", ...(compatibleModels ? { compatibleModels } : {}), ...rest });
    const labels = (product: { variants: { compatibleModels: { name: string; brand: string; pending: boolean }[] }[] }) => product.variants.map(variant => variant.compatibleModels.map(model => `${model.brand} ${model.name}${model.pending ? "?" : ""}`));

    // Own and common models; a new brand and model once, though written with other capitals and accents.
    const firstKeys = keys();
    const firstRows = [line("N-1", "A36", [named("Samsung", "Galaxy A37"), named("Xiaomi", "Redmi Note 12")], { initialStock: 4 }), line("N-2", "A56", [named("SÁMSUNG", "gálaxy a37")]), line("N-3", "A16")];
    reply = await create("Forro nuevo", firstRows, { compatibleModelsForAll: [named("samsung", "Galaxy A57"), named("Samsung", "GALAXY A37")] }, firstKeys);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const made = reply.body.result.result;
    assert.deepEqual(labels(made.product), [["Samsung Galaxy A37", "Xiaomi Redmi Note 12", "Samsung Galaxy A57"], ["Samsung Galaxy A37", "Samsung Galaxy A57"], ["Samsung Galaxy A57", "Samsung Galaxy A37"]]);
    assert.deepEqual([made.compatibilities.added, made.compatibilities.models, made.compatibilities.createdBrands, made.compatibilities.createdModels.map((model: { name: string }) => model.name)], [7, 3, ["Samsung", "Xiaomi"], ["Galaxy A37", "Redmi Note 12", "Galaxy A57"]]);
    const afterFirst = await state();
    assert.deepEqual(afterFirst, { products: 1, items: 3, movements: 1, sets: 3, rows: 7, events: 2 * 2 + 3 * 2 + 3 + 7, receipts: 1, models: 3, brands: 2 });
    const verifiedRows = await db.itemCompatibility.findMany({ where: { ownerId: maker } });
    assert.ok(verifiedRows.every(row => row.status === "VERIFIED" && row.evidenceType === "SELLER_TEST" && row.verifiedById === maker && row.verifiedAt && row.version === 1), "verified by the owner, as in the ficha");
    reply = await call("GET", `/variants/${made.variantIds[1]}/compatibilities/history`, undefined, maker);
    assert.deepEqual(reply.body.result.items.map((item: { action: string; model: string }) => [item.action, item.model]).sort(), [["ADDED", "Galaxy A37"], ["ADDED", "Galaxy A57"]], "the history of the ficha");
    passed.push("I-10b: models per row and for all of them in the creation, verified by the owner with their events; the same model twice (capitals, accents, row and common) counts once; new brands and models created once");

    // «A37» finds the new variants.
    for (const q of ["A37", "samsung a37"]) {
      reply = await call("GET", `/products?q=${encodeURIComponent(q)}`, undefined, maker);
      assert.deepEqual(reply.body.result.products.map((product: { id: string; variants: { matchedModels: string[] }[] }) => [product.id, product.variants.map(variant => variant.matchedModels)]), [[made.product.id, [["Galaxy A37"], ["Galaxy A37"], ["Galaxy A37"]]]], q);
    }
    reply = await call("GET", "/search?q=A37", undefined, maker);
    assert.deepEqual(reply.body.result.products.map((product: { id: string }) => product.id), [made.product.id]);
    passed.push("I-10b: after the creation «A37» and «samsung a37» find the new variants in Inventario, and «A37» in Vender");

    // Idempotency.
    reply = await create("Forro nuevo", firstRows, { compatibleModelsForAll: [named("samsung", "Galaxy A57"), named("Samsung", "GALAXY A37")] }, firstKeys);
    assert.deepEqual([reply.status, reply.body.result.idempotent, reply.body.result.result.variantIds, reply.body.result.result.compatibilities], [200, true, made.variantIds, made.compatibilities]);
    reply = await create("Forro nuevo", firstRows, {}, firstKeys);
    assert.deepEqual([reply.status, reply.body.error], [409, "IDEMPOTENCY_CONFLICT"], "the same operation with other models");
    assert.deepEqual(await state(), afterFirst);
    passed.push("I-10b: a repetition answers the same without writing; the same operation with other models is refused");

    // A wrong model undoes everything: brands, models, variants and entries.
    const ownA37 = made.compatibilities.createdModels[0].modelId as string;
    for (const [bad, code] of [[modelId, "MODEL_NOT_FOUND"], [randomUUID(), "MODEL_NOT_FOUND"]] as const) {
      reply = await create("No queda", [line("X-1", "Uno", [named("Motorola", "G54")], { initialStock: 2 }), line("X-2", "Dos", [{ modelId: ownA37 }, { modelId: bad }])]);
      assert.deepEqual([reply.status, reply.body.error, reply.body.modelIds], [404, code, [bad]]);
      reply = await call("POST", `/products/${made.product.id}/variants/bulk`, { ...keys(), variants: [line("X-3", "Tres", [named("Motorola", "G54")])], compatibleModelsForAll: [{ modelId: bad }] }, maker);
      assert.deepEqual([reply.status, reply.body.error], [404, code]);
    }
    await db.deviceModel.update({ where: { id: made.compatibilities.createdModels[1].modelId }, data: { retiredAt: new Date() } });
    reply = await create("No queda", [line("X-1", "Uno", [named("xiaomi", "redmi note 12"), named("Motorola", "G54")])]);
    assert.deepEqual([reply.status, reply.body.error], [409, "DEVICE_RETIRED"]);
    await db.deviceModel.update({ where: { id: made.compatibilities.createdModels[1].modelId }, data: { retiredAt: null } });
    reply = await create("No queda", [line("X-1", "Uno", Array.from({ length: 27 }, (_, index) => named("Motorola", `G${index}`)))], { compatibleModelsForAll: Array.from({ length: 4 }, (_, index) => named("Motorola", `E${index}`)) });
    assert.deepEqual([reply.status, reply.body.error, reply.body.max], [400, "MODEL_LIMIT", 30], "27 of the row and 4 of all of them");
    assert.match(reply.body.message, /^Máximo 30 modelos por variante/);
    reply = await create("No queda", [line("N-1", "Uno", [named("Motorola", "G54")])]);
    assert.deepEqual([reply.status, reply.body.error], [409, "SKU_TAKEN"]);
    assert.deepEqual(await state(), afterFirst, "nothing created: no product, variant, entry, brand nor model");
    passed.push("I-10b: a model of another account, missing or retired, more than 30 models (own and common) or a taken SKU undo the whole creation, also the brands and models it created");

    // Existing models by id and by name; «Agregar variantes»; names pasted.
    const aliasBrand = (await db.deviceModel.findUniqueOrThrow({ where: { id: ownA37 } })).brandId;
    await db.deviceModelName.create({ data: { ownerId: maker, brandId: aliasBrand, modelId: ownA37, label: "A37", normalizedKey: "a37" } });
    reply = await call("POST", `/products/${made.product.id}/variants/bulk`, { ...keys(), variants: [line("N-4", "A26", [{ modelId: ownA37 }, named("Samsung", "A37")]), line("N-5", "A06")], compatibleModelsForAll: [named("XIAOMI", "Rédmi Note 12")] }, maker);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual([labels(reply.body.result.result.product).slice(3), reply.body.result.result.compatibilities], [[["Samsung Galaxy A37", "Xiaomi Redmi Note 12"], ["Xiaomi Redmi Note 12"]], { added: 3, models: 2, createdModels: [], createdBrands: [] }]);
    reply = await call("POST", "/device-models/resolve", { names: ["SAMSUNG á37", "a37", "Redmi Note 12", "Samsung A99", "G54"] }, maker);
    assert.deepEqual(reply.body.result.rows.map((row: { model: { name: string } | null; proposal: { brand: string; brandExists: boolean } }) => row.model?.name ?? [row.proposal.brand, row.proposal.brandExists]), ["Galaxy A37", "Galaxy A37", "Redmi Note 12", ["Samsung", true], ["", false]]);
    reply = await call("POST", "/device-models/resolve", { names: ["Samsung A37"] }, other);
    assert.equal(reply.body.result.rows[0].model, null, "another account's models are not seen");
    const plain = await create("Sin modelos", [line("P-1", "Uno")]);
    assert.ok(plain.status === 200 && !("compatibilities" in plain.body.result.result), "without models the answer is the earlier one");
    passed.push("I-10b: «Agregar variantes» reuses models by id, name, alias and without accents; the names pasted are recognised (only the account's own); without models the answer does not change");

    // The limit: 100 variants with 30 models each (27 of their own and 3 common; 10 before I-14), 303 new models. 101 refused.
    const big = Array.from({ length: 100 }, (_, index) => line(`B-${index}`, `V${index}`, Array.from({ length: 27 }, (_, at) => (index * 27 + at) % 300).map(model => named(`Marca ${model % 10}`, `M${model}`)), { initialStock: 1 }));
    const usual = Array.from({ length: 100 }, (_, index) => line(`U-${index}`, `V${index}`, Array.from({ length: 4 }, (_, at) => named("Usual", `M${(index + at) % 80}`)), { initialStock: 1 }));
    const usualStart = performance.now();
    reply = await create("Habitual", usual, { compatibleModelsForAll: [named("Usual", "Común")] });
    timings.quickUsualMs = Math.round(performance.now() - usualStart);
    assert.deepEqual([reply.status, reply.body.result?.result.compatibilities?.added], [200, 500]);
    const bigCommon = Array.from({ length: 3 }, (_, at) => named("Común", `C${at}`));
    const begun = performance.now();
    reply = await create("Grande", big, { compatibleModelsForAll: bigCommon });
    timings.quickModelsMs = Math.round(performance.now() - begun);
    assert.deepEqual([reply.status, reply.body.result?.result.compatibilities?.added, reply.body.result?.result.compatibilities?.createdModels.length], [200, 3000, 303], JSON.stringify(reply.body).slice(0, 300));
    assert.ok(timings.quickModelsMs < 20000, `100 variants with 3000 compatibilities: ${timings.quickModelsMs} ms`);
    const beforeMany = await state();
    reply = await create("Pasa", [...big, big[0]!]);
    assert.deepEqual([reply.status, reply.body.error], [400, "VARIANT_LIMIT"]);
    assert.deepEqual(await state(), beforeMany);
    passed.push(`I-10b: 100 variants with 30 models each (3000 compatibilities, 303 new models) in one operation in ${timings.quickModelsMs} ms; 101 variants refused`);

    // ---- I-10c (contract 9.17): one model to every variant of another, in every product. An account of its own. ----
    const shop = await account("Cuarta"), stranger = await account("Quinta");
    type Found = { id: string; name: string; reasons: string[]; product: { id: string; name: string }; category: { name: string } | null; compatibleModels: { modelId: string; name: string }[] };
    const make = async (name: string, values: string[], attribute = "Modelo", extra: object = {}, user = shop) => {
      const answer = await call("POST", "/products/quick", { ...keys(), product: { name, ...extra }, variants: values.map((value, index) => ({ sku: `${name}-${index}`.replace(/[^A-Za-z0-9-]/g, "").toUpperCase(), attributes: [{ name: attribute, value }], price: "20000" })) }, user);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return { id: answer.body.result.result.product.id as string, ids: answer.body.result.result.variantIds as string[] };
    };
    const candidates = async (query: string, user = shop) => {
      const variants: Found[] = []; let page = 1, total = 0, model: { modelId: string | null; name: string; brand: string };
      for (;;) {
        const answer = await call("GET", `/compatibilities/candidates?${query}&page=${page}`, undefined, user);
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
        variants.push(...answer.body.result.variants); ({ total, model } = answer.body.result);
        if (!answer.body.result.hasMore) return { variants, total, model: model!, pages: page };
        page++;
      }
    };
    const shopState = async () => ({ sets: await db.compatibilitySet.count({ where: { ownerId: shop } }), rows: await db.itemCompatibility.count({ where: { ownerId: shop } }), events: await db.compatibilityEvent.count({ where: { ownerId: shop } }),
      receipts: await db.compatibilityOperation.count({ where: { ownerId: shop } }), models: await db.deviceModel.count({ where: { ownerId: shop } }) });
    const names = (rows: Found[]) => rows.map(row => row.name).sort();

    const category = await call("POST", "/categories", { ...keys(), name: "Forros" }, shop);
    const silicone = await make("Forros Silicona", ["A36", "Galaxy A36", "samsung a36", "A 36", "A36s", "A365", "A56"], "Modelo", { categoryId: category.body.result.result.category.id });
    const butterfly = await make("Forro Mariposa Samsung A36", ["Rosado", "Azul"], "Color"), glass56 = await make("Vidrio", ["A56", "Redmi A36"]);
    await make("Forros Silicona", ["A36"], "Modelo", {}, stranger);
    await call("POST", "/products/quick", { ...keys(), product: { name: "Samsung A36", kind: "UNIT" }, variants: [{ sku: "CEL-A36", attributes: [], price: "900000" }] }, shop);
    // A service from before F4-7: the API refuses new ones, so it is written as it was then.
    await makeInventoryV2Repository(db).quickCreateProduct(shop, { ...keys(), product: { name: "Cambio de pantalla A36", kind: "SERVICE" }, variants: [{ sku: "SRV-A36", attributes: [], price: "200000" }] } as never);
    const quiet = await shopState();
    let seen = await candidates("brandName=Samsung&modelName=A36");
    assert.deepEqual(names(seen.variants), ["Forro Mariposa Samsung A36 · Azul", "Forro Mariposa Samsung A36 · Rosado", "Forros Silicona · A 36", "Forros Silicona · A36", "Forros Silicona · Galaxy A36", "Forros Silicona · samsung a36"]);
    assert.ok(seen.variants.every(row => row.reasons.join() === "NAME"));
    assert.deepEqual([seen.model, seen.total, seen.variants.find(row => row.product.id === silicone.id)!.category?.name], [{ modelId: null, name: "A36", brand: "Samsung" }, 6, "Forros"]);
    assert.deepEqual(await shopState(), quiet, "looking for a model that does not exist creates nothing");
    // «Vidrio · A56» already fits the A36 (verified); a pending one does not count.
    reply = await add([glass56.ids[0]!], { brandName: "Samsung", modelName: "A36" }, shop);
    const a36Id = reply.body.result.result.model.modelId as string;
    // I-12: its own model is refused now; one there from before (written as it was then) is still listed with both reasons.
    assert.deepEqual([(await add([silicone.ids[0]!], { modelId: a36Id }, shop)).body.error], ["COMPATIBILITY_OWN_MODEL"]);
    const legacy = await db.compatibilitySet.create({ data: { ownerId: shop, inventoryItemId: silicone.ids[0]!, createdById: shop, updatedById: shop } });
    await db.itemCompatibility.create({ data: { ownerId: shop, setId: legacy.id, modelId: a36Id, createdById: shop, updatedById: shop, status: "VERIFIED", evidenceType: "SELLER_TEST", note: "Agregada por el dueño en «También sirve para».", verifiedAt: new Date(), verifiedById: shop } });
    seen = await candidates(`modelId=${a36Id}`);
    assert.deepEqual(seen.variants.filter(row => row.reasons.includes("COMPATIBLE")).map(row => [row.name, row.reasons]), [["Forros Silicona · A36", ["NAME", "COMPATIBLE"]], ["Vidrio · A56", ["COMPATIBLE"]]]);
    assert.equal(seen.total, 7);
    assert.deepEqual((await candidates("brandName=SAMSUNG&modelName=a36")).model.modelId, a36Id, "the same model by name");
    reply = await call("GET", `/compatibilities/candidates?modelId=${a36Id}`, undefined, stranger);
    assert.deepEqual([reply.status, reply.body.error], [404, "MODEL_NOT_FOUND"]);
    assert.deepEqual((await candidates("brandName=Samsung&modelName=A36", stranger)).total, 1, "each account its own");
    passed.push("I-10c candidates: by name (with or without brand and spaces, the model in the variant or in the product) and by a verified compatibility, with their reason; not «A36s», «A365», «Redmi A36», phones with IMEI, services nor another account's; a read that creates nothing");

    // «A36 5G»: in the list with its own reason; not once the account has that model.
    const fast = await make("Vidrio 5G", ["A36 5G", "A36 4G"]);
    seen = await candidates(`modelId=${a36Id}`);
    assert.deepEqual([seen.total, seen.variants.find(row => row.id === fast.ids[0])?.reasons, seen.variants.some(row => row.id === fast.ids[1])], [8, ["NAME_5G"], false]);
    assert.equal((await add([glass56.ids[1]!], { brandName: "Samsung", modelName: "Galaxy A36 5G" }, shop)).status, 200);
    seen = await candidates(`modelId=${a36Id}`);
    assert.deepEqual([seen.total, seen.variants.some(row => row.id === fast.ids[0])], [7, false]);
    assert.deepEqual((await candidates("brandName=Samsung&modelName=A36%205G")).variants.filter(row => row.reasons.includes("NAME")).map(row => row.id), [fast.ids[0]]);
    passed.push("I-10c: «A36 5G» is listed for the A36 with its own reason, and no longer once the account has the model «A36 5G»");

    // 250 variants in 3 batches of 100, 100 and 50 with their own keys; cut after the second one (its answer lost) and resumed.
    const many: string[] = [];
    for (let n = 0; n < 5; n++) many.push(...(await make(`Forro diseño ${n}`, Array.from({ length: 50 }, (_, index) => `A36 ${["Negro", "Azul", "Rojo", "Verde", "Gris"][index % 5]} ${index}`))).ids);
    seen = await candidates(`modelId=${a36Id}`);
    assert.deepEqual([seen.total, seen.pages, new Set(seen.variants.map(row => row.id)).size], [257, 2, 257]);
    const readStart = performance.now(); await candidates(`modelId=${a36Id}`); timings.candidates257Ms = Math.round(performance.now() - readStart);
    const already = many.slice(0, 3);
    assert.equal((await add(already, { brandName: "Samsung", modelName: "A37" }, shop)).status, 200);
    const a37Id = (await db.deviceModelName.findFirstOrThrow({ where: { ownerId: shop, label: "A37" } })).modelId;
    const unticked = many.slice(-2), chosen = [...many.slice(0, -2), silicone.ids[1]!, butterfly.ids[0]!], batches = [chosen.slice(0, 100), chosen.slice(100, 200), chosen.slice(200)].map(itemIds => ({ itemIds, operation: keys() }));
    assert.deepEqual(batches.map(batch => batch.itemIds.length), [100, 100, 50]);
    const apply = (batch: { itemIds: string[]; operation: object }, user = shop) => call("POST", "/compatibilities", { ...batch.operation, requestId: randomUUID(), itemIds: batch.itemIds, model: { modelId: a37Id }, skipOverLimit: true }, user);
    const applyStart = performance.now(), done: { added: number; alreadyThere: number; overLimit: string[] }[] = [], times: number[] = [];
    for (const batch of batches.slice(0, 2)) { const at = performance.now(); const answer = await apply(batch); times.push(Math.round(performance.now() - at)); assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300)); done.push(answer.body.result.result); }
    const cut = await shopState();
    const again = await apply(batches[1]!);
    assert.deepEqual([again.status, again.body.result.idempotent, again.body.result.result.added], [200, true, 100]); assert.deepEqual(await shopState(), cut, "the batch whose answer was lost is not applied twice");
    { const at = performance.now(); const answer = await apply(batches[2]!); times.push(Math.round(performance.now() - at)); done.push(answer.body.result.result); }
    timings.apply250Ms = Math.round(performance.now() - applyStart); timings.apply250BatchMaxMs = Math.max(...times);
    assert.deepEqual([done.map(part => part.added), done.map(part => part.alreadyThere), done.flatMap(part => part.overLimit)], [[97, 100, 50], [3, 0, 0], []]);
    assert.equal(await db.itemCompatibility.count({ where: { ownerId: shop, modelId: a37Id } }), 250, "one per variant");
    // From the start with other keys (another tab): nothing is duplicated either.
    const full = await shopState();
    assert.deepEqual([(await apply({ itemIds: batches[0]!.itemIds, operation: keys() })).body.result.result.alreadyThere, (await shopState()).rows], [100, full.rows]);
    passed.push(`I-10c: 250 variants in 3 batches in ${timings.apply250Ms} ms (the slowest ${timings.apply250BatchMaxMs} ms), cut and resumed without duplicates; 3 already had it`);

    // «A37» finds every chosen variant and none of the unticked ones.
    const found = new Set<string>();
    for (let page = 1; ; page++) {
      const answer = await call("GET", `/products?q=A37&page=${page}`, undefined, shop);
      for (const product of answer.body.result.products) for (const variant of product.variants) if (variant.matchedModels.length) found.add(variant.id);
      if (!answer.body.result.hasMore) break;
    }
    assert.deepEqual([...found].sort(), [...chosen].sort());
    for (const id of unticked) assert.ok(!(await searchKey(id)).includes("a37"), "an unticked one does not have it");
    passed.push("I-10c: «A37» finds the 250 chosen variants and none of the unticked ones");

    // I-14: the limit of 30 per variant (10 before, and none in the ficha): from the ficha the 30th fits and the 31st is refused with nothing
    // written, also when it goes with another variant; «Compatibilidades por modelo» leaves the full one as it was. And another account's variant.
    for (let n = 0; n < 28; n++) assert.equal((await add([silicone.ids[0]!], { brandName: "Motorola", modelName: `G${n}` }, shop)).status, 200);
    reply = await add([silicone.ids[0]!], { brandName: "Motorola", modelName: "G28" }, shop);
    assert.deepEqual([reply.status, reply.body.result.result.added], [200, 1], "the 30th model fits in the ficha");
    assert.equal((await compatibleOf(silicone.ids[0]!)), 30);
    const secondBefore = await compatibleOf(silicone.ids[2]!);
    for (const itemIds of [[silicone.ids[0]!], [silicone.ids[2]!, silicone.ids[0]!]]) {
      reply = await add(itemIds, { brandName: "Motorola", modelName: "G29" }, shop);
      assert.deepEqual([reply.status, reply.body.error, reply.body.max, reply.body.itemIds], [409, "VARIANT_MODELS_FULL", 30, [silicone.ids[0]]], JSON.stringify(reply.body).slice(0, 300));
      assert.match(reply.body.message, /^Máximo 30 modelos por variante\./);
    }
    assert.deepEqual([await compatibleOf(silicone.ids[0]!), await compatibleOf(silicone.ids[2]!)], [30, secondBefore], "the 31st is refused in the ficha and nothing is written");
    assert.equal(await db.deviceModel.count({ where: { ownerId: shop, names: { some: { label: "G29" } } } }), 0, "not even the new model");
    reply = await add([silicone.ids[0]!], { brandName: "Motorola", modelName: "G0" }, shop);
    assert.deepEqual([reply.status, reply.body.result.result.alreadyThere], [200, 1], "one it already has is not one more");
    reply = await apply({ itemIds: [silicone.ids[0]!, silicone.ids[2]!, many[0]!], operation: keys() });
    assert.deepEqual([reply.body.result.result.added, reply.body.result.result.alreadyThere, reply.body.result.result.overLimit], [1, 1, [silicone.ids[0]]], "one with 30 stays as it was: the 31st is refused");
    assert.equal((await compatibleOf(silicone.ids[0]!)), 30);
    reply = await call("POST", "/compatibilities", { ...keys(), itemIds: [silicone.ids[0]!], model: { modelId: a36Id }, skipOverLimit: true }, shop);
    // I-12: it is of the A36 by its name, so it is named in ownModel (before, «already there»); never «over the limit».
    assert.deepEqual([reply.body.result.result.alreadyThere, reply.body.result.result.overLimit, reply.body.result.result.ownModel], [0, [], [silicone.ids[0]]], "full, but it is of that model");
    const strange = (await candidates("brandName=Samsung&modelName=A36", stranger)).variants[0]!.id, closed = await shopState();
    reply = await apply({ itemIds: [silicone.ids[3]!, strange], operation: keys() });
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    assert.deepEqual([await shopState(), await db.itemCompatibility.count({ where: { ownerId: stranger } })], [closed, 0], "nothing of that batch");
    passed.push("I-14: from the ficha the 30th model fits and the 31st is refused with «Máximo 30 modelos por variante» and nothing written, also next to another variant");
    passed.push("I-10c: a variant with 30 models stays as it was and is named; one of another account refuses its whole batch with 404");

    // ---- I-10d (contract 9.18): one model out of many variants. ----
    const holders = async (query: string, user = shop) => candidates(`${query}&having=true`, user), takeOut = (itemIds: string[], modelId: string, operation = keys(), user = shop) => call("POST", "/compatibilities/remove", { ...operation, requestId: randomUUID(), itemIds, modelId }, user);
    const pendingItem = silicone.ids[5]!, rest = { silicone: silicone.ids[2]! };
    assert.equal((await add([pendingItem], { modelId: a37Id }, shop)).status, 200);
    await db.itemCompatibility.updateMany({ where: { ownerId: shop, modelId: a37Id, set: { inventoryItemId: pendingItem } }, data: { status: "PENDING", evidenceType: null, note: null, verifiedAt: null, verifiedById: null } });
    const having = await holders(`modelId=${a37Id}`), holding = await db.itemCompatibility.findMany({ where: { ownerId: shop, modelId: a37Id, status: { in: ["PENDING", "VERIFIED"] } }, select: { set: { select: { inventoryItemId: true } } } });
    assert.deepEqual(having.variants.map(row => row.id).sort(), holding.map(row => row.set.inventoryItemId).sort());
    assert.deepEqual([having.total, having.pages, having.variants.find(row => row.id === pendingItem)?.reasons, having.variants.every(row => row.compatibleModels.some(entry => entry.modelId === a37Id))], [252, 2, [], true]);
    assert.equal((await holders("brandName=Samsung&modelName=A37")).total, 252, "by name"); assert.equal((await holders("brandName=Nokia&modelName=3310")).total, 0, "a model the account does not have");
    reply = await call("GET", `/compatibilities/candidates?modelId=${a37Id}&having=true`, undefined, stranger); assert.deepEqual([reply.status, reply.body.error], [404, "MODEL_NOT_FOUND"]);

    const intact = await shopState(), foreign = (await candidates("brandName=Samsung&modelName=A36", stranger)).variants[0]!.id;
    for (const [ids, modelId, user, code] of [[[many[0]!, foreign], a37Id, shop, "VARIANT_NOT_FOUND"], [[foreign], a37Id, stranger, "MODEL_NOT_FOUND"], [[many[0]!], randomUUID(), shop, "MODEL_NOT_FOUND"]] as const) {
      reply = await takeOut([...ids], modelId, keys(), user); assert.deepEqual([reply.status, reply.body.error], [404, code]);
    }
    assert.deepEqual(await shopState(), intact, "nothing of those batches");
    passed.push("I-10d: the variants that have a model, «sin confirmar» too; another account's variant or model refuses the whole batch with 404");

    const others = async () => (await db.itemCompatibility.findMany({ where: { ownerId: shop, modelId: { not: a37Id } }, orderBy: { id: "asc" }, select: { id: true, version: true, status: true } }));
    const before37 = await others(), kept = [many[0]!, rest.silicone], out = having.variants.map(row => row.id).filter(id => !kept.includes(id)), parts = [out.slice(0, 100), out.slice(100, 200), out.slice(200)].map(ids => ({ ids, operation: keys() }));
    const takenMs: number[] = [], takeStart = performance.now(), taken: { removed: number; notThere: string[] }[] = [];
    for (const part of parts.slice(0, 2)) { const at = performance.now(), answer = await takeOut(part.ids, a37Id, part.operation); takenMs.push(Math.round(performance.now() - at)); assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300)); taken.push(answer.body.result.result); }
    const halfway = await shopState(), replayed = await takeOut(parts[1]!.ids, a37Id, parts[1]!.operation);
    assert.deepEqual([replayed.status, replayed.body.result.idempotent, replayed.body.result.result.removed], [200, true, 100]); assert.deepEqual(await shopState(), halfway, "the batch whose answer was lost is not applied twice");
    // Meanwhile one of the last batch was taken out in its ficha.
    assert.equal((await call("POST", `/variants/${parts[2]!.ids[0]}/compatibilities/remove`, { ...keys(), modelId: a37Id }, shop)).status, 200);
    { const at = performance.now(), answer = await takeOut(parts[2]!.ids, a37Id, parts[2]!.operation); takenMs.push(Math.round(performance.now() - at)); taken.push(answer.body.result.result); }
    timings.remove250Ms = Math.round(performance.now() - takeStart); timings.remove250BatchMaxMs = Math.max(...takenMs);
    assert.deepEqual([taken.map(part => part.removed), taken.flatMap(part => part.notThere)], [[100, 100, 49], [parts[2]!.ids[0]]]);
    assert.deepEqual((await holders(`modelId=${a37Id}`)).variants.map(row => row.id).sort(), [...kept].sort(), "only the unticked ones keep it");
    assert.deepEqual(await others(), before37, "the other models stay as they were");
    for (const id of [out[0]!, out.at(-1)!]) assert.ok(!(await searchKey(id)).includes("a37"), "the search no longer finds it"); assert.ok((await searchKey(kept[0]!)).includes("a37"));
    const history = await call("GET", `/variants/${out[0]}/compatibilities/history`, undefined, shop); assert.deepEqual([history.body.result.items[0].action, history.body.result.items[0].model], ["REMOVED", "A37"]);
    // Put back with the bulk action: the same rows, verified again.
    const count = (await shopState()).rows; assert.equal((await add(out.slice(0, 100), { modelId: a37Id }, shop)).body.result.result.added, 100); assert.equal((await shopState()).rows, count);
    passed.push(`I-10d: a model out of 250 variants in 3 batches in ${timings.remove250Ms} ms (the slowest ${timings.remove250BatchMaxMs} ms), cut and resumed; one that no longer had it is named; the unticked ones and the other models stay; the history says so and it can be added again`);

    console.log(JSON.stringify({ success: true, stages: passed.length, passed, i10Timings: timings }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
