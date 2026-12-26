import { Prisma } from "@prisma/client";

/**
 * R2b: the only rule of profit of the server (docs/dashboard-summary.md). Inicio (today, any period, month and previous month) and
 * «Ganancia del mes» of the workshop use it.
 *
 * - Sales: what was sold AND delivered in the period, less the returns registered in the period.
 * - Cost: the cost copied in each line, less the cost of what came back to the stock, plus the costs of the workshop orders that ended
 *   without a charge in the period, plus what the suppliers did not recognise of the goods given back in the period and the stock written off in it (F2c-8).
 * - Gross profit = sales − cost. Net profit = gross profit − expenses (0 while the expenses module is off).
 * Everything is BigInt COP; a figure can be negative.
 */
export function profitOf({ sales, cost, expenses }: { sales: bigint; cost: bigint; expenses: bigint | null }) {
  const gross = sales - cost;
  return { gross, net: gross - (expenses ?? 0n) };
}

/** The moment a sale counts: its delivery. A sale delivered always has one; confirmedAt covers rows imported without it. */
export const soldAtSql = (alias = "s") => { const s = Prisma.raw(`"${alias}"`); return Prisma.sql`coalesce(${s}."deliveredAt", ${s}."confirmedAt")`; };
/** Delivered, also if it was returned later (the return subtracts on its own day). */
export const SOLD = Prisma.sql`('DELIVERED', 'RETURNED')`;

/** Calendar days in Bogotá, both included. */
export type Range = { from: string; to: string };
/** What happened in one Bogotá day, as the database adds it up. Money as decimal strings. */
export type DayFigures = { date: string; sales: string; returns: string; cost: string; costBack: string; uncharged: string; supplierLoss: string; writeOff: string; count: number; missing: number };
export type DayExpenses = { date: string; amount: string };

/** The figures of a range from its days: a month is, by construction, the sum of its days. */
export function rangeFigures(days: DayFigures[], expenses: DayExpenses[] | null, { from, to }: Range) {
  const inside = (row: { date: string }) => row.date >= from && row.date <= to;
  let sales = 0n, cost = 0n, supplierLoss = 0n, writeOff = 0n, salesCount = 0, salesWithoutCostCount = 0;
  for (const day of days.filter(inside)) {
    sales += BigInt(day.sales) - BigInt(day.returns);
    cost += BigInt(day.cost) - BigInt(day.costBack) + BigInt(day.uncharged) + BigInt(day.supplierLoss) + BigInt(day.writeOff);
    supplierLoss += BigInt(day.supplierLoss); writeOff += BigInt(day.writeOff);
    salesCount += day.count; salesWithoutCostCount += day.missing;
  }
  const spent = expenses && expenses.filter(inside).reduce((total, row) => total + BigInt(row.amount), 0n);
  const { gross, net } = profitOf({ sales, cost, expenses: spent });
  return { salesTotal: sales.toString(), salesCount, costOfSales: cost.toString(), supplierReturnLoss: supplierLoss.toString(), writeOffLoss: writeOff.toString(), grossProfit: gross.toString(),
    expensesTotal: spent === null ? null : spent.toString(), netProfit: net.toString(), salesWithoutCostCount };
}
