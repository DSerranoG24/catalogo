// «Lo que debo» (F2c-4, docs/purchases-contract.md, 4.10, 6.6 and 18): pure rules, the mirror of Cartera (receivables.ts). Money is BigInt
// COP; calendar dates are America/Bogota "YYYY-MM-DD" strings.
import { dueStatus, type DueStatus } from "./receivables";
import { purchaseLabel } from "./purchases";

export type PayableType = "PURCHASE" | "OPENING_DEBT";
/** What is owed on one document: a purchase on credit or an opening debt. `since` is the day of the purchase or the day the debt was registered. */
export type PayableDocument = { type: PayableType; id: string; supplierId: string; number: number | null; since: string; dueDate: string | null; createdAt: Date; amount: bigint; balance: bigint };

/** The day that orders a debt. Without a due date it counts as due on its own day, as Cartera does with a sale delivered without one. */
export const effectiveDue = (document: Pick<PayableDocument, "dueDate" | "since">) => document.dueDate ?? document.since;
const compare = <T extends string | number>(a: T, b: T) => a < b ? -1 : a > b ? 1 : 0;
/** The order in which an abono pays (contract 6.6): due date, then the day of the debt, then the order in which it was registered. */
export function payOrder(a: PayableDocument, b: PayableDocument) {
  return compare(effectiveDue(a), effectiveDue(b)) || compare(a.since, b.since) || a.createdAt.getTime() - b.createdAt.getTime() || compare(a.id, b.id);
}
/** «Desde cuándo»: the oldest by its day, whatever its due date. */
export function oldestDebt<T extends PayableDocument>(documents: T[]): T | null {
  return [...documents].sort((a, b) => compare(a.since, b.since) || a.createdAt.getTime() - b.createdAt.getTime() || compare(a.id, b.id))[0] ?? null;
}

export type PayableStatus = DueStatus | "NO_DUE_DATE";
/** Only a debt with a due date can be overdue. */
export function payableStatus(dueDate: string | null, today: string): { status: PayableStatus; daysOverdue: number; daysToDue: number } {
  return dueDate === null ? { status: "NO_DUE_DATE", daysOverdue: 0, daysToDue: 0 } : dueStatus(dueDate, today);
}
export const documentLabel = (type: PayableType, number: number | null) => type === "PURCHASE" && number !== null ? purchaseLabel(number) : "Deuda inicial";

// ---- The movements of a supplier, with the balance after each one ----
export type LedgerPurchase = { id: string; number: number; purchasedOn: string; creditAmount: bigint; createdAt: Date; voidedAt: Date | null; voidedOn: string | null };
export type LedgerDebt = { id: string; amount: bigint; createdOn: string; createdAt: Date; voidedAt: Date | null; voidedOn: string | null };
export type LedgerPayment = { id: string; amount: bigint; paidOn: string; createdAt: Date; reversesPaymentId: string | null };
export type PayableMovementKind = "PURCHASE" | "PURCHASE_VOIDED" | "OPENING_DEBT" | "OPENING_DEBT_VOIDED" | "PAYMENT" | "REVERSAL";
/** `date` is the business day; `at`, when it was registered, which gives the order. `amount` is signed: what is owed goes up or down. */
export type PayableMovement = { at: Date; date: string; kind: PayableMovementKind; id: string; label: string; amount: bigint; balance: bigint };

/**
 * In the order they were registered, as the statement of Cartera: a purchase or an abono with an earlier day enters where it was written,
 * so the balance never goes below 0 and the last one is what is owed today. Only what was bought on credit enters.
 */
export function payableMovements(purchases: LedgerPurchase[], debts: LedgerDebt[], payments: LedgerPayment[]): PayableMovement[] {
  const rows: (Omit<PayableMovement, "balance"> & { order: number })[] = [];
  for (const p of purchases) {
    if (p.creditAmount <= 0n) continue;
    const label = purchaseLabel(p.number);
    rows.push({ at: p.createdAt, order: 0, date: p.purchasedOn, kind: "PURCHASE", id: p.id, label, amount: p.creditAmount });
    if (p.voidedAt) rows.push({ at: p.voidedAt, order: 2, date: p.voidedOn!, kind: "PURCHASE_VOIDED", id: p.id, label, amount: -p.creditAmount });
  }
  for (const d of debts) {
    rows.push({ at: d.createdAt, order: 0, date: d.createdOn, kind: "OPENING_DEBT", id: d.id, label: "Deuda inicial", amount: d.amount });
    if (d.voidedAt) rows.push({ at: d.voidedAt, order: 2, date: d.voidedOn!, kind: "OPENING_DEBT_VOIDED", id: d.id, label: "Deuda inicial", amount: -d.amount });
  }
  for (const p of payments) rows.push({ at: p.createdAt, order: p.reversesPaymentId ? 1.5 : 1, date: p.paidOn, kind: p.reversesPaymentId ? "REVERSAL" : "PAYMENT", id: p.id,
    label: p.reversesPaymentId ? "Reverso de un abono" : "Abono", amount: p.reversesPaymentId ? p.amount : -p.amount });
  rows.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order || compare(a.id, b.id));
  let balance = 0n;
  return rows.map(({ order: _order, ...row }) => { balance += row.amount; return { ...row, balance }; });
}
