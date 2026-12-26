import assert from "node:assert/strict";
import test from "node:test";
import { presentPurchases, purchaseFigures, returnFigures, type RawPurchases } from "./dashboard-purchases";
import { presentSummary, type RawSummary } from "./dashboard-summary";
import { dashboardPurchasesSql, readDashboardSummary } from "../repositories/dashboard-summary.repository";

const at = new Date("2026-11-25T17:00:00.000Z"), none = { count: 0, total: "0", suppliers: 0, items: [] };
const base: RawSummary = { today: "2026-11-25", days: [{ date: "2026-11-25", sales: "900", returns: "0", cost: "400", costBack: "0", uncharged: "0", supplierLoss: "0", writeOff: "0", count: 1, missing: 0 }], undelivered: { count: 0, total: "0" },
  attention: { low: 0, out: 0, pending: 0, dueSoon: 0, overdue: 0, serviceRemind: 0, serviceAbandon: 0 }, recent: [], setup: { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true } };
const day = (date: string, invested: string, paid: string, count = 0) => ({ date, invested, paid, count });
const raw = (patch: Partial<RawPurchases> = {}): RawPurchases => ({ hasPurchases: true, days: [], returnDays: [], hasOpeningDebts: false, credit: "0", balance: "0", suppliers: 0, overdue: none, dueSoon: none, ...patch });

test("figures: the days of the range, both ends included, with BigInt beyond Number precision; paid can be negative", () => {
  const days = [day("2026-11-24", "5", "5", 1), day("2026-11-25", "9007199254740993000", "-7", 2), day("2026-11-26", "1", "1", 1)];
  assert.deepEqual(purchaseFigures(days, { from: "2026-11-25", to: "2026-11-25" }), { invested: "9007199254740993000", paid: "-7", purchasesCount: 2 });
  assert.deepEqual(purchaseFigures(days, { from: "2026-11-24", to: "2026-11-26" }), { invested: "9007199254740993006", paid: "-1", purchasesCount: 4 });
  assert.deepEqual(purchaseFigures([], { from: "2026-11-24", to: "2026-11-26" }), { invested: "0", paid: "0", purchasesCount: 0 });
});

test("returned: the days of the range, credit and refund apart, beyond Number precision", () => {
  const days = [{ date: "2026-11-24", credited: "9007199254740993000", refunded: "1", count: 2 }, { date: "2026-11-25", credited: "0", refunded: "4", count: 1 }];
  assert.deepEqual(returnFigures(days, { from: "2026-11-24", to: "2026-11-25" }), { total: "9007199254740993005", credited: "9007199254740993000", refunded: "5", returnsCount: 3 });
  assert.deepEqual(returnFigures(days, { from: "2026-11-26", to: "2026-11-26" }), { total: "0", credited: "0", refunded: "0", returnsCount: 0 });
});

test("the summary: the period and the one before, the balance without a period, the counts of attention; the profit is the same with and without", () => {
  const due = { count: 3, total: "90", suppliers: 1, items: [{ supplierId: "s1", name: "Sur", count: 3, total: "90", dueDate: "2026-11-20" }] };
  const data = raw({ days: [day("2026-11-02", "1000", "400", 1), day("2026-10-02", "500", "500", 1), day("2026-10-30", "9", "9", 1)], balance: "690", suppliers: 2, overdue: due, credit: "70", hasOpeningDebts: true,
    returnDays: [{ date: "2026-11-03", credited: "100", refunded: "0", count: 1 }, { date: "2026-11-04", credited: "0", refunded: "30", count: 1 }, { date: "2026-10-03", credited: "5", refunded: "5", count: 1 }] });
  const month = { key: "mes" } as const, without = presentSummary(base, null, at, 7, null, month), summary = presentSummary(base, null, at, 7, null, month, data);
  assert.deepEqual(summary.purchases, { invested: "1000", paid: "400", purchasesCount: 1, returned: { total: "130", credited: "100", refunded: "30", returnsCount: 2 }, previous: { invested: "500", paid: "500", purchasesCount: 1 } }, "the same days of the month before, not all of it");
  assert.deepEqual(summary.payables, { balance: "690", credit: "70", suppliers: 2, overdue: due, dueSoon: none });
  assert.equal(summary.setup.hasSupplierDebts, true); assert.equal("hasSupplierDebts" in without.setup, false);
  assert.deepEqual([summary.attention.payablesOverdueCount, summary.attention.payablesDueSoonCount, summary.setup.hasPurchases, summary.modules.purchases], [3, 0, true, true]);
  assert.deepEqual([summary.period, summary.month], [without.period, without.month], "the profit does not change");
  for (const absent of ["purchases", "payables"]) assert.equal(absent in without, false); assert.equal("hasPurchases" in without.setup, false); assert.equal("payablesOverdueCount" in without.attention, false);
  assert.equal(presentSummary(base, null, at, 7, null, { key: "hoy" }, data).payables?.balance, "690", "what is owed is of today, in every period");
});

test("the rows are validated: no numbers for money, no repeated day, no negative debt, nothing else", () => {
  const period = { from: "2026-11-25", to: "2026-11-25", previous: { from: "2026-11-24", to: "2026-11-24" } };
  for (const bad of [raw({ balance: "-1" }), raw({ balance: 5 as never }), { ...raw(), extra: 1 }, raw({ days: [day("2026-11-25", "-1", "0")] }), raw({ days: [day("2026-11-25", "1", "0"), day("2026-11-25", "1", "0")] })]) assert.throws(() => presentPurchases(bad, period), JSON.stringify(bad));
});

test("SQL: one statement, read only, the owner as a parameter in every table", async () => {
  const sql = dashboardPurchasesSql("owner-a", at, { key: "mes" });
  assert.ok(!sql.sql.includes("owner-a")); assert.ok(sql.values.includes("2026-10-01") && sql.values.includes("2026-11-25")); assert.match(sql.sql, /p\.status = 'REGISTERED'/);
  const statements: string[] = [], answer = (text: string) => text.includes("CURRENT_TIMESTAMP") ? [{ asOf: at }] : [{ data: text.includes("supplier_payments") ? raw({ balance: "5", suppliers: 1 }) : base }];
  const tx = { $executeRaw: async (parts: TemplateStringsArray) => { statements.push(parts.join("?")); return 0; }, $queryRaw: async (query: TemplateStringsArray | { sql: string }) => { const text = "sql" in query ? query.sql : query.join("?"); statements.push(text); return answer(text); },
    inventoryProduct: { count: async () => 1 }, catalog: { count: async () => 1 } };
  const database = { $transaction: async (work: (t: unknown) => Promise<unknown>) => work(tx) } as never, read = async (purchases: boolean) => { statements.length = 0; const summary = await readDashboardSummary("owner-a", 7, { database, expenses: false, receivables: false, purchases }); return { summary, n: statements.length }; };
  const off = await read(false), on = await read(true); assert.equal(on.n, off.n + 1, "one more statement"); assert.equal(on.summary.payables?.balance, "5"); assert.equal(off.summary.payables, undefined);
  assert.ok(statements.every(text => !/\b(INSERT|UPDATE|DELETE)\b/.test(text))); assert.match(statements[0]!, /READ ONLY/);
});
