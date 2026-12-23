import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * F2c-6 (docs/purchases-contract.md, 22) on the real HTTP application and PostgreSQL with every migration: what was invested, paid and is owed in
 * GET /api/dashboard/summary, the debts of «Requiere tu atención», and that the profit does not change.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-dashboard-purchases-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("dashboard_purchases_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    const { dashboardPurchasesSql } = await import("../repositories/dashboard-summary.repository.js"), { presentPurchases } = await import("../services/dashboard-purchases.js"), { resolvePeriod } = await import("../services/dashboard-period.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => { const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } }); return { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) }; };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, url: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text(); return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, url: string, body?: object, who = owner) => { const answer = await call(method, url, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${method} ${url} ${answer.status} ${answer.text}`); return answer.body?.result ?? answer.body; };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const day = (offset = 0) => new Date(Date.now() - 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10), today = day();
    const home = async (query = "", who = owner): Promise<Json> => (await ok("GET", `/dashboard/summary?days=7${query}`, undefined, who));
    /** A range that has everything of the test, and the figures of the period. */
    const wide = `&desde=${day(-40)}&hasta=${today}`, figures = async (query = "", who = owner) => { const { purchases: p } = await home(query, who); return [p.invested, p.paid, p.purchasesCount]; };
    const supplier = async (name: string, who = owner) => (await ok("POST", "/suppliers", { ...op(), name }, who)).supplier.id as string;
    const quick = async (who = owner) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name: "Cargador" }, variants: [{ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [], price: "20000", cost: "9000", initialStock: 10 }] }, who)).result.variantIds[0] as string;
    const item = await quick();
    const buy = async (supplierId: string, unitCost: number, payment: object, extra: object = {}, who = owner, itemId = item) => (await ok("POST", "/purchases", { ...op(), supplierId, purchasedOn: today, payment, lines: [{ itemId, quantity: 1, unitCost: String(unitCost) }], ...extra }, who)).purchase as Json;
    const undo = (id: string) => ok("POST", `/purchases/${id}/void`, { ...op(), expectedVersion: 1, reason: "La registré dos veces" });
    const cash = { method: "CASH" }, fiado = (total: number, dueDate?: string) => ({ paidAmount: "0", creditAmount: String(total), ...(dueDate ? { dueDate } : {}) });
    const pay = (supplierId: string, amount: number, extra: object = {}) => ok("POST", `/suppliers/${supplierId}/payments`, { ...op(), amount: String(amount), method: "CASH", ...extra });

    await check("Without a purchase: hasPurchases false and figures in zero; a debt from before Vitrinaya is owed, but it is not a purchase", async () => {
      const fresh = await home(); assert.deepEqual([fresh.setup.hasPurchases, fresh.modules.purchases], [false, true]);
      assert.deepEqual(fresh.purchases, { invested: "0", paid: "0", purchasesCount: 0, returned: { total: "0", credited: "0", refunded: "0", returnsCount: 0 }, previous: { invested: "0", paid: "0", purchasesCount: 0 } });
      const none = { count: 0, total: "0", suppliers: 0, items: [] }; assert.deepEqual(fresh.payables, { balance: "0", suppliers: 0, credit: "0", overdue: none, dueSoon: none });
      const old = await supplier("Deuda vieja"), debt = (await ok("POST", `/suppliers/${old}/opening-debts`, { ...op(), amount: "40000", dueDate: day(-30) })).openingDebt, after = await home();
      assert.deepEqual([after.setup.hasPurchases, after.purchases.invested, after.payables.balance, after.attention.payablesOverdueCount], [false, "0", "40000", 1]);
      await ok("POST", `/suppliers/${old}/opening-debts/${debt.id}/void`, { ...op(), reason: "Ya estaba paga" }); assert.equal((await home()).payables.balance, "0");
    });

    // The example of the report: cash 100.000 + freight 10.000, credit 200.000, mixed 300.000 (120.000 in cash).
    const sur = await supplier("Distribuidora Sur"), norte = await supplier("Accesorios Norte"); let profit: Json, mixed: Json;
    await check("Cash with freight, credit and mixed: invested is the total; paid, only what was paid; owed, the rest. The profit does not change", async () => {
      const sale = await ok("POST", "/sales", op()), saved = await ok("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: item, quantity: 1, unitDiscount: "0" }] });
      const sold = await call("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: saved.version, deliverImmediately: true, payments: [{ method: "CASH", amount: "20000" }] }); assert.equal(sold.status, 200, sold.text);
      const before = await home(wide); profit = [before.period, before.month]; assert.deepEqual([before.period.salesTotal, before.period.grossProfit], ["20000", "11000"]);
      await buy(sur, 100000, cash, { freight: "10000" }); assert.deepEqual(await figures(), ["110000", "110000", 1]);
      await buy(sur, 200000, fiado(200000)); assert.deepEqual(await figures(), ["310000", "110000", 2]);
      mixed = await buy(norte, 300000, { method: "NEQUI", paidAmount: "120000", creditAmount: "180000", dueDate: day(20) }); const now = await home(wide);
      assert.deepEqual([now.purchases.invested, now.purchases.paid, now.purchases.purchasesCount, now.payables.balance, now.payables.suppliers, now.setup.hasPurchases], ["610000", "230000", 3, "380000", 2, true]);
      assert.deepEqual([now.period, now.month], profit, "buying is not a cost"); assert.equal((await ok("GET", "/payables")).total, now.payables.balance, "the same as «Lo que debo»");
      assert.deepEqual([now.attention.payablesOverdueCount, now.attention.payablesDueSoonCount], [0, 0], "without a due date, or later than 7 days");
    });

    await check("An abono counts on its day and a reversal on its own; paid can be negative; what is owed follows", async () => {
      const first = await pay(sur, 50000), yesterday = await pay(sur, 30000, { paidOn: day(-1) });
      assert.deepEqual(await figures(), ["610000", "280000", 3]); assert.deepEqual(await figures("&periodo=ayer"), ["0", "30000", 0]); assert.equal((await home()).payables.balance, "300000");
      const compared = (await home()).purchases; assert.deepEqual(compared.previous, { invested: "0", paid: "30000", purchasesCount: 0 });
      await ok("POST", `/suppliers/${sur}/payments/${yesterday.payment.id}/reverse`, { ...op(), reason: "No era" });
      assert.deepEqual([await figures(), await figures("&periodo=ayer"), await figures(wide)], [["610000", "250000", 3], ["0", "30000", 0], ["610000", "280000", 3]], "the abono of yesterday stays there and is taken off today");
      await ok("POST", `/suppliers/${sur}/payments/${first.payment.id}/reverse`, { ...op(), reason: "Tampoco" }); const now = await home(); assert.deepEqual([now.purchases.paid, now.payables.balance], ["200000", "380000"]);
      const lone = await account("Reversos"), who = await supplier("Uno", lone); await ok("POST", `/suppliers/${who}/opening-debts`, { ...op(), amount: "9000" }, lone);
      const paid = await ok("POST", `/suppliers/${who}/payments`, { ...op(), amount: "9000", method: "CASH", paidOn: day(-1) }, lone); await ok("POST", `/suppliers/${who}/payments/${paid.payment.id}/reverse`, { ...op(), reason: "No era" }, lone);
      assert.deepEqual([await figures("", lone), await figures(`&desde=${day(-1)}&hasta=${today}`, lone)], [["0", "-9000", 0], ["0", "0", 0]]);
    });

    await check("A voided purchase does not count on any day, neither what was paid with it; the account still has bought", async () => {
      const before = await home(wide), old = await buy(sur, 77000, cash, { purchasedOn: day(-10) }), credit = await buy(sur, 5000, fiado(5000, day(1)));
      assert.deepEqual(await figures(wide), ["692000", "307000", 5]); assert.equal((await home()).attention.payablesDueSoonCount, 1);
      await undo(old.id); await undo(credit.id); const after = await home(wide); assert.deepEqual([after.purchases, after.payables, after.attention], [before.purchases, before.payables, before.attention]);
      const one = await account("Una anulada"), its = await quick(one), p = await buy(await supplier("Solo", one), 10, cash, {}, one, its); await ok("POST", `/purchases/${p.id}/void`, { ...op(), expectedVersion: 1, reason: "Era de prueba" }, one);
      const voided = await home("", one); assert.deepEqual([voided.setup.hasPurchases, voided.purchases.invested, voided.purchases.paid], [true, "0", "0"]);
    });

    await check("Attention: overdue before today; due soon from today to 7 days; by supplier, the earliest first, three by colour and the others counted", async () => {
      const shop = await account("Fiados"), its = await quick(shop), owe = async (supplierId: string, amount: number, dueDate?: string, purchasedOn = day(-20)) => buy(supplierId, amount, fiado(amount, dueDate), { purchasedOn }, shop, its);
      const [a, b, c, d] = [await supplier("AA", shop), await supplier("BB", shop), await supplier("CC", shop), await supplier("DD", shop)] as [string, string, string, string];
      await owe(a, 1000, day(-1)); await owe(a, 2000, day(-3)); await owe(a, 10, today); await owe(b, 300, day(7)); await owe(b, 999, day(8)); await owe(c, 50); let now = await home("", shop);
      assert.deepEqual(now.payables.overdue, { count: 2, total: "3000", suppliers: 1, items: [{ supplierId: a, name: "AA", count: 2, total: "3000", dueDate: day(-3) }] });
      assert.deepEqual(now.payables.dueSoon, { count: 2, total: "310", suppliers: 2, items: [{ supplierId: a, name: "AA", count: 1, total: "10", dueDate: today }, { supplierId: b, name: "BB", count: 1, total: "300", dueDate: day(7) }] });
      assert.deepEqual([now.payables.balance, now.payables.suppliers, now.attention.payablesOverdueCount, now.attention.payablesDueSoonCount], ["4359", 3, 2, 2]);
      await owe(b, 1, day(-9)); await owe(c, 1, day(-8)); await owe(d, 1, day(-7)); now = await home("&periodo=ayer", shop);
      assert.deepEqual([now.payables.overdue.suppliers, now.payables.overdue.items.map((x: Json) => x.name), now.payables.overdue.count], [4, ["BB", "CC", "DD"], 5], "of today, whatever the period");
      await ok("POST", `/suppliers/${b}/payments`, { ...op(), amount: "1", method: "CASH" }, shop); assert.deepEqual((await home("", shop)).payables.overdue.items.map((x: Json) => x.name), ["CC", "DD", "AA"], "a paid one goes");
    });

    await check("Midnight in Bogotá: «Hoy» and what is overdue change at 05:00 UTC; the periods are the ones of the profit", async () => {
      const at = async (iso: string, query: Parameters<typeof resolvePeriod>[0] = { key: "hoy" }) => { const now = new Date(iso), today = new Date(now.getTime() - 5 * 3600_000).toISOString().slice(0, 10);
        const [row] = await db.$queryRaw<{ data: unknown }[]>(dashboardPurchasesSql(night.id, now, query)); return presentPurchases(row!.data, resolvePeriod(query, today)); };
      const night = await account("Noche"), its = await quick(night), who = await supplier("Nocturno", night);
      await buy(who, 700, fiado(700, "2026-06-30"), { purchasedOn: "2026-06-30" }, night, its); await buy(who, 40, cash, { purchasedOn: "2026-07-01" }, night, its);
      const late = await at("2026-07-01T04:59:59.999Z"), next = await at("2026-07-01T05:00:00.000Z");
      assert.deepEqual([late.purchases.invested, late.attention], ["700", { payablesOverdueCount: 0, payablesDueSoonCount: 1 }]);
      assert.deepEqual([next.purchases.invested, next.purchases.paid, next.purchases.previous.invested, next.attention], ["40", "40", "700", { payablesOverdueCount: 1, payablesDueSoonCount: 0 }]);
      assert.deepEqual([(await at("2026-07-01T04:59:59.999Z", { key: "mes" })).purchases.invested, (await at("2026-07-01T05:00:00.000Z", { key: "mes" })).purchases.invested, (await at("2026-07-01T05:00:00.000Z", { key: "mes_anterior" })).purchases.invested], ["700", "40", "700"]);
    });

    await check("Another account sees nothing; the period is checked as before; the line of a purchase and its movement bring what the links need", async () => {
      const empty = await home(wide, other); assert.deepEqual([empty.purchases.invested, empty.purchases.paid, empty.payables.balance, empty.setup.hasPurchases, empty.attention.payablesOverdueCount], ["0", "0", "0", false, 0]);
      const bad = await call("GET", "/dashboard/summary?days=7&periodo=siempre"); assert.deepEqual([bad.status, bad.body.error], [400, "INVALID_DASHBOARD_QUERY"]); assert.equal((await fetch(`${base}/dashboard/summary`)).status, 401);
      const productId = (await db.inventoryItem.findUniqueOrThrow({ where: { id: item } })).productId, detail = await ok("GET", `/purchases/${mixed.id}`), line = (detail.purchase ?? detail).lines[0]; assert.deepEqual([line.itemId, line.productId, line.part], [item, productId, false]);
      const { movements } = await ok("GET", `/inventory/items/${item}/movements`); assert.ok(movements.some((m: Json) => m.purchaseId === mixed.id && m.type === "IN")); assert.deepEqual([(await home(wide)).period], [profit[0]], "still the same profit");
    });

    await check("With 3.000 open debts in an account, Inicio still answers well under its 3 s", async () => {
      const big = await account("Volumen"), who = await supplier("Grande", big);
      await db.supplierOpeningDebt.createMany({ data: Array.from({ length: 3000 }, (_, n) => ({ ownerId: big.id, supplierId: who, amount: 10n, dueDate: new Date(`${day(n % 60 - 30)}T00:00:00Z`), operationId: randomUUID() })) });
      const started = Date.now(), now = await home(`&desde=${day(-300)}&hasta=${today}`, big), ms = Date.now() - started; assert.deepEqual([now.payables.balance, now.attention.payablesOverdueCount, now.attention.payablesDueSoonCount], ["30000", 1500, 400]); assert.ok(ms < 1500, `${ms} ms`); console.log(`3.000 deudas: ${ms} ms`);
    });
    console.log(JSON.stringify({ status: "PASSED", passed }));
  } finally { await disconnect(); api?.closeAllConnections(); await new Promise<void>(resolve => api ? api.close(() => resolve()) : resolve()); storage.server.close(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
