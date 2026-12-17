// Cartera (F2-4b, docs/sales-payments-cartera-contract.md sections 20 and 23): pure helpers of the page and the customer
// panel. No network. Money is a decimal string or BigInt, never a Number; every figure is the server's (GET /receivables,
// /receivables/summary, /customers/:id/receivables). Dates are Bogotá calendar days shown as dd/mm/aaaa.
import { formatDay } from "./fiado-ui.mjs";
import { normalizeWhatsappPhone } from "./whatsapp-phone.mjs";

const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const money = v => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v);
const signedMoney = v => typeof v === "string" && /^-?(0|[1-9][0-9]*)$/.test(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const text = v => v === null || typeof v === "string";
const day = v => v === null || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v));
const fail = what => { throw new Error(`No se pudo leer ${what}. Recarga la página.`); };

/** List filters (GET /receivables?filter=) and the chips of the design, in order. */
export const FILTERS = [
  { id: "all", label: "Todos" }, { id: "overdue", label: "Vencidos" }, { id: "due_soon", label: "Vencen pronto" }, { id: "current", label: "Al día" }, { id: "credit", label: "Saldo a favor" },
];
/** ?filtro= of the page (Spanish, shareable; Inicio links to vencidos) ↔ API filter. */
export const FILTER_PARAMS = { todos: "all", vencidos: "overdue", "vencen-pronto": "due_soon", "al-dia": "current", "saldo-a-favor": "credit" };
export const filterFromParam = value => FILTER_PARAMS[value] ?? "all";
export const paramOfFilter = filter => Object.keys(FILTER_PARAMS).find(key => FILTER_PARAMS[key] === filter) ?? "todos";

export function parseSummary(value) {
  const r = value?.result;
  if (!object(r) || !["debtTotal", "overdueTotal", "creditTotal", "collectedThisMonth", "pendingOrderBalance"].every(k => money(r[k]))
    || !["debtCustomers", "overdueCustomers", "creditCustomers", "receiptsThisMonth"].every(k => count(r[k]))) fail("el resumen de Cartera");
  return r;
}
const STATUSES = ["OVERDUE", "DUE_SOON", "CURRENT", "NO_DEBT"];
export function parseList(value) {
  const r = value?.result;
  const row = c => object(c) && typeof c.id === "string" && typeof c.fullName === "string" && typeof c.phone === "string" && (c.creditLimit === null || money(c.creditLimit))
    && ["debt", "overdue", "pendingOrderBalance", "credit"].every(k => money(c[k])) && count(c.documents) && day(c.oldestDueDate) && day(c.nextDueDate)
    && STATUSES.includes(c.status) && count(c.daysOverdue) && (c.daysToDue === null || count(c.daysToDue));
  if (!object(r) || !Array.isArray(r.customers) || !r.customers.every(row) || !(r.nextCursor === null || typeof r.nextCursor === "string")) fail("la lista de Cartera");
  return { customers: r.customers, nextCursor: r.nextCursor, asOf: r.asOf };
}
const KINDS = ["SALE_ON_CREDIT", "OPENING_DEBT", "OPENING_DEBT_VOIDED", "RETURN", "RECEIPT", "CREDIT_APPLIED", "PAYMENT", "EXCESS_TO_CREDIT", "REVERSAL"];
export function parseStatement(value) {
  const r = value?.result;
  const ok = object(r) && object(r.customer) && typeof r.customer.id === "string" && typeof r.customer.fullName === "string" && typeof r.customer.phone === "string"
    && ["debt", "overdue", "pendingOrderBalance", "credit", "exposure", "creditBalance"].every(k => money(r[k])) && (r.creditLimit === null || money(r.creditLimit))
    && Array.isArray(r.documents) && r.documents.every(d => object(d) && ["SALE", "OPENING_DEBT"].includes(d.type) && typeof d.id === "string" && day(d.dueDate) && money(d.balance) && money(d.amount)
      && Number.isSafeInteger(d.version) && ["OVERDUE", "DUE_SOON", "CURRENT"].includes(d.status) && count(d.daysOverdue) && count(d.daysToDue))
    && Array.isArray(r.movements) && r.movements.every(m => object(m) && KINDS.includes(m.kind) && signedMoney(m.amount) && signedMoney(m.balance) && typeof m.documentId === "string"
      && typeof m.voided === "boolean" && (m.receiptId === null || typeof m.receiptId === "string"))
    && Array.isArray(r.openingDebts) && r.openingDebts.every(d => object(d) && typeof d.id === "string" && money(d.amount) && day(d.dueDate) && text(d.note) && ["ACTIVE", "VOIDED"].includes(d.status)
      && Number.isSafeInteger(d.version) && (d.balance === null || money(d.balance)))
    && Array.isArray(r.receipts) && r.receipts.every(x => object(x) && typeof x.id === "string" && money(x.amount) && typeof x.method === "string" && day(x.receivedOn) && typeof x.voided === "boolean"
      && Array.isArray(x.allocations));
  if (!ok) fail("la cuenta del cliente");
  // F4-5: advances of open service orders. An API before it does not send them.
  return { ...r, creditReserved: money(r.creditReserved) ? r.creditReserved : "0" };
}
export function parseTermSettings(value) {
  const r = value?.result;
  if (!object(r) || !Number.isInteger(r.defaultTermDays) || r.defaultTermDays < 0 || r.defaultTermDays > 365 || !Number.isInteger(r.version) || r.version < 0) fail("el plazo de fiado");
  return { defaultTermDays: r.defaultTermDays, version: r.version };
}

/** C-7: who writes the messages and from which country (GET /receivables/settings). An API before it does not answer them. */
export function parseSigner(value) {
  const { name, country } = object(value?.result?.business) ? value.result.business : {};
  return { name: typeof name === "string" ? name.trim() : "", country: typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : "CO" };
}

/** Status of a customer or a document, with the colours of the design (text on background ≥ 4.5:1). */
export const STATUS_TONES = {
  OVERDUE: "bg-[#FEF3F2] text-[#B42318]", DUE_SOON: "bg-[#FFF6ED] text-[#B93815]", CURRENT: "bg-[#ECFDF3] text-[#067647]", NO_DEBT: "bg-[#F4F3FF] text-[#5925DC]",
};
const days = n => `${n} ${n === 1 ? "día" : "días"}`;
/** «Vencido · 12 días», «Vence hoy», «Vence en 3 días», «Al día», «Saldo a favor». */
export function statusLabel(row) {
  if (row.status === "OVERDUE") return `Vencido · ${days(row.daysOverdue)}`;
  if (row.status === "DUE_SOON") return row.daysToDue === 0 ? "Vence hoy" : `Vence en ${days(row.daysToDue ?? 0)}`;
  if (row.status === "CURRENT") return "Al día";
  return BigInt(row.credit ?? "0") > 0n ? "Saldo a favor" : "Por cobrar del pedido";
}
/** Age of the oldest debt of a list row: «2 deudas · la más antigua venció el 15/10/2026». */
export function oldestLine(row, today) {
  if (!row.oldestDueDate || row.documents === 0) return BigInt(row.pendingOrderBalance) > 0n ? "Pedidos por entregar" : "Sin deudas";
  const when = row.oldestDueDate < today ? `venció el ${formatDay(row.oldestDueDate)}` : row.oldestDueDate === today ? "vence hoy" : `vence el ${formatDay(row.oldestDueDate)}`;
  return row.documents === 1 ? `1 deuda · ${when}` : `${row.documents} deudas · la más antigua ${when}`;
}
/** Exposure against the limit (contract 5.2): «84 % usado», for the bar of the panel. null without a limit. */
export function limitUse(exposure, limit) {
  if (limit === null) return null;
  const used = BigInt(exposure), max = BigInt(limit);
  const percent = max === 0n ? (used > 0n ? 100 : 0) : Number((used * 100n) / max);
  return { percent, exceeded: used > max, width: Math.min(percent, 100) };
}
export const initials = name => name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("") || "?";

const METHOD_LABELS = { CASH: "Efectivo", NEQUI: "Nequi", DAVIPLATA: "Daviplata", BANK_TRANSFER: "Transferencia bancaria", CARD: "Tarjeta", OTHER: "Otro" };
export const RECEIPT_METHODS = Object.keys(METHOD_LABELS);
export const methodLabel = (method, note) => method === "OTHER" && note ? `Otro: ${note}` : METHOD_LABELS[method] ?? "Pago";
/** Document of the portfolio: «Venta 1a2b3c4d», «Servicio OS-0012» (F4-5) or «Deuda inicial · cuaderno». */
export function documentLabel(type, id, notes = new Map(), serviceCode = null) {
  if (type === "SALE" && serviceCode) return `Servicio ${serviceCode}`;
  if (type === "SALE") return `Venta ${id.slice(0, 8)}`;
  const note = notes.get(id);
  return note ? `Deuda inicial · ${note}` : "Deuda inicial";
}
/**
 * Lines of the statement (extracto), newest first, as the design shows them: what adds to the debt (fiado, deuda
 * inicial, an undone abono) in red with «+», what lowers it (abono, devolución, saldo a favor) in green with «−».
 */
export function statementRows(statement) {
  const notes = new Map(statement.openingDebts.map(d => [d.id, d.note]));
  const receipts = new Map(statement.receipts.map(r => [r.id, r]));
  return statement.movements.map((m, index) => {
    const doc = documentLabel(m.documentType, m.documentId, notes, m.serviceCode), receipt = m.receiptId ? receipts.get(m.receiptId) : null;
    const label = {
      SALE_ON_CREDIT: `${doc} · fiado`, OPENING_DEBT: doc, OPENING_DEBT_VOIDED: `${doc} · anulada`, RETURN: `Devolución · ${doc}`,
      RECEIPT: `Abono · ${receipt ? methodLabel(receipt.method, receipt.methodNote) : "registrado"}`, CREDIT_APPLIED: "Saldo a favor cruzado", PAYMENT: `Pago en la venta · ${doc}`,
      EXCESS_TO_CREDIT: "Pasó a saldo a favor", REVERSAL: "Anulación",
    }[m.kind];
    const amount = BigInt(m.amount);
    return { key: `${index}-${m.entryId ?? m.documentId}`, kind: m.kind, label, detail: m.kind === "RECEIPT" || m.kind === "CREDIT_APPLIED" || m.kind === "PAYMENT" || m.kind === "REVERSAL" ? doc : null,
      at: m.at, amount: amount < 0n ? -amount : amount, adds: amount > 0n, balance: m.balance, voided: m.voided, receiptId: m.receiptId };
  }).reverse();
}

// ---- WhatsApp, by hand (F3 will schedule reminders) ----

/** The number for wa.me, read with the country of the business; null: no button. */
export const whatsappNumber = (phone, country) => normalizeWhatsappPhone(phone, country)?.slice(1) ?? null;
const firstName = name => name.trim().split(/\s+/)[0] ?? "";
/** wa.me link with a message written for the owner to send (nothing is sent automatically). */
export function whatsappLink(phone, message, country) {
  const number = whatsappNumber(phone, country);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}
const greeting = (fullName, business) => `Hola ${firstName(fullName)}${business ? `, te escribe ${business}. ` : ", "}`;
const start = (text, business) => business ? text[0].toUpperCase() + text.slice(1) : text;
/** Reminder: the balance and the nearest due date (the oldest one if something is overdue). */
export function reminderMessage({ fullName, debt, dueDate, overdue }, format, business = "") {
  const when = dueDate ? overdue ? `, vencido desde el ${formatDay(dueDate)}` : `, que vence el ${formatDay(dueDate)}` : "";
  return `${greeting(fullName, business)}${start("te recuerdo", business)} que tienes un saldo pendiente de ${format(debt)}${when}. Cualquier abono es bienvenido. ¡Gracias!`;
}
/** Receipt after an abono: amount, date and the new balance. */
export function receiptMessage({ fullName, amount, receivedOn, balance }, format, business = "") {
  return `${greeting(fullName, business)}${start("recibimos", business)} tu abono de ${format(amount)} el ${formatDay(receivedOn)}. ${BigInt(balance) > 0n ? `Tu saldo pendiente es ${format(balance)}.` : "Quedas al día."} ¡Gracias!`;
}
/** For the reminder of a list row: the nearest relevant due date. */
export function reminderOf(row, today) {
  const overdue = Boolean(row.oldestDueDate && row.oldestDueDate < today);
  return { fullName: row.fullName, debt: row.debt, dueDate: overdue ? row.oldestDueDate : row.nextDueDate ?? row.oldestDueDate, overdue };
}

/** Credit limit typed in the panel: digits up to 1e12, or empty for «sin cupo». Returns the API value or an error. */
export function limitInput(value) {
  const raw = String(value ?? "").trim().replaceAll(".", "");
  if (raw === "") return { value: "" };
  if (!/^\d{1,13}$/.test(raw) || BigInt(raw) > 1_000_000_000_000n) return { error: "Escribe el cupo en pesos (hasta $ 1.000.000.000.000) o déjalo vacío para no tener cupo." };
  return { value: BigInt(raw).toString() };
}
