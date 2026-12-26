import assert from "node:assert/strict";
import test from "node:test";
import { daysOf, resolvePeriod } from "./dashboard-period";
import { profitOf, rangeFigures, type DayFigures } from "./profit";

const day = (date: string, patch: Partial<DayFigures> = {}): DayFigures => ({ date, sales: "0", returns: "0", cost: "0", costBack: "0", uncharged: "0", supplierLoss: "0", writeOff: "0", count: 0, missing: 0, ...patch });
const one = (rows: DayFigures[], expenses: { date: string; amount: string }[] | null = [], from = "2026-12-21", to = from) => rangeFigures(rows, expenses, { from, to });

test("profitOf: gross = sales − cost, net = gross − expenses; BigInt and negative", () => {
  assert.deepEqual(profitOf({ sales: 100n, cost: 60n, expenses: 15n }), { gross: 40n, net: 25n });
  assert.deepEqual(profitOf({ sales: 100n, cost: 60n, expenses: null }), { gross: 40n, net: 40n }, "without the expenses module");
  assert.deepEqual(profitOf({ sales: 9007199254740993001n, cost: 1n, expenses: 9007199254740993001n }), { gross: 9007199254740993000n, net: -1n });
});

test("a sale with cost and one without it: the second adds no cost and is told", () => {
  const figures = one([day("2026-12-21", { sales: "150000", cost: "60000", count: 2, missing: 1 })]);
  assert.deepEqual(figures, { salesTotal: "150000", salesCount: 2, costOfSales: "60000", supplierReturnLoss: "0", writeOffLoss: "0", grossProfit: "90000", expensesTotal: "0", netProfit: "90000", salesWithoutCostCount: 1 });
});

test("a return on another day: the sale keeps its day; the return lowers its own", () => {
  const rows = [day("2026-12-20", { sales: "100000", cost: "60000", count: 1 }), day("2026-12-21", { returns: "100000", costBack: "60000" })];
  assert.equal(one(rows, [], "2026-12-20").grossProfit, "40000");
  assert.equal(one(rows).grossProfit, "-40000");
  assert.equal(one(rows, [], "2026-12-20", "2026-12-21").grossProfit, "0", "both days together");
  assert.equal(one([rows[0]!, day("2026-12-21", { returns: "100000" })], [], "2026-12-20", "2026-12-21").grossProfit, "-60000", "damaged: its cost is lost");
});

test("workshop: a charge with spare parts is a sale with cost; an order without a charge only takes its costs, the day it ends", () => {
  assert.equal(one([day("2026-12-21", { sales: "180000", cost: "70000", count: 1 })]).grossProfit, "110000");
  const uncharged = one([day("2026-12-21", { uncharged: "8000", missing: 1 })]);
  assert.deepEqual([uncharged.salesTotal, uncharged.salesCount, uncharged.costOfSales, uncharged.grossProfit, uncharged.salesWithoutCostCount], ["0", 0, "8000", "-8000", 1]);
});

test("F2c-8: what a supplier does not recognise of a return is a loss of that day, part of the cost and told apart", () => {
  const rows = [day("2026-12-20", { supplierLoss: "7500" }), day("2026-12-21", { sales: "100000", cost: "40000", supplierLoss: "2500", count: 1 })];
  const now = one(rows, [{ date: "2026-12-21", amount: "10000" }]);
  assert.deepEqual([now.salesTotal, now.costOfSales, now.supplierReturnLoss, now.grossProfit, now.netProfit, now.salesCount, now.salesWithoutCostCount], ["100000", "42500", "2500", "57500", "47500", 1, 0]);
  const only = one(rows, [], "2026-12-20"); assert.deepEqual([only.costOfSales, only.supplierReturnLoss, only.grossProfit, only.netProfit], ["7500", "7500", "-7500", "-7500"], "a day without sales");
  assert.equal(one(rows, [], "2026-12-20", "2026-12-21").supplierReturnLoss, "10000");
});

test("F2c-8: a write-off of stock is a loss of that day, apart from the one of a return to a supplier", () => {
  const rows = [day("2026-12-20", { writeOff: "24000" }), day("2026-12-21", { sales: "100000", cost: "40000", supplierLoss: "2500", writeOff: "12000", count: 1 })];
  const now = one(rows, [{ date: "2026-12-21", amount: "10000" }]);
  assert.deepEqual([now.costOfSales, now.supplierReturnLoss, now.writeOffLoss, now.grossProfit, now.netProfit, now.salesCount], ["54500", "2500", "12000", "45500", "35500", 1]);
  const only = one(rows, [], "2026-12-20"); assert.deepEqual([only.salesTotal, only.costOfSales, only.supplierReturnLoss, only.writeOffLoss, only.netProfit], ["0", "24000", "0", "24000", "-24000"], "a day without sales");
});

test("fixed and variable expenses lower only the net profit, the day of the expense", () => {
  const rows = [day("2026-12-21", { sales: "100000", cost: "40000", count: 1 })], expenses = [{ date: "2026-12-05", amount: "900000" }, { date: "2026-12-21", amount: "15000" }];
  assert.deepEqual([one(rows, expenses).grossProfit, one(rows, expenses).netProfit], ["60000", "45000"], "the rent of the 5th does not touch the 21st");
  assert.equal(one(rows, expenses, "2026-12-01", "2026-12-21").netProfit, "-855000");
  assert.deepEqual([one(rows, null).expensesTotal, one(rows, null).netProfit], [null, "60000"]);
});

test("the days of a month add up to the month", () => {
  const rows = Array.from({ length: 31 }, (_, i) => day(`2026-12-${String(i + 1).padStart(2, "0")}`, { sales: String(1000 * (i + 1)), returns: String(7 * i), cost: String(300 * i), costBack: String(i), uncharged: String(i % 3), supplierLoss: String(i % 5), writeOff: String(i % 7), count: 1 }));
  const expenses = rows.map((row, i) => ({ date: row.date, amount: String(11 * i) }));
  const month = one(rows, expenses, "2026-12-01", "2026-12-31"), days = rows.map(row => one(rows, expenses, row.date));
  for (const key of ["salesTotal", "costOfSales", "grossProfit", "expensesTotal", "netProfit"] as const) assert.equal(days.reduce((sum, d) => sum + BigInt(d[key]!), 0n).toString(), month[key], key);
});

test("periods: days, previous period of the same length, short months and leap years", () => {
  const range = (key: "hoy" | "ayer" | "7d" | "mes" | "mes_anterior", today: string) => { const p = resolvePeriod({ key }, today); return [p.from, p.to, p.previous.from, p.previous.to]; };
  assert.deepEqual(range("hoy", "2027-01-01"), ["2027-01-01", "2027-01-01", "2026-12-31", "2026-12-31"]);
  assert.deepEqual(range("ayer", "2026-12-21"), ["2026-12-20", "2026-12-20", "2026-12-19", "2026-12-19"]);
  assert.deepEqual(range("7d", "2026-12-21"), ["2026-12-15", "2026-12-21", "2026-12-08", "2026-12-14"]);
  assert.deepEqual(range("mes", "2026-12-21"), ["2026-12-01", "2026-12-21", "2026-11-01", "2026-11-21"], "the same days of the previous month");
  assert.deepEqual(range("mes", "2026-03-31"), ["2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28"], "February ends before");
  assert.deepEqual(range("mes_anterior", "2028-03-15"), ["2028-02-01", "2028-02-29", "2028-01-01", "2028-01-31"]);
  const p = resolvePeriod({ key: "rango", from: "2026-02-10", to: "2026-02-19" }, "2026-12-21");
  assert.deepEqual(p.previous, { from: "2026-01-31", to: "2026-02-09" }); assert.equal(daysOf(p), daysOf(p.previous));
  assert.equal(daysOf({ from: "2028-01-01", to: "2028-12-31" }), 366);
});
