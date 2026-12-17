import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * «Servicio rápido» in Vender and the end of the type «Servicio» in Inventario, F4-7 (docs/service-contract.md, 23), on the real HTTP application
 * and PostgreSQL with every migration. Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-quick-service-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("quick_service").catch(error => { storage.server.close(); throw error; });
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
    const product = async (name: string, price: string, cost: string, stock: number) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name }, variants: [{ sku: `P-${randomUUID().slice(0, 8)}`, price, cost, initialStock: stock }] })).product.variants[0].id as string;
    const stockOf = async (id: string) => (await db.inventoryItem.findUniqueOrThrow({ where: { id } })).stock;
    const pay = (...list: [string, string][]) => list.map(([method, amount]) => ({ method, amount }));
    const { makeSaleService } = await import("../services/sale.service.js"), { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js"), { quickCreateSchema } = await import("../schemas/inventory-v2.schema.js");
    const sales = makeSaleService(db), v2 = makeInventoryV2Repository(db);
    const glass = await product("Vidrio templado A35", "20000", "3000", 10), caseA = await product("Forro A35", "35000", "12000", 10);
    /** The ticket of Vender, as useSellDraft leaves it: a draft with its lines. */
    const ticket = async (lines: object[], customerId?: string, who = owner) => { const created = await sales.create(who.id, op()) as Json; return await sales.updateDraft(who.id, created.id, { operationId: randomUUID(), expectedVersion: created.version, ...(customerId ? { customerId } : {}), lines } as never) as Json; };
    const quick = (data: object) => ({ ...op(), workDescription: "Cambio de pin de carga", price: "25000", ...data });
    const orders = () => db.serviceOrder.count({ where: { ownerId: owner.id } });
    const saleOf = (id: string) => db.sale.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineTotal: "desc" } }, paymentEntries: true } });

    await check("A service alone, without a customer and paid in full: an order OS- delivered, and its sale with one line", async () => {
      const done = await ok("POST", "/service-orders/quick-sale", quick({ payments: pay(["CASH", "20000"], ["NEQUI", "5000"]) })), order = done.order, sale = await saleOf(done.saleId);
      assert.deepEqual([order.type, order.status, /^OS-\d{4,}$/.test(order.code), order.customer, done.idempotent], ["QUICK", "DELIVERED", true, null, false]);
      assert.deepEqual([sale.status, sale.total, sale.customerId, sale.paymentMode, sale.lines.length, sale.lines[0]!.serviceOrderId, sale.lines[0]!.unitPrice], ["DELIVERED", 25000n, null, "TRACKED", 1, order.id, 25000n]);
      assert.equal(sale.paymentEntries.reduce((total, row) => total + row.amount, 0n), 25000n); assert.equal(order.charge.balance, "0");
      const list = await ok("GET", `/service-orders?q=${order.code}`); assert.deepEqual(list.orders.map((row: Json) => [row.code, row.status]), [[order.code, "DELIVERED"]], "it is in Servicio técnico");
      const before = await orders(); await refused("/service-orders/quick-sale", quick({ payments: pay(["CASH", "20000"]) }), 409, "SALE_BALANCE_DUE"); await refused("/service-orders/quick-sale", quick({ payments: pay(["CASH", "5000"]), creditAmount: "20000" }), 409, "CUSTOMER_REQUIRED_FOR_CREDIT");
      assert.equal(await orders(), before, "a refused charge leaves no order");
    });
    await check("With a device by name and a customer: the order keeps both", async () => {
      const done = await ok("POST", "/service-orders/quick-sale", quick({ customerId: ana, device: { brandName: "Xiaomi", modelName: "Redmi Note 13" }, payments: pay(["CASH", "25000"]) }));
      assert.deepEqual([done.order.customer.id, `${done.order.device.brand} ${done.order.device.model}`, (await saleOf(done.saleId)).customerId], [ana, "Xiaomi Redmi Note 13", ana]);
    });
    await check("A service with the products of the ticket: one sale, the draft of Vender becomes it, with the cut and its reason", async () => {
      const draft = await ticket([{ inventoryItemId: glass, quantity: 2, unitDiscount: "0" }, { inventoryItemId: caseA, quantity: 1, finalUnitPrice: "30000", discountReason: "Cliente frecuente" }]);
      assert.equal(String(draft.total), "70000"); const stock = [await stockOf(glass), await stockOf(caseA)], drafts = await db.sale.count({ where: { userId: owner.id, status: "DRAFT" } });
      await refused("/service-orders/quick-sale", quick({ draft: { saleId: draft.id, expectedVersion: draft.version }, payments: pay(["CASH", "70000"]) }), 409, "SALE_BALANCE_DUE");
      const done = await ok("POST", "/service-orders/quick-sale", quick({ draft: { saleId: draft.id, expectedVersion: draft.version }, payments: pay(["CASH", "95000"]) })), sale = await saleOf(done.saleId);
      assert.equal(done.saleId, draft.id, "the draft is the sale"); assert.deepEqual([sale.status, sale.total, sale.discountTotal, sale.subtotal], ["DELIVERED", 95000n, 5000n, 100000n]);
      assert.deepEqual(sale.lines.map(line => [line.serviceOrderId === done.order.id, line.serviceCostId !== null, line.quantity, line.unitPrice, line.unitDiscount, line.discountReason]),
        [[false, true, 2, 20000n, 0n, null], [false, true, 1, 35000n, 5000n, "Cliente frecuente"], [true, false, 1, 25000n, 0n, null]].sort((a, b) => Number(b[3]) * Number(b[2]) - Number(a[3]) * Number(a[2])) as never);
      assert.deepEqual([await stockOf(glass), await stockOf(caseA)], [stock[0]! - 2, stock[1]! - 1]); assert.equal(await db.sale.count({ where: { userId: owner.id, status: "DRAFT" } }), drafts - 1, "no draft is left behind");
      assert.deepEqual(done.order.products.map((row: Json) => [row.billing, row.quantity]).sort(), [["CHARGED", 1], ["CHARGED", 2]]);
    });
    await check("A ticket that changed, of another account, from a catalog order, with a phone or an old service: refused, and nothing is written", async () => {
      const draft = await ticket([{ inventoryItemId: glass, quantity: 1, unitDiscount: "0" }]), before = [await orders(), await stockOf(glass)], body = (data: object) => quick({ draft: { saleId: draft.id, expectedVersion: draft.version }, payments: pay(["CASH", "45000"]), ...data });
      await refused("/service-orders/quick-sale", quick({ draft: { saleId: draft.id, expectedVersion: draft.version + 1 }, payments: pay(["CASH", "45000"]) }), 409, "SERVICE_QUICK_DRAFT_CHANGED");
      const hers = await ticket([{ inventoryItemId: glass, quantity: 1, unitDiscount: "0" }], ana); await refused("/service-orders/quick-sale", quick({ customerId: beto, draft: { saleId: hers.id, expectedVersion: hers.version }, payments: pay(["CASH", "45000"]) }), 409, "SERVICE_QUICK_DRAFT_CHANGED");
      await refused("/service-orders/quick-sale", body({}), 404, "SALE_NOT_FOUND", other);
      const phone = (await v2.createProduct(owner.id, { ...op(), name: "iPhone 13", kind: "UNIT", variant: { sku: "IP13", attributes: [], condition: "NEW", minimumStock: 0, price: "900000", cost: "600000", warrantyDays: 180 } } as never)).result.variantId as string;
      await v2.receiveUnits(owner.id, phone, { ...op(), units: [{ imei1: "990001000000017" }] } as never); const withPhone = await ticket([{ inventoryItemId: phone, quantity: 1, unitDiscount: "0" }]);
      await refused("/service-orders/quick-sale", quick({ draft: { saleId: withPhone.id, expectedVersion: withPhone.version }, payments: pay(["CASH", "925000"]) }), 409, "SERVICE_PRODUCT_UNIT");
      const old = await v2.quickCreateProduct(owner.id, quickCreateSchema.parse({ ...op(), product: { name: "Mano de obra", kind: "SERVICE" }, variants: [{ sku: "MO-1", price: "10000" }] })) as Json, labor = old.result?.product?.variants?.[0]?.id ?? old.product?.variants?.[0]?.id;
      const withService = await ticket([{ inventoryItemId: labor, quantity: 1, unitDiscount: "0", unitPrice: "12000" }]); await refused("/service-orders/quick-sale", quick({ draft: { saleId: withService.id, expectedVersion: withService.version }, payments: pay(["CASH", "37000"]) }), 409, "SERVICE_QUICK_DRAFT_SERVICE");
      const sent = await ok("POST", "/service-orders/quick-sale", body({})); await refused("/service-orders/quick-sale", body({}), 409, "SERVICE_QUICK_DRAFT_CHANGED"); assert.equal(sent.saleId, draft.id);
      assert.deepEqual([await orders(), await stockOf(glass)], [before[0]! + 1, before[1]! - 1], "only the good one wrote");
      const catalog = await db.catalog.create({ data: { userId: owner.id, name: "Tienda", slug: `t-${randomUUID().slice(0, 8)}`, whatsappPhone: "+573000000000" } }), pedido = await db.order.create({ data: { catalogId: catalog.id, customerName: "Cliente sintético", customerPhone: "3000000000", status: "PENDING", total: 20000 } });
      const converted = await ticket([{ inventoryItemId: glass, quantity: 1, unitDiscount: "0" }]); await db.sale.update({ where: { id: converted.id }, data: { sourceOrderId: pedido.id } });
      await refused("/service-orders/quick-sale", quick({ draft: { saleId: converted.id, expectedVersion: converted.version }, payments: pay(["CASH", "45000"]) }), 409, "SERVICE_QUICK_DRAFT_ORDER"); assert.equal(await orders(), before[0]! + 1);
    });
    await check("Fiado: only when Servicio técnico allows it, and with a customer; the debt is in Cartera", async () => {
      const settings = await ok("GET", "/service-settings"); assert.equal(settings.allowCredit, false);
      await refused("/service-orders/quick-sale", quick({ customerId: beto, payments: pay(["CASH", "5000"]), creditAmount: "20000" }), 409, "SERVICE_CREDIT_DISABLED");
      await ok("PUT", "/service-settings", { ...op(), printedTerms: null, reminderDays: settings.reminderDays, abandonDays: settings.abandonDays, expectedVersion: settings.version, allowCredit: true });
      const draft = await ticket([{ inventoryItemId: caseA, quantity: 1, unitDiscount: "0" }], beto);
      const done = await ok("POST", "/service-orders/quick-sale", quick({ customerId: beto, draft: { saleId: draft.id, expectedVersion: draft.version }, payments: pay(["CASH", "10000"]), creditAmount: "50000", paymentTermDays: 15 }));
      assert.deepEqual([done.order.charge.balance, (await saleOf(done.saleId)).total], ["50000", 60000n]); const statement = JSON.stringify(await ok("GET", `/customers/${beto}/receivables`)); assert.ok(statement.includes(done.order.code) && statement.includes("\"debt\":\"50000\""), statement.slice(0, 600));
    });
    await check("Idempotent: the same operation answers the same, another body with its keys is refused", async () => {
      const body = quick({ customerId: ana, payments: pay(["CASH", "25000"]) }), first = await ok("POST", "/service-orders/quick-sale", body), count = await orders(), again = await ok("POST", "/service-orders/quick-sale", body);
      assert.deepEqual([again.order.id, again.saleId, again.idempotent, await orders()], [first.order.id, first.saleId, true, count]);
      await refused("/service-orders/quick-sale", { ...body, price: "26000", payments: pay(["CASH", "26000"]) }, 409, "IDEMPOTENCY_CONFLICT"); assert.equal(await orders(), count);
    });
    await check("Inventario: the type «Servicio» is refused in the quick create, the full create and the Excel; the old ones are still read and archived", async () => {
      const products = await db.inventoryProduct.count({ where: { ownerId: owner.id } });
      const quickOne = await refused("/inventory/products/quick", { ...op(), product: { name: "Diagnóstico", kind: "SERVICE" }, variants: [{ sku: "DG-1", price: "5000" }] }, 409, "SERVICE_KIND_RETIRED");
      const full = await refused("/inventory/products", { ...op(), name: "Diagnóstico", kind: "SERVICE", variant: { sku: "DG-2", price: "5000" } }, 409, "SERVICE_KIND_RETIRED");
      for (const answer of [quickOne, full]) assert.equal(answer.message, "Los servicios se registran en Servicio técnico.");
      const excel = await ok("POST", "/inventory/imports/preview", { importId: randomUUID(), rows: [{ row: 2, values: { product: "Diagnóstico", kind: "Servicio", price: "5000" } }] });
      assert.deepEqual([excel.status, excel.rows[0].errors.map((row: Json) => row.code)], ["ERRORS", ["SERVICE_KIND_RETIRED"]]); assert.match(excel.rows[0].errors[0].message, /Servicio técnico/);
      assert.equal(await db.inventoryProduct.count({ where: { ownerId: owner.id } }), products, "nothing was created");
      const old = await db.inventoryProduct.findFirstOrThrow({ where: { ownerId: owner.id, kind: "SERVICE" } }), read = await ok("GET", `/inventory/products/${old.id}`);
      assert.equal(JSON.stringify(read).includes("Mano de obra"), true); const listed = await ok("GET", "/inventory/products?kind=SERVICE"); assert.ok(JSON.stringify(listed).includes("Mano de obra"));
      await ok("POST", `/inventory/products/${old.id}/archive`, { ...op(), expectedVersion: old.version }); assert.equal((await db.inventoryProduct.findUniqueOrThrow({ where: { id: old.id } })).status, "ARCHIVED");
    });
    await check("An old sale with a service of Inventario (I-7) is still read, in its detail and in the list", async () => {
      const service = (await v2.quickCreateProduct(owner.id, quickCreateSchema.parse({ ...op(), product: { name: "Instalación de app", kind: "SERVICE" }, variants: [{ sku: "SV-1", price: "8000" }] })) as Json);
      const labor = service.result?.product?.variants?.[0]?.id ?? service.product?.variants?.[0]?.id, draft = await ticket([{ inventoryItemId: labor, quantity: 1, unitDiscount: "0", unitPrice: "9000" }, { inventoryItemId: glass, quantity: 1, unitDiscount: "0" }]);
      const sold = await sales.confirm(owner.id, draft.id, { ...op(), expectedVersion: draft.version, deliverImmediately: true, payments: [{ method: "CASH", amount: String(draft.total) }] } as never) as Json;
      const detail = await ok("GET", `/sales/${sold.id}`), line = (detail.sale ?? detail).lines.find((row: Json) => row.itemName === "Instalación de app");
      assert.deepEqual([line.unitPrice, line.listPrice, (detail.sale ?? detail).total], ["9000", "8000", "29000"]); assert.ok(JSON.stringify(await ok("GET", "/sales")).includes(sold.id));
    });
    await check("Every receipt keeps ids, states and amounts only; the stock agrees with its movements", async () => {
      const receipts = JSON.stringify(await db.compatibilityOperation.findMany({ where: { resourceKind: { startsWith: "SERVICE" } }, select: { responseSnapshot: true } })); assert.doesNotMatch(receipts, /Ana|Beto|3001234567|3007654321|Xiaomi|Redmi|pin de carga|Cliente frecuente/);
      const [wrong] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`; assert.equal(wrong!.n, 0);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { api?.closeAllConnections(); api?.close(); storage.server.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : "ERROR"); process.exitCode = 1; });
