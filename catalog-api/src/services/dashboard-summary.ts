import { z } from "zod";
import { daysOf, MAX_RANGE_DAYS, monthBefore, monthStart, PERIOD_KEYS, plusDays, resolvePeriod, type Period, type PeriodQuery } from "./dashboard-period";
import { presentPurchases } from "./dashboard-purchases";
import { rangeFigures } from "./profit";

/**
 * Inicio summary (GET /api/dashboard/summary). Definitions, also in docs/dashboard-summary.md:
 *
 * - Day: calendar day in America/Bogota. Instants are stored as UTC.
 * - The figures (sales, cost, gross and net profit) come from one function, rangeFigures (profit.ts), over the days that the SQL adds up.
 * - Sales of a day (R2b) = Σ "Sale".total of the sales delivered that day (status DELIVERED or RETURNED, by deliveredAt), minus the value of
 *   the returns registered that day. A CONFIRMED sale counts when it is delivered; until then it is only told in period.undelivered.
 *   CANCELLED and DRAFT never count.
 * - Value of a return = Σ (unitPrice − unitDiscount) × receivedQuantity of its lines, from the sale line
 *   snapshot. Exact: a CHECK guarantees lineTotal = (unitPrice − unitDiscount) × quantity. No refund is recorded
 *   (contract: no payments), so this is the sale value given back, not money paid out.
 * - costOfSales of a period = Σ unitCost × quantity of the lines of the sales delivered in the period
 *   − Σ unitCost × resellableQuantity of the returns registered in the period (resellable units go back to
 *   stock; damaged units keep their cost as a loss). Lines without unitCost add no cost; each sale with at least
 *   one such line counts once in salesWithoutCostCount.
 * - F4-5: the charge of a service order is a sale like the others, and its cost, its internal costs. An order that ended without a charge
 *   (cancelled, or delivered for $ 0) is not a sale: its internal costs add to costOfSales the Bogotá day it ended, and a part used without a
 *   cost counts in salesWithoutCostCount, so that the profit says it is incomplete (service-order-charge.ts, unchargedCostsSql).
 * - F2c-8: a return to a supplier that recognises less than what the goods cost is a loss: value − amount of the returns in force, the day of
 *   the return (returnedOn). It is part of costOfSales, so that sales − cost is still the profit for any panel, and it is told apart in
 *   supplierReturnLoss. A reversed return does not count on any day.
 * - F2c-8: a write-off of stock (I-4) is a loss too: the cost it copied (lossTotal), the Bogotá day it was registered. Part of costOfSales and
 *   told apart in writeOffLoss. What a customer gave back damaged is not counted again: it already kept its cost the day of that return.
 *   A write-off without a cost adds nothing.
 * - expensesTotal: CONFIRMED expenses of the period (F1a), by expenseDate (a Bogotá calendar date); VOIDED never count.
 * - estimatedProfit = salesTotal − costOfSales − (expensesTotal ?? 0). It can be negative.
 * - period (R2b): the figures of the period asked for (dashboard-period.ts), «hoy» by default, and those of the previous one.
 * - Month = from the 1st of the current Bogotá month to today (inclusive); previous month = the whole previous
 *   calendar month.
 * - lowStockCount: items with minimumStock > 0 and 0 < stock ≤ minimumStock. outOfStockCount: stock = 0, without the services (they have none). Neither counts the archived products nor the spare parts (F4-3, F4-4).
 * - pendingOrdersCount: PENDING orders, not anonymized, of any catalog of the owner.
 * - scheduledDueSoonCount / scheduledOverdueCount (F1b): PENDING scheduled payments due between today and today + 7, and
 *   before today. Scheduled payments never add to sales, costs, expenses or profit; this read never generates them.
 * - recent: the 5 latest sales with a confirmation (any status but DRAFT), by confirmedAt.
 * - receivables (F2-3, optional block): the Cartera summary of F2-2 (readReceivablesSummary, the same query as
 *   GET /receivables/summary) on the Bogotá day of the database clock: debtTotal («Te deben») and debtCustomers,
 *   overdueTotal and overdueCount (customers with an overdue document), pendingOrderBalance and creditTotal (apart).
 * - purchases and payables (F2c-6, optional blocks): what was invested and paid to suppliers in the period, and what is owed today
 *   (dashboard-purchases.ts). They never enter in the profit.
 * Money is always a decimal string computed with BigInt; it is never converted to Number.
 */

/** Modules available in this build. expenses: F1a (migration 20261125000000_operating_expenses and /api/expenses). */
export const DASHBOARD_MODULES: Readonly<{ expenses: boolean }> = { expenses: true };
/** F4-6: serviceRemindersCount and serviceAbandonCount: devices ready that nobody picked up (service-order-pending.ts). */
/** F1b scheduled payments (migration 20261126000000_scheduled_expense_payments): attention counts are read from it. */
export const SCHEDULED_EXPENSES_MODULE = true;
/** F2-3: Cartera figures (receivables block) from the F2-2 summary. */
export const RECEIVABLES_MODULE = true;
/** F2c-6: Compras (purchases and payables blocks, setup.hasPurchases and the counts of attention). */
export const PURCHASES_MODULE = true;

export const DASHBOARD_DAYS = [7, 30, 90] as const;
export type DashboardDays = (typeof DASHBOARD_DAYS)[number];
export class DashboardQueryError extends Error { constructor() { super("INVALID_DASHBOARD_QUERY"); } }

// Express parses repeated parameters as arrays and nested ones as objects: both fail the string enum.
const day = z.iso.date().refine(value => value >= "2000-01-01");
export const dashboardQuerySchema = z.object({ days: z.enum(["7", "30", "90"]).optional(), periodo: z.enum(PERIOD_KEYS).optional(), desde: day.optional(), hasta: day.optional() }).strict()
  .refine(q => (q.desde === undefined) === (q.hasta === undefined) && (q.desde === undefined || q.periodo === undefined))
  .refine(q => !q.desde || !q.hasta || (q.desde <= q.hasta && daysOf({ from: q.desde, to: q.hasta }) <= MAX_RANGE_DAYS));
/** R2b: `periodo`, or `desde` and `hasta`; without them, «hoy». A range that ends after today is rejected by readDashboardSummary, with the clock of the database. */
export function parseDashboardQuery(query: unknown): { days: DashboardDays; period: PeriodQuery } {
  const parsed = dashboardQuerySchema.safeParse(query);
  if (!parsed.success) throw new DashboardQueryError();
  const { days, periodo, desde, hasta } = parsed.data;
  return { days: Number(days ?? "7") as DashboardDays, period: desde && hasta ? { key: "rango", from: desde, to: hasta } : { key: periodo ?? "hoy" } };
}
export function periodFor(query: PeriodQuery, today: string): Period {
  if (query.key === "rango" && query.to > today) throw new DashboardQueryError();
  return resolvePeriod(query, today);
}
/** The first day the figures need: the chart, the previous month (so also «ayer»), or the days compared of the period. */
export const figuresSince = (today: string, days: DashboardDays) => [plusDays(today, 1 - days), monthBefore(today).from].sort()[0]!;

const money = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const isoDay = z.iso.date();
export const rawSummarySchema = z.object({
  today: isoDay,
  // One row per day with activity, of the days of the chart and the months and of those of the period.
  days: z.array(z.object({ date: isoDay, sales: money, returns: money, cost: money, costBack: money, uncharged: money, supplierLoss: money, writeOff: money, count, missing: count }).strict()),
  undelivered: z.object({ count, total: money }).strict(),
  attention: z.object({ low: count, out: count, pending: count, dueSoon: count, overdue: count, serviceRemind: count, serviceAbandon: count }).strict(),
  recent: z.array(z.object({ id: z.string(), status: z.enum(["CONFIRMED", "DELIVERED", "CANCELLED", "RETURNED"]), total: money, at: z.iso.datetime(), customerName: z.string().nullable() }).strict()).max(5),
  setup: z.object({ hasInventoryItems: z.boolean(), hasPublishedCatalog: z.boolean(), hasSales: z.boolean() }).strict(),
}).strict();
export const rawExpensesSchema = z.array(z.object({ date: isoDay, amount: money }).strict());
const amount = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const rawReceivablesSchema = z.object({ debtTotal: amount, debtCustomers: count, overdueTotal: amount, overdueCustomers: count, pendingOrderBalance: amount, creditTotal: amount }).passthrough();
export type RawSummary = z.infer<typeof rawSummarySchema>;
export type RawExpenses = z.infer<typeof rawExpensesSchema>;

/** Every day of the range, oldest first, with zero on days without activity. */
export function fillSeries(today: string, days: DashboardDays, points: { date: string; total: string }[]) {
  const byDay = new Map(points.map(point => [point.date, point.total]));
  if (byDay.size !== points.length) throw new Error("DUPLICATE_DASHBOARD_DAY");
  const series = Array.from({ length: days }, (_, index) => {
    const day = new Date(`${today}T00:00:00Z`); day.setUTCDate(day.getUTCDate() - (days - 1) + index);
    const date = day.toISOString().slice(0, 10);
    return { date, total: byDay.get(date) ?? "0" };
  });
  if (points.some(point => !series.some(entry => entry.date === point.date))) throw new Error("OUT_OF_RANGE_DASHBOARD_DAY");
  return series;
}

export function presentSummary(rawData: unknown, rawExpenses: unknown | null, generatedAt: Date, days: DashboardDays, rawReceivables: unknown | null = null, query: PeriodQuery = { key: "hoy" }, rawPurchases: unknown | null = null) {
  const raw = rawSummarySchema.parse(rawData);
  const expenses = rawExpenses === null ? null : rawExpensesSchema.parse(rawExpenses);
  const receivables = rawReceivables === null ? null : rawReceivablesSchema.parse(rawReceivables);
  if (new Set(raw.days.map(row => row.date)).size !== raw.days.length) throw new Error("DUPLICATE_DASHBOARD_DAY");
  const figures = (range: { from: string; to: string }) => rangeFigures(raw.days, expenses, range);
  const period = periodFor(query, raw.today), yesterday = plusDays(raw.today, -1), seriesStart = plusDays(raw.today, 1 - days);
  const today = figures({ from: raw.today, to: raw.today }), month = figures({ from: monthStart(raw.today), to: raw.today }), before = figures(monthBefore(raw.today));
  const buying = rawPurchases === null ? null : presentPurchases(rawPurchases, period);
  const { salesWithoutCostCount: _missing, ...previous } = figures(period.previous);
  return {
    success: true as const,
    generatedAt: generatedAt.toISOString(),
    today: { date: raw.today, salesTotal: today.salesTotal, salesCount: today.salesCount, yesterdaySalesTotal: figures({ from: yesterday, to: yesterday }).salesTotal },
    // R2b: the period chosen in Inicio. `undelivered` is not part of any figure: sales confirmed in the period that are still to be delivered.
    period: { key: period.key, from: period.from, to: period.to, ...figures(period), undelivered: raw.undelivered, previous: { ...period.previous, ...previous } },
    // Kept for the panel before R2b; estimatedProfit is the net profit.
    month: {
      salesTotal: month.salesTotal, costOfSales: month.costOfSales, salesWithoutCostCount: month.salesWithoutCostCount,
      expensesTotal: month.expensesTotal, estimatedProfit: month.netProfit,
      previousMonth: { salesTotal: before.salesTotal, expensesTotal: before.expensesTotal, estimatedProfit: before.netProfit },
    },
    attention: { lowStockCount: raw.attention.low, outOfStockCount: raw.attention.out, pendingOrdersCount: raw.attention.pending,
      scheduledDueSoonCount: raw.attention.dueSoon, scheduledOverdueCount: raw.attention.overdue,
      serviceRemindersCount: raw.attention.serviceRemind, serviceAbandonCount: raw.attention.serviceAbandon, ...buying?.attention },
    salesSeries: fillSeries(raw.today, days, raw.days.filter(row => row.date >= seriesStart && row.date <= raw.today).map(row => ({ date: row.date, total: (BigInt(row.sales) - BigInt(row.returns)).toString() }))),
    recent: raw.recent.map(sale => ({ kind: "SALE" as const, ...sale })),
    setup: { ...raw.setup, ...(buying ? { hasPurchases: buying.hasPurchases, hasSupplierDebts: buying.hasOpeningDebts } : {}) },
    // Optional (F2-3): absent when the module is off. A client must work without it.
    ...(receivables ? { receivables: { debtTotal: receivables.debtTotal, debtCustomers: receivables.debtCustomers, overdueTotal: receivables.overdueTotal,
      overdueCount: receivables.overdueCustomers, pendingOrderBalance: receivables.pendingOrderBalance, creditTotal: receivables.creditTotal } } : {}),
    // Optional (F2c-6), like Cartera.
    ...(buying ? { purchases: buying.purchases, payables: buying.payables } : {}),
    modules: { expenses: expenses !== null, scheduledExpenses: SCHEDULED_EXPENSES_MODULE, receivables: receivables !== null, ...(buying ? { purchases: true } : {}) },
  };
}
export type DashboardSummary = ReturnType<typeof presentSummary>;
