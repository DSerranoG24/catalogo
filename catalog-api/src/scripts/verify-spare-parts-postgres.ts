import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Repuestos F4-3 (docs/service-contract.md, 19), on the real HTTP application and PostgreSQL with every migration and a Storage double: a spare
 * part with stock, price and photo is in no list but its own; its use in an order, its return and what happens when the order ends; the move
 * between Inventario and Repuestos; the sheet; and the figures of Inicio. Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-spare-parts-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("spare_parts").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: "tienda", whatsappPhone: "+573000000000" } });
      return { id: user.id, publicId: catalog.publicId, catalogId: catalog.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, path: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, path: string, body?: object, who = owner) => { const answer = await call(method, path, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${path} ${answer.status} ${answer.text}`); const result = answer.body.result ?? answer.body; return result.result ? { ...result.result, idempotent: result.idempotent } : result; };
    const refused = async (path: string, body: object, status: number, code: string, who = owner) => { const answer = await call("POST", path, body, who); assert.deepEqual([answer.status, answer.body.error], [status, code], `${path} ${answer.text}`); assert.ok(/ /.test(answer.body.message) && !/_/.test(answer.body.message), answer.body.message); return answer.body; };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const photo = async (itemId: string) => { const path = `${owner.id}/inventory/${itemId}/${randomUUID()}.png`; storage.objects.add(path); await db.inventoryItemImage.create({ data: { inventoryItemId: itemId, storagePath: path, isPrimary: true } }); };
    const modelOf = (brand: string, model: string) => db.$transaction(async tx => {
      const who = { ownerId: owner.id, createdById: owner.id, updatedById: owner.id }, known = await tx.deviceBrandName.findFirst({ where: { ownerId: owner.id, normalizedKey: brand.toLowerCase() } });
      const brandId = known?.brandId ?? (await tx.deviceBrand.create({ data: who })).id;
      if (!known) await tx.deviceBrandName.create({ data: { ownerId: owner.id, brandId, label: brand, normalizedKey: brand.toLowerCase(), isCanonical: true } });
      const { id } = await tx.deviceModel.create({ data: { ...who, brandId } });
      await tx.deviceModelName.create({ data: { ownerId: owner.id, brandId, modelId: id, label: model, normalizedKey: model.toLowerCase().replace(/ /g, ""), isCanonical: true } });
      return id;
    });
    const a36 = await modelOf("Samsung", "A36"), a37 = await modelOf("Samsung", "A37");
    const quick = async (name: string, variants: object[], extra: object = {}, who = owner) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name, ...extra }, variants: variants.map(entry => ({ sku: `S-${randomUUID().slice(0, 8)}`, ...entry })) }, who)).product;
    /** A service from before F4-7 (the API refuses new ones): written with the repository, as it was then. */
    const oldService = async (name: string) => { const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js"), { quickCreateSchema } = await import("../schemas/inventory-v2.schema.js"); const answer = await makeInventoryV2Repository(db).quickCreateProduct(owner.id, quickCreateSchema.parse({ ...op(), product: { name, kind: "SERVICE" }, variants: [{ sku: `S-${randomUUID().slice(0, 8)}`, attributes: [], price: "1000" }] })) as { result?: { product: { id: string } }; product?: { id: string } }; return db.inventoryProduct.findUniqueOrThrow({ where: { id: (answer.result?.product ?? answer.product)!.id } }); };
    const row = (value: string, data: object = {}) => ({ attributes: [{ name: "Modelo", value }], ...data });
    const stockOf = async (itemId: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId } })).stock;
    const ledger = async () => { const [wrong] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id), 0)`; assert.equal(wrong!.n, 0); };
    let screen: Json, forro: Json, screenItem = "";

    await check("Create: parts with the quick list: marked, without price even if one is sent, the cost kept and the stock in its movement", async () => {
      forro = await quick("Forro silicona", [row("Samsung A36", { price: "25000", cost: "9000", initialStock: 5 })]); await photo(forro.variants[0].id);
      screen = await quick("Pantalla", [row("Samsung A36", { price: "0", cost: "95000", initialStock: 3, minimumStock: 1, compatibleModels: [{ modelId: a37 }] }), row("iPhone 13", { initialStock: 0, minimumStock: 2 })], { internalUse: true });
      screenItem = screen.variants[0].id;
      assert.deepEqual([screen.internalUse, forro.internalUse, screen.variants[0].price, screen.variants[0].cost, screen.variants[0].stock], [true, false, "0", "95000", 3]);
      const priced = await quick("Pin de carga", [row("A36", { price: "40000", cost: "8000" })], { internalUse: true }); assert.equal(priced.variants[0].price, "0", "the price sent is not kept");
      await refused("/inventory/products/quick", { ...op(), product: { name: "Equipo", kind: "UNIT", internalUse: true }, variants: [{ sku: "EQ", ...row("A36") }] }, 400, "INVALID_INVENTORY_INPUT");
    });

    await check("Exclusion: with stock, a price and a photo, a part is in no list, figure, card, search, store nor sale; only in Repuestos", async () => {
      // The worst case: one that was a product with price and photo, featured, with an order and a saved ticket.
      const moved = await quick("Batería vendible", [row("A36", { price: "70000", cost: "30000", initialStock: 4 })]), itemId = moved.variants[0].id; await photo(itemId);
      await db.inventoryProduct.update({ where: { id: moved.id }, data: { featuredAt: new Date() } });
      const buyer = { customerName: "Cliente de prueba", customerPhone: "3001234567", customerAddress: "Calle 10 # 20-30", consent: true };
      const inStore = await call("GET", `/public/catalogs/${owner.publicId}`); assert.ok(inStore.text.includes("Batería vendible") && inStore.text.includes("Forro silicona"), inStore.text.slice(0, 300));
      const draft = (await ok("POST", "/sales", op())); const sale = draft.sale ?? draft;
      const saved = await ok("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: itemId, quantity: 1, unitDiscount: "0" }] }), savedSale = saved.sale ?? saved;
      const version = (await db.inventoryProduct.findUniqueOrThrow({ where: { id: moved.id } })).version;
      const asked = await refused(`/inventory/products/${moved.id}/internal-use`, { ...op(), expectedVersion: version, internalUse: true }, 409, "PRODUCT_MOVE_CONFIRM"); assert.equal(asked.details?.impact?.drafts ?? asked.impact?.drafts, 1, JSON.stringify(asked));
      const { product } = await ok("POST", `/inventory/products/${moved.id}/internal-use`, { ...op(), expectedVersion: version, internalUse: true, accept: true });
      assert.deepEqual([product.internalUse, (await db.inventoryProduct.findUniqueOrThrow({ where: { id: moved.id } })).featuredAt], [true, null]);
      const places = ["/inventory/products", "/inventory/products?status=all", "/inventory/products?q=bateria", "/inventory/products?lowStock=true", "/inventory/search?q=bateria", "/inventory/search?q=pantalla", "/inventory/search?q=a37", "/inventory/export?format=csv",
        "/store/products", "/store/products?q=bateria", "/store/featured", "/store/preview", "/dashboard/summary?days=7", `/public/catalogs/${owner.publicId}`, `/public/catalogs/${owner.publicId}?q=bateria`];
      for (const path of places) { const answer = await call("GET", path); assert.equal(answer.status, 200, `${path} ${answer.text.slice(0, 200)}`); assert.ok(!/Bater|Pantalla|Pin de carga/.test(answer.text), `${path} shows a spare part`); }
      assert.equal((await call("GET", `/public/catalogs/${owner.publicId}/products/${moved.id}`)).status, 404);
      const ordered = await call("POST", `/public/catalogs/${owner.publicId}/quote`, { items: [{ inventoryItemId: itemId, quantity: 1, unitPrice: "70000" }] }); assert.ok(!ordered.text.includes("Batería") , ordered.text);
      assert.notEqual((await call("POST", `/public/catalogs/${owner.publicId}/orders`, { ...buyer, operationId: randomUUID(), items: [{ inventoryItemId: itemId, quantity: 1 }] })).status, 201);
      // The figures: Inventario counts only the case; Repuestos only the parts.
      const goods = await ok("GET", "/inventory/summary"), parts = await ok("GET", "/inventory/summary?section=parts");
      assert.deepEqual([goods.products, goods.valueAtCost, goods.outOfStock, parts.products, parts.valueAtCost, parts.outOfStock], [1, "45000", 0, 3, "405000", 2]);
      const listed = await ok("GET", "/inventory/products?section=parts"); assert.deepEqual(listed.products.map((entry: Json) => entry.name).sort(), ["Batería vendible", "Pantalla", "Pin de carga"]);
      // The search of Repuestos finds it by a model it also fits.
      assert.deepEqual((await ok("GET", "/inventory/search?q=a37&section=parts")).products.map((entry: Json) => entry.name), ["Pantalla"]);
      assert.deepEqual((await ok("GET", "/inventory/products?q=samsung%20a37&section=parts")).products.map((entry: Json) => entry.name), ["Pantalla"]);
      // The ticket saved before cannot be confirmed, nor a new one take it.
      await refused(`/sales/${sale.id}/confirm`, { ...op(), payments: [], expectedVersion: savedSale.version }, 409, "PART_NOT_SELLABLE");
      const again = await call("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: savedSale.version, lines: [{ inventoryItemId: screenItem, quantity: 1, unitDiscount: "0" }] }); assert.deepEqual([again.status, again.body.error], [409, "PART_NOT_SELLABLE"], again.text);
      assert.equal(await stockOf(itemId), 4);
    });

    await check("Inicio: a service is not out of stock, and neither is a part nor an archived product; an active product is", async () => {
      const outOf = async () => (await ok("GET", "/dashboard/summary?days=7")).attention.outOfStockCount as number;
      assert.equal(await outOf(), 0);
      // A service from before F4-7 (the API refuses new ones): written as it was then.
      const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js"), { quickCreateSchema } = await import("../schemas/inventory-v2.schema.js");
      await makeInventoryV2Repository(db).quickCreateProduct(owner.id, quickCreateSchema.parse({ ...op(), product: { name: "Cambio de pantalla", kind: "SERVICE" }, variants: [{ sku: "S-SERV", attributes: [], price: "80000" }] }));
      assert.equal(await outOf(), 0, "a service");
      await quick("Flex", [row("A36")], { internalUse: true }); assert.equal(await outOf(), 0, "a part");
      await quick("Cable", [{ price: "15000" }]); assert.equal(await outOf(), 1, "a product");
      const old = await quick("Cable viejo", [{ price: "9000" }]); assert.equal(await outOf(), 2, "another product");
      await ok("POST", `/inventory/products/${old.id}/archive`, { ...op(), expectedVersion: old.version }); assert.equal(await outOf(), 1, "archived");
      // F4-4: the same with «Stock bajo».
      const low = async () => (await ok("GET", "/dashboard/summary?days=7")).attention.lowStockCount as number, before = await low();
      const scarce = await quick("Vidrio templado", [{ price: "9000" }]), { id } = scarce.variants[0]; const left = (stock: number) => db.inventoryItem.update({ where: { id }, data: { stock, minimumStock: 3 } });
      await left(1); assert.equal(await low(), before + 1, "one left of three"); await left(0);
      await ok("POST", `/inventory/products/${scarce.id}/archive`, { ...op(), expectedVersion: (await db.inventoryProduct.findUniqueOrThrow({ where: { id: scarce.id } })).version }); 
      // Archiving needs no stock; a cancelled sale can put a unit back later.
      await left(1); assert.deepEqual([await low(), await outOf()], [before, 1], "archived"); await left(0);
    });

    await check("Entry with its cost: adds stock, averaged into the cost since F2c-2b; only for parts", async () => {
      const body = { ...op(), quantity: 2, unitCost: "100000", reason: "Compra de pantallas" }, entry = await ok("POST", `/inventory/variants/${screenItem}/part-entries`, body);
      assert.deepEqual([entry.variant.stock, entry.variant.cost, entry.variant.price], [5, "97000", "0"]);
      assert.ok((await ok("POST", `/inventory/variants/${screenItem}/part-entries`, { ...body, requestId: randomUUID() })).idempotent); assert.equal(await stockOf(screenItem), 5);
      await refused(`/inventory/variants/${forro.variants[0].id}/part-entries`, { ...body, ...op() }, 409, "PART_REQUIRED"); await refused(`/inventory/variants/${screenItem}/part-entries`, { ...body, ...op() }, 404, "VARIANT_NOT_FOUND", other);
    });

    const orderVersion = async (id: string) => (await db.serviceOrder.findUniqueOrThrow({ where: { id } })).version;
    const step = async (id: string, path: string, data: object = {}) => (await ok("POST", `/service-orders/${id}/${path}`, { ...op(), expectedVersion: await orderVersion(id), ...data })).order;
    const newOrder = async (data: object = {}) => (await ok("POST", "/service-orders", { ...op(), type: "REPAIR", device: { modelId: a37 }, reportedFault: "No enciende", customer: { fullName: "Ana Ruiz", phone: "3001234567" }, ...data })).order;
    const use = async (id: string, itemId: string, quantity: number) => step(id, "parts", { itemId, quantity });

    await check("Options of an order: without a text, what fits its model; with one, every part, the ones that fit first", async () => {
      const order = await newOrder(), options = async (q = "") => (await ok("GET", `/service-orders/${order.id}/part-options?q=${encodeURIComponent(q)}`)).parts;
      assert.deepEqual((await options()).map((part: Json) => [part.name, part.fitsDevice, part.unitCost]), [["Pantalla · Samsung A36", "COMPATIBLE", "97000"]]);
      assert.deepEqual((await options("pantalla")).map((part: Json) => [part.name, part.fitsDevice]), [["Pantalla · Samsung A36", "COMPATIBLE"], ["Pantalla · iPhone 13", null]]);
      assert.deepEqual(await options("forro"), [], "a product of Inventario is not offered"); assert.equal((await call("GET", `/service-orders/${order.id}/part-options`, undefined, other)).status, 404);
    });

    await check("Use: takes the stock, its movement linked to the order, the cost copied; once per operation; version, stock, account and state", async () => {
      const order = await newOrder(), path = `/service-orders/${order.id}/parts`, body = { ...op(), expectedVersion: 1, itemId: screenItem, quantity: 2 };
      const used = (await ok("POST", path, body)).order; assert.equal(await stockOf(screenItem), 3);
      assert.ok(used.version > 1, "another tab has to read it again"); assert.deepEqual(used.parts.map((part: Json) => [part.name, part.quantity, part.unitCost, part.amount, part.status]), [["Pantalla · Samsung A36", 2, "97000", "194000", "USED"]]);
      assert.deepEqual([used.costs, used.provisionalProfit], [{ parts: "194000", products: "0", colleague: "0", total: "194000", withoutCost: 0 }, null], "without a price there is no profit yet");
      const movement = await db.inventoryMovement.findFirstOrThrow({ where: { serviceOrderId: order.id } }); assert.deepEqual([movement.type, movement.delta, movement.origin, movement.serviceOrderCostId, movement.reason], ["OUT", -2, "SERVICE_ORDER", used.parts[0].id, `Repuesto usado en ${order.code}`]);
      const again = await ok("POST", path, { ...body, requestId: randomUUID() }); assert.ok(again.idempotent); assert.equal(await stockOf(screenItem), 3);
      await refused(path, { ...body, quantity: 1 }, 409, "IDEMPOTENCY_CONFLICT"); await refused(path, { ...body, ...op() }, 409, "SERVICE_VERSION_CONFLICT");
      const expectedVersion = used.version, short = await refused(path, { ...op(), expectedVersion, itemId: screenItem, quantity: 4 }, 409, "SERVICE_PART_STOCK"); assert.match(short.message, /Solo hay 3/);
      await refused(path, { ...op(), expectedVersion, itemId: forro.variants[0].id, quantity: 1 }, 409, "SERVICE_PART_REQUIRED");
      const foreign = await quick("Pantalla ajena", [row("A36", { cost: "1", price: "0", initialStock: 1 })], { internalUse: true }, other); await refused(path, { ...op(), expectedVersion, itemId: foreign.variants[0].id, quantity: 1 }, 404, "SERVICE_PART_NOT_FOUND");
      await refused(path, { ...op(), expectedVersion, itemId: screenItem, quantity: 1 }, 404, "SERVICE_ORDER_NOT_FOUND", other);
      // The cost of the day: a later change of the reference does not touch it. The profit follows the price.
      await ok("POST", `/inventory/variants/${screenItem}/part-entries`, { ...op(), quantity: 1, unitCost: "120000", reason: "Otra compra" });
      await step(order.id, "diagnose"); const quoted = await step(order.id, "quote", { repairPrice: "350000" }); assert.deepEqual([quoted.costs.total, quoted.provisionalProfit], ["194000", "156000"]);
      await step(order.id, "approve", { method: "CALL" }); await step(order.id, "start"); await step(order.id, "ready");
      await refused(path, { ...op(), expectedVersion: await orderVersion(order.id), itemId: screenItem, quantity: 1 }, 409, "SERVICE_PART_READY");
      const receipts = JSON.stringify(await db.compatibilityOperation.findMany({ where: { ownerId: owner.id } })); assert.ok(!/Ana|300123|enciende/.test(receipts)); await ledger();
    });

    await check("Return one not installed: the opposite movement, the cost out of the order and its row as it was; only once", async () => {
      const order = await newOrder(), before = await stockOf(screenItem), used = await use(order.id, screenItem, 1), costId = used.parts[0].id;
      const path = `/service-orders/${order.id}/parts/${costId}/return`, body = { ...op(), expectedVersion: used.version, reason: "No era la pantalla" };
      const back = (await ok("POST", path, body)).order; assert.equal(await stockOf(screenItem), before);
      assert.deepEqual([back.parts[0].status, back.parts[0].returnReason, back.parts[0].amount, back.costs.total], ["RETURNED", "No era la pantalla", "102750", "0"]);
      const moves = await db.inventoryMovement.findMany({ where: { serviceOrderCostId: costId }, orderBy: { createdAt: "asc" } }); assert.deepEqual(moves.map(entry => [entry.type, entry.delta, entry.serviceOrderId]), [["OUT", -1, order.id], ["IN", 1, order.id]]);
      assert.ok((await ok("POST", path, { ...body, requestId: randomUUID() })).idempotent); await refused(path, { ...body, ...op(), expectedVersion: back.version }, 409, "SERVICE_PART_RETURNED");
      await refused(`/service-orders/${order.id}/parts/${randomUUID()}/return`, { ...body, ...op(), expectedVersion: back.version }, 404, "SERVICE_PART_NOT_FOUND");
      await step(order.id, "cancel", { reason: "Se arrepintió" }); await ledger(); // nothing left to decide
    });

    await check("Cancel and reject with parts: the API gives the list and each one is decided; nothing changes before", async () => {
      const order = await newOrder(); await use(order.id, screenItem, 1); const two = await use(order.id, screenItem, 2), before = await stockOf(screenItem), version = two.version, path = `/service-orders/${order.id}/cancel`, [first, second] = two.parts;
      const pending = await refused(path, { ...op(), expectedVersion: version, reason: "Se arrepintió" }, 409, "SERVICE_PARTS_PENDING"), list = pending.details?.parts ?? pending.parts;
      assert.deepEqual(list.map((part: Json) => [part.costId, part.quantity]).sort(), [[first.id, 1], [second.id, 2]].sort());
      await refused(path, { ...op(), expectedVersion: version, reason: "Se arrepintió", parts: [{ costId: first.id, decision: "RETURN" }] }, 409, "SERVICE_PARTS_PENDING"); assert.equal(await stockOf(screenItem), before);
      await refused(path, { ...op(), expectedVersion: version, reason: "Se arrepintió", parts: [{ costId: randomUUID(), decision: "RETURN" }] }, 409, "SERVICE_PARTS_CHANGED");
      const ended = await step(order.id, "cancel", { reason: "Se arrepintió", parts: [{ costId: first.id, decision: "INSTALLED" }, { costId: second.id, decision: "RETURN" }] });
      assert.deepEqual([ended.status, ended.parts.map((part: Json) => part.status), ended.costs.total, await stockOf(screenItem)], ["CANCELLED", ["INSTALLED", "RETURNED"], "102750", before + 2]);
      const rejected = await newOrder({ diagnosticPrice: "20000" }); await step(rejected.id, "diagnose"); await step(rejected.id, "quote", { repairPrice: "300000" }); const withPart = await use(rejected.id, screenItem, 1);
      await refused(`/service-orders/${rejected.id}/reject`, { ...op(), expectedVersion: withPart.version }, 409, "SERVICE_PARTS_PENDING");
      const after = await step(rejected.id, "reject", { parts: [{ costId: withPart.parts[0].id, decision: "RETURN" }] }); assert.deepEqual([after.status, after.costs.total, after.provisionalProfit], ["REJECTED", "0", "20000"]); await ledger();
    });

    await check("Two at once on the last one: one takes it, the other gets the message, and the stock is never below zero", async () => {
      const last = await quick("Conector único", [row("A36", { cost: "5000", price: "0", initialStock: 1 })], { internalUse: true }), one = await newOrder(), two = await newOrder();
      const answers = await Promise.all([one, two].map(order => call("POST", `/service-orders/${order.id}/parts`, { ...op(), expectedVersion: 1, itemId: last.variants[0].id, quantity: 1 })));
      assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]); assert.equal(await stockOf(last.variants[0].id), 0); await ledger();
    });

    await check("«Pasar a Repuestos»: without sales at once; with sales, a notice and its history kept; never a phone or a service; and back", async () => {
      const path = (id: string) => `/inventory/products/${id}/internal-use`, plain = await quick("Destornillador", [{ price: "1000", cost: "500", initialStock: 1 }]);
      assert.equal((await ok("POST", path(plain.id), { ...op(), expectedVersion: plain.version, internalUse: true })).product.internalUse, true);
      const draft = await ok("POST", "/sales", op()), sale = draft.sale ?? draft, saved = await ok("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: forro.variants[0].id, quantity: 1, unitDiscount: "0" }] });
      await ok("POST", `/sales/${sale.id}/confirm`, { ...op(), payments: [], expectedVersion: (saved.sale ?? saved).version });
      const version = (await ok("GET", `/inventory/products/${forro.id}`)).product.version, asked = await refused(path(forro.id), { ...op(), expectedVersion: version, internalUse: true }, 409, "PRODUCT_MOVE_CONFIRM"); assert.equal((asked.details?.impact ?? asked.impact).sales, 1);
      const moved = (await ok("POST", path(forro.id), { ...op(), expectedVersion: version, internalUse: true, accept: true })).product; assert.deepEqual([moved.internalUse, moved.variants[0].price, await db.saleLine.count({ where: { inventoryItemId: forro.variants[0].id } })], [true, "25000", 1], "the price and the sales stay");
      await refused(path(forro.id), { ...op(), expectedVersion: moved.version, internalUse: true }, 409, "SECTION_SAME");
      await refused(path(forro.id), { ...op(), expectedVersion: moved.version, internalUse: false }, 409, "PRODUCT_MOVE_CONFIRM");
      assert.equal((await ok("POST", path(forro.id), { ...op(), expectedVersion: moved.version, internalUse: false, accept: true })).product.internalUse, false);
      for (const [name, kind] of [["Equipo", "UNIT"], ["Formateo", "SERVICE"]] as const) { const entry = kind === "UNIT" ? await quick(name, [{ price: "1000" }], { kind }) : await oldService(name); await refused(path(entry.id), { ...op(), expectedVersion: entry.version, internalUse: true }, 409, "PART_KIND"); }
      await refused(path(plain.id), { ...op(), expectedVersion: 2, internalUse: false }, 404, "PRODUCT_NOT_FOUND", other);
    });

    await check("The sheet: parts with their section, in and out without mixing; a move only with its box", async () => {
      const preview = async (values: object[], extra: object = {}) => ok("POST", "/inventory/imports/preview", { importId: randomUUID(), rows: values.map((entry, index) => ({ row: index + 2, values: entry })), ...extra });
      const apply = async (view: Json) => { for (const part of view.parts) await ok("POST", `/inventory/imports/${view.importId}/parts/${part.part}/apply`, { planHash: part.planHash, acceptRepeat: false }); };
      const named = (name: string) => db.inventoryProduct.findFirstOrThrow({ where: { ownerId: owner.id, name }, include: { variants: { include: { commercialTerms: true } } } });
      const view = await preview([{ product: "Tapa trasera", section: "Repuestos", variant: "A36", cost: "18000", entry: "3" }, { product: "Vidrio 9H", variant: "A36", price: "15000", cost: "4000", entry: "2" }]); assert.equal(view.status, "READY", JSON.stringify(view.rows)); await apply(view);
      const lid = await named("Tapa trasera"), glass = await named("Vidrio 9H"); assert.deepEqual([lid.internalUse, glass.internalUse, lid.variants[0]!.stock, lid.variants[0]!.commercialTerms!.unitSalePrice, lid.variants[0]!.commercialTerms!.referenceUnitCost], [true, false, 3, 0n, 18000n]);
      const wrong = await preview([{ product: "Vidrio 9H", section: "Repuestos", variant: "A36", entry: "1" }]); assert.deepEqual([wrong.status, wrong.rows[0].errors[0].code], ["ERRORS", "SECTION_MOVE"]);
      const moving = await preview([{ product: "Vidrio 9H", section: "Repuestos", variant: "A36", entry: "1" }], { moveSections: true }); assert.deepEqual([moving.status, moving.rows[0].actions, moving.summary.moves], ["READY", ["MOVE", "STOCK"], 1], JSON.stringify(moving.rows)); await apply(moving);
      const after = await named("Vidrio 9H"); assert.deepEqual([after.internalUse, after.variants[0]!.stock, after.variants[0]!.commercialTerms!.unitSalePrice], [true, 3, 15000n]);
      const phone = await preview([{ product: "Equipo", section: "Repuestos" }], { moveSections: true }); assert.equal(phone.rows[0].errors[0].code, "PART_KIND"); await ledger();
      const back = await fetch(`${base}/inventory/imports/export`, { headers: { authorization: `Bearer ${owner.token}` } }); assert.equal(back.status, 200);
    });
    console.log(passed.map(name => `✓ ${name}`).join("\n"));
  } finally { api?.closeAllConnections(); api?.close(); await disconnect(); await close(); storage.server.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
