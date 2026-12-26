import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { User } from "@prisma/client";
import { DASHBOARD_MODULES, DashboardQueryError, fillSeries, parseDashboardQuery, presentSummary, type RawSummary } from "./dashboard-summary";
import { dashboardExpensesSql, dashboardSummarySql, readDashboardSummary } from "../repositories/dashboard-summary.repository";
import { storeFilterWhere } from "./store-eligibility";

const zero: RawSummary = {
  today: "2026-11-25", days: [], undelivered: { count: 0, total: "0" }, attention: { low: 0, out: 0, pending: 0, dueSoon: 0, overdue: 0, serviceRemind: 0, serviceAbandon: 0 }, recent: [],
  setup: { hasInventoryItems: false, hasPublishedCatalog: false, hasSales: false },
};
const at = new Date("2026-11-25T17:00:00.000Z");
const day = (date: string, patch: Partial<RawSummary["days"][number]> = {}) => ({ date, sales: "0", returns: "0", cost: "0", costBack: "0", uncharged: "0", supplierLoss: "0", writeOff: "0", count: 0, missing: 0, ...patch });

test("query: days 7|30|90 (default 7); unknown, repeated, nested or other values are rejected", () => {
  assert.deepEqual(parseDashboardQuery({}), { days: 7, period: { key: "hoy" } });
  for (const days of [7, 30, 90]) assert.deepEqual(parseDashboardQuery({ days: String(days) }), { days, period: { key: "hoy" } });
  for (const query of [{ days: "14" }, { days: "" }, { days: "7.0" }, { days: " 7" }, { days: ["7", "30"] }, { days: { a: "7" } }, { ownerId: "x" }, { days: "7", userId: "x" }, null, "days=7"])
    assert.throws(() => parseDashboardQuery(query), DashboardQueryError, JSON.stringify(query));
});

test("new account: every figure in zero, setup false; expenses null only when no expenses data is read", () => {
  assert.equal(DASHBOARD_MODULES.expenses, true, "F1a expenses are part of this build");
  const summary = presentSummary(zero, null, at, 7);
  assert.equal(summary.generatedAt, "2026-11-25T17:00:00.000Z");
  assert.deepEqual(summary.today, { date: "2026-11-25", salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" });
  assert.deepEqual(summary.month, { salesTotal: "0", costOfSales: "0", salesWithoutCostCount: 0, expensesTotal: null, estimatedProfit: "0",
    previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } });
  assert.deepEqual(summary.attention, { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0, scheduledDueSoonCount: 0, scheduledOverdueCount: 0, serviceRemindersCount: 0, serviceAbandonCount: 0 });
  assert.deepEqual(summary.salesSeries.map(p => p.total), Array(7).fill("0"));
  assert.deepEqual(summary.recent, []);
  assert.deepEqual(summary.setup, { hasInventoryItems: false, hasPublishedCatalog: false, hasSales: false });
  assert.deepEqual(summary.modules, { expenses: false, scheduledExpenses: true, receivables: false });
});

test("profit = sales − cost − (expenses ?? 0) with BigInt beyond Number precision; negative allowed", () => {
  const raw: RawSummary = { ...zero, days: [day("2026-10-31", { sales: "100", cost: "250" }), day("2026-11-01", { sales: "9007199254740993000", cost: "1", missing: 2, count: 2 })] };
  const without = presentSummary(raw, null, at, 7);
  assert.equal(without.month.estimatedProfit, "9007199254740992999");
  assert.equal(without.month.previousMonth.estimatedProfit, "-150");
  assert.equal(without.month.salesWithoutCostCount, 2);
  const withExpenses = presentSummary(raw, [{ date: "2026-10-01", amount: "50" }, { date: "2026-11-25", amount: "1000000000000" }], at, 7);
  assert.equal(withExpenses.month.expensesTotal, "1000000000000");
  assert.equal(withExpenses.month.estimatedProfit, "9007198254740992999");
  assert.deepEqual(withExpenses.month.previousMonth, { salesTotal: "100", expensesTotal: "50", estimatedProfit: "-200" });
  assert.deepEqual(withExpenses.modules, { expenses: true, scheduledExpenses: true, receivables: false });
  assert.equal(presentSummary({ ...zero, days: [day("2026-11-02", { returns: "5000", cost: "1" })] }, null, at, 7).month.estimatedProfit, "-5001", "a month with only returns is negative");
});

test("series: one point per day ending today, empty days filled, month and year borders", () => {
  const series = fillSeries("2026-11-25", 30, [{ date: "2026-11-01", total: "10" }, { date: "2026-11-25", total: "-3" }]);
  assert.equal(series.length, 30); assert.equal(series[0]?.date, "2026-10-27"); assert.equal(series[29]?.date, "2026-11-25");
  assert.equal(series.find(p => p.date === "2026-11-01")?.total, "10"); assert.equal(series[29]?.total, "-3");
  assert.equal(series.filter(p => p.total === "0").length, 28);
  assert.deepEqual(fillSeries("2026-03-01", 7, []).map(p => p.date), ["2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28", "2026-03-01"], "28-day February");
  assert.equal(fillSeries("2028-03-01", 7, [])[0]?.date, "2028-02-24", "leap year");
  assert.equal(fillSeries("2027-01-01", 90, []).length, 90); assert.equal(fillSeries("2027-01-01", 90, [])[0]?.date, "2026-10-04");
  assert.equal(fillSeries("2026-08-01", 7, [])[0]?.date, "2026-07-26", "31-day July");
  assert.throws(() => fillSeries("2026-11-25", 7, [{ date: "2026-11-01", total: "1" }]), /OUT_OF_RANGE/);
  assert.throws(() => fillSeries("2026-11-25", 7, [{ date: "2026-11-25", total: "1" }, { date: "2026-11-25", total: "2" }]), /DUPLICATE/);
});

test("raw rows are validated: money must be a decimal string, no extra keys, recent limited to 5", () => {
  assert.throws(() => presentSummary({ ...zero, days: [{ ...day("2026-11-25"), sales: 5 }] }, null, at, 7));
  assert.throws(() => presentSummary({ ...zero, days: [day("2026-11-25", { sales: "1.5" })] }, null, at, 7));
  assert.throws(() => presentSummary({ ...zero, extra: true }, null, at, 7));
  assert.throws(() => presentSummary(zero, [{ date: "2026-11-25", amount: 1 }], at, 7));
  assert.throws(() => presentSummary({ ...zero, days: [day("2026-11-25"), day("2026-11-25")] }, null, at, 7), /DUPLICATE/);
  const sale = { id: "s", status: "DELIVERED" as const, total: "1", at: "2026-11-25T04:59:59.000Z", customerName: null };
  assert.throws(() => presentSummary({ ...zero, recent: Array(6).fill(sale) }, null, at, 7));
  assert.deepEqual(presentSummary({ ...zero, recent: [sale] }, null, at, 7).recent, [{ kind: "SALE", ...sale }]);
});

test("SQL: owner bound as a parameter in every owned table; fixed statements; expenses only with the module", async () => {
  const sql = dashboardSummarySql("owner-a", at, 30);
  assert.ok(!sql.sql.includes("owner-a"), "owner is never interpolated");
  assert.equal(sql.values.filter(v => v === "owner-a").length, 15, "sales, sales to be delivered (R2b), returns ×2 (return and its sale), service orders without a charge (F4-5), stock, recent, orders, hasSales, scheduled ×2, devices not picked up ×2 (F4-6), returns to suppliers and write-offs (F2c-8)");
  // C-8b: the step of the store is not in this SQL any more; readStoreSetup counts it with the rule of the store.
  assert.ok(!sql.sql.includes("'hasPublishedCatalog',") );
  // F4-3: a service has no stock to run out of, and the spare parts are counted in their own section.
  assert.match(sql.sql, /i\.stock = 0 AND p\.kind <> 'SERVICE'/); assert.match(sql.sql, /i\."userId" = \? AND i\."archivedAt" IS NULL AND NOT p\."internalUse"/);
  for (const table of ['"Sale" s', '"SaleReturn" r', "inventory_items i", "catalogs c"]) assert.ok(sql.sql.includes(table), table);
  const lists = sql.sql.match(/s\.status IN \([^)]*\)/g) ?? [];
  assert.equal(lists[0], "s.status IN ('DELIVERED', 'RETURNED')", "sales: only what was delivered (R2b)");
  assert.match(sql.sql, /coalesce\("s"\."deliveredAt", "s"\."confirmedAt"\)/, "by the day of the delivery");
  assert.equal(lists[1], "s.status IN ('DELIVERED', 'RETURNED')", "returns only exist on delivered sales");
  assert.ok(lists.slice(2).every(list => !list.includes("DRAFT")), "recent and hasSales exclude drafts");
  assert.equal(dashboardExpensesSql("owner-a", at).values.filter(v => v === "owner-a").length, 1);
  const statements: string[] = [];
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { statements.push(parts.join("?")); return 0; },
    $queryRaw: async (query: TemplateStringsArray | { sql: string }) => {
      const text = "sql" in query ? query.sql : query.join("?");
      statements.push(text);
      if (text.includes("CURRENT_TIMESTAMP")) return [{ asOf: at }];
      if (text.includes("expenseDate")) return [{ data: [{ date: "2026-11-25", amount: "7" }] }];
      return [{ data: { ...zero, days: [day("2026-11-25", { sales: "10", cost: "1", count: 1 })] } }];
    },
    // C-8b: what Catálogo counts, through store-eligibility (storeFilterWhere.visible).
    inventoryProduct: { count: async (args: { where: object }) => { statements.push("inventoryProduct.count"); assert.deepEqual(args.where, { ownerId: "owner-a", ...storeFilterWhere.visible }); return 2; } },
    catalog: { count: async (args: { where: object }) => { statements.push("catalog.count"); assert.deepEqual(args.where, { userId: "owner-a", active: true, archivedAt: null }); return 1; } },
  };
  const database = { $transaction: async (work: (t: typeof tx) => Promise<unknown>, options: { isolationLevel: string }) => { assert.equal(options.isolationLevel, "RepeatableRead"); return work(tx); } };
  const off = await readDashboardSummary("owner-a", 7, { database: database as never, expenses: false, receivables: false, purchases: false });
  assert.equal(statements.length, 6); assert.equal(off.month.expensesTotal, null); assert.equal(off.month.estimatedProfit, "9");
  assert.equal(off.setup.hasPublishedCatalog, true, "an active store that shows references");
  statements.length = 0;
  const on = await readDashboardSummary("owner-a", 7, { database: database as never, expenses: true, receivables: false, purchases: false });
  assert.equal(statements.length, 7); assert.equal(on.month.expensesTotal, "7"); assert.equal(on.month.estimatedProfit, "2"); assert.equal(on.modules.expenses, true);
  assert.match(statements[0] ?? "", /READ ONLY/);
  assert.equal("receivables" in on, false, "without the module the block is absent"); assert.equal(on.modules.receivables, false);
});

test("receivables block (F2-3): the F2-2 Cartera summary on the Bogotá day of the database clock, in the same read-only snapshot", async () => {
  const statements: string[] = [];
  // 2026-12-01T03:00Z is still 30/11 in Bogotá: the Cartera month and «vencido» use that day.
  const clock = new Date("2026-12-01T03:00:00Z");
  const tx = new Proxy({}, { get(_target, key) {
    if (key === "$executeRaw") return async (parts: TemplateStringsArray) => { statements.push(parts.join("?")); return 0; };
    if (key === "$queryRaw") return async (query: TemplateStringsArray | { sql: string; values: unknown[] }) => {
      const text = "sql" in query ? query.sql : query.join("?");
      statements.push(text);
      if (text.includes("CURRENT_TIMESTAMP")) return [{ asOf: clock }];
      if (text.includes("expenseDate")) return [{ data: [] }];
      if (text.includes("debtTotal")) {
        const values = (query as { values: unknown[] }).values;
        assert.ok(values.includes("owner-a") && values.includes("2026-11-30") && values.includes("2026-11-01"), "owner and Bogotá day as parameters");
        return [{ debtTotal: 12345678901234567n, debtCustomers: 6, overdueTotal: 680000n, overdueCustomers: 3, pendingOrderBalance: 5n, creditTotal: 100000n, creditCustomers: 1, collectedThisMonth: 0n, receiptsThisMonth: 0 }];
      }
      return [{ data: { ...zero, today: "2026-11-30" } }];
    };
    if (key === "inventoryProduct") return { count: async () => { statements.push("inventoryProduct.count"); return 0; } };
    if (key === "catalog") return { count: async () => { statements.push("catalog.count"); return 1; } };
    throw new Error(`Unexpected transaction property ${String(key)}`);
  } });
  const database = { $transaction: async (work: (t: unknown) => Promise<unknown>) => work(tx) };
  const summary = await readDashboardSummary("owner-a", 7, { database: database as never, expenses: true, receivables: true, purchases: false });
  assert.deepEqual(summary.receivables, { debtTotal: "12345678901234567", debtCustomers: 6, overdueTotal: "680000", overdueCount: 3, pendingOrderBalance: "5", creditTotal: "100000" });
  assert.equal(summary.modules.receivables, true);
  assert.equal(statements.length, 8, "one more statement, no N+1");
  assert.equal(summary.setup.hasPublishedCatalog, false, "a store without references to show is not published");
  assert.doesNotThrow(() => JSON.stringify(summary), "money as strings");
  assert.throws(() => presentSummary({ ...zero }, null, clock, 7, { debtTotal: "-1", debtCustomers: 0, overdueTotal: "0", overdueCustomers: 0, pendingOrderBalance: "0", creditTotal: "0" }));
});

test("route: 401 without session, 400 invalid query, owner from the session, private no-store, generic 500", async () => {
  process.env.JWT_SECRET = "dashboard-tests-only-signing-secret-at-least-32-bytes";
  const { makeAuthenticate } = await import("../middlewares/auth.middleware.js");
  const { makeDashboardRouter } = await import("../routes/dashboard.routes.js");
  const { generateToken } = await import("../utils/jwt.js");
  const owner: User = { id: "owner-a", email: "owner@example.invalid", name: null, passwordHash: null, googleId: null, emailVerifiedAt: null, sessionVersion: 0, closedAt: null, role: "USER", createdAt: new Date(), updatedAt: new Date() };
  const calls: [string, number, string][] = [];
  let fail = false;
  const app = express();
  app.use("/api/dashboard", makeDashboardRouter(makeAuthenticate(async id => id === owner.id ? { ...owner, businessOpen: true } : null), async (ownerId, days, period) => {
    calls.push([ownerId, days, period.key]);
    if (fail) throw new Error("relation \"Sale\" failed for owner@example.invalid owner-a");
    return presentSummary(zero, null, at, days, null, period);
  }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/dashboard/summary`;
  const headers = { authorization: `Bearer ${generateToken({ userId: owner.id, email: owner.email })}` };
  const logged: string[] = []; const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try {
    const anonymous = await fetch(base);
    assert.equal(anonymous.status, 401); assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
    for (const query of ["?days=14", "?days=7&days=30", "?ownerId=owner-b", "?days=7&userId=owner-b", "?days[x]=7", "?days=", "?periodo=siempre", "?periodo=hoy&periodo=ayer", "?desde=2026-11-01", "?hasta=2026-11-01", "?periodo=mes&desde=2026-11-01&hasta=2026-11-02",
      "?desde=2026-11-02&hasta=2026-11-01", "?desde=2026-02-30&hasta=2026-03-01", "?desde=2025-11-24&hasta=2026-11-25", "?desde=1999-12-31&hasta=2000-01-01"]) {
      const response = await fetch(base + query, { headers });
      assert.equal(response.status, 400, query);
      assert.equal((await response.json() as { error: string }).error, "INVALID_DASHBOARD_QUERY");
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
    assert.deepEqual(calls, [], "invalid queries never reach the database");
    const ok = await fetch(base + "?days=90", { headers });
    assert.equal(ok.status, 200); assert.equal(ok.headers.get("cache-control"), "private, no-store");
    const body = await ok.json() as { success: boolean; salesSeries: unknown[] };
    assert.equal(body.success, true); assert.equal(body.salesSeries.length, 90);
    assert.equal((await fetch(base, { headers })).status, 200);
    assert.deepEqual(calls, [["owner-a", 90, "hoy"], ["owner-a", 7, "hoy"]]);
    // R2b: each period, a range of 366 days, and one that ends after today (known only with the clock of the database).
    for (const [query, expected] of [["periodo=ayer", "ayer"], ["periodo=7d", "7d"], ["periodo=mes", "mes"], ["periodo=mes_anterior", "mes_anterior"], ["desde=2025-11-25&hasta=2026-11-25", "rango"]] as const) {
      const response = await fetch(`${base}?days=7&${query}`, { headers });
      assert.equal(response.status, 200, query); assert.equal((await response.json() as { period: { key: string } }).period.key, expected);
    }
    const future = await fetch(`${base}?desde=2026-11-20&hasta=2026-11-26`, { headers });
    assert.equal(future.status, 400); assert.equal((await future.json() as { error: string }).error, "INVALID_DASHBOARD_QUERY");
    fail = true;
    const broken = await fetch(base, { headers });
    assert.equal(broken.status, 500);
    assert.deepEqual(await broken.json(), { success: false, error: "DASHBOARD_UNAVAILABLE", message: "No se pudo cargar el resumen. Intenta de nuevo." });
    assert.ok(logged.every(line => !line.includes("owner@example.invalid") && !line.includes("owner-a")), "no personal data or identifiers in logs");
  } finally {
    console.error = original;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
