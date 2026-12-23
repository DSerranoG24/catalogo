import { z } from "zod";
import type { Range } from "./profit";

/**
 * F2c-6: Compras in Inicio (docs/purchases-contract.md, 22). Never part of the profit (profit.ts knows nothing of this file).
 *
 * - invested = Σ total, freight included, of the REGISTERED purchases by purchasedOn. A voided purchase does not count on any day.
 * - paid = Σ paidAmount of those purchases + the abonos by paidOn − the reversals of abonos by their own paidOn. It can be negative: an abono
 *   of another period reversed in this one.
 * - balance = what is owed today to every supplier («Lo que debo», the same documents). It has no period and is not compared.
 * - Attention: open debts with a due date, overdue (before today) or due soon (today and the next 7 days, as the scheduled payments). One
 *   without a due date is never here.
 * Money is a decimal string added up with BigInt; days are Bogotá calendar dates.
 */
export const PAYABLES_SOON_DAYS = 7;
/** Suppliers named per colour in «Requiere tu atención»; the others are only counted. */
export const PAYABLES_SHOWN = 3;

const money = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const amount = z.string().regex(/^(0|[1-9][0-9]*)$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const due = z.object({ count, total: amount, suppliers: count, items: z.array(z.object({ supplierId: z.string(), name: z.string(), count, total: amount, dueDate: z.iso.date() }).strict()).max(PAYABLES_SHOWN) }).strict();
export const rawPurchasesSchema = z.object({
  hasPurchases: z.boolean(),
  days: z.array(z.object({ date: z.iso.date(), invested: amount, paid: money, count }).strict()),
  balance: amount, suppliers: count, overdue: due, dueSoon: due,
}).strict();
export type RawPurchases = z.infer<typeof rawPurchasesSchema>;

/** What was invested and paid in a range, from its days. */
export function purchaseFigures(days: RawPurchases["days"], { from, to }: Range) {
  let invested = 0n, paid = 0n, purchasesCount = 0;
  for (const day of days) if (day.date >= from && day.date <= to) { invested += BigInt(day.invested); paid += BigInt(day.paid); purchasesCount += day.count; }
  return { invested: invested.toString(), paid: paid.toString(), purchasesCount };
}
/** The blocks of the answer. The period is the one of the profit (dashboard-period.ts). */
export function presentPurchases(rawData: unknown, period: Range & { previous: Range }) {
  const raw = rawPurchasesSchema.parse(rawData);
  if (new Set(raw.days.map(day => day.date)).size !== raw.days.length) throw new Error("DUPLICATE_DASHBOARD_DAY");
  return {
    hasPurchases: raw.hasPurchases,
    attention: { payablesOverdueCount: raw.overdue.count, payablesDueSoonCount: raw.dueSoon.count },
    purchases: { ...purchaseFigures(raw.days, period), previous: purchaseFigures(raw.days, period.previous) },
    payables: { balance: raw.balance, suppliers: raw.suppliers, overdue: raw.overdue, dueSoon: raw.dueSoon },
  };
}
