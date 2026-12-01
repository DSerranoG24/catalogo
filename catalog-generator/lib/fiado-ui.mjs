// Fiado in Vender and in the sale detail (F2-4a, docs/sales-payments-cartera-contract.md sections 20 and 22).
// Pure helpers: no network. Money is a decimal string or BigInt, never a Number. Dates are Bogotá calendar days shown
// as dd/mm/aaaa. The server computes every amount and the due date; the screen only proposes and shows them.

const money = v => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v);
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const bogota = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });

/** Today in Bogotá, "YYYY-MM-DD". */
export const bogotaToday = (now = new Date()) => bogota.format(now);
/** A real calendar day between 2000-01-01 and 2100-12-31 (the range the API accepts). */
export function isCalendarDay(value) {
  if (typeof value !== "string" || !DAY.test(value) || value < "2000-01-01" || value > "2100-12-31") return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export function addDays(day, days) {
  const value = new Date(`${day}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** "2026-12-31" or a DATE column as ISO ("2026-12-31T00:00:00.000Z") → "31/12/2026". Anything else → null. */
export function formatDay(value) {
  const day = typeof value === "string" ? value.slice(0, 10) : "";
  const match = DAY.exec(day);
  return match && isCalendarDay(day) ? `${match[3]}/${match[2]}/${match[1]}` : null;
}
/** The calendar day of a DATE column ("2026-12-31T00:00:00.000Z" → "2026-12-31"), or null. */
export const dayOf = value => typeof value === "string" && isCalendarDay(value.slice(0, 10)) ? value.slice(0, 10) : null;

/** GET /receivables/settings → the business term. Its absence (an API without fiado) hides «Fiado». */
export function parseReceivableSettings(value) {
  const days = value?.result?.defaultTermDays;
  if (!Number.isInteger(days) || days < 0 || days > 365) throw new Error("No se pudo leer el plazo del negocio.");
  return { defaultTermDays: days };
}
/** Payment term typed in the ticket: a whole number of days, 0 to 365. */
export function parseTerm(text) {
  const raw = String(text ?? "").trim();
  if (!/^\d{1,3}$/.test(raw)) return null;
  const days = Number(raw);
  return days <= 365 ? days : null;
}
export const TERM_ERROR = "El plazo va de 0 a 365 días.";
/** Due date the server will set at delivery: Bogotá day of the delivery (today) + the term. Shown, never sent. */
export const dueDateFor = (termDays, today = bogotaToday()) => addDays(today, termDays);

/** 409 CREDIT_LIMIT_EXCEEDED body → the three figures of the notice, or null when they are missing or invalid. */
export function creditLimitNotice(details) {
  const d = details && typeof details === "object" ? details : null;
  return d && money(d.creditLimit) && money(d.currentBalance) && money(d.resultingBalance)
    ? { creditLimit: d.creditLimit, currentBalance: d.currentBalance, resultingBalance: d.resultingBalance } : null;
}

/**
 * Fiado of a sale for the detail and Historial: a delivered TRACKED sale with a customer and a balance. `dueDate` is the
 * server's (paymentDueDate); overdue from the day after it (the due day is not overdue yet), in Bogotá.
 */
export function fiadoOf(sale, payments, today = bogotaToday()) {
  if (!payments || payments.mode !== "TRACKED" || sale.status !== "DELIVERED" || !sale.customerId || BigInt(payments.balance) <= 0n) return null;
  const dueDate = dayOf(sale.paymentDueDate);
  return { balance: payments.balance, dueDate, overdue: dueDate !== null && dueDate < today };
}

/** New due date of a sale: a calendar day different from the current one. Returns the error text or null. */
export function dueDateError(value, current) {
  if (!isCalendarDay(value)) return "Elige una fecha válida.";
  if (current && value === current) return "Elige una fecha distinta a la actual.";
  return null;
}
