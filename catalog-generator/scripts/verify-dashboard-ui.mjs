import assert from "node:assert/strict";
import { bogotaTime, compare, comparedWith, costLines, periodChoice, periodName, periodQuery, rangeError, rangeText, formatAxis, formatCopCompact, longDay, movementTime, parseDashboardSummary, payableRows, plural, weekday } from "../lib/dashboard-ui.mjs";

const sp = s => s.replace(/\s/g, " ");
const series = (n, last = "2026-11-25") => Array.from({ length: n }, (_, i) => { const d = new Date(`${last}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - (n - 1) + i); return { date: d.toISOString().slice(0, 10), total: "0" }; });
const valid = (extra = {}) => ({
  success: true, generatedAt: "2026-11-25T19:32:00.000Z",
  today: { date: "2026-11-25", salesTotal: "845000", salesCount: 3, yesterdaySalesTotal: "754000" },
  month: { salesTotal: "3200000", costOfSales: "1000", salesWithoutCostCount: 2, expensesTotal: null, estimatedProfit: "3199000", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } },
  attention: { lowStockCount: 5, outOfStockCount: 0, pendingOrdersCount: 4 },
  salesSeries: series(7),
  recent: [{ kind: "SALE", id: "s1", status: "DELIVERED", total: "128000", at: "2026-11-25T19:00:00.000Z", customerName: null }],
  setup: { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true }, modules: { expenses: false }, ...extra,
});

// Compact card values: full under one million, then millions with one decimal; exact beyond 2^53.
assert.equal(sp(formatCopCompact("845000")), "$ 845.000");
assert.equal(sp(formatCopCompact("0")), "$ 0");
assert.equal(sp(formatCopCompact("999999")), "$ 999.999");
assert.equal(sp(formatCopCompact("1000000")), "$ 1 M");
assert.equal(sp(formatCopCompact("3200000")), "$ 3,2 M");
assert.equal(sp(formatCopCompact("3249999")), "$ 3,2 M");
assert.equal(sp(formatCopCompact("3250000")), "$ 3,3 M", "half away from zero");
assert.equal(sp(formatCopCompact("-3250000")), "-$ 3,3 M");
assert.equal(sp(formatCopCompact("-5000")), "-$ 5.000");
assert.equal(sp(formatCopCompact("999950000")), "$ 1.000 M");
assert.equal(sp(formatCopCompact("9007199254740993000")), "$ 9.007.199.254.741 M", "beyond Number precision");
assert.equal(sp(formatCopCompact(9223372036854775807n)), "$ 9.223.372.036.854,8 M", "BIGINT max");
// Axis labels.
assert.equal(formatAxis("0"), "0"); assert.equal(formatAxis("999"), "999"); assert.equal(formatAxis("-999"), "-999");
assert.equal(formatAxis("620000"), "620K"); assert.equal(formatAxis("1499"), "1K"); assert.equal(formatAxis("1500"), "2K");
assert.equal(formatAxis("999499"), "999K"); assert.equal(formatAxis("999500"), "1M", "never «1000K»");
assert.equal(formatAxis("845000"), "845K"); assert.equal(formatAxis("3200000"), "3,2M"); assert.equal(formatAxis("-45000"), "-45K");
assert.equal(formatAxis("9007199254740993000"), "9.007.199.254.741M");
// Comparisons.
assert.deepEqual(compare("845000", "754000"), { direction: "up", text: "+12%" });
assert.deepEqual(compare("754000", "845000"), { direction: "down", text: "-11%" });
assert.deepEqual(compare("100", "100"), { direction: "equal", text: "0%" });
assert.equal(compare("100", "0"), null, "previous period in zero: no percentage");
// R2b: against almost nothing or a loss, the difference in pesos and never «+8.446 %».
const change = (now, before) => { const value = compare(now, before); return value && { ...value, text: sp(value.text) }; };
assert.deepEqual(change("845000", "9890"), { direction: "up", text: "+$ 835.110" });
assert.deepEqual(change("10990", "1000"), { direction: "up", text: "+999%" }); assert.deepEqual(change("11000", "1000"), { direction: "up", text: "+$ 10.000" });
assert.deepEqual(change("-3000000", "100"), { direction: "down", text: "-$ 3 M" });
assert.deepEqual(change("-50", "-100"), { direction: "up", text: "+$ 50" }, "a percentage of a loss says nothing");
assert.deepEqual(change("9007199254740993000", "1"), { direction: "up", text: "+$ 9.007.199.254.741 M" });
assert.equal(compare("0", "0"), null);
// R2b: periods.
const today = "2026-11-25";
assert.equal(periodChoice(null, today), "hoy"); assert.equal(periodChoice("mes", today), "mes"); assert.equal(periodChoice("rango:2026-11-01:2026-11-25", today), "rango:2026-11-01:2026-11-25");
for (const bad of ["siempre", "rango", "rango:2026-11-01", "rango:2026-11-01:2026-11-26", "rango:2026-02-30:2026-03-01", "rango:2026-11-01:2026-11-02:x", "constructor", "rango:2025-11-24:2026-11-25"]) assert.equal(periodChoice(bad, today), "hoy", bad);
assert.deepEqual(["hoy", "7d", "rango:2026-11-01:2026-11-02"].map(periodQuery), ["", "&periodo=7d", "&desde=2026-11-01&hasta=2026-11-02"]);
assert.equal(rangeError("2025-11-25", today, today), null, "366 days");
assert.match(rangeError("2025-11-24", today, today), /366/); assert.match(rangeError("2026-11-02", "2026-11-01", today), /anterior/); assert.match(rangeError(today, "2026-11-26", today), /hoy/); assert.match(rangeError("", today, today), /dos fechas/); assert.match(rangeError("1999-12-31", "2000-01-02", today), /2000/);
assert.deepEqual([rangeText(today, today, today), rangeText("2026-11-01", today, today), rangeText("2026-10-28", "2026-11-04", today), rangeText("2025-12-31", "2026-01-01", today)],
  ["25 de noviembre", "1 al 25 de noviembre", "28 de octubre al 4 de noviembre", "31 de diciembre de 2025 al 1 de enero de 2026"]);
const figures = (from, to) => ({ from, to, salesTotal: "10", salesCount: 1, costOfSales: "4", grossProfit: "6", expensesTotal: null, netProfit: "6" });
const period = { key: "mes", ...figures("2026-11-01", today), salesWithoutCostCount: 0, undelivered: { count: 0, total: "0" }, previous: figures("2026-10-01", "2026-10-25") };
assert.equal(periodName(period), "del mes"); assert.deepEqual(comparedWith(period), { against: "vs los mismos días de octubre", equal: "Igual que los mismos días de octubre" });
assert.equal(comparedWith({ ...period, key: "rango" }).against, "vs los 25 días anteriores");
assert.equal(comparedWith({ ...period, key: "mes_anterior", previous: figures("2026-09-01", "2026-09-30") }).against, "vs septiembre");
assert.equal(parseDashboardSummary(valid(), 7).period, null, "an older API sends no period"); assert.deepEqual(parseDashboardSummary(valid({ period }), 7).period, period);
for (const bad of [{ ...period, key: "siempre" }, { ...period, netProfit: 6 }, { ...period, expensesTotal: "1" }, { ...period, from: "2026-12-01" }, { ...period, previous: undefined }, { ...period, undelivered: { count: 1 } }])
  assert.throws(() => parseDashboardSummary(valid({ period: bad }), 7), /no es válida/, JSON.stringify(bad));
// F2c-8: what the suppliers did not recognise is part of the cost and has its own line; an older API does not send it.
assert.deepEqual(costLines(period), { sold: "4", loss: null, writeOff: null }); assert.deepEqual(costLines({ costOfSales: "42500", supplierReturnLoss: "2500" }), { sold: "40000", loss: "2500", writeOff: null }); assert.deepEqual(costLines({ costOfSales: "54500", supplierReturnLoss: "2500", writeOffLoss: "12000" }), { sold: "40000", loss: "2500", writeOff: "12000" }); assert.deepEqual(costLines({ costOfSales: "0", supplierReturnLoss: "0" }), { sold: "0", loss: null, writeOff: null });
assert.deepEqual(parseDashboardSummary(valid({ period: { ...period, supplierReturnLoss: "3" } }), 7).period.supplierReturnLoss, "3"); assert.throws(() => parseDashboardSummary(valid({ period: { ...period, supplierReturnLoss: "-3" } }), 7), /no es válida/); assert.equal(parseDashboardSummary(valid({ period: { ...period, writeOffLoss: "3" } }), 7).period.writeOffLoss, "3"); assert.throws(() => parseDashboardSummary(valid({ period: { ...period, writeOffLoss: "-3" } }), 7), /no es válida/);
// Dates and words.
assert.equal(bogotaTime("2026-11-25T19:32:00.000Z"), "14:32");
assert.equal(bogotaTime("2026-11-26T04:59:00.000Z"), "23:59");
assert.equal(movementTime("2026-11-25T19:00:00.000Z", "2026-11-25"), "Hoy, 14:00");
assert.match(movementTime("2026-11-25T04:00:00.000Z", "2026-11-25"), /^24 de nov, 23:00$/, "04:00 UTC is still yesterday in Bogotá");
assert.equal(weekday("2026-11-23"), "Lun"); assert.equal(weekday("2026-11-29"), "Dom");
assert.equal(longDay("2026-11-25"), "Miércoles, 25 de noviembre");
assert.equal(plural(1, "venta", "ventas"), "1 venta"); assert.equal(plural(2, "venta", "ventas"), "2 ventas");

// Validator: valid responses pass; missing fields, wrong types and broken series fail.
assert.equal(parseDashboardSummary(valid(), 7).today.salesTotal, "845000");
const withExpenses = valid({ modules: { expenses: true }, month: { ...valid().month, expensesTotal: "980000", previousMonth: { salesTotal: "0", expensesTotal: "0", estimatedProfit: "0" } } });
assert.equal(parseDashboardSummary(withExpenses, 7).month.expensesTotal, "980000");
const withScheduled = valid({ modules: { expenses: false, scheduledExpenses: true }, attention: { ...valid().attention, scheduledDueSoonCount: 2, scheduledOverdueCount: 1 } });
assert.equal(parseDashboardSummary(withScheduled, 7).attention.scheduledOverdueCount, 1, "F1b attention counts");
const broken = [
  valid({ success: false }), { ...valid(), today: undefined }, valid({ today: { ...valid().today, salesTotal: 845000 } }), valid({ today: { ...valid().today, salesTotal: "1.5" } }),
  valid({ month: { ...valid().month, expensesTotal: "10" } }), valid({ modules: { expenses: true } }), valid({ attention: { ...valid().attention, lowStockCount: -1 } }),
  valid({ salesSeries: series(6) }), valid({ salesSeries: series(7, "2026-11-24") }), valid({ salesSeries: [...series(7).slice(0, 6).reverse(), series(7)[6]] }),
  valid({ recent: Array(6).fill(valid().recent[0]) }), valid({ recent: [{ ...valid().recent[0], status: "DRAFT" }] }), valid({ setup: { hasInventoryItems: "yes", hasPublishedCatalog: true, hasSales: true } }),
  valid({ generatedAt: "ayer" }), null, [],
  valid({ modules: { expenses: false, scheduledExpenses: true } }), valid({ modules: { expenses: false, scheduledExpenses: "yes" } }),
  valid({ attention: { ...valid().attention, scheduledDueSoonCount: 2, scheduledOverdueCount: 0 } }),
  valid({ modules: { expenses: false, scheduledExpenses: true }, attention: { ...valid().attention, scheduledDueSoonCount: -1, scheduledOverdueCount: 0 } }),
];
for (const value of broken) assert.throws(() => parseDashboardSummary(value, 7), /no es válida/, JSON.stringify(value)?.slice(0, 80));
assert.throws(() => parseDashboardSummary(valid(), 30), /no es válida/, "series length must match the requested range");

// F2-3: Cartera block, optional. Without it (API before F2-3) the screen gets null and hides «Te deben».
const block = { debtTotal: "12345678901234567", debtCustomers: 6, overdueTotal: "680000", overdueCount: 3, pendingOrderBalance: "0", creditTotal: "100000" };
assert.equal(parseDashboardSummary(valid(), 7).receivables, null, "no block: null");
assert.deepEqual(parseDashboardSummary(valid({ modules: { expenses: false, receivables: true }, receivables: block }), 7).receivables, block);
assert.equal(parseDashboardSummary(valid({ modules: { expenses: false, receivables: false }, receivables: block }), 7).receivables, null, "module off: hidden");
for (const bad of [{ ...block, debtTotal: 1 }, { ...block, overdueTotal: "-1" }, { ...block, overdueCount: -1 }, { ...block, debtCustomers: undefined }, "x"])
  assert.throws(() => parseDashboardSummary(valid({ modules: { expenses: false, receivables: true }, receivables: bad }), 7), /no es válida/, JSON.stringify(bad));
assert.throws(() => parseDashboardSummary(valid({ modules: { expenses: false, receivables: "yes" } }), 7), /no es válida/);

// F2c-6: Compras, optional: without it (older API) both blocks are null.
const nothing = { count: 0, total: "0", suppliers: 0, items: [] }, spent = { invested: "1000", paid: "-5", purchasesCount: 2, previous: { invested: "0", paid: "0", purchasesCount: 0 } };
const owed = { balance: "690", suppliers: 4, dueSoon: { count: 1, total: "10", suppliers: 1, items: [{ supplierId: "a", name: "Sur", count: 1, total: "10", dueDate: "2026-11-25" }] },
  overdue: { count: 5, total: "80", suppliers: 3, items: [{ supplierId: "a", name: "Sur", count: 2, total: "50", dueDate: "2026-11-20" }, { supplierId: "b", name: "Norte", count: 1, total: "20", dueDate: "2025-12-31" }] } };
const bought = (purchases, payables, setup = {}) => valid({ purchases, payables, setup: { ...valid().setup, hasPurchases: true, ...setup } });
assert.deepEqual([parseDashboardSummary(valid(), 7).purchases, parseDashboardSummary(valid(), 7).payables], [null, null], "older API: hidden");
assert.deepEqual(parseDashboardSummary(bought(spent, owed), 7).payables, owed); assert.equal(parseDashboardSummary(bought(spent, owed), 7).purchases.paid, "-5", "a reversal of another period");
for (const bad of [bought(spent), bought(undefined, owed), bought({ ...spent, invested: "-1" }, owed), bought({ ...spent, paid: 5 }, owed), bought({ ...spent, previous: undefined }, owed), bought(spent, { ...owed, balance: "-1" }), bought(spent, { ...owed, overdue: { ...nothing, items: [{ supplierId: "a" }] } }), bought(spent, owed, { hasPurchases: 1 })])
  assert.throws(() => parseDashboardSummary(bad, 7), /no es válida/, JSON.stringify(bad));
assert.deepEqual(payableRows(owed, "2026-11-25").map(row => [row.overdue, row.supplierId, row.detail || row.text]), [[true, "a", "2 deudas vencidas, la primera el 20 de noviembre"], [true, "b", "Venció el 31 de diciembre de 2025"], [true, null, "1 proveedor más con deudas vencidas"], [false, "a", "Vence hoy"]]);
// F2c-7: what was given back, the credit in favour and the opening debts; without them (API of F2c-6), the same as before.
const back = { total: "37500", credited: "30000", refunded: "7500", returnsCount: 2 };
const given = parseDashboardSummary(bought({ ...spent, returned: back }, { ...owed, credit: "2500" }, { hasSupplierDebts: true }), 7); assert.deepEqual([given.purchases.returned, given.payables.credit, given.setup.hasSupplierDebts], [back, "2500", true]);
for (const bad of [bought({ ...spent, returned: { ...back, total: "-1" } }, owed), bought({ ...spent, returned: { ...back, returnsCount: "2" } }, owed), bought(spent, { ...owed, credit: 5 }), bought(spent, owed, { hasSupplierDebts: 1 })]) assert.throws(() => parseDashboardSummary(bad, 7), /no es válida/, JSON.stringify(bad));
assert.deepEqual(payableRows({ ...owed, overdue: nothing, dueSoon: nothing }, "2026-11-25"), []);

console.log("PASS dashboard UI: BigInt formatting and abbreviations, comparisons, Bogotá times, strict summary validation, optional Cartera block");
