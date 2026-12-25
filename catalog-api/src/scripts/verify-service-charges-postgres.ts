import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";
import { extractPdfText } from "./pdf-text";

/**
 * Entregar y cobrar, F4-5 (docs/service-contract.md, 21), on the real HTTP application and PostgreSQL with every migration: the delivery and its
 * sale, advances, fiado, returns, corrections of the device, «quedó instalado», the receipt and the profit of the month against Inicio. Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-service-charges-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("service_charges").catch(error => { storage.server.close(); throw error; });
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
    const quickOf = async (price: string, customerId?: string) => (await ok("POST", "/service-orders", { ...op(), type: "QUICK", workDescription: "Pasar música", price, ...(customerId ? { customerId } : {}) })).order;
    const pay = (...list: [string, string][]) => list.map(([method, amount]) => ({ method, amount }));
    const credit = async (customerId: string) => { const { balance, reserved, available } = await ok("GET", `/customers/${customerId}/credit`); return [balance, reserved, available]; };
    const month = async () => (await ok("GET", "/service-orders/summary")).monthProfit;
    const home = async () => { const { month: m, today } = await ok("GET", "/dashboard/summary?days=7"); return { sales: m.salesTotal, cost: m.costOfSales, profit: m.estimatedProfit, missing: m.salesWithoutCostCount, count: today.salesCount }; };
    /** With only the workshop in the account, Inicio and «Ganancia del mes» say the same. */
    const sameAsHome = async () => { const m = await month(), h = await home(); assert.deepEqual([h.sales, h.cost, h.profit, h.missing], [String(BigInt(m.charged) - BigInt(m.returned)), String(BigInt(m.costs) + BigInt(m.unchargedCosts)), m.profit, m.withoutCost]); return m; };
    const screen = await part("Pantalla A35", "60000", 20), pin = await part("Pin de carga", "8000", 20), free = await part("Cinta", "0", 20);
    // A part from before its cost was required.
    await db.itemCommercialTerms.updateMany({ where: { itemId: free }, data: { referenceUnitCost: null } });

    await check("Full payment: one delivered sale with one line without an item, its cost from the parts not returned; the password goes and the warranty has its last day", async () => {
      const ready = await readyRepair("250000", { parts: [[screen, 1], [pin, 2]], data: { unlock: { kind: "PIN", value: "739104" } } }), stock = await stockOf(screen);
      assert.deepEqual([ready.customerPays, ready.costs.total, ready.provisionalProfit, ready.charge, ready.nextStatuses], ["250000", "76000", "174000", null, ["DELIVERED", "CANCELLED"]]);
      await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "200000"]) }, 409, "SALE_BALANCE_DUE"); await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "260000"]) }, 409, "PAYMENT_EXCEEDS_BALANCE");
      assert.deepEqual([(await detail(ready.id)).status, await db.sale.count(), (await detail(ready.id)).hasUnlockCode], ["READY", 0, true], "nothing stays of a refused delivery");
      const body = { ...op(), expectedVersion: ready.version, payments: [{ method: "CASH", amount: "250000", cashReceived: "300000" }], warrantyDays: 90, warrantyNote: "Solo la pantalla" };
      const { order, saleId, idempotent } = await ok("POST", `/service-orders/${ready.id}/deliver`, body); assert.equal(idempotent, false);
      assert.deepEqual([order.status, order.hasUnlockCode, order.warranty.days, order.warranty.note, order.charge.saleId, order.charge.total, order.charge.paid, order.charge.balance], ["DELIVERED", false, 90, "Solo la pantalla", saleId, "250000", "250000", "0"]);
      const day = new Date(Date.now() - 5 * 3600_000 + 90 * 86400_000).toISOString().slice(0, 10); assert.equal(order.warranty.endsOn, day);
      const sale = await db.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true, paymentEntries: true } }), line = sale.lines[0]!;
      assert.deepEqual([sale.status, sale.paymentMode, sale.total, sale.customerId, sale.customerNameSnapshot, sale.lines.length, line.inventoryItemId, line.serviceOrderId, line.itemName, line.sku, line.unitCost, line.lineTotal], ["DELIVERED", "TRACKED", 250000n, ana, "Ana Ruiz", 1, null, order.id, `Servicio técnico ${order.code} · Samsung A35`, order.code, 76000n, 250000n]);
      assert.deepEqual(sale.paymentEntries.map(row => [row.kind, row.method, row.amount]), [["PAYMENT", "CASH", 250000n]]); assert.equal(await stockOf(screen), stock, "the parts were already out"); assert.equal(await db.inventoryMovement.count({ where: { saleId } }), 0);
      // A repetition answers the same; another tab and another body do not charge twice.
      const again = await ok("POST", `/service-orders/${ready.id}/deliver`, body); assert.deepEqual([again.idempotent, again.saleId], [true, saleId]); await refused(`/service-orders/${ready.id}/deliver`, { ...body, payments: pay(["NEQUI", "250000"]) }, 409, "IDEMPOTENCY_CONFLICT");
      await refused(`/service-orders/${ready.id}/deliver`, { ...body, ...op() }, 409, "SERVICE_VERSION_CONFLICT"); await refusedStep(ready.id, "deliver", { payments: [] }, 409, "SERVICE_ORDER_FINAL"); assert.equal(await db.sale.count(), 1);
      assert.deepEqual(await sameAsHome(), { charged: "250000", returned: "0", costs: "76000", unchargedCosts: "0", profit: "174000", withoutCost: 0 });
      const list = await ok("GET", "/sales"), one = await ok("GET", `/sales/${saleId}`); assert.ok(JSON.stringify(list).includes(order.code) && JSON.stringify(one).includes(order.code), "it is in the history of sales");
    });
    await check("Stale version 409, another account 404, and two deliveries at once charge once", async () => {
      const ready = await readyRepair("90000"); await refused(`/service-orders/${ready.id}/deliver`, { ...op(), expectedVersion: ready.version - 1, payments: pay(["CASH", "90000"]) }, 409, "SERVICE_VERSION_CONFLICT");
      await refused(`/service-orders/${ready.id}/deliver`, { ...op(), expectedVersion: ready.version, payments: pay(["CASH", "90000"]) }, 404, "SERVICE_ORDER_NOT_FOUND", other);
      const both = await Promise.all([0, 1].map(() => call("POST", `/service-orders/${ready.id}/deliver`, { ...op(), expectedVersion: ready.version, payments: pay(["CASH", "90000"]) })));
      assert.deepEqual(both.map(answer => answer.status).sort(), [200, 409]); assert.equal(await db.saleLine.count({ where: { serviceOrderId: ready.id } }), 1);
    });
    await check("Advance and mixed payment: the advance is credit only for its order until it is charged", async () => {
      const order = await receive({ advance: { method: "NEQUI", amount: "50000", reference: "M123" } });
      assert.deepEqual([order.advances.total, order.advances.entries.length, order.advances.entries[0].method, order.availableCredit], ["50000", 1, "NEQUI", "0"]); assert.deepEqual(await credit(ana), ["50000", "50000", "0"]);
      const more = await step(order.id, "advances", { advance: { method: "CASH", amount: "30000" } }); assert.equal(more.advances.total, "80000");
      const wrong = await step(order.id, "advances", { advance: { method: "CASH", amount: "5000" } }), entry = wrong.advances.entries.at(-1);
      const voided = await step(order.id, `advances/${entry.id}/void`, { reason: "Se escribió dos veces" }); assert.deepEqual([voided.advances.total, voided.advances.entries.at(-1).voided, voided.advances.entries.at(-1).voidReason], ["80000", true, "Se escribió dos veces"]);
      await refusedStep(order.id, `advances/${entry.id}/void`, { reason: "Otra vez" }, 409, "SERVICE_ADVANCE_VOIDED"); await refusedStep(order.id, `advances/${randomUUID()}/void`, { reason: "No existe" }, 404, "SERVICE_ADVANCE_NOT_FOUND");
      // Reserved: neither another debt, another order nor a refund can take it.
      await ok("POST", `/customers/${ana}/opening-debts`, { ...op(), amount: "40000", dueDate: "2026-12-01" }); const debt = await db.customerOpeningDebt.findFirstOrThrow({ where: { customerId: ana } });
      await refused(`/customers/${ana}/credit/apply`, { ...op(), amount: "40000", openingDebtId: debt.id }, 409, "CREDIT_INSUFFICIENT");
      const took = await call("POST", `/customers/${ana}/credit/refunds`, { ...op(), amount: "10000", method: "CASH", reason: "Devolver" }); assert.deepEqual([took.status, took.body.error], [409, "CREDIT_INSUFFICIENT"]);
      const second = await readyRepair("60000"); await refusedStep(second.id, "deliver", { customerCreditAmount: "60000" }, 409, "CREDIT_INSUFFICIENT"); await step(second.id, "cancel", { reason: "Solo era una prueba" });
      await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: "200000" }); await step(order.id, "approve", { method: "CALL" }); await step(order.id, "start"); await step(order.id, "ready");
      const done = await step(order.id, "deliver", { payments: pay(["DAVIPLATA", "70000"], ["CASH", "50000"]) });
      assert.deepEqual(done.charge.payments.map((row: Json) => [row.label, row.amount]), [["Abonos anteriores", "80000"], ["Daviplata", "70000"], ["Efectivo", "50000"]]); assert.deepEqual([done.charge.balance, done.advances.total], ["0", "80000"]); assert.deepEqual(await credit(ana), ["0", "0", "0"]);
      await sameAsHome();
    });
    await check("An advance above the total leaves the rest as plain credit; a cancelled order frees all of it, and it can be given back", async () => {
      const big = await readyRepair("30000", { customerId: beto, advance: { method: "CASH", amount: "50000" } }); await refusedStep(big.id, "deliver", { payments: pay(["CASH", "1000"]) }, 409, "PAYMENT_EXCEEDS_BALANCE");
      const done = await step(big.id, "deliver"); assert.deepEqual(done.charge.payments.map((row: Json) => [row.label, row.amount]), [["Abonos anteriores", "30000"]]); assert.deepEqual(await credit(beto), ["20000", "0", "20000"]);
      const order = await receive({ customerId: beto, advance: { method: "CARD", amount: "15000" } }); assert.deepEqual(await credit(beto), ["35000", "15000", "20000"]);
      const statement = await ok("GET", `/customers/${beto}/receivables`); assert.ok(JSON.stringify(statement).includes("\"creditReserved\":\"15000\""), JSON.stringify(statement).slice(0, 900));
      await step(order.id, "cancel", { reason: "No vino más" }); assert.deepEqual(await credit(beto), ["35000", "0", "35000"]); await refusedStep(order.id, "advances", { advance: { method: "CASH", amount: "1000" } }, 409, "SERVICE_ORDER_FINAL");
      await ok("POST", `/customers/${beto}/credit/refunds`, { ...op(), amount: "15000", method: "CASH", reason: "Devolución del anticipo" }); assert.deepEqual(await credit(beto), ["20000", "0", "20000"]);
      // The rest pays another order.
      const next = await readyRepair("45000", { customerId: beto }); assert.equal(next.availableCredit, "20000"); const paid = await step(next.id, "deliver", { customerCreditAmount: "20000", payments: pay(["CASH", "25000"]) }); assert.deepEqual(paid.charge.payments.map((row: Json) => row.label), ["Saldo a favor", "Efectivo"]);
      const none = await quickOf("5000"); await refusedStep(none.id, "advances", { advance: { method: "CASH", amount: "1000" } }, 409, "SERVICE_ADVANCE_CUSTOMER"); await step(none.id, "cancel", { reason: "Solo era una prueba" });
      await refused("/service-orders", { ...op(), ...repair, customerId: beto, advance: { method: "OTHER", amount: "1000" } }, 400, "INVALID_SERVICE_INPUT");
    });
    await check("Fiado: off by default; on, the debt is born at the delivery with its term and limit, and is paid in Cartera", async () => {
      const settings = await ok("GET", "/service-settings"); assert.equal(settings.allowCredit, false);
      const ready = await readyRepair("120000", { customerId: beto, parts: [[pin, 1]], advance: { method: "CASH", amount: "20000" } }), before = await db.sale.count({ where: { customerId: beto } });
      await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "40000"]), creditAmount: "60000" }, 409, "SERVICE_CREDIT_DISABLED");
      const days = { printedTerms: null, reminderDays: settings.reminderDays, abandonDays: settings.abandonDays }, on = await ok("PUT", "/service-settings", { ...op(), ...days, expectedVersion: settings.version, allowCredit: true }); assert.equal(on.settings.allowCredit, true);
      const kept = await ok("PUT", "/service-settings", { ...op(), ...days, expectedVersion: on.settings.version }); assert.equal(kept.settings.allowCredit, true, "the previous panel does not send it");
      await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "40000"]), creditAmount: "50000" }, 409, "CREDIT_AMOUNT_MISMATCH"); await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "40000"]) }, 409, "SALE_BALANCE_DUE");
      await db.customer.update({ where: { id: beto }, data: { creditLimit: 10000n } }); const limit = await refusedStep(ready.id, "deliver", { payments: pay(["CASH", "40000"]), creditAmount: "60000" }, 409, "CREDIT_LIMIT_EXCEEDED"); assert.deepEqual([limit.creditLimit, limit.resultingBalance], ["10000", "60000"]);
      assert.equal(await db.sale.count({ where: { customerId: beto } }), before, "there is no debt before the delivery");
      const done = await step(ready.id, "deliver", { payments: pay(["CASH", "40000"]), creditAmount: "60000", confirmCreditLimit: true, paymentTermDays: 15 });
      const due = new Date(Date.now() - 5 * 3600_000 + 15 * 86400_000).toISOString().slice(0, 10); assert.deepEqual([done.charge.balance, done.charge.dueDate], ["60000", due]);
      const statement = JSON.stringify(await ok("GET", `/customers/${beto}/receivables`)); assert.ok(statement.includes(done.code) && statement.includes("\"debt\":\"60000\""), `Cartera names the order: ${statement.slice(0, 900)}`);
      await ok("POST", `/customers/${beto}/receipts`, { ...op(), amount: "60000", method: "NEQUI" }); const paid = await detail(ready.id); assert.deepEqual([paid.charge.balance, paid.charge.payments.at(-1).label], ["0", "Nequi"]);
    });
    await check("Quick service: delivered and paid in one step without a customer; without one, no fiado", async () => {
      const quick = await quickOf("10000"); await refusedStep(quick.id, "deliver", { creditAmount: "10000" }, 409, "CUSTOMER_REQUIRED_FOR_CREDIT"); await refusedStep(quick.id, "deliver", {}, 409, "SALE_BALANCE_DUE");
      const done = await step(quick.id, "deliver", { payments: pay(["CASH", "10000"]), warrantyDays: 8 }); assert.deepEqual([done.status, done.total, done.charge.paid, done.customer, done.warranty.days], ["DELIVERED", "10000", "10000", null, 8]);
      assert.equal((await db.saleLine.findUniqueOrThrow({ where: { serviceOrderId: quick.id } })).itemName, `Servicio técnico ${quick.code}`);
      const named = await quickOf("12000", ana); await step(named.id, "ready"); assert.equal((await step(named.id, "deliver", { creditAmount: "12000" })).charge.balance, "12000");
      const open = await receive(); await refusedStep(open.id, "deliver", {}, 409, "SERVICE_TRANSITION_INVALID"); await step(open.id, "cancel", { reason: "Solo era una prueba" });
    });
    await check("Orders without a charge lower the profit by their internal costs; Inicio and «Ganancia del mes» agree; a missing cost is said", async () => {
      const was = await sameAsHome(), { count } = await home();
      // Rejected, with one part installed and another back in stock; the diagnosis is free.
      const order = await receive(); await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: "80000" }); const used = await step(order.id, "parts", { itemId: pin, quantity: 1 }), both = await step(order.id, "parts", { itemId: screen, quantity: 1 });
      const one = used.parts[0].id, two = both.parts.find((row: Json) => row.id !== one).id, pending = await refusedStep(order.id, "reject", {}, 409, "SERVICE_PARTS_PENDING"); assert.equal(pending.parts.length, 2);
      const rejected = await step(order.id, "reject", { parts: [{ costId: one, decision: "INSTALLED" }, { costId: two, decision: "RETURN" }] });
      assert.deepEqual(Object.fromEntries(rejected.parts.map((row: Json) => [row.id, row.status])), { [one]: "INSTALLED", [two]: "RETURNED" }); assert.ok(rejected.history.some((row: Json) => row.action === "PART_INSTALLED" && row.reason === "1 × Pin de carga"), JSON.stringify(rejected.history));
      assert.deepEqual(await month(), was, "nothing is counted while the order is open"); await step(order.id, "ready");
      await refusedStep(order.id, "deliver", { payments: pay(["CASH", "1000"]) }, 409, "SERVICE_NOTHING_TO_CHARGE"); await refusedStep(order.id, "deliver", { warrantyDays: 30 }, 409, "SERVICE_WARRANTY_NOT_REPAIRED");
      const done = await step(order.id, "deliver"); assert.deepEqual([done.status, done.charge, done.total], ["DELIVERED", null, "0"]);
      const now = await sameAsHome(); assert.deepEqual([BigInt(now.unchargedCosts) - BigInt(was.unchargedCosts), BigInt(was.profit) - BigInt(now.profit), now.charged, (await home()).count], [8000n, 8000n, was.charged, count], "it is not a sale");
      // «Quedó instalado» is asked once: cancelling after rejecting does not ask again.
      const twice = await receive(); await step(twice.id, "diagnose"); await step(twice.id, "quote", { repairPrice: "80000" }); const cost = (await step(twice.id, "parts", { itemId: pin, quantity: 2 })).parts[0].id;
      await step(twice.id, "reject", { parts: [{ costId: cost, decision: "INSTALLED" }] }); const cancelled = await step(twice.id, "cancel", { reason: "Se lo llevó" }); assert.deepEqual([cancelled.status, cancelled.parts[0].status], ["CANCELLED", "INSTALLED"]);
      assert.equal(BigInt((await sameAsHome()).unchargedCosts) - BigInt(now.unchargedCosts), 16000n);
      // A charge with a part without a cost: the profit says that it is incomplete.
      const blind = await readyRepair("20000", { parts: [[free, 1]] }); await step(blind.id, "deliver", { payments: pay(["CASH", "20000"]) }); assert.equal((await sameAsHome()).withoutCost, was.withoutCost + 1);
      // Not repairable with a diagnosis: a sale for it.
      const broken = await receive({ diagnosticPrice: "20000" }); await step(broken.id, "not-repairable"); await step(broken.id, "ready"); assert.equal((await step(broken.id, "deliver", { payments: pay(["CASH", "20000"]) })).charge.total, "20000");
      await sameAsHome();
    });
    await check("A return of the sale: no stock moves, the order is not opened again, its history says it and the money goes to the customer", async () => {
      const ready = await readyRepair("100000", { customerId: beto, parts: [[screen, 1]] }), done = await step(ready.id, "deliver", { payments: pay(["CASH", "100000"]) }), sale = await db.sale.findUniqueOrThrow({ where: { id: done.charge.saleId }, include: { lines: true } });
      const was = await sameAsHome(), stock = await stockOf(screen), moves = await db.inventoryMovement.count(), [had] = await credit(beto);
      await ok("POST", `/sales/${sale.id}/returns`, { ...op(), expectedVersion: sale.version, reason: "Quedó mal reparado", lines: [{ saleLineId: sale.lines[0]!.id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] });
      const after = await detail(ready.id); assert.deepEqual([after.status, after.charge.status, after.charge.balance, after.charge.returned, after.history.at(-1).action, after.history.at(-1).reason], ["DELIVERED", "RETURNED", "0", "100000", "SALE_RETURNED", "Quedó mal reparado"]);
      assert.deepEqual([await stockOf(screen), await db.inventoryMovement.count()], [stock, moves]); assert.equal(BigInt((await credit(beto))[0]!) - BigInt(had!), 100000n); const now = await sameAsHome(); assert.deepEqual([BigInt(was.profit) - BigInt(now.profit), now.costs], [100000n, was.costs], "the part was used: its cost stays");
      // A wrong payment: the same correction as any sale.
      const wrong = await readyRepair("70000", { customerId: beto }), paid = await step(wrong.id, "deliver", { payments: pay(["CASH", "70000"]) }), row = await db.sale.findUniqueOrThrow({ where: { id: paid.charge.saleId }, include: { paymentEntries: true } });
      await ok("POST", `/sales/${row.id}/payments/${row.paymentEntries[0]!.id}/replace`, { ...op(), expectedVersion: row.version, reason: "Fue por Nequi", payment: { method: "NEQUI", amount: "70000" } }); assert.deepEqual((await detail(wrong.id)).charge.payments.map((item: Json) => item.label), ["Nequi"]);
    });
    await check("The brand and the model: corrected while the order is open, with both in the history and in the receipts; its sale has the right one", async () => {
      const ready = await readyRepair("50000"); await refusedStep(ready.id, "device", { brandName: "samsung", modelName: "a35" }, 409, "SERVICE_INTAKE_UNCHANGED"); await refusedStep(ready.id, "device", { brandName: "Samsung" }, 400, "INVALID_SERVICE_INPUT");
      const fixed = await step(ready.id, "device", { brandName: "Samsung", modelName: "A36 5G" }); assert.deepEqual([fixed.device.model, fixed.device.imei], ["A36 5G", "356938035643809"]);
      const row = fixed.history.at(-1); assert.deepEqual([row.action, row.changes], ["DEVICE_CORRECTED", { model: { from: "A35", to: "A36 5G" } }]); assert.ok(extractPdfText((await call("GET", `/service-orders/${ready.id}/receipt`)).bytes).includes("Datos corregidos el"));
      const done = await step(ready.id, "deliver", { payments: pay(["CASH", "50000"]) }); assert.equal((await db.saleLine.findUniqueOrThrow({ where: { serviceOrderId: ready.id } })).itemName, `Servicio técnico ${done.code} · Samsung A36 5G`); await refusedStep(ready.id, "device", { brandName: "Apple", modelName: "iPhone 13" }, 409, "SERVICE_ORDER_FINAL");
      const quick = await quickOf("1000"); await refusedStep(quick.id, "device", { brandName: "Apple", modelName: "iPhone 13" }, 409, "SERVICE_INTAKE_FIELD"); await step(quick.id, "cancel", { reason: "Solo era una prueba" });
    });
    await check("«Orden de servicio» delivered: the work, the notes for the customer, the payments and the warranty; never password, costs nor internal notes", async () => {
      const ready = await readyRepair("130000", { parts: [[screen, 1]], advance: { method: "NEQUI", amount: "30000" }, data: { unlock: { kind: "PIN", value: "739104" } } });
      assert.ok(extractPdfText((await call("GET", `/service-orders/${ready.id}/report`)).bytes).includes("Pendiente"));
      for (const [visibility, body] of [["INTERNAL", "Costó abrirlo"], ["CUSTOMER", "Cuida la pantalla"]]) await ok("POST", `/service-orders/${ready.id}/notes`, { ...op(), visibility, body });
      await step(ready.id, "deliver", { payments: pay(["CASH", "40000"]), creditAmount: "60000", warrantyDays: 30 }); const answer = await call("GET", `/service-orders/${ready.id}/delivery-receipt`), text = extractPdfText(answer.bytes);
      for (const value of ["Orden de servicio", ready.code, "Cambio de pantalla", "Cuida la pantalla", "$ 130.000", "Anticipos", "Quién recoge", "Pantalla A35", "$ 30.000", "Efectivo", "$ 40.000", "Saldo pendiente: $ 60.000", "30 días, hasta el"]) assert.ok(text.includes(value), `${value}\n${text}`);
      assert.doesNotMatch(text, /Costó|difícil|739104|costo|ganancia|Pendiente$/i);
      await refused(`/service-orders/${ready.id}/delivery-receipt`, undefined, 404, "SERVICE_ORDER_NOT_FOUND", other, "GET"); assert.equal((await fetch(`${base}/service-orders/${ready.id}/delivery-receipt`)).status, 401);
    });
    await check("The database refuses what the API never does: a second sale, another total, an advance of a closed order", async () => {
      const line = await db.saleLine.findFirstOrThrow({ where: { serviceOrderId: { not: null } } }), { id: _id, ...data } = line;
      await assert.rejects(db.saleLine.create({ data }), /serviceOrderId/); await assert.rejects(db.saleLine.update({ where: { id: line.id }, data: { unitPrice: line.unitPrice + 1n, lineTotal: line.lineTotal + 1n } }));
      await assert.rejects(db.customerCreditEntry.create({ data: { ownerId: owner.id, customerId: ana, operationId: randomUUID(), position: 1, kind: "SERVICE_ADVANCE", amount: 1n, method: "CASH", serviceOrderId: line.serviceOrderId! } }), /SERVICE_ADVANCE_ORDER/);
    });
    await check("Every receipt keeps ids and quantities only, and the stock agrees with its movements", async () => {
      const receipts = JSON.stringify([await db.compatibilityOperation.findMany({ select: { responseSnapshot: true } }), await db.saleOperation.findMany({ select: { responseSnapshot: true } })]); assert.doesNotMatch(receipts, /Ana|Beto|300123|Nequi|M123|739104|Solo la pantalla/);
      const [wrong] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id), 0)`; assert.equal(wrong!.n, 0);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { api?.closeAllConnections(); api?.close(); storage.server.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : "ERROR"); process.exitCode = 1; });
