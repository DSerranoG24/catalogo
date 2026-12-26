// Pure helpers for Inicio (GET /api/dashboard/summary, docs/dashboard-summary.md).
// Money arrives as decimal strings and is handled with BigInt only: never converted to Number.
import { formatCop } from "./sales-ui.mjs";
export { formatCop };

const MONEY = /^-?(0|[1-9][0-9]*)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["CONFIRMED", "DELIVERED", "CANCELLED", "RETURNED"];
const money = v => typeof v === "string" && MONEY.test(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const isoDay = v => typeof v === "string" && DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const instant = v => typeof v === "string" && !Number.isNaN(Date.parse(v)) && /Z$/.test(v);
const nextDay = day => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/** Validates the whole contract; anything else is treated as an error by the screen. */
export function parseDashboardSummary(value, days) {
  const fail = () => { throw new Error("La respuesta del resumen no es válida. Reintenta en un momento."); };
  if (!object(value) || value.success !== true || !instant(value.generatedAt)) fail();
  const { today, month, attention, salesSeries, recent, setup, modules } = value;
  if (!object(today) || !isoDay(today.date) || !money(today.salesTotal) || !count(today.salesCount) || !money(today.yesterdaySalesTotal)) fail();
  if (!object(modules) || typeof modules.expenses !== "boolean") fail();
  const expenses = v => modules.expenses ? money(v) : v === null;
  if (!object(month) || !money(month.salesTotal) || !money(month.costOfSales) || !count(month.salesWithoutCostCount) || !expenses(month.expensesTotal) || !money(month.estimatedProfit)) fail();
  const previous = month.previousMonth;
  if (!object(previous) || !money(previous.salesTotal) || !expenses(previous.expensesTotal) || !money(previous.estimatedProfit)) fail();
  if (!object(attention) || !count(attention.lowStockCount) || !count(attention.outOfStockCount) || !count(attention.pendingOrdersCount)) fail();
  // F1b: scheduled-payment counts come with modules.scheduledExpenses; an API without the module sends neither.
  if (modules.scheduledExpenses !== undefined && typeof modules.scheduledExpenses !== "boolean") fail();
  if (modules.scheduledExpenses === true ? !count(attention.scheduledDueSoonCount) || !count(attention.scheduledOverdueCount)
    : attention.scheduledDueSoonCount !== undefined || attention.scheduledOverdueCount !== undefined) fail();
  if (!Array.isArray(salesSeries) || salesSeries.length !== days || !salesSeries.every(p => object(p) && isoDay(p.date) && money(p.total))) fail();
  if (salesSeries.some((p, i) => i > 0 && p.date !== nextDay(salesSeries[i - 1].date)) || salesSeries.at(-1).date !== today.date) fail();
  if (!Array.isArray(recent) || recent.length > 5 || !recent.every(r => object(r) && r.kind === "SALE" && typeof r.id === "string" && STATUSES.includes(r.status)
    && money(r.total) && instant(r.at) && (r.customerName === null || typeof r.customerName === "string"))) fail();
  if (!object(setup) || !["hasInventoryItems", "hasPublishedCatalog", "hasSales"].every(k => typeof setup[k] === "boolean")) fail();
  // F2-3: Cartera block, optional. An API without it (older) or with the module off hides «Te deben» and its row.
  if (modules.receivables !== undefined && typeof modules.receivables !== "boolean") fail();
  const block = value.receivables;
  if (block !== undefined && (!object(block) || !["debtTotal", "overdueTotal", "pendingOrderBalance", "creditTotal"].every(k => money(block[k]) && !block[k].startsWith("-"))
    || !count(block.debtCustomers) || !count(block.overdueCount))) fail();
  // F2c-6: Compras, optional too. An older API sends neither the blocks nor setup.hasPurchases, and the panel hides them.
  const { purchases, payables } = value, plus = v => money(v) && !v.startsWith("-"), spent = v => object(v) && plus(v.invested) && money(v.paid) && count(v.purchasesCount);
  const due = v => object(v) && count(v.count) && plus(v.total) && count(v.suppliers) && Array.isArray(v.items) && v.items.every(row => object(row) && typeof row.supplierId === "string" && typeof row.name === "string" && count(row.count) && plus(row.total) && isoDay(row.dueDate));
  const given = v => v === undefined || (object(v) && plus(v.total) && plus(v.credited) && plus(v.refunded) && count(v.returnsCount)); // F2c-7
  if ((purchases === undefined) !== (payables === undefined) || (setup.hasPurchases !== undefined && typeof setup.hasPurchases !== "boolean") || (setup.hasSupplierDebts !== undefined && typeof setup.hasSupplierDebts !== "boolean")) fail();
  if (purchases !== undefined && (!spent(purchases) || !given(purchases.returned) || !(payables?.credit === undefined || plus(payables.credit)) || !spent(purchases.previous) || !object(payables) || !plus(payables.balance) || !count(payables.suppliers) || !due(payables.overdue) || !due(payables.dueSoon))) fail();
  // R2b: the figures of the period chosen. An API before R2b does not send them: Inicio shows today and the month.
  const { period } = value, range = v => object(v) && isoDay(v.from) && isoDay(v.to) && v.from <= v.to;
  const figures = v => range(v) && [v.salesTotal, v.costOfSales, v.grossProfit, v.netProfit].every(money) && count(v.salesCount) && expenses(v.expensesTotal) && [v.supplierReturnLoss, v.writeOffLoss].every(loss => loss === undefined || plus(loss));
  if (period !== undefined && (!figures(period) || !PERIOD_NAMES[period.key] || !count(period.salesWithoutCostCount) || !figures(period.previous)
    || !object(period.undelivered) || !count(period.undelivered.count) || !money(period.undelivered.total))) fail();
  return { ...value, period: period ?? null, purchases: purchases ?? null, payables: payables ?? null, receivables: block !== undefined && modules.receivables !== false ? block : null };
}

/** F2c-8: the cost of the period in up to three lines: what was sold, what the suppliers did not recognise of the goods given back, and the stock written off. */
export const costLines = ({ costOfSales, supplierReturnLoss = "0", writeOffLoss = "0" }) => ({ sold: (BigInt(costOfSales) - BigInt(supplierReturnLoss) - BigInt(writeOffLoss)).toString(),
  loss: supplierReturnLoss === "0" ? null : supplierReturnLoss, writeOff: writeOffLoss === "0" ? null : writeOffLoss });

/** F2c-6: rows of «Requiere tu atención» for the debts with suppliers: overdue first, then due soon; the suppliers beyond the ones named, in one row. */
export function payableRows(payables, today) {
  const rows = [];
  for (const [key, block] of [["overdue", payables.overdue], ["soon", payables.dueSoon]]) {
    const overdue = key === "overdue";
    for (const row of block.items) {
      const date = rangeText(row.dueDate, row.dueDate, today), when = overdue ? `el ${date}` : row.dueDate === today ? "hoy" : `el ${date}`;
      rows.push({ key: `${key}-${row.supplierId}`, overdue, supplierId: row.supplierId, name: row.name, total: row.total, text: "",
        detail: row.count === 1 ? `${overdue ? "Venció" : "Vence"} ${when}` : overdue ? `${row.count} deudas vencidas, la primera ${when}` : `${row.count} deudas por vencer, la primera ${when}` });
    }
    const rest = block.suppliers - block.items.length;
    if (rest > 0) rows.push({ key: `${key}-rest`, overdue, supplierId: null, name: "", total: "0", detail: "", text: `${rest} ${rest === 1 ? "proveedor" : "proveedores"} más con deudas ${overdue ? "vencidas" : "por vencer"}` });
  }
  return rows;
}

/** R2b: periods of Inicio. A choice is one of their keys or «rango:AAAA-MM-DD:AAAA-MM-DD»; it is what the browser remembers. */
export const PERIODS = [{ key: "hoy", label: "Hoy" }, { key: "ayer", label: "Ayer" }, { key: "7d", label: "7 días" }, { key: "mes", label: "Este mes" }, { key: "mes_anterior", label: "Mes pasado" }];
export const MAX_RANGE_DAYS = 366;
/** «Ventas hoy», «Utilidad del mes»… */
const PERIOD_NAMES = { hoy: "hoy", ayer: "ayer", "7d": "7 días", mes: "del mes", mes_anterior: "del mes pasado", rango: "del periodo" };
export const periodName = period => PERIOD_NAMES[period.key];
const length = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
/** What is wrong with a range, in Spanish, or null. The server checks it again. */
export function rangeError(from, to, today) {
  if (!isoDay(from) || !isoDay(to)) return "Elige las dos fechas.";
  if (from > to) return "La fecha «Desde» debe ser anterior a «Hasta».";
  if (to > today) return "El periodo no puede pasar de hoy.";
  if (from < "2000-01-01") return "Elige fechas desde el año 2000.";
  if (length(from, to) > MAX_RANGE_DAYS) return `Elige máximo ${MAX_RANGE_DAYS} días.`;
  return null;
}
export function rangeOf(choice) { const [key, from, to] = choice.split(":"); return key === "rango" ? { from, to } : null; }
/** What the browser remembered, if it is still valid; otherwise «Hoy». */
export function periodChoice(stored, today) {
  if (PERIODS.some(period => period.key === stored)) return stored;
  const range = typeof stored === "string" ? rangeOf(stored) : null;
  return range && stored === `rango:${range.from}:${range.to}` && !rangeError(range.from, range.to, today) ? stored : "hoy";
}
/** Query of the choice. «Hoy» is what the API answers without a period, so an older API understands it too. */
export function periodQuery(choice) {
  const range = rangeOf(choice);
  return range ? `&desde=${range.from}&hasta=${range.to}` : choice === "hoy" ? "" : `&periodo=${choice}`;
}
/** Text after «+12%» and text when both are equal. */
export function comparedWith(period) {
  const days = length(period.previous.from, period.previous.to), month = rangeMonth.format(new Date(`${period.previous.from}T12:00:00Z`));
  const [against, equal] = { hoy: ["vs ayer", "que ayer"], ayer: ["vs el día anterior", "que el día anterior"], "7d": ["vs los 7 días anteriores", "que los 7 días anteriores"],
    mes: [`vs los mismos días de ${month}`, `que los mismos días de ${month}`], mes_anterior: [`vs ${month}`, `que ${month}`],
    rango: days === 1 ? ["vs el día anterior", "que el día anterior"] : [`vs los ${days} días anteriores`, `que los ${days} días anteriores`] }[period.key];
  return { against, equal: `Igual ${equal}` };
}
const rangeMonth = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", month: "long" });
const rangeDay = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "numeric", month: "long" }), rangeYear = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
/** «21 de diciembre», «1 al 21 de diciembre», «28 de noviembre al 4 de diciembre»; with the year when it is not this one. */
export function rangeText(from, to, today) {
  const sameYear = from.slice(0, 4) === today.slice(0, 4) && to.slice(0, 4) === today.slice(0, 4), format = sameYear ? rangeDay : rangeYear, date = day => format.format(new Date(`${day}T12:00:00Z`));
  if (from === to) return date(from);
  return from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8))} al ${date(to)}` : `${date(from)} al ${date(to)}`;
}

const group = digits => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
/** Rounds |value| / unit to `decimals` decimals, half away from zero. Returns [integer part, decimal digits]. */
function scaled(abs, unit, decimals) {
  const factor = 10n ** BigInt(decimals);
  const rounded = (abs * factor * 2n + unit) / (unit * 2n);
  return [rounded / factor, (rounded % factor).toString().padStart(decimals, "0")];
}
/** Card value: full COP below one million, otherwise «$ 3,2 M» (one decimal, «,0» dropped). */
export function formatCopCompact(value) {
  const amount = BigInt(value), negative = amount < 0n, abs = negative ? -amount : amount;
  if (abs < 1000000n) return formatCop(amount);
  const [whole, decimal] = scaled(abs, 1000000n, 1);
  return `${negative ? "-" : ""}$ ${group(whole.toString())}${decimal === "0" ? "" : `,${decimal}`} M`;
}
/** Bar label: «999», «620K», «3,2M». */
export function formatAxis(value) {
  const amount = BigInt(value), negative = amount < 0n, abs = negative ? -amount : amount, sign = negative ? "-" : "";
  if (abs < 1000n) return `${sign}${abs}`;
  if (abs < 1000000n) {
    const [thousands] = scaled(abs, 1000n, 0);
    if (thousands < 1000n) return `${sign}${thousands}K`;
  }
  const [whole, decimal] = scaled(abs, 1000000n, 1);
  return `${sign}${group(whole.toString())}${decimal === "0" ? "" : `,${decimal}`}M`;
}
/**
 * Change against the previous period. null when there is nothing to compare with (previous = 0). R2b: against almost nothing, or against a
 * loss, a percentage says nothing («+8.446 %»): the text is the difference in pesos.
 */
export function compare(current, previous) {
  const now = BigInt(current), before = BigInt(previous);
  if (before === 0n) return null;
  if (now === before) return { direction: "equal", text: "0%" };
  const diff = now - before, abs = before < 0n ? -before : before;
  const absDiff = diff < 0n ? -diff : diff;
  const percent = (absDiff * 200n + abs) / (abs * 2n);
  if (before < 0n || percent > 999n) return { direction: diff > 0n ? "up" : "down", text: `${diff > 0n ? "+" : "-"}${formatCopCompact(absDiff)}` };
  return { direction: diff > 0n ? "up" : "down", text: `${diff > 0n ? "+" : "-"}${group(percent.toString())}%` };
}
export const isNegative = value => BigInt(value) < 0n;

const timeFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short" });
const bogotaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
/** «14:32» in Bogotá. */
export const bogotaTime = iso => timeFormat.format(new Date(iso));
/** «Hoy, 14:32» or «24 nov, 09:05» (Bogotá), relative to the summary's day. */
export function movementTime(iso, today) {
  const date = new Date(iso);
  return bogotaDay.format(date) === today ? `Hoy, ${timeFormat.format(date)}` : `${dayFormat.format(date).replace(".", "")}, ${timeFormat.format(date)}`;
}
const weekdayFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", weekday: "short" });
const longDayFormat = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
const capital = text => text.charAt(0).toLocaleUpperCase("es-CO") + text.slice(1);
/** Calendar day → «Lun» (series days are already Bogotá dates). */
export const weekday = day => capital(weekdayFormat.format(new Date(`${day}T12:00:00Z`)).replace(".", ""));
/** Calendar day → «Lunes, 23 de noviembre». */
export const longDay = day => capital(longDayFormat.format(new Date(`${day}T12:00:00Z`)));
/** Spanish plural helper: plural(1, "venta", "ventas"). */
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
