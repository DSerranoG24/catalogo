// Cartera por cobrar F2-2 (docs/sales-payments-cartera-contract.md, sections 5.2 and 20): pure rules shared by the
// receivables service and its tests. Calendar dates are America/Bogota "YYYY-MM-DD" strings; money is BigInt COP.
import { bogotaToday } from "./expense-dates";
import { addDays } from "./schedule-dates";

export { addDays, bogotaToday };

/** «Vence en n días»: a customer whose next due date is at most this many days away. */
export const DUE_SOON_DAYS = 7;
export const RECEIVABLES_PAGE_SIZE = 25;

export type DocumentType = "SALE" | "OPENING_DEBT";
/** A document of the portfolio with what is still owed on it (balance > 0 when it is open). */
export type ReceivableDocument = { type: DocumentType; id: string; customerId: string; dueDate: string; anchor: Date; version: number; amount: bigint; balance: bigint };
export type Allocation<T = ReceivableDocument> = { document: T; amount: bigint };
export type DueStatus = "OVERDUE" | "DUE_SOON" | "CURRENT";

/** A DATE column value for a Bogotá calendar date, and back. */
export const dateValue = (date: string) => new Date(`${date}T00:00:00.000Z`);
export const dateText = (value: Date) => value.toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** Due date of a delivery: Bogotá date of the delivery + the term (an 23:59 delivery counts on its Bogotá day). */
export const dueDateFor = (deliveredAt: Date, termDays: number) => addDays(bogotaToday(deliveredAt), termDays);
/** A real calendar date between 2000-01-01 and 2100-12-31 (the CHECK range of every due date). */
export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "2000-01-01" || value > "2100-12-31") return false;
  return dateText(dateValue(value)) === value;
}

/**
 * «Más antigua primero» (contract 5.2, decision 10): due date ascending, then the delivery or registration instant,
 * then id. The order of receipts and credit crossings without a chosen document.
 */
export function oldestFirst(a: ReceivableDocument, b: ReceivableDocument) {
  if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
  if (a.anchor.getTime() !== b.anchor.getTime()) return a.anchor.getTime() - b.anchor.getTime();
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Splits an amount over open documents, oldest first. The caller checked amount <= Σ balance. Compras (F2c-4) uses it with its own order. */
export function allocate(amount: bigint, documents: ReceivableDocument[]): Allocation[];
export function allocate<T extends { balance: bigint }>(amount: bigint, documents: T[], order: (a: T, b: T) => number): Allocation<T>[];
export function allocate<T extends { balance: bigint }>(amount: bigint, documents: T[], order = oldestFirst as unknown as (a: T, b: T) => number): Allocation<T>[] {
  const parts: Allocation<T>[] = [];
  let left = amount;
  for (const document of [...documents].sort(order)) {
    if (left <= 0n) break;
    if (document.balance <= 0n) continue;
    const part = document.balance < left ? document.balance : left;
    parts.push({ document, amount: part });
    left -= part;
  }
  if (left > 0n) throw new Error("ALLOCATION_EXCEEDS_DEBT");
  return parts;
}

/** Overdue the day after the due date; due soon from DUE_SOON_DAYS before it (the due day itself is «vence hoy»). */
export function dueStatus(dueDate: string, today: string): { status: DueStatus; daysOverdue: number; daysToDue: number } {
  const days = daysBetween(today, dueDate);
  if (days < 0) return { status: "OVERDUE", daysOverdue: -days, daysToDue: 0 };
  return { status: days <= DUE_SOON_DAYS ? "DUE_SOON" : "CURRENT", daysOverdue: 0, daysToDue: days };
}

/** Status of a customer in the list. NO_DEBT: only credit in favour or orders still to collect. */
export type CustomerStatus = DueStatus | "NO_DEBT";
export function customerStatus(debt: bigint, overdue: bigint, nextDueDate: string | null, today: string): CustomerStatus {
  if (debt <= 0n) return "NO_DEBT";
  if (overdue > 0n) return "OVERDUE";
  return nextDueDate && daysBetween(today, nextDueDate) <= DUE_SOON_DAYS ? "DUE_SOON" : "CURRENT";
}

/** Keyset cursor of the list: [rank, sort due date, customer id]. */
export type ListCursor = { rank: number; due: string; id: string };
export function encodeCursor(cursor: ListCursor) { return Buffer.from(JSON.stringify([cursor.rank, cursor.due, cursor.id])).toString("base64url"); }
export function decodeCursor(text: string): ListCursor {
  try {
    const value = JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(value) && value.length === 3 && Number.isInteger(value[0]) && value[0] >= 0 && value[0] <= 3 && typeof value[1] === "string" && isCalendarDate(value[1])
      && typeof value[2] === "string" && /^[0-9a-f-]{36}$/i.test(value[2])) return { rank: value[0], due: value[1], id: value[2] };
  } catch { /* invalid below */ }
  throw new Error("INVALID_CURSOR");
}

// ---- Statement (extracto) of a customer: movements in order with a running balance (fiado adds, abono subtracts) ----

export type LedgerRow = { id: string; kind: string; amount: bigint; reversesEntryId: string | null; operationId: string; receiptId: string | null; createdAt: Date };
export type StatementSale = { id: string; total: bigint; deliveredAt: Date; deliveryOperationIds: string[];
  lines: { id: string; unitPrice: bigint; unitDiscount: bigint }[]; returns: { createdAt: Date; lines: { saleLineId: string; receivedQuantity: number }[] }[]; entries: LedgerRow[] };
export type StatementDebt = { id: string; amount: bigint; createdAt: Date; voidedAt: Date | null; entries: LedgerRow[] };
export type MovementKind = "SALE_ON_CREDIT" | "OPENING_DEBT" | "OPENING_DEBT_VOIDED" | "RETURN" | "RECEIPT" | "CREDIT_APPLIED" | "PAYMENT" | "EXCESS_TO_CREDIT" | "REVERSAL";
export type Movement = { at: Date; kind: MovementKind; documentType: DocumentType; documentId: string; amount: bigint; balance: bigint; entryId: string | null; receiptId: string | null };

const ENTRY_MOVEMENT: Record<string, MovementKind> = { RECEIPT_ALLOCATION: "RECEIPT", CREDIT_USE: "CREDIT_APPLIED", PAYMENT: "PAYMENT", EXCESS_TO_CREDIT: "EXCESS_TO_CREDIT", REVERSAL: "REVERSAL", SALE_REFUND: "EXCESS_TO_CREDIT" };
const PAYS = new Set(["PAYMENT", "CREDIT_USE", "RECEIPT_ALLOCATION"]);
/** Effect of a ledger entry on what is owed (the opposite of its effect on what was paid). */
function owedDelta(entry: LedgerRow, byId: Map<string, LedgerRow>) {
  if (entry.kind === "REVERSAL") { const original = entry.reversesEntryId ? byId.get(entry.reversesEntryId) : undefined; return original && PAYS.has(original.kind) ? entry.amount : -entry.amount; }
  return PAYS.has(entry.kind) ? -entry.amount : entry.amount;
}

/**
 * Builds the movements of the documents of a customer. A sale enters at delivery with what was left on credit then
 * (its total minus what was paid before or in the delivery operation); sales fully paid at delivery and never paid
 * afterwards do not appear. An opening debt enters with its amount and, when voided, leaves with it. Every later
 * entry and every return follows in time order. The last balance equals the customer's debt.
 */
export function statementMovements(sales: StatementSale[], debts: StatementDebt[]): Movement[] {
  type Pending = Omit<Movement, "balance"> & { order: number };
  const rows: Pending[] = [];
  for (const sale of sales) {
    const byId = new Map(sale.entries.map(entry => [entry.id, entry]));
    const atDelivery = (entry: LedgerRow) => sale.deliveryOperationIds.includes(entry.operationId) || entry.createdAt.getTime() <= sale.deliveredAt.getTime();
    const before = sale.entries.filter(atDelivery), after = sale.entries.filter(entry => !atDelivery(entry));
    const onCredit = before.reduce((owed, entry) => owed + owedDelta(entry, byId), sale.total);
    if (onCredit <= 0n && !after.some(entry => PAYS.has(entry.kind))) continue;
    rows.push({ at: sale.deliveredAt, order: 0, kind: "SALE_ON_CREDIT", documentType: "SALE", documentId: sale.id, amount: onCredit, entryId: null, receiptId: null });
    const prices = new Map(sale.lines.map(line => [line.id, line.unitPrice - line.unitDiscount]));
    for (const ret of sale.returns) {
      const value = ret.lines.reduce((sum, line) => sum + (prices.get(line.saleLineId) ?? 0n) * BigInt(line.receivedQuantity), 0n);
      if (value > 0n) rows.push({ at: ret.createdAt, order: 1, kind: "RETURN", documentType: "SALE", documentId: sale.id, amount: -value, entryId: null, receiptId: null });
    }
    for (const entry of after) rows.push({ at: entry.createdAt, order: 2, kind: ENTRY_MOVEMENT[entry.kind] ?? "REVERSAL", documentType: "SALE", documentId: sale.id,
      amount: owedDelta(entry, byId), entryId: entry.id, receiptId: entry.receiptId });
  }
  for (const debt of debts) {
    const byId = new Map(debt.entries.map(entry => [entry.id, entry]));
    rows.push({ at: debt.createdAt, order: 0, kind: "OPENING_DEBT", documentType: "OPENING_DEBT", documentId: debt.id, amount: debt.amount, entryId: null, receiptId: null });
    if (debt.voidedAt) rows.push({ at: debt.voidedAt, order: 1, kind: "OPENING_DEBT_VOIDED", documentType: "OPENING_DEBT", documentId: debt.id, amount: -debt.amount, entryId: null, receiptId: null });
    for (const entry of debt.entries) rows.push({ at: entry.createdAt, order: 2, kind: ENTRY_MOVEMENT[entry.kind] ?? "REVERSAL", documentType: "OPENING_DEBT", documentId: debt.id,
      amount: owedDelta(entry, byId), entryId: entry.id, receiptId: entry.receiptId });
  }
  rows.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order || (a.entryId ?? a.documentId).localeCompare(b.entryId ?? b.documentId));
  let balance = 0n;
  return rows.map(({ order: _order, ...row }) => { balance += row.amount; return { ...row, balance }; });
}
