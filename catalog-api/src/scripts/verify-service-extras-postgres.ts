import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";
import { extractPdfText } from "./pdf-text";

/**
 * Productos en la orden, colega, garantías, recordatorios y abandono, F4-6 (docs/service-contract.md, 22), on the real HTTP application and PostgreSQL
 * with every migration. Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-service-extras-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("service_extras").catch(error => { storage.server.close(); throw error; });
  Object.assign(process.env, { SUPABASE_URL: storage.url, JWT_SECRET: "test-only-integration-secret-with-32-bytes-minimum", SERVICE_SECRET_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}` }); process.env.SUPABASE_SECRET_KEY ||= "integration-test-key";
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
      return { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    let calls = 0; // More requests than the limit of one address: this rehearsal comes from several.
    const call = async (method: string, path: string, body?: object, who = owner): Promise<{ status: number; body: Json; bytes: Buffer }> => {
      const response = await fetch(`${base}${path}`, { method, headers: { "x-forwarded-for": `10.0.0.${1 + Math.floor(calls++ / 100)}`, authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const bytes = Buffer.from(await response.arrayBuffer()), text = bytes.toString();
      return { status: response.status, bytes, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, path: string, body?: object, who = owner): Promise<Json> => { const answer = await call(method, path, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${path} ${answer.status} ${JSON.stringify(answer.body)}`); const result = answer.body.result ?? answer.body; return result.result ? { ...result.result, idempotent: result.idempotent } : result; };
    const refused = async (path: string, body: object | undefined, status: number, code: string, who = owner, method = "POST") => { const answer = await call(method, path, body, who); assert.deepEqual([answer.status, answer.body.error], [status, code], `${path} ${JSON.stringify(answer.body)}`); assert.ok(/ /.test(answer.body.message) && !/_/.test(answer.body.message), `raw code: ${answer.body.message}`); return answer.body; };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const customerOf = async (fullName: string, phone: string) => (await db.customer.create({ data: { ownerId: owner.id, fullName, phone } })).id;
    const ana = await customerOf("Ana Ruiz", "3001234567"), beto = await customerOf("Beto Díaz", "3007654321");
    const part = async (name: string, cost: string, stock: number) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name, internalUse: true }, variants: [{ sku: `R-${randomUUID().slice(0, 8)}`, price: "0", cost, initialStock: stock }] })).product.variants[0].id as string;
    const stockOf = async (id: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id } })).stock;
    const detail = async (id: string) => (await ok("GET", `/service-orders/${id}`)).order;
    const step = async (id: string, path: string, data: object = {}) => (await ok("POST", `/service-orders/${id}/${path}`, { ...op(), expectedVersion: (await detail(id)).version, ...data })).order;
    const refusedStep = async (id: string, path: string, data: object, status: number, code: string) => refused(`/service-orders/${id}/${path}`, { ...op(), expectedVersion: (await detail(id)).version, ...data }, status, code);
    const repair = { type: "REPAIR", device: { brandName: "Samsung", modelName: "A35", imei: "356938035643809" }, reportedFault: "No enciende", intakeNotes: "Cliente difícil" };
    const receive = async (data: object = {}) => (await ok("POST", "/service-orders", { ...op(), ...repair, customerId: ana, ...data })).order;
    /** A repair with its price, its parts used and ready to deliver. */
    const readyRepair = async (price: string, { customerId = ana, parts = [] as [string, number][], advance = undefined as object | undefined, data = {} as object } = {}) => {
      const order = await receive({ customerId, ...(advance ? { advance } : {}), ...data });
      await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: price, workDescription: "Cambio de pantalla" }); await step(order.id, "approve", { method: "WHATSAPP" }); await step(order.id, "start");
      for (const [itemId, quantity] of parts) await step(order.id, "parts", { itemId, quantity });
      return step(order.id, "ready");
    };
    const pay = (...list: [string, string][]) => list.map(([method, amount]) => ({ method, amount }));
    const credit = async (customerId: string) => { const { balance, reserved, available } = await ok("GET", `/customers/${customerId}/credit`); return [balance, reserved, available]; };
    const month = async () => (await ok("GET", "/service-orders/summary")).monthProfit;
    const home = async () => { const { month: m, today } = await ok("GET", "/dashboard/summary?days=7"); return { sales: m.salesTotal, cost: m.costOfSales, profit: m.estimatedProfit, missing: m.salesWithoutCostCount, count: today.salesCount }; };
    /** With only the workshop in the account, Inicio and «Ganancia del mes» say the same. */
    const sameAsHome = async () => { const m = await month(), h = await home(); assert.deepEqual([h.sales, h.cost, h.profit, h.missing], [String(BigInt(m.charged) - BigInt(m.returned)), String(BigInt(m.costs) + BigInt(m.unchargedCosts)), m.profit, m.withoutCost]); return m; };
    const { makeSaleService } = await import("../services/sale.service.js"), { makeWarrantyService } = await import("../services/warranty.service.js"), { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const sales = makeSaleService(db), claims = makeWarrantyService(db), v2 = makeInventoryV2Repository(db);
    const product = async (name: string, price: string, cost: string | undefined, stock: number, extra: object = {}) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name, ...extra }, variants: [{ sku: `P-${randomUUID().slice(0, 8)}`, price, ...(cost ? { cost } : {}), initialStock: stock }] })).product.variants[0].id as string;
    const itemOf = (id: string) => db.inventoryItem.findUniqueOrThrow({ where: { id } });
    const unitOf = (id: string) => db.inventoryUnit.findUniqueOrThrow({ where: { id } });
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000);
    /** Time that passes: the dates of an order are only written by the database, so the rehearsal turns its triggers off for that update. */
    const readySince = async (id: string, days: number) => { await db.$transaction(async tx => { await tx.$executeRaw`SET LOCAL session_replication_role = replica`; await tx.serviceOrder.update({ where: { id }, data: { readyAt: ago(days), createdAt: ago(days + 1) } }); }); return detail(id); };
    const glass = await product("Vidrio templado A35", "20000", "3000", 10), caseA = await product("Forro A35", "35000", "12000", 10), screen = await part("Pantalla A35", "60000", 10);
    let seq = 0; const imei = () => `99000${String(100000000 + ++seq)}`;
    const phone = (await v2.createProduct(owner.id, { ...op(), name: "iPhone 13", kind: "UNIT", variant: { sku: "IP13", attributes: [], condition: "NEW", minimumStock: 0, price: "900000", cost: "600000", warrantyDays: 180 } } as never)).result.variantId as string;
    const receiveUnits = async (item: string, n: number) => (await v2.receiveUnits(owner.id, item, { ...op(), units: Array.from({ length: n }, () => ({ imei1: imei() })) } as never)).result.units.map((row: Json) => row.id as string);
    const sell = async (item: string, unitIds: string[] | null, customerId: string | null = ana) => {
      const created = await sales.create(owner.id, op()) as Json, draft = await sales.updateDraft(owner.id, created.id, { operationId: randomUUID(), expectedVersion: created.version, ...(customerId ? { customerId } : {}), lines: [{ inventoryItemId: item, quantity: 1, unitDiscount: "0" }] } as never) as Json;
      const sale = await sales.confirm(owner.id, draft.id, { ...op(), expectedVersion: draft.version, deliverImmediately: true, payments: [{ method: "CASH", amount: String(draft.total) }], ...(unitIds ? { units: [{ inventoryItemId: item, unitIds }] } : {}) } as never) as Json;
      return db.sale.findUniqueOrThrow({ where: { id: sale.id }, include: { lines: true } });
    };
    const claimOf = async (sale: Json, unitId?: string) => (await claims.open(owner.id, sale.id, { operationId: randomUUID(), saleLineId: sale.lines[0].id, ...(unitId ? { unitId } : {}), customerReason: "No carga" , confirmOutOfWarranty: true, outOfWarrantyReason: "Cliente fiel" } as never)).result.claim as Json;
    const claimNow = (id: string) => db.warrantyClaim.findUniqueOrThrow({ where: { id } });
    const warrantyOrder = async (data: object) => (await ok("POST", "/service-orders", { ...op(), type: "WARRANTY", reportedFault: "Volvió a fallar", ...data })).order;

    await check("Products: included is a cost and says «Incluye…» without a price; charged is one more line of the sale with today's price and its cut with a reason", async () => {
      const order = await receive(); await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: "120000" }); await step(order.id, "approve", { method: "CALL" }); await step(order.id, "start"); await step(order.id, "parts", { itemId: screen, quantity: 1 });
      const body = { ...op(), expectedVersion: (await detail(order.id)).version, itemId: glass, quantity: 1, billing: "INCLUDED" }, first = await ok("POST", `/service-orders/${order.id}/products`, body), again = await ok("POST", `/service-orders/${order.id}/products`, body);
      assert.deepEqual([first.idempotent, again.idempotent, again.costId, await stockOf(glass)], [false, true, first.costId, 9], "once, and its stock goes now"); assert.deepEqual([first.order.customerPays, first.order.costs.products, first.order.costs.total, first.order.provisionalProfit], ["120000", "3000", "63000", "57000"]);
      await refusedStep(order.id, "products", { itemId: caseA, quantity: 2, billing: "CHARGED", finalUnitPrice: "30000" }, 400, "DISCOUNT_REASON_REQUIRED"); await refusedStep(order.id, "products", { itemId: caseA, quantity: 2, billing: "CHARGED", finalUnitPrice: "36000" }, 409, "PRICE_ABOVE_LIST");
      const stale = await refusedStep(order.id, "products", { itemId: caseA, quantity: 2, billing: "CHARGED", expectedPrice: "34000" }, 409, "SERVICE_PRODUCT_PRICE_CHANGED"); assert.equal(stale.currentPrice, "35000"); assert.equal(await stockOf(caseA), 10);
      const charged = await step(order.id, "products", { itemId: caseA, quantity: 2, billing: "CHARGED", expectedPrice: "35000", finalUnitPrice: "30000", discountReason: "Cliente frecuente", discountReasonCode: "FREQUENT_CUSTOMER" });
      assert.deepEqual([charged.customerPays, charged.charges], ["180000", { service: "120000", products: "60000", total: "180000" }]); await refusedStep(order.id, "products", { itemId: caseA, quantity: 1, billing: "CHARGED" }, 409, "SERVICE_PRODUCT_REPEATED");
      // The price of the day stays, also if it changes before the delivery.
      await db.itemCommercialTerms.updateMany({ where: { itemId: caseA }, data: { unitSalePrice: 50000n } }); const ready = await step(order.id, "ready"); assert.deepEqual([ready.total, ready.customerPays], ["120000", "180000"]);
      const list = (await ok("GET", "/service-orders?group=ready")).orders.find((row: Json) => row.id === order.id); assert.equal(list.customerPays, "180000");
      await refusedStep(order.id, "deliver", { payments: pay(["CASH", "120000"]) }, 409, "SALE_BALANCE_DUE"); const done = await step(order.id, "deliver", { payments: pay(["CASH", "100000"], ["NEQUI", "80000"]), warrantyDays: 30 });
      const sale = await db.sale.findUniqueOrThrow({ where: { id: done.charge.saleId }, include: { lines: { orderBy: { lineTotal: "desc" } } } }), [service, line] = sale.lines;
      assert.deepEqual([sale.total, sale.lines.length, service!.serviceOrderId, service!.lineTotal, service!.unitCost], [180000n, 2, order.id, 120000n, 63000n]); assert.deepEqual([line!.inventoryItemId, line!.serviceOrderId, line!.quantity, line!.unitPrice, line!.unitDiscount, line!.lineTotal, line!.unitCost, line!.discountReason], [caseA, null, 2, 35000n, 5000n, 60000n, 12000n, "Cliente frecuente"]);
      assert.deepEqual([await stockOf(caseA), await db.inventoryMovement.count({ where: { saleId: sale.id } })], [8, 0], "it was already out of the stock"); const month = await sameAsHome(); assert.deepEqual([month.charged, month.costs, month.profit], ["180000", "87000", "93000"]);
      const text = extractPdfText((await call("GET", `/service-orders/${order.id}/delivery-receipt`)).bytes).replace(/\s+/g, " "); for (const value of ["Pantalla A35", "Vidrio templado A35", "2 × Forro A35", "$ 60.000", "$ 120.000", "Total: $ 180.000"]) assert.ok(text.includes(value), `${value}\n${text}`); assert.doesNotMatch(text, / 3\.000 |63\.000|12\.000/);
      await refusedStep(order.id, "products", { itemId: glass, quantity: 1, billing: "INCLUDED" }, 409, "SERVICE_ORDER_FINAL");
      // Giving back the case: its stock returns, and the order says it once.
      const stock = await stockOf(caseA); await ok("POST", `/sales/${sale.id}/returns`, { ...op(), expectedVersion: sale.version, reason: "No le gustó", lines: [{ saleLineId: line!.id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] });
      const after = await detail(order.id); assert.equal(await stockOf(caseA), stock + 1); assert.deepEqual([after.history.filter((row: Json) => row.action === "SALE_RETURNED").length, after.status], [1, "DELIVERED"]); await sameAsHome();
    });
    await check("Products that cannot be added, only products to charge, and what happens with them when the order ends without a repair", async () => {
      const order = await receive(); await refusedStep(order.id, "products", { itemId: phone, quantity: 1, billing: "CHARGED" }, 409, "SERVICE_PRODUCT_UNIT"); await refusedStep(order.id, "products", { itemId: screen, quantity: 1, billing: "INCLUDED" }, 409, "SERVICE_PRODUCT_PART");
      await refusedStep(order.id, "products", { itemId: randomUUID(), quantity: 1, billing: "INCLUDED" }, 404, "SERVICE_PRODUCT_NOT_FOUND"); await refusedStep(order.id, "products", { itemId: glass, quantity: 100, billing: "INCLUDED" }, 409, "SERVICE_PART_STOCK");
      await refused(`/service-orders/${order.id}/products`, { ...op(), expectedVersion: order.version, itemId: glass, quantity: 1, billing: "INCLUDED" }, 404, "SERVICE_ORDER_NOT_FOUND", other);
      const options = await ok("GET", `/service-orders/${order.id}/product-options?q=a35`); assert.deepEqual(options.products.map((row: Json) => row.name).sort(), ["Forro A35", "Vidrio templado A35"], "never a spare part");
      const stock = [await stockOf(glass), await stockOf(caseA)]; await step(order.id, "products", { itemId: glass, quantity: 1, billing: "INCLUDED" }); const two = await step(order.id, "products", { itemId: caseA, quantity: 1, billing: "CHARGED" }); const [a, b] = two.products;
      // Taken out by hand, and added again.
      const out = await step(order.id, `products/${a.id}/return`, { reason: "No lo quiso" }); assert.deepEqual([out.products.find((row: Json) => row.id === a.id).status, await stockOf(glass)], ["RETURNED", stock[0]]); await refusedStep(order.id, `products/${a.id}/return`, { reason: "Otra vez" }, 409, "SERVICE_PRODUCT_RETURNED"); await step(order.id, "products", { itemId: glass, quantity: 1, billing: "INCLUDED" });
      const c = (await detail(order.id)).products.at(-1); const pending = await refusedStep(order.id, "cancel", { reason: "No quiso" }, 409, "SERVICE_PARTS_PENDING"); assert.equal(pending.parts.length, 2);
      const cancelled = await step(order.id, "cancel", { reason: "No quiso", parts: [{ costId: c.id, decision: "RETURN" }, { costId: b.id, decision: "INSTALLED" }] }); assert.deepEqual([await stockOf(glass), await stockOf(caseA), cancelled.customerPays], [stock[0], stock[1]! - 1, null]); assert.ok(cancelled.history.some((row: Json) => row.action === "PRODUCT_KEPT"));
      assert.equal((await sameAsHome()).unchargedCosts, "12000", "what stays with the customer is a cost");
      // Rejected, with a product that the customer takes: only it is charged, with a free diagnosis.
      const other2 = await receive(); await step(other2.id, "diagnose"); await step(other2.id, "quote", { repairPrice: "80000" }); const kept = (await step(other2.id, "products", { itemId: glass, quantity: 1, billing: "CHARGED" })).products[0];
      const rejected = await step(other2.id, "reject", { parts: [{ costId: kept.id, decision: "INSTALLED" }] }); assert.equal(rejected.customerPays, "20000"); await step(other2.id, "ready"); const done = await step(other2.id, "deliver", { payments: pay(["CASH", "20000"]) });
      const sale = await db.sale.findUniqueOrThrow({ where: { id: done.charge.saleId }, include: { lines: true } }); assert.deepEqual([sale.total, sale.lines.length, sale.lines[0]!.inventoryItemId, sale.lines[0]!.serviceOrderId], [20000n, 1, glass, null]); await sameAsHome();
    });
    await check("A colleague: who has it, what they charged as an internal cost, and back to the repair or without it", async () => {
      const order = await receive(); await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: "150000" }); await step(order.id, "approve", { method: "CALL" }); await refusedStep(order.id, "colleague", { name: "Carlos" }, 409, "SERVICE_TRANSITION_INVALID"); await step(order.id, "start");
      await refusedStep(order.id, "colleague", { name: "Carlos", sentAt: new Date(Date.now() + 86400_000).toISOString() }, 400, "SERVICE_COLLEAGUE_DATE"); await refusedStep(order.id, "colleague/return", { result: "READY" }, 409, "SERVICE_COLLEAGUE_NOT_FOUND");
      const away = await step(order.id, "colleague", { name: "Carlos Micro", note: "Revisar placa" }); assert.deepEqual([away.status, away.colleague[0].name, away.colleague[0].note, away.customerPays], ["AT_COLLEAGUE", "Carlos Micro", "Revisar placa", "150000"]);
      await refusedStep(order.id, "ready", {}, 409, "SERVICE_COLLEAGUE_FIRST"); await refusedStep(order.id, "price", { repairPrice: "200000" }, 409, "SERVICE_COLLEAGUE_FIRST"); const summary = await ok("GET", "/service-orders/summary"); assert.equal(summary.atColleague, 1); assert.ok(summary.inWorkshop >= 1);
      const row = (await ok("GET", "/service-orders?group=atColleague")).orders; assert.deepEqual(row.map((item: Json) => [item.id, item.colleague]), [[order.id, "Carlos Micro"]]);
      const back = await step(order.id, "colleague/return", { result: "IN_REPAIR", amount: "40000", reason: "No pudo con la placa" }); assert.deepEqual([back.status, back.costs.colleague, back.colleague[0].amount], ["IN_REPAIR", "40000", "40000"]);
      await step(order.id, "colleague", { name: "Diana" }); const blind = await step(order.id, "colleague/return", { result: "READY" }), second = blind.colleague.at(-1); assert.deepEqual([blind.status, blind.costs.withoutCost > 0, second.amount], ["READY", true, null]);
      const known = await step(order.id, `colleague/${second.id}/cost`, { amount: "15000" }); assert.equal(known.costs.colleague, "55000"); await refusedStep(order.id, `colleague/${second.id}/cost`, { amount: "15000" }, 409, "SERVICE_COLLEAGUE_COST_SAME"); await refusedStep(order.id, `colleague/${second.id}/cost`, { amount: "10000" }, 400, "SERVICE_COLLEAGUE_REASON");
      const fixed = await step(order.id, `colleague/${second.id}/cost`, { amount: "10000", reason: "Hizo descuento" }); assert.ok(fixed.history.at(-1).reason.includes("De $ 15.000 a $ 10.000: Hizo descuento"), fixed.history.at(-1).reason);
      const done = await step(order.id, "deliver", { payments: pay(["CASH", "150000"]) }); assert.equal((await db.saleLine.findUniqueOrThrow({ where: { serviceOrderId: order.id } })).unitCost, 50000n); assert.equal(done.status, "DELIVERED"); await sameAsHome();
      const broken = await receive(); await step(broken.id, "diagnose"); await step(broken.id, "quote", { repairPrice: "90000", diagnosticPrice: "20000" }); await step(broken.id, "approve", { method: "CALL" }); await step(broken.id, "start"); await step(broken.id, "colleague", { name: "Carlos Micro" });
      const no = await step(broken.id, "colleague/return", { result: "NOT_REPAIRABLE", amount: "10000" }); assert.deepEqual([no.status, no.customerPays, no.costs.colleague], ["NOT_REPAIRABLE", "20000", "10000"]);
    });
    await check("The warranty of a repair: in its days for free, outside them with the reason; what it uses is a cost, and only one at a time", async () => {
      const ready = await readyRepair("100000"); await refused("/service-orders", { ...op(), type: "WARRANTY", originOrderId: ready.id, reportedFault: "Falla otra vez" }, 409, "SERVICE_WARRANTY_ORIGIN"); const origin = await step(ready.id, "deliver", { payments: pay(["CASH", "100000"]), warrantyDays: 30 });
      const was = await sameAsHome(), body = { ...op(), type: "WARRANTY", originOrderId: origin.id, reportedFault: "La pantalla parpadea" }, made = await ok("POST", "/service-orders", body), order = made.order; assert.equal((await ok("POST", "/service-orders", body)).order.id, order.id);
      assert.deepEqual([order.type, order.origin.code, order.outOfWarranty, order.customer.id, order.device.model, order.device.imei, order.customerPays], ["WARRANTY", origin.code, false, ana, "A35", "356938035643809", "0"]); assert.deepEqual((await detail(origin.id)).followUps.map((row: Json) => [row.id, row.open]), [[order.id, true]]);
      await refused("/service-orders", { ...body, ...op() }, 409, "SERVICE_WARRANTY_OPEN"); await refused("/service-orders", { ...body, ...op() }, 404, "SERVICE_ORDER_NOT_FOUND", other);
      await step(order.id, "diagnose"); await step(order.id, "start"); await step(order.id, "parts", { itemId: screen, quantity: 1 }); await refusedStep(order.id, "products", { itemId: glass, quantity: 1, billing: "CHARGED" }, 409, "SERVICE_PRODUCT_WARRANTY"); await step(order.id, "products", { itemId: glass, quantity: 1, billing: "INCLUDED" }); await step(order.id, "ready");
      await refusedStep(order.id, "deliver", { payments: pay(["CASH", "1000"]) }, 409, "SERVICE_NOTHING_TO_CHARGE"); const done = await step(order.id, "deliver", { warrantyDays: 15 }); assert.deepEqual([done.total, done.charge, done.costs.total], ["0", null, "63000"]); assert.equal(BigInt((await sameAsHome()).unchargedCosts) - BigInt(was.unchargedCosts), 63000n);
      const text = extractPdfText((await call("GET", `/service-orders/${order.id}/delivery-receipt`)).bytes); assert.ok(text.includes(origin.code) && text.includes("Sin costo para el cliente"), text); assert.ok(extractPdfText((await call("GET", `/service-orders/${order.id}/receipt`)).bytes).includes(`la reparación ${origin.code}`));
      const late = await readyRepair("50000"), free = await step(late.id, "deliver", { payments: pay(["CASH", "50000"]) }), out = { ...op(), type: "WARRANTY", originOrderId: free.id, reportedFault: "Falla otra vez" }; await refused("/service-orders", out, 409, "SERVICE_OUT_OF_WARRANTY"); await refused("/service-orders", { ...out, confirmOutOfWarranty: true }, 409, "SERVICE_OUT_OF_WARRANTY");
      const accepted = await warrantyOrder({ originOrderId: free.id, confirmOutOfWarranty: true, outOfWarrantyReason: "Cliente de años" }); assert.deepEqual([accepted.outOfWarranty, accepted.outOfWarrantyReason], [true, "Cliente de años"]); await step(accepted.id, "cancel", { reason: "Solo era una prueba" });
    });
    await check("Reminders: they appear on time, sending one counts again, and at the limit of the order it is «Para abandono»", async () => {
      const counts = async () => { const s = await ok("GET", "/service-orders/summary"), h = (await ok("GET", "/dashboard/summary?days=7")).attention; assert.deepEqual([s.toRemind, s.toAbandon], [h.serviceRemindersCount, h.serviceAbandonCount], "Inicio counts the same"); return [s.toRemind, s.toAbandon]; };
      const order = await readyRepair("60000"); assert.deepEqual(await counts(), [0, 0]); assert.equal(order.waiting.daysLeft, 90); await readySince(order.id, 14); assert.deepEqual(await counts(), [0, 0]);
      const due = await readySince(order.id, 15); assert.deepEqual([due.waiting.toRemind, due.waiting.daysLeft, due.waiting.daysReady], [true, 75, 15]); assert.deepEqual(await counts(), [1, 0]); assert.deepEqual((await ok("GET", "/service-orders?group=toRemind")).orders.map((row: Json) => [row.id, row.waiting.daysLeft]), [[order.id, 75]]);
      const body = { ...op(), expectedVersion: due.version }; await ok("POST", `/service-orders/${order.id}/reminders`, body); const sent = await ok("POST", `/service-orders/${order.id}/reminders`, body); assert.equal(sent.idempotent, true); assert.deepEqual([sent.order.waiting.toRemind, sent.order.history.filter((row: Json) => row.action === "REMINDER_SENT").length], [false, 1]); assert.deepEqual(await counts(), [0, 0]);
      await refusedStep(order.id, "abandon", {}, 409, "SERVICE_ABANDON_EARLY"); await readySince(order.id, 90); assert.deepEqual(await counts(), [0, 1]); const late = await detail(order.id); assert.deepEqual([late.toAbandon, late.waiting.daysLeft, late.nextStatuses.includes("ABANDONED")], [true, 0, true]);
      const open = await receive(); await refusedStep(open.id, "reminders", {}, 409, "SERVICE_REMINDER_UNAVAILABLE"); await step(open.id, "cancel", { reason: "Solo era una prueba" }); await step(order.id, "deliver", { payments: pay(["CASH", "60000"]) });
    });
    await check("Abandoned: only when the owner confirms; the password goes, and the device enters the stock in the three ways, once", async () => {
      const abandoned = async (device: object, data: object = {}, parts: [string, number][] = []) => { const order = await readyRepair("70000", { parts, data: { device: { brandName: "Samsung", modelName: "A35", ...device }, unlock: { kind: "PIN", value: "739104" }, ...data } }); await readySince(order.id, 90); return order.id as string; };
      const was = await sameAsHome(), id = await abandoned({ imei: "352099001761481" }, { advance: { method: "CASH", amount: "20000" } }, [[screen, 1]]); await refusedStep(id, "stock", { mode: "UNIT", itemId: phone }, 409, "SERVICE_STOCK_STATUS"); const gone = await step(id, "abandon");
      assert.deepEqual([gone.status, gone.hasUnlockCode, gone.customerPays, gone.nextStatuses], ["ABANDONED", false, null, []]); assert.equal(BigInt((await sameAsHome()).unchargedCosts) - BigInt(was.unchargedCosts), 60000n); assert.equal((await credit(ana))[1], "0", "its advance is plain credit"); await refusedStep(id, "deliver", {}, 409, "SERVICE_ORDER_FINAL");
      // 1. An IMEI that the account never had: a used unit in a new reference, with a cost of 0.
      assert.equal((await ok("GET", `/service-orders/${id}/stock-options?kind=UNIT`)).known, null); await refusedStep(id, "stock", { mode: "REENTRY" }, 409, "SERVICE_STOCK_UNKNOWN"); await refusedStep(id, "stock", { mode: "UNIT", itemId: glass }, 409, "SERVICE_STOCK_KIND");
      const entered = await step(id, "stock", { mode: "UNIT", newProduct: { name: "Samsung A35 usado", price: "350000" } }), unit = await unitOf(entered.stock.unitId); assert.deepEqual([entered.stock.name, unit.status, unit.condition, unit.purchaseCost, unit.imei1, await stockOf(entered.stock.itemId), entered.history.at(-1).action], ["Samsung A35 usado", "AVAILABLE", "USED", 0n, "352099001761481", 1, "PASSED_TO_STOCK"]);
      await refusedStep(id, "stock", { mode: "QUANTITY", itemId: glass }, 409, "SERVICE_STOCK_DONE"); assert.equal((await db.inventoryMovement.findFirstOrThrow({ where: { serviceOrderId: id, serviceOrderCostId: null } })).origin, "SERVICE_ORDER");
      // 2. One that the account sold: the same unit comes back, and its sale keeps its figures.
      const [sold] = await receiveUnits(phone, 1), sale = await sell(phone, [sold!]), stock = await stockOf(phone), again = await abandoned({ imei: (await unitOf(sold!)).imei1 }); await step(again, "abandon"); const known = (await ok("GET", `/service-orders/${again}/stock-options`)).known; assert.deepEqual([known.unitId, known.canReturn], [sold, true]);
      await refusedStep(again, "stock", { mode: "UNIT", itemId: phone }, 409, "SERVICE_STOCK_KNOWN"); const back = await step(again, "stock", { mode: "REENTRY" }), unit2 = await unitOf(sold!); assert.deepEqual([back.stock.unitId, unit2.status, unit2.condition, unit2.purchaseCost, await stockOf(phone)], [sold, "AVAILABLE", "USED", 0n, stock + 1]);
      const line = await db.saleLineUnit.findFirstOrThrow({ where: { unitId: sold! } }), after = await db.sale.findUniqueOrThrow({ where: { id: sale.id } }); assert.deepEqual([line.releaseKind, after.status, after.total], ["SERVICE_REENTRY", "DELIVERED", sale.total]); await sell(phone, [sold!]); // It can be sold again.
      // 3. Without IMEI: one more for parts, a spare part of its own.
      const pieces = await abandoned({}); await step(pieces, "abandon"); await refusedStep(pieces, "stock", { mode: "UNIT", itemId: phone }, 400, "SERVICE_STOCK_IMEI"); const asPart = await step(pieces, "stock", { mode: "QUANTITY", newProduct: { name: "A35 para piezas", internalUse: true } }), item = await db.inventoryItem.findUniqueOrThrow({ where: { id: asPart.stock.itemId }, include: { product: true, commercialTerms: true } });
      assert.deepEqual([item.stock, item.product.internalUse, item.commercialTerms?.referenceUnitCost, asPart.stock.unitId], [1, true, 0n, null]); const more = await abandoned({}); await step(more, "abandon"); await step(more, "stock", { mode: "QUANTITY", itemId: item.id }); assert.equal(await stockOf(item.id), 2);
      // A phone of a claim that nobody picked up.
      const [own] = await receiveUnits(phone, 1), s = await sell(phone, [own!]), claim = await claimOf(s, own), order = await warrantyOrder({ claimId: claim.id }); await step(order.id, "diagnose"); await step(order.id, "start"); await step(order.id, "products", { itemId: glass, quantity: 1, billing: "INCLUDED" }); await step(order.id, "ready"); await readySince(order.id, 90);
      const ask = await refusedStep(order.id, "abandon", {}, 409, "SERVICE_PARTS_PENDING"); await step(order.id, "abandon", { parts: [{ costId: ask.parts[0].costId, decision: "RETURN" }] }); assert.deepEqual([(await claimNow(claim.id)).status, (await unitOf(own!)).status], ["CLOSED", "SOLD"]); await step(order.id, "stock", { mode: "REENTRY" }); assert.equal((await unitOf(own!)).status, "AVAILABLE");
    });
    await check("The warranty of a product sold: the claim and its phone go to the workshop and always come out of it", async () => {
      const [one, two, three, spare] = await receiveUnits(phone, 4);
      const soldOf = async (unit: string) => { const sale = await sell(phone, [unit]); return { sale, claim: await claimOf(sale, unit) }; };
      // Repaired: the claim is closed when it is given back.
      const a = await soldOf(one!), order = await warrantyOrder({ claimId: a.claim.id, expectedClaimVersion: a.claim.version }); assert.deepEqual([order.claim.product, order.claim.status, order.customer.id, (await unitOf(one!)).status, (await claimNow(a.claim.id)).status, order.device.imei], ["iPhone 13", "IN_SERVICE", ana, "IN_SERVICE", "IN_SERVICE", (await unitOf(one!)).imei1]);
      await refused("/service-orders", { ...op(), type: "WARRANTY", claimId: a.claim.id, reportedFault: "Otra vez" }, 409, "CLAIM_NOT_OPEN"); const row = await db.sale.findUniqueOrThrow({ where: { id: a.sale.id } }); await refused(`/sales/${a.sale.id}/returns`, { ...op(), expectedVersion: row.version, reason: "Devuelve", lines: [{ saleLineId: a.sale.lines[0]!.id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0, units: [{ unitId: one!, disposition: "RESELLABLE" }] }] }, 409, "UNIT_IN_SERVICE");
      const warranties = JSON.stringify(await ok("GET", `/sales/${a.sale.id}`)); assert.ok(warranties.includes(order.code), "the sale says which order has it"); await step(order.id, "diagnose"); await step(order.id, "start"); await step(order.id, "ready"); await refusedStep(order.id, "deliver", { claim: { decision: "LATER" } }, 409, "SERVICE_CLAIM_REPAIRED"); await step(order.id, "deliver");
      const closed = await claimNow(a.claim.id); assert.deepEqual([closed.status, closed.resolutionReason, (await unitOf(one!)).status], ["CLOSED", `Reparado y devuelto (${order.code})`, "SOLD"]);
      // Without repair: an exchange for another one, with a refusal if nothing is said.
      const b = await soldOf(two!), bad = await warrantyOrder({ claimId: b.claim.id }); await step(bad.id, "not-repairable"); await step(bad.id, "ready"); await refusedStep(bad.id, "deliver", {}, 409, "SERVICE_CLAIM_DECISION"); await refusedStep(bad.id, "deliver", { claim: { decision: "EXCHANGE" } }, 400, "REPLACEMENT_UNIT_REQUIRED"); assert.deepEqual([(await detail(bad.id)).status, (await claimNow(b.claim.id)).status], ["READY", "IN_SERVICE"], "nothing stays of a refused delivery");
      await step(bad.id, "deliver", { claim: { decision: "EXCHANGE", replacementUnitId: spare } }); assert.deepEqual([(await claimNow(b.claim.id)).status, (await unitOf(two!)).status, (await unitOf(spare!)).status], ["EXCHANGED", "DAMAGED", "SOLD"]);
      // Cancelled: the claim is open again, and it can be refused in another order.
      const c = await soldOf(three!), first = await warrantyOrder({ claimId: c.claim.id }); await step(first.id, "cancel", { reason: "Trajo otro equipo" }); assert.deepEqual([(await claimNow(c.claim.id)).status, (await unitOf(three!)).status], ["OPEN", "SOLD"]);
      const second = await warrantyOrder({ claimId: c.claim.id }); await step(second.id, "not-repairable"); await step(second.id, "ready"); await step(second.id, "deliver", { claim: { decision: "REJECT", reason: "Le entró agua" } }); assert.deepEqual([(await claimNow(c.claim.id)).status, (await claimNow(c.claim.id)).resolutionReason], ["REJECTED", "Le entró agua"]);
      // By quantity and without a customer: the order may bring one.
      const sale = await sell(glass, null, null), claim = await claimOf(sale), mine = await warrantyOrder({ claimId: claim.id, customerId: beto }); assert.deepEqual([mine.customer.id, mine.claim.product, mine.device.imei], [beto, "Vidrio templado A35", null]); await step(mine.id, "not-repairable"); await step(mine.id, "ready"); await step(mine.id, "deliver", { claim: { decision: "LATER" } }); assert.equal((await claimNow(claim.id)).status, "OPEN");
      await refused("/service-orders", { ...op(), type: "WARRANTY", claimId: randomUUID(), reportedFault: "No existe" }, 404, "CLAIM_NOT_FOUND"); const named = await claimOf(await sell(caseA, null)); await refused("/service-orders", { ...op(), type: "WARRANTY", claimId: named.id, customerId: beto, reportedFault: "Se despegó" }, 409, "SERVICE_WARRANTY_CUSTOMER");
      assert.equal(await db.warrantyClaim.count({ where: { status: "IN_SERVICE", serviceOrders: { none: { status: { notIn: ["DELIVERED", "ABANDONED", "CANCELLED"] } } } } }), 0, "no claim stays in the workshop without an open order");
    });
    await check("Decision 2 (F4-7): the advance of an abandoned order stays as credit, and Cartera gives it back with the refund of credit", async () => {
      const customer = await customerOf("Rita Abono", "3005551212"), order = await readyRepair("80000", { customerId: customer, advance: { method: "CASH", amount: "30000" } }); assert.deepEqual(await credit(customer), ["30000", "30000", "0"], "reserved while the order is open");
      await readySince(order.id, 90); await step(order.id, "abandon"); assert.deepEqual(await credit(customer), ["30000", "0", "30000"], "free once abandoned");
      const refund = { ...op(), method: "CASH", reason: "Se le devuelve el anticipo" }; const short = await call("POST", `/customers/${customer}/credit/refunds`, { ...refund, amount: "30001" }); assert.deepEqual([short.status, short.body.error], [409, "CREDIT_INSUFFICIENT"]);
      const paid = { ...refund, operationId: randomUUID(), amount: "30000" }, first = await ok("POST", `/customers/${customer}/credit/refunds`, paid), again = await ok("POST", `/customers/${customer}/credit/refunds`, paid); assert.deepEqual([first.balance, again.entryId, again.idempotent], ["0", first.entryId, true]);
      assert.deepEqual(await credit(customer), ["0", "0", "0"]); assert.deepEqual((await db.customerCreditEntry.findMany({ where: { customerId: customer }, orderBy: { position: "asc" }, select: { kind: true, amount: true, serviceOrderId: true } })).map(e => [e.kind, e.amount, e.serviceOrderId]), [["SERVICE_ADVANCE", 30000n, order.id], ["REFUND", 30000n, null]]);
    });
    await check("«Anonimizar cliente» keeps the IMEI of the devices that are of the business, and cleans the rest", async () => {
      const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js") as Json;
      const customer = await customerOf("Zoila Marca", "3009998877"), order = await readyRepair("10000", { customerId: customer, data: { device: { brandName: "Samsung", modelName: "A35", imei: "352099001761499" } } }); await readySince(order.id, 90); await step(order.id, "abandon"); await step(order.id, "stock", { mode: "UNIT", newProduct: { name: "A35 de Zoila" } });
      const kept = await receive({ customerId: customer }); await step(kept.id, "diagnose"); await step(kept.id, "quote", { repairPrice: "50000" }); await step(kept.id, "approve", { method: "CALL" }); await step(kept.id, "start"); await step(kept.id, "colleague", { name: "Carlos Micro", note: "Equipo de Zoila" }); await step(kept.id, "colleague/return", { result: "READY", amount: "1" }); await step(kept.id, "products", { itemId: glass, quantity: 1, billing: "CHARGED", finalUnitPrice: "19000", discountReason: "Zoila es vecina" }); await step(kept.id, "deliver", { payments: pay(["CASH", "69000"]) });
      await makeCustomerPrivacyService(db).anonymize(owner.id, customer, { confirmation: "ANONIMIZAR" });
      const [gone, done] = [await db.serviceOrder.findUniqueOrThrow({ where: { id: order.id } }), await db.serviceOrder.findUniqueOrThrow({ where: { id: kept.id }, include: { costs: true } })]; assert.deepEqual([gone.deviceImei, done.deviceImei], ["352099001761499", null]); assert.doesNotMatch(JSON.stringify([gone, done], (_key, value) => typeof value === "bigint" ? String(value) : value), /Zoila|3009998877/); assert.ok(done.costs.some(row => row.colleagueName === "Carlos Micro"), "the colleague is not the customer");
    });
    await check("The database refuses what the API never does: a delivery that forgets a product, a product of another order, a phone as a product", async () => {
      const order = await receive(); await step(order.id, "products", { itemId: glass, quantity: 1, billing: "CHARGED" }); await step(order.id, "cancel", { reason: "Solo era una prueba", parts: [{ costId: (await detail(order.id)).products[0].id, decision: "RETURN" }] });
      const line = await db.saleLine.findFirstOrThrow({ where: { serviceCostId: { not: null } } }), { id: _id, ...data } = line; await assert.rejects(db.saleLine.create({ data }), /serviceCostId/);
      await assert.rejects(db.saleLine.update({ where: { id: line.id }, data: { quantity: line.quantity + 1, lineTotal: (line.unitPrice - line.unitDiscount) * BigInt(line.quantity + 1) } }));
      const open = await receive(); await assert.rejects(db.serviceOrderCost.create({ data: { ownerId: owner.id, orderId: open.id, kind: "PRODUCT", billing: "INCLUDED", itemId: phone, quantity: 1, createdById: owner.id } }), /SERVICE_ORDER_PRODUCT_KIND/); await step(open.id, "cancel", { reason: "Solo era una prueba" });
    });
    await check("Every receipt keeps ids and quantities only, and the stock agrees with its movements and its phones", async () => {
      const receipts = JSON.stringify([await db.compatibilityOperation.findMany({ where: { resourceKind: { startsWith: "SERVICE" } }, select: { responseSnapshot: true } }), await db.saleOperation.findMany({ select: { responseSnapshot: true } })]); assert.doesNotMatch(receipts, /Ana|Beto|Zoila|300123|Carlos|Diana|vecina|frecuente|352099|739104/);
      const [wrong] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`; assert.equal(wrong!.n, 0);
      assert.equal((await itemOf(phone)).stock, await db.inventoryUnit.count({ where: { itemId: phone, status: "AVAILABLE" } }));
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { api?.closeAllConnections(); api?.close(); storage.server.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : "ERROR"); process.exitCode = 1; });
