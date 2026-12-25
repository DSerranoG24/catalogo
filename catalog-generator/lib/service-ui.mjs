// Servicio técnico, F4-4 (docs/service-contract.md, 20): pure helpers of the screens. Every amount, status and allowed step comes from the API; nothing
// here calculates what a customer pays. The password of a device never goes through this file except to be checked before it is sent.
import { whatsappLink } from "./cartera-ui.mjs";
import { formatDay } from "./fiado-ui.mjs";
import { amountText, formatPesos, parseAmountText, paymentsBody } from "./pos-ui.mjs";
import { checkCut } from "./price-cut-ui.mjs";
import { describeFailure } from "./sales-ui.mjs";

export const PHOTO_LIMIT = 8;
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" ? value : null;
const digits = value => typeof value === "string" && /^-?\d+$/.test(value) ? value : null;
const days = n => `${n} ${n === 1 ? "día" : "días"}`;
const DAY = 86_400_000;

// ---- Status ----

/** Labels and tones of the design (docs/diseno/servicio.png). */
const STATUS = {
  RECEIVED: ["Recibido", "blue"], DIAGNOSING: ["En diagnóstico", "blue"], QUOTED: ["Esperando respuesta", "amber"], APPROVED: ["Aprobado", "violet"], REJECTED: ["Presupuesto rechazado", "red"], IN_REPAIR: ["En reparación", "violet"],
  AT_COLLEAGUE: ["Donde un colega", "orange"], NOT_REPAIRABLE: ["Sin arreglo", "red"], READY: ["Listo", "green"], DELIVERED: ["Entregado", "gray"], ABANDONED: ["Abandonado", "gray"], CANCELLED: ["Cancelado", "gray"],
};
export const statusLabel = status => STATUS[status]?.[0] ?? "Otro estado";
const daysSince = (value, now) => value ? Math.max(0, Math.floor((now.getTime() - new Date(value).getTime()) / DAY)) : 0;
/** «Listo · 6 días», «Para abandono · 91 días» or the name of the status. Whether it is for «abandono» is said by the API. */
export function statusView(order, now = new Date()) {
  if (order.status !== "READY") return { label: statusLabel(order.status), tone: STATUS[order.status]?.[1] ?? "gray" };
  const waiting = daysSince(order.readyAt, now);
  return order.toAbandon ? { label: `Para abandono · ${days(waiting)}`, tone: "red" } : { label: waiting ? `Listo · ${days(waiting)}` : "Listo", tone: "green" };
}
export const isOpen = status => !["DELIVERED", "ABANDONED", "CANCELLED"].includes(status);

export const FILTERS = [
  { id: "abiertas", label: "Abiertas", query: "group=open", count: "open", tone: "ink" },
  { id: "diagnostico", label: "En diagnóstico", query: "group=toDiagnose", count: "toDiagnose", tone: "ink" },
  { id: "respuesta", label: "Esperando respuesta", query: "group=waitingApproval", count: "waitingApproval", tone: "orange" },
  { id: "reparacion", label: "En reparación", query: "group=inRepair", count: "inRepair", tone: "violet" },
  { id: "colega", label: "Donde un colega", query: "group=atColleague", count: "atColleague", tone: "orange", onlyWithSome: true },
  { id: "listas", label: "Listas", query: "group=ready", count: "ready", tone: "ink" },
  { id: "recordar", label: "Para recordar", query: "group=toRemind", count: "toRemind", tone: "orange", onlyWithSome: true },
  { id: "abandono", label: "Para abandono", query: "group=toAbandon", count: "toAbandon", tone: "red" },
  { id: "entregadas", label: "Entregadas", query: "status=DELIVERED", count: null, tone: "ink" },
  { id: "canceladas", label: "Canceladas", query: "status=CANCELLED", count: null, tone: "ink" },
];
export const filterOf = param => FILTERS.find(item => item.id === param) ?? FILTERS[0];
/** F4-6: two filters are shown only when they have something, or while one is open. An API before it does not count them. */
export const shownFilters = (summary, current) => FILTERS.filter(item => !item.onlyWithSome || item.id === current || Boolean(summary && Number.isSafeInteger(summary.toRemind) && summary[item.count] > 0));

const PROGRESS = { RECEIVED: 1, DIAGNOSING: 2, QUOTED: 3, REJECTED: 3, NOT_REPAIRABLE: 3, APPROVED: 3, IN_REPAIR: 4, AT_COLLEAGUE: 4, READY: 5, ABANDONED: 5, DELIVERED: 6 };
/** The bar of the design. A quick service has no diagnosis nor quote, and a cancelled order has no bar. */
export function progressOf(order) {
  if (order.status === "CANCELLED") return null;
  if (order.type === "QUICK") return { labels: ["Recibido", "Listo", "Entregado"], done: order.status === "DELIVERED" ? 3 : order.status === "READY" || order.status === "ABANDONED" ? 2 : 1 };
  const done = PROGRESS[order.status] ?? 1;
  // A warranty is not quoted.
  if (order.type === "WARRANTY") return { labels: ["Recibido", "Diagnóstico", "Reparación", "Listo", "Entregado"], done: done > 2 ? done - 1 : done };
  return { labels: ["Recibido", "Diagnóstico", "Presupuesto", "Reparación", "Listo", "Entregado"], done };
}

// ---- Replies ----

const invalid = () => { throw new Error("SERVICE_REPLY_INVALID"); };
const customerOf = value => object(value) && typeof value.id === "string" ? { id: value.id, name: text(value.name) ?? "Cliente", phone: text(value.phone) } : null;
const deviceOf = value => ({ modelId: text(value?.modelId), brand: text(value?.brand), model: text(value?.model), color: text(value?.color), imei: text(value?.imei), serial: text(value?.serial) });
function common(value) {
  if (!object(value) || ![value.id, value.code, value.type, value.status, value.createdAt].every(item => typeof item === "string") || !Number.isSafeInteger(value.version)) invalid();
  return { id: value.id, code: value.code, type: value.type, status: value.status, version: value.version, customer: customerOf(value.customer), device: deviceOf(value.device), reportedFault: text(value.reportedFault), workDescription: text(value.workDescription),
    diagnosticPrice: digits(value.diagnosticPrice), repairPrice: digits(value.repairPrice), total: digits(value.total), customerPays: digits(value.customerPays), createdAt: value.createdAt, readyAt: text(value.readyAt), toAbandon: value.toAbandon === true,
    // F4-6: the product of a claim, who has the device and how long it has been waiting. An API before it says nothing.
    product: text(value.claim?.product) ?? text(value.product), estimate: digits(value.estimate) ?? digits(value.estimate?.amount), colleagueName: typeof value.colleague === "string" ? value.colleague : null, waiting: waitingOf(value.waiting) };
}
const waitingOf = value => object(value) && Number.isSafeInteger(value.daysReady) && Number.isSafeInteger(value.daysLeft) ? { daysReady: value.daysReady, daysLeft: value.daysLeft, abandonOn: text(value.abandonOn), lastReminderAt: text(value.lastReminderAt), toRemind: value.toRemind === true } : null;
export function parseOrders(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.orders)) invalid();
  return { orders: result.orders.map(common), hasMore: result.hasMore === true };
}
export function parseSummary(value) {
  const result = value?.result;
  if (!object(result) || !["open", "inWorkshop", "toDiagnose", "waitingApproval", "inRepair", "ready", "toAbandon"].every(key => Number.isSafeInteger(result[key]))) invalid();
  const month = result.monthProfit, figures = ["charged", "returned", "costs", "unchargedCosts", "profit"];
  // An API before F4-5 has no profit of the month.
  return { ...result, monthProfit: object(month) && figures.every(key => digits(month[key]) !== null) ? { ...Object.fromEntries(figures.map(key => [key, month[key]])), withoutCost: Number(month.withoutCost ?? 0) } : null };
}
const list = value => Array.isArray(value) ? value : [];
export function parseOrder(value) {
  const raw = value?.result?.order, order = common(raw);
  return { ...order, nextStatuses: list(raw.nextStatuses), intakeNotes: text(raw.intakeNotes), accessories: list(raw.accessories), accessoriesNote: text(raw.accessoriesNote), checklist: object(raw.checklist) ? raw.checklist : {},
    outcome: text(raw.outcome), parts: list(raw.parts), costs: { total: digits(raw.costs?.total) ?? "0", products: digits(raw.costs?.products) ?? "0", colleague: digits(raw.costs?.colleague) ?? "0", withoutCost: Number(raw.costs?.withoutCost ?? 0) }, provisionalProfit: digits(raw.provisionalProfit),
    approval: object(raw.approval) ? raw.approval : null, cancelReason: text(raw.cancelReason), abandonDays: Number.isSafeInteger(raw.abandonDays) ? raw.abandonDays : 90, hasUnlockCode: raw.hasUnlockCode === true,
    // An API before F4-4 sends no receipt: its PDF is not there yet either.
    receipt: object(raw.receipt) ? { businessName: text(raw.receipt.businessName), businessAddress: text(raw.receipt.businessAddress), terms: text(raw.receipt.terms) } : null,
    // F4-5. `null`: an API before it, which takes no money.
    advances: object(raw.advances) && digits(raw.advances.total) !== null ? { total: raw.advances.total, entries: list(raw.advances.entries) } : null,
    charge: object(raw.charge) && ["total", "paid", "balance", "returned"].every(key => digits(raw.charge[key]) !== null) ? { ...raw.charge, dueDate: text(raw.charge.dueDate), payments: list(raw.charge.payments) } : null,
    // F4-6. `charges` null: an API before it, without products, colleague, warranties nor abandonment.
    charges: object(raw.charges) && digits(raw.charges.products) !== null ? { service: digits(raw.charges.service), products: raw.charges.products, total: digits(raw.charges.total) } : null,
    products: list(raw.products), colleague: Array.isArray(raw.colleague) ? raw.colleague : [], origin: object(raw.origin) ? raw.origin : null, claim: object(raw.claim) ? raw.claim : null,
    outOfWarranty: raw.outOfWarranty === true, outOfWarrantyReason: text(raw.outOfWarrantyReason), followUps: list(raw.followUps), stock: object(raw.stock) ? raw.stock : null,
    availableCredit: digits(raw.availableCredit), warranty: { days: Number.isSafeInteger(raw.warranty?.days) ? raw.warranty.days : 0, note: text(raw.warranty?.note), endsOn: text(raw.warranty?.endsOn) },
    // F4-8. `estimates` null: an API before it, which refuses a body with an estimate, with who takes the device or with the approval of the final value.
    estimates: Array.isArray(raw.estimates) ? raw.estimates : null, estimateView: object(raw.estimate) && digits(raw.estimate.amount) !== null ? { amount: raw.estimate.amount, note: text(raw.estimate.note), previous: digits(raw.estimate.previous), needsApproval: raw.estimate.needsApproval === true } : null, pickupName: text(raw.pickupName),
    history: list(raw.history), notes: list(raw.notes), photos: list(raw.photos) };
}
export const parseWarnings = value => list(value?.result?.warnings).map(item => text(item?.message)).filter(Boolean);
export function parseSettings(value) {
  const raw = object(value?.result?.settings) ? value.result.settings : value?.result;
  if (!object(raw) || ![raw.reminderDays, raw.abandonDays, raw.version].every(Number.isSafeInteger)) invalid();
  return { printedTerms: text(raw.printedTerms), reminderDays: raw.reminderDays, abandonDays: raw.abandonDays, version: raw.version, unlockAvailable: raw.unlockAvailable === true,
    // Without it, the API is one before F4-5: nothing is charged from this screen yet.
    charges: typeof raw.allowCredit === "boolean", allowCredit: raw.allowCredit === true, estimates: raw.estimates === true };
}
export function parsePartOptions(value) {
  if (!Array.isArray(value?.result?.parts)) invalid();
  return { parts: value.result.parts, hasMore: value.result.hasMore === true };
}
export function parseProductOptions(value) {
  if (!Array.isArray(value?.result?.products)) invalid();
  return { products: value.result.products, hasMore: value.result.hasMore === true };
}
export function parseStockOptions(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.items)) invalid();
  return { known: object(result.known) ? result.known : null, items: result.items };
}
export function parseUnlock(value) {
  const unlock = value?.result?.unlock;
  if (!object(unlock) || !["PIN", "PATTERN", "PASSWORD"].includes(unlock.kind) || typeof unlock.value !== "string") invalid();
  return { kind: unlock.kind, value: unlock.value };
}

// ---- Texts of an order ----

export const TYPE_LABELS = { REPAIR: "Reparación", QUICK: "Servicio rápido", WARRANTY: "Garantía" };
export const deviceName = device => [device.brand, device.model].filter(Boolean).join(" ");
/** The device or, in the warranty of something sold, that product. */
export const orderName = order => deviceName(order.device) || order.product || "";
/** «Laura Martínez» → «Laura M.» */
export function shortName(name) {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return rest.length ? `${first} ${rest[0][0].toUpperCase()}.` : first;
}
/** «300 ··· 4521»: enough to recognise it, with other customers in front of the screen. */
export const maskPhone = phone => { const only = String(phone ?? "").replace(/\D/g, "").replace(/^57(?=3\d{9}$)/, ""); return only.length < 7 ? only : `${only.slice(0, 3)} ··· ${only.slice(-4)}`; };
export const maskImei = value => value ? `···${value.slice(-4)}` : "";
const bogota = (value, options) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", ...options }).format(new Date(value));
const dayOf = value => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(value));
/** «Hoy 10:12», «Ayer», «12 dic» and, in another year, «12 dic 2025». */
export function orderDate(value, now = new Date()) {
  const day = dayOf(value);
  if (day === dayOf(now)) return `Hoy ${bogota(value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
  if (day === dayOf(now.getTime() - DAY)) return "Ayer";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", year: "numeric" }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.day} ${parts.month.replace(".", "")}${day.slice(0, 4) === dayOf(now).slice(0, 4) ? "" : ` ${parts.year}`}`;
}
export const dateTime = value => bogota(value, { dateStyle: "medium", timeStyle: "short" }), dateOnly = value => bogota(value, { dateStyle: "medium" });
/** The column «Total»: what the customer pays or, while there is no quote, the estimated value or the diagnosis. */
export const rowTotal = order => order.customerPays !== null ? formatPesos(order.customerPays) : order.status === "CANCELLED" ? "—" : order.estimate ? `Est. ${formatPesos(order.estimate)}` : order.diagnosticPrice !== null ? `Diag. ${formatPesos(order.diagnosticPrice)}` : "—";
/** F4-8: once there is a price, the estimate goes below it. */
export const rowEstimate = order => order.estimate && order.customerPays !== null ? `Estimado ${formatPesos(order.estimate)}` : null;
/** The rule of the price in a line (contract, D2). */
export function priceRule(order) {
  if (order.status === "CANCELLED") return "Cancelada: no se cobra nada.";
  if (order.type === "WARRANTY") return "Es una garantía: no se cobra nada.";
  const products = Boolean(order.charges) && BigInt(order.charges.products) > 0n;
  if (order.type === "QUICK") return products ? "El servicio más los productos." : "Es el precio del servicio.";
  if (order.outcome === "NOT_REPAIRED" || order.status === "REJECTED" || order.status === "NOT_REPAIRABLE") return products ? "No se repara: paga el diagnóstico y los productos." : "No se repara: solo paga el diagnóstico.";
  if (order.customerPays === null) return order.diagnosticPrice === null ? "Falta el presupuesto." : "Si se repara, el diagnóstico se descuenta; si no, se cobra.";
  if (products) return order.diagnosticPrice === null ? "La reparación más los productos." : "El diagnóstico se descuenta: paga el mayor de los dos, más los productos.";
  return order.diagnosticPrice === null ? "Es el precio de la reparación." : "El diagnóstico se descuenta: paga el mayor de los dos.";
}

// ---- Reception ----

/** The PDF uses the same names. */
export const CHECKLIST = [
  ["powersOn", "Enciende", "Enciende", "No enciende"], ["screen", "Pantalla", "Pantalla bien", "Pantalla con daño"], ["touch", "Táctil", "Táctil bien", "Táctil con daño"], ["cameras", "Cámaras", "Cámaras bien", "Cámaras con daño"], ["buttons", "Botones", "Botones bien", "Botones con daño"],
  ["charging", "Carga", "Carga", "No carga"], ["audio", "Audio", "Audio bien", "Audio con daño"], ["signal", "Señal", "Señal bien", "Sin señal"], ["scratches", "Rayones o golpes", "Sin rayones ni golpes", "Rayones o golpes"], ["moisture", "Humedad", "Sin humedad", "Con humedad"],
].map(([key, label, ok, bad]) => ({ key, label, ok, fail: bad }));
export const ACCESSORIES = [["CHARGER", "Cargador"], ["CASE", "Forro"], ["SIM", "SIM"], ["MEMORY_CARD", "Memoria"], ["OTHER", "Otro"]].map(([id, label]) => ({ id, label }));
export const accessoryNames = keys => keys.map(key => ACCESSORIES.find(item => item.id === key)?.label ?? key);
/** The chips of «Recibido con»: green and red for what was checked; the rest, together in a line. */
export function checklistView(checklist) {
  const chips = CHECKLIST.filter(item => checklist[item.key] === "OK" || checklist[item.key] === "FAIL").map(item => ({ key: item.key, ok: checklist[item.key] === "OK", label: checklist[item.key] === "OK" ? item.ok : item.fail }));
  return { chips, untested: CHECKLIST.filter(item => !chips.some(chip => chip.key === item.key)).map(item => item.label) };
}

export const emptyIntake = () => ({ color: "", imei: "", serial: "", accessories: [], accessoriesNote: "", checklist: {}, reportedFault: "", intakeNotes: "" });
export const intakeOf = order => ({ color: order.device.color ?? "", imei: order.device.imei ?? "", serial: order.device.serial ?? "", accessories: [...order.accessories], accessoriesNote: order.accessoriesNote ?? "", checklist: { ...order.checklist }, reportedFault: order.reportedFault ?? "", intakeNotes: order.intakeNotes ?? "" });
const imeiError = value => { const only = value.replace(/[\s-]/g, ""); return only && !/^\d{14,16}$/.test(only) ? "El IMEI tiene 15 dígitos. Márcalo con *#06# o déjalo vacío." : ""; };
const faultError = value => value.trim().length < 3 ? "Escribe qué le pasa al equipo." : "";
const comparable = value => JSON.stringify(Array.isArray(value) ? [...value].sort() : object(value) ? Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1) : String(value).trim());
/** Only what changes goes to the API («Corregir recepción»); an emptied field is cleared. A quick service only has the data of its device. */
export function intakeBody(order, form) {
  const was = intakeOf(order), errors = {}, body = {}, quick = order.type === "QUICK";
  if (imeiError(form.imei)) errors.imei = imeiError(form.imei);
  if (!quick && faultError(form.reportedFault)) errors.reportedFault = faultError(form.reportedFault);
  for (const key of quick ? ["color", "imei", "serial"] : Object.keys(was)) if (comparable(was[key]) !== comparable(form[key])) body[key] = typeof form[key] === "string" ? form[key].trim() || null : form[key];
  return { errors, body: Object.keys(body).length ? body : null };
}

/** `null`: none. The new one is created together with the order, so a failed order leaves no customer. */
function customerInput(customer, errors) {
  if (!customer) return {};
  if (customer.id) return { customerId: customer.id };
  const fullName = customer.fullName.trim(), phone = customer.phone.trim();
  if (!fullName) errors.customerName = "Escribe el nombre del cliente.";
  if (!/^\d{7,15}$/.test(phone.replace(/[\s()+.-]/g, ""))) errors.customerPhone = "Escribe el teléfono, de 7 a 15 dígitos.";
  return { customer: { fullName, phone } };
}
/** What is written in an amount field: null when empty, undefined when it is not an amount. */
export const amountInput = value => value.trim() ? parseAmountText(value)?.toString() : null;
export const amountField = value => value === null || value === undefined ? "" : amountText(value);

/** F4-8: the estimated value. `current`: the one in force, whose change needs a reason. Without `required` it can be left empty. */
export function estimateInput({ amount, note, reason = "" }, { current = null, required = false } = {}) {
  const value = amountInput(amount), errors = {}, text = note.trim() || null;
  if (value === undefined) errors.estimate = "Escribe el valor solo con números."; else if (!value || value === "0") { if (required || text || value === "0") errors.estimate = text && !required ? "Escribe el valor, o borra la nota." : "Escribe el valor estimado."; }
  if (current && reason.trim().length < 3) errors.reason = "Escribe por qué cambia.";
  return Object.keys(errors).length || !value ? { errors, body: null } : { errors, body: { amount: value, ...(text ? { note: text } : {}), ...(current ? { reason: reason.trim() } : {}) } };
}
export const emptyEstimate = () => ({ amount: "", note: "" });

/** POST /service-orders of «Recibir equipo». */
export function repairBody({ customer, model, intake, diagnostic, unlock, advance = emptyAdvance(), estimate = emptyEstimate() }) {
  const errors = {}, who = customerInput(customer, errors), expected = estimateInput(estimate), price = amountInput(diagnostic), secret = unlockInput(unlock), paid = advance.amount.trim() ? advanceInput(advance) : {};
  if (!customer) errors.customer = "Elige un cliente o crea uno nuevo.";
  if (!model) errors.model = "Busca el modelo del equipo, o créalo.";
  if (imeiError(intake.imei)) errors.imei = imeiError(intake.imei);
  if (faultError(intake.reportedFault)) errors.reportedFault = faultError(intake.reportedFault);
  if (price === undefined) errors.diagnostic = "Escribe el valor solo con números.";
  if (secret.error) errors.unlock = secret.error;
  if (paid.error) errors.advance = paid.error;
  Object.assign(errors, expected.errors);
  if (Object.keys(errors).length) return { errors, body: null };
  const { color, imei, serial, accessories, accessoriesNote, checklist, reportedFault, intakeNotes } = intake, optional = value => value.trim() || null;
  return { errors, body: { type: "REPAIR", ...who, device: { ...model, color: optional(color), imei: optional(imei), serial: optional(serial) }, reportedFault: reportedFault.trim(), intakeNotes: optional(intakeNotes), accessories, accessoriesNote: optional(accessoriesNote), checklist,
    diagnosticPrice: price, ...(secret.unlock ? { unlock: secret.unlock } : {}), ...(paid.advance ? { advance: paid.advance } : {}), ...(expected.body ? { estimate: expected.body } : {}) } };
}
/** POST /service-orders of «Servicio rápido». */
export function quickBody({ work, price, customer, model }) {
  const errors = {}, who = customerInput(customer, errors), amount = amountInput(price);
  if (work.trim().length < 3) errors.work = "Escribe qué servicio vas a hacer.";
  if (!amount) errors.price = "Escribe el precio del servicio.";
  return Object.keys(errors).length ? { errors, body: null } : { errors, body: { type: "QUICK", workDescription: work.trim(), price: amount, ...who, ...(model ? { device: model } : {}) } };
}

// ---- Money (F4-5) ----

export const emptyAdvance = () => ({ method: "CASH", amount: "" });
/** One advance: how much and how. The API says whether the order takes it. */
export function advanceInput({ method, amount }) {
  const value = amountInput(amount);
  return value && value !== "0" ? { advance: { method, amount: value } } : { error: value === undefined ? "Escribe el abono solo con números." : "Escribe cuánto abona." };
}
/** What is left to pay at the delivery, only to show it: the API applies the advances and calculates again. */
export function moneyOf(order) {
  const pays = BigInt(order.customerPays ?? 0), advances = BigInt(order.advances?.total ?? 0), applied = advances < pays ? advances : pays;
  return { pays: pays.toString(), applied: applied.toString(), due: (pays - applied).toString(), excess: (advances - applied).toString() };
}
export const emptyWarranty = () => ({ days: "", note: "" });
export function warrantyInput({ days: value, note }) {
  if (!value.trim()) return { body: {} };
  const n = /^\d{1,4}$/.test(value.trim()) ? Number(value) : -1;
  if (n < 0 || n > 3650) return { error: "Escribe los días de garantía, hasta 3650." };
  return { body: { warrantyDays: n, ...(n && note.trim() ? { warrantyNote: note.trim() } : {}) } };
}
/** POST /service-orders/:id/deliver. With nothing left to pay, no payment goes. `pickup`: who takes the device; `approved`: the customer accepted more than the estimate (F4-8). */
export function deliverBody({ due, rows, term, warranty, confirmLimit = false, claim = null, pickup = "", approved = false }) {
  const paid = BigInt(due) > 0n ? paymentsBody(rows) : {};
  return { ...paid, ...(paid.creditAmount && term !== null ? { paymentTermDays: term } : {}), ...(paid.creditAmount && confirmLimit ? { confirmCreditLimit: true } : {}), ...(warrantyInput(warranty).body ?? {}), ...(claim ? { claim } : {}), ...(pickup.trim() ? { pickupName: pickup.trim() } : {}), ...(approved ? { confirmFinalValue: true } : {}) };
}

// ---- Password of the device ----

export const emptyUnlock = () => ({ kind: "NONE", text: "", pattern: "" });
/** Only digits is a PIN; the rest, a password, with its spaces as they are. */
export function unlockInput(unlock) {
  if (unlock.kind === "PATTERN") return !unlock.pattern ? { error: "Dibuja el patrón o elige «Sin contraseña»." } : unlock.pattern.length < 4 ? { error: "El patrón une al menos 4 puntos." } : { unlock: { kind: "PATTERN", value: unlock.pattern } };
  if (unlock.kind !== "TEXT") return {};
  if (!unlock.text) return { error: "Escribe la contraseña o elige «Sin contraseña»." };
  return { unlock: { kind: /^\d{1,20}$/.test(unlock.text) ? "PIN" : "PASSWORD", value: unlock.text } };
}
/** Adds a point of the 3 × 3 grid (1 to 9). As in Android, a straight jump over a free point takes it too. */
export function addPoint(pattern, point) {
  if (pattern.includes(String(point))) return pattern;
  const last = Number(pattern.at(-1) ?? 0), at = n => [Math.floor((n - 1) / 3), (n - 1) % 3];
  if (last) {
    const [a, b] = [at(last), at(point)], row = (a[0] + b[0]) / 2, column = (a[1] + b[1]) / 2, middle = row * 3 + column + 1;
    if (Number.isInteger(row) && Number.isInteger(column) && !pattern.includes(String(middle))) return `${pattern}${middle}${point}`;
  }
  return `${pattern}${point}`;
}

// ---- WhatsApp ----

/** What somebody wrote in a free text must not carry an IMEI nor the serial of the device into a message. */
function clean(value, order) {
  let result = String(value ?? "").replace(/\d(?:[ .-]?\d){13,15}/g, "(número oculto)");
  for (const secret of [order.device.imei, order.device.serial]) if (secret) result = result.replaceAll(secret, "(número oculto)");
  return result.replace(/\s+/g, " ").trim();
}
const clip = (value, size) => value.length <= size ? value : `${value.slice(0, size).replace(/\s+\S*$/, "")}…`;
const sentence = value => /[.!?…]$/.test(value) ? value : `${value}.`;
const hello = (order, business) => `Hola ${order.customer.name.trim().split(/\s+/)[0]}, te escribe ${business || "el servicio técnico"}.`;
const named = order => orderName(order) || "equipo";
/** F4-6: «Incluye vidrio templado.» and what they also take and pay. Never what it cost. */
const listed = (order, billing) => (order.products ?? []).filter(row => row.billing === billing && row.status !== "RETURNED").map(row => `${row.quantity > 1 ? `${row.quantity} × ` : ""}${clean(row.name, order)}${billing === "CHARGED" ? ` (${formatPesos(row.total)})` : ""}`).join(", ");
const extras = order => [listed(order, "CHARGED") && `También llevas: ${listed(order, "CHARGED")}.`, listed(order, "INCLUDED") && `Incluye ${listed(order, "INCLUDED")}.`];
const pickup = order => `tienes ${days(order.abandonDays)} para recogerlo`;
const charged = order => order.diagnosticPrice !== null && order.diagnosticPrice !== "0";
const sum = order => order.advances !== null && order.advances.total !== "0" ? moneyOf(order) : null;
const estimated = order => order.estimateView && order.status !== "DELIVERED" && `Valor estimado: ${formatPesos(order.estimateView.amount)}. Puede cambiar tras la revisión.`;
const METHODS = { CASH: "en efectivo", NEQUI: "por Nequi", DAVIPLATA: "por Daviplata", BANK_TRANSFER: "por transferencia", CARD: "con tarjeta" };
/** The last advance that was not voided: the one just received. */
export const lastAdvance = order => order.advances?.entries.filter(entry => !entry.voided).at(-1) ?? null;
/**
 * The messages to the customer. Never the password, the IMEI nor an internal cost: they only name the order, the device, what the customer said,
 * what they pay and the terms.
 */
export const MESSAGES = {
  received: (order, business) => [`${hello(order, business)} Recibimos tu ${named(order)} con la orden ${order.code}.`, `Falla reportada: ${sentence(clip(clean(order.reportedFault, order), 300))}`,
    estimated(order), order.diagnosticPrice !== null && `Diagnóstico: ${formatPesos(order.diagnosticPrice)}, que se cobra solo si no se repara.`, sum(order) && `Abono recibido: ${formatPesos(order.advances.total)}.`, order.receipt?.terms && `Condiciones: ${sentence(clip(clean(order.receipt.terms, order), 280))}`,
    `Cuando te avisemos que está listo, ${pickup(order)}.`, "Guarda este mensaje: con el número de orden te damos razón de tu equipo."].filter(Boolean).join("\n"),
  /** F4-8: the report of an order that has nothing else to say yet. The device at a colleague is «En reparación»: who has it is only for the workshop. */
  report: (order, business) => [`${hello(order, business)} Así va tu ${named(order)} (orden ${order.code}): ${statusLabel(order.status === "AT_COLLEAGUE" ? "IN_REPAIR" : order.status).toLowerCase()}.`,
    order.customerPays !== null ? order.type !== "WARRANTY" && `Valor: ${formatPesos(order.customerPays)}.` : estimated(order), sum(order) && `Has abonado ${formatPesos(order.advances.total)}.`, "Cualquier duda, respóndenos por aquí."].filter(Boolean).join("\n"),
  /** F4-8: the final value is above what was estimated, and it is asked before delivering. */
  estimate: (order, business) => [`${hello(order, business)} El valor final de tu ${named(order)} (orden ${order.code}) es ${formatPesos(order.customerPays)}. Te habíamos estimado ${formatPesos(order.estimateView.amount)}.`,
    order.workDescription && `Trabajo: ${sentence(clip(clean(order.workDescription, order), 400))}`, ...extras(order), "¿Nos confirmas que lo apruebas?"].filter(Boolean).join("\n"),
  quote: (order, business) => [`${hello(order, business)} Ya revisamos tu ${named(order)} (orden ${order.code}).`, order.workDescription && `Diagnóstico y trabajo: ${sentence(clip(clean(order.workDescription, order), 400))}`,
    `Con la reparación pagas en total ${formatPesos(order.customerPays)}${charged(order) ? `; el diagnóstico (${formatPesos(order.diagnosticPrice)}) ya va incluido` : ""}.`, ...extras(order),
    charged(order) && `Si prefieres no repararlo, solo pagas el diagnóstico: ${formatPesos(order.diagnosticPrice)}.`, "¿Nos confirmas si lo reparamos? Quedamos atentos."].filter(Boolean).join("\n"),
  ready: (order, business) => [`${hello(order, business)} Tu ${named(order)} (orden ${order.code}) ${order.outcome === "NOT_REPAIRED" ? "está para recoger. No se hizo la reparación" : order.type === "QUICK" ? "está listo" : "está reparado y listo para recoger"}.`,
    ...extras(order), order.type === "WARRANTY" ? "Es una garantía: no tienes que pagar nada." : order.customerPays !== null && (sum(order) ? `Total: ${formatPesos(order.customerPays)}. Ya abonaste ${formatPesos(order.advances.total)}: ${sum(order).due === "0" ? "no te falta nada por pagar" : `te falta pagar ${formatPesos(sum(order).due)}`}.` : `Total a pagar: ${formatPesos(order.customerPays)}.`), order.receipt?.businessAddress && `Te esperamos en ${sentence(order.receipt.businessAddress)}`, `Desde este aviso, ${pickup(order)}.`].filter(Boolean).join("\n"),
  /** F4-6: how long it has been waiting and how many days are left. Inside the last day, or after it, it says so. */
  reminder: (order, business) => [`${hello(order, business)} Tu equipo te espera: ${orderName(order) ? `${orderName(order)}, ` : ""}orden ${order.code}, está listo desde hace ${days(order.waiting.daysReady)}.`,
    order.waiting.daysLeft > 0 ? `Te ${order.waiting.daysLeft === 1 ? "queda" : "quedan"} ${days(order.waiting.daysLeft)} para recogerlo; después se considera abandonado.` : `Ya pasaron los ${days(order.abandonDays)} que tenías para recogerlo: si no vienes, se considera abandonado.`,
    order.type !== "WARRANTY" && order.customerPays !== null && order.customerPays !== "0" && `${sum(order) ? "Te falta pagar" : "Total a pagar:"} ${formatPesos(moneyOf(order).due)}.`, order.receipt?.businessAddress && `Te esperamos en ${sentence(order.receipt.businessAddress)}`].filter(Boolean).join("\n"),
  /** The receipt of an advance is this text: it is not a sale yet. */
  advance: (order, business, entry = lastAdvance(order)) => [`${hello(order, business)} Recibimos tu abono de ${formatPesos(entry.amount)}${METHODS[entry.method] ? ` ${METHODS[entry.method]}` : ""} el ${formatDay(dayOf(entry.createdAt))}, para la orden ${order.code}${deviceName(order.device) ? ` (${deviceName(order.device)})` : ""}.`,
    order.advances.total !== entry.amount && `En total has abonado ${formatPesos(order.advances.total)}.`,
    order.customerPays !== null && (sum(order).due === "0" ? "Con esto no te falta nada por pagar." : `Total: ${formatPesos(order.customerPays)}. Te falta pagar ${formatPesos(sum(order).due)}.`), "Guarda este mensaje como comprobante."].filter(Boolean).join("\n"),
  delivered: (order, business) => [`${hello(order, business)} Gracias por ${order.type === "QUICK" ? "tu visita" : `recoger tu ${named(order)}`} (orden ${order.code}).`, ...extras(order),
    order.charge && order.charge.status !== "RETURNED" && (order.charge.balance === "0" ? `Total pagado: ${formatPesos(order.charge.total)}.` : `Total: ${formatPesos(order.charge.total)}. Pagaste ${formatPesos(order.charge.paid)} y queda un saldo de ${formatPesos(order.charge.balance)}${order.charge.dueDate ? `, que vence el ${formatDay(order.charge.dueDate)}` : ""}.`),
    order.warranty.endsOn && `Tienes ${days(order.warranty.days)} de garantía, hasta el ${formatDay(order.warranty.endsOn)}.${order.warranty.note ? ` ${sentence(clip(clean(order.warranty.note, order), 300))}` : ""}`,
    "Guarda este mensaje: con el número de orden te atendemos más rápido."].filter(Boolean).join("\n"),
};
/** What can be sent as the order is now. */
export const messageFor = order => !order.customer ? null : order.status === "QUOTED" && order.customerPays !== null ? { kind: "quote", label: "Enviar presupuesto por WhatsApp" } : order.status === "READY" && order.waiting && (order.waiting.toRemind || order.toAbandon) ? { kind: "reminder", label: "Recordarle que lo recoja" } : order.status === "READY" ? { kind: "ready", label: "Avisar que está listo" } : null;
/** F4-8: what goes with the report, by the stage of the order. */
export const reportMessage = order => order.status === "DELIVERED" ? "delivered" : order.status === "RECEIVED" ? "received" : order.status === "READY" ? "ready" : order.status === "QUOTED" && order.customerPays !== null ? "quote" : "report";
/** The wa.me link, or null when the phone cannot be one of WhatsApp. `signer`: name and country of Mi negocio. */
export function serviceMessage(kind, order, signer, entry) {
  const message = MESSAGES[kind](order, order.receipt?.businessName || signer.name, entry);
  return { message, link: whatsappLink(order.customer.phone, message, signer.country) };
}

// ---- Steps, history and failures ----

export const APPROVAL_METHODS = [["IN_PERSON", "En persona"], ["WHATSAPP", "WhatsApp"], ["CALL", "Llamada"]].map(([id, label]) => ({ id, label }));
export const approvalLabel = method => ({ IN_PERSON: "en persona", WHATSAPP: "por WhatsApp", CALL: "por llamada" })[method] ?? "";
/** The parts that have to be decided one by one when the repair is not going on. */
export const usedParts = order => order.parts.filter(part => part.status === "USED");
/** F4-6: the products of the order that have not gone back nor been decided. */
export const addedProducts = order => order.products.filter(row => row.status === "ADDED");
/** What is asked one by one: at the end of a repair, parts and products; when the device is abandoned, only the products. */
export const toDecide = (order, abandon = false) => [...(abandon ? [] : usedParts(order).map(row => ({ id: row.id, name: row.name, quantity: row.quantity, product: false, charged: false }))),
  ...addedProducts(order).map(row => ({ id: row.id, name: row.name, quantity: row.quantity, product: true, charged: row.billing === "CHARGED" }))];

// ---- F4-6: products, colleague, warranty and abandoned devices ----

/** POST …/products. The cut is the one of Vender (V-1): never above the price of today, and with its reason. */
export function productBody({ option, quantity, billing, finalText, code, other }) {
  const amount = /^\d{1,4}$/.test(quantity.trim()) ? Number(quantity) : 0, errors = [];
  if (!option) errors.push("Elige un producto."); else if (amount < 1) errors.push("Escribe la cantidad."); else if (amount > option.stock) errors.push(option.stock < 1 ? "Ese producto no tiene existencias." : `Solo hay ${option.stock} en existencia.`);
  if (errors.length) return { errors, body: null };
  const base = { itemId: option.itemId, quantity: amount, billing };
  if (billing === "INCLUDED") return { errors, body: base };
  if (!option.currentPrice || option.currentPrice === "0") return { errors: ["Ese producto no tiene precio de venta. Ponle uno en Inventario, o agrégalo como incluido."], body: null };
  const checked = checkCut({ listPrice: option.currentPrice, finalText, code, other, offerApplied: option.offerApplied });
  if (checked.errors.length) return { errors: checked.errors, body: null };
  return { errors, body: { ...base, expectedPrice: option.currentPrice, ...(checked.cut ? { finalUnitPrice: checked.cut.finalPrice, discountReason: checked.cut.reason, discountReasonCode: checked.cut.reasonCode } : {}) } };
}
/** A day chosen in a date field. Today is now; another one, its noon in Bogotá. */
export const dayInput = (day, now = new Date()) => !day || day === dayOf(now) ? undefined : `${day}T12:00:00-05:00`;
export const todayInput = (now = new Date()) => dayOf(now);
/** The one who has the device now. */
export const atColleague = order => order.colleague.find(row => !row.returnedAt) ?? null;

/** If a repair delivered is still in its days, as the panel sees it: the API decides again. */
export const inWarranty = (endsOn, now = new Date()) => Boolean(endsOn) && endsOn >= dayOf(now);
/** POST /service-orders of a warranty: the customer and the device are the ones of the repair or of the sale. */
export function warrantyBody({ source, needsCustomer, customer, intake, unlock, outside, reason }) {
  const errors = {}, secret = unlockInput(unlock), who = needsCustomer ? customerInput(customer, errors) : {};
  if (needsCustomer && !customer) errors.customer = "Elige un cliente o crea uno nuevo.";
  if (faultError(intake.reportedFault)) errors.reportedFault = faultError(intake.reportedFault);
  if (secret.error) errors.unlock = secret.error;
  if (outside && reason.trim().length < 3) errors.outside = "Escribe por qué la recibes fuera de plazo.";
  if (Object.keys(errors).length) return { errors, body: null };
  const { accessories, accessoriesNote, checklist, reportedFault, intakeNotes } = intake;
  return { errors, body: { type: "WARRANTY", ...source, ...who, reportedFault: reportedFault.trim(), intakeNotes: intakeNotes.trim() || null, accessories, accessoriesNote: accessoriesNote.trim() || null, checklist, ...(secret.unlock ? { unlock: secret.unlock } : {}),
    ...(outside ? { confirmOutOfWarranty: true, outOfWarrantyReason: reason.trim() } : {}) } };
}
/** POST …/stock. `target`: a product of the account, or the name of a new one. */
export function stockBody({ mode, itemId, name, price, forParts, imei, needsImei }) {
  const errors = {}, amount = amountInput(price);
  if (mode === "REENTRY") return { errors, body: { mode } };
  if (mode === "UNIT" && needsImei && (!imei.trim() || imeiError(imei))) errors.imei = imeiError(imei) || "Escribe el IMEI del equipo. Márcalo con *#06#.";
  if (!itemId && !name.trim()) errors.name = "Elige un producto o escribe el nombre de uno nuevo.";
  if (!itemId && !forParts && amount === undefined) errors.price = "Escribe el precio solo con números.";
  if (Object.keys(errors).length) return { errors, body: null };
  const part = mode === "QUANTITY" && forParts;
  return { errors, body: { mode, ...(itemId ? { itemId } : { newProduct: { name: name.trim(), ...(part ? { internalUse: true } : amount ? { price: amount } : {}) } }), ...(mode === "UNIT" && needsImei ? { imei: imei.replace(/[\s-]/g, "") } : {}) } };
}
/** What happens with the claim when the device could not be repaired. */
export const needsClaimDecision = order => Boolean(order.claim) && order.claim.status === "IN_SERVICE" && order.outcome === "NOT_REPAIRED";

const INTAKE_LABELS = { color: "el color", imei: "el IMEI", serial: "el serial", accessories: "los accesorios", accessoriesNote: "la nota de accesorios", reportedFault: "la falla", intakeNotes: "las notas internas", checklist: "el estado físico" };
export function historyText(event) {
  if (event.action === "UNLOCK_SAVED") return "Guardó la contraseña del equipo";
  if (event.action === "UNLOCK_VIEWED") return "Vio la contraseña del equipo";
  if (event.action === "UNLOCK_DELETED") return "Borró la contraseña del equipo";
  if (event.action === "PRICE_LOWERED") return `Bajó el precio${event.repairPrice ? ` a ${formatPesos(event.repairPrice)}` : ""}`;
  if (event.action === "DEVICE_CORRECTED") { const side = key => [event.changes?.brand?.[key], event.changes?.model?.[key]].filter(Boolean).join(" "); return side("from") && side("to") ? `Corrigió el equipo: de ${side("from")} a ${side("to")}` : "Corrigió la marca y el modelo"; }
  if (event.action === "PART_INSTALLED") return "Un repuesto quedó instalado";
  if (event.action === "SALE_RETURNED") return "Se devolvió el cobro";
  if (event.action === "PRODUCT_KEPT") return "Un producto se quedó con el equipo";
  if (event.action === "REMINDER_SENT") return "Le recordó al cliente que recoja el equipo";
  if (event.action === "COLLEAGUE_COST") return "Anotó lo que cobró el colega";
  if (event.action === "PASSED_TO_STOCK") return "Pasó el equipo a inventario";
  if (event.action === "INTAKE_EDITED") return `Corrigió ${Object.keys(event.changes ?? {}).map(key => INTAKE_LABELS[key]).filter(Boolean).join(", ") || "la recepción"}`;
  return event.toStatus === "QUOTED" ? "Presupuestó la reparación" : event.fromStatus ? `Pasó a «${statusLabel(event.toStatus)}»` : "Recibió la orden";
}

/** F4-8: the events and the estimated values together, the newest first. The reception is always the first thing that happened. */
export function historyOf(order) {
  const rows = order.history.map((event, index) => ({ id: event.id, text: historyText(event), reason: event.reason, actorName: event.actorName, createdAt: event.createdAt, first: index === 0 }));
  (order.estimates ?? []).forEach((row, index, all) => { const before = all[index - 1];
    rows.push({ id: row.id, reason: row.reason, actorName: row.actorName, createdAt: row.createdAt, first: false, text: row.kind === "FINAL_APPROVED" ? `El cliente aprobó el valor final de ${formatPesos(row.amount)}, mayor que el estimado`
      : !before ? `Anotó el valor estimado: ${formatPesos(row.amount)}` : before.amount === row.amount ? "Cambió la nota del valor estimado" : `Cambió el valor estimado de ${formatPesos(before.amount)} a ${formatPesos(row.amount)}` }); });
  return rows.sort((a, b) => Number(b.first) - Number(a.first) || Date.parse(a.createdAt) - Date.parse(b.createdAt)).reverse();
}

const FIELDS = { customer: "el cliente", "customer.fullName": "el nombre del cliente", "customer.phone": "el teléfono del cliente", device: "el equipo", "device.modelId": "el modelo", "device.brandName": "la marca", "device.modelName": "el modelo", "device.imei": "el IMEI", "device.serial": "el serial", "device.color": "el color", imei: "el IMEI", serial: "el serial", color: "el color",
  reportedFault: "la falla", intakeNotes: "las notas", accessoriesNote: "la nota de accesorios", diagnosticPrice: "el diagnóstico", repairPrice: "el precio", price: "el precio", workDescription: "la descripción", unlock: "la contraseña", reason: "el motivo", note: "la nota", body: "la nota", quantity: "la cantidad", printedTerms: "las condiciones", reminderDays: "los días de recordatorio", abandonDays: "los días de abandono", advance: "el abono", payments: "los pagos", paymentTermDays: "el plazo del fiado", warrantyDays: "los días de garantía", warrantyNote: "la nota de garantía", modelId: "el modelo", brandName: "la marca", modelName: "el modelo",
  name: "el nombre", amount: "el valor", sentAt: "la fecha", returnedAt: "la fecha", outOfWarrantyReason: "el motivo", finalUnitPrice: "el precio final", discountReason: "el motivo de la rebaja", newProduct: "el producto", "newProduct.name": "el nombre del producto", "newProduct.price": "el precio", itemId: "el producto", claim: "qué pasa con el reclamo", estimate: "el valor estimado", "estimate.amount": "el valor estimado", "estimate.note": "la nota del valor estimado", pickupName: "quién recoge" };
const TITLES = {
  INVALID_SERVICE_INPUT: "Revisa los datos", SERVICE_VERSION_CONFLICT: "La orden cambió en otra parte", SERVICE_ORDER_FINAL: "La orden ya terminó", SERVICE_PART_STOCK: "No alcanza el repuesto", SERVICE_PARTS_PENDING: "Falta decidir qué vuelve al stock", SERVICE_PARTS_CHANGED: "Los repuestos o productos cambiaron", SERVICE_SETTINGS_CHANGED: "Los ajustes cambiaron en otra parte",
  SERVICE_SECRET_UNAVAILABLE: "La contraseña no se puede guardar ni leer", SERVICE_PHOTO_LIMIT: "Ya son 8 fotos", IMAGE_UPLOAD_FAILED: "No se pudo subir la foto", SERVICE_RECEIPT_BUSY: "El informe no está listo", SERVICE_INTAKE_UNCHANGED: "No hay nada que corregir", SERVICE_PRICE_UNCHANGED: "El precio es el mismo",
  SALE_BALANCE_DUE: "Falta dinero para entregar", PAYMENT_EXCEEDS_BALANCE: "Los pagos superan lo que falta", CREDIT_INSUFFICIENT: "El saldo a favor no alcanza", CREDIT_AMOUNT_MISMATCH: "El fiado no coincide", CREDIT_LIMIT_EXCEEDED: "Supera su cupo de fiado", SERVICE_CREDIT_DISABLED: "El fiado está desactivado",
  SERVICE_PRODUCT_UNIT: "Los equipos con IMEI se venden en Vender", SERVICE_PRODUCT_PRICE: "Ese producto no tiene precio", SERVICE_PRODUCT_PRICE_CHANGED: "El precio cambió", SERVICE_PRODUCT_REPEATED: "Ese producto ya está en la orden", SERVICE_PRODUCT_RETURNED: "Ese producto ya volvió al stock", SERVICE_PRODUCT_WARRANTY: "Una garantía no cobra productos",
  SERVICE_COLLEAGUE_FIRST: "El equipo está donde un colega", SERVICE_COLLEAGUE_DATE: "Revisa la fecha", SERVICE_COLLEAGUE_REASON: "Falta el motivo", SERVICE_COLLEAGUE_COST_SAME: "El valor es el mismo", SERVICE_OUT_OF_WARRANTY: "Está fuera de plazo", SERVICE_WARRANTY_OPEN: "Ya tiene una garantía abierta", SERVICE_CLAIM_DECISION: "Falta decidir el reclamo",
  SERVICE_REMINDER_UNAVAILABLE: "No se puede recordar", SERVICE_ABANDON_EARLY: "Todavía no se cumple el plazo", SERVICE_STOCK_DONE: "Ya está en inventario", SERVICE_STOCK_KNOWN: "Ese equipo ya es de tu inventario", SERVICE_STOCK_UNKNOWN: "Ese equipo no lo vendiste tú", SERVICE_STOCK_UNIT_STATUS: "Ese equipo no figura como vendido", SERVICE_STOCK_IMEI: "Falta el IMEI", SERVICE_STOCK_KIND: "Ese producto se maneja de otra forma",
  SERVICE_NOTHING_TO_CHARGE: "No hay nada que cobrar", SERVICE_ADVANCE_VOIDED: "Ese abono ya está anulado",
  SERVICE_ESTIMATE_REASON: "Falta el motivo", SERVICE_ESTIMATE_UNCHANGED: "El valor es el mismo", SERVICE_ESTIMATE_TYPE: "Esta orden no lleva estimado", SERVICE_ESTIMATE_APPROVAL: "Falta la aprobación del cliente",
};
const RELOAD = ["SERVICE_VERSION_CONFLICT", "SERVICE_ORDER_FINAL", "SERVICE_TRANSITION_INVALID", "SERVICE_PARTS_PENDING", "SERVICE_PARTS_CHANGED", "SERVICE_PART_RETURNED", "SERVICE_NOTE_ANNULLED", "SERVICE_SETTINGS_CHANGED", "SERVICE_SECRET_NOT_SAVED", "SERVICE_PHOTO_NOT_FOUND", "SERVICE_ORDER_REFUSED", "SERVICE_ADVANCE_NOT_FOUND", "SERVICE_ADVANCE_VOIDED", "SERVICE_NOTHING_TO_CHARGE", "SERVICE_PRODUCT_RETURNED", "SERVICE_PRODUCT_PRICE_CHANGED", "SERVICE_COLLEAGUE_FIRST", "SERVICE_COLLEAGUE_NOT_FOUND", "SERVICE_WARRANTY_OPEN", "SERVICE_CLAIM_DECISION", "SERVICE_CLAIM_REPAIRED", "SERVICE_ABANDON_EARLY", "SERVICE_STOCK_DONE", "SERVICE_ESTIMATE_APPROVAL", "IDEMPOTENCY_CONFLICT"];
/** Shorter than the one of the API, which repeats the title. */
const DETAILS = { SERVICE_VERSION_CONFLICT: "Recárgala para ver cómo está antes de continuar.", SERVICE_SETTINGS_CHANGED: "Recarga para ver los actuales." };
const OWN = /^(SERVICE_|INVALID_SERVICE_|IMAGE_|CUSTOMER_|MODEL_NOT_FOUND|DEVICE_RETIRED|IDEMPOTENCY_CONFLICT|SALE_BALANCE_DUE|PAYMENT_EXCEEDS_BALANCE|CREDIT_)/;
/** Failure of a screen of Servicio técnico, never a raw code: the messages of this API are already in Spanish and carry no personal data. */
export function serviceFailure(error) {
  if (error instanceof Error && error.message === "SERVICE_REPLY_INVALID") return { title: "No pudimos leer la respuesta", detail: "Recarga para ver cómo quedó.", action: "reload" };
  const { status, code, details } = error ?? {};
  // This screen can arrive before its API during a deployment.
  if (code === "ROUTE_NOT_FOUND") return { title: "Esto se está publicando", detail: "Inténtalo de nuevo en unos minutos.", action: "reload" };
  if (status === 429) return { title: "Van muchas acciones seguidas", detail: "Espera un momento y reintenta.", action: "retry" };
  if (typeof status !== "number" || status === 401 || typeof code !== "string" || !OWN.test(code)) return describeFailure(error);
  const message = typeof details?.message === "string" && / /.test(details.message) && !/[A-Z]_[A-Z]/.test(details.message) ? details.message : "Revisa los datos e intenta de nuevo.";
  const fields = code === "INVALID_SERVICE_INPUT" ? [...new Set(list(details?.fields).map(name => FIELDS[name] ?? FIELDS[String(name).split(".")[0]]).filter(Boolean))] : [];
  return { title: TITLES[code] ?? "No se pudo completar la acción", detail: fields.length ? `Corrige ${fields.join(", ")} y vuelve a intentarlo.` : DETAILS[code] ?? message,
    action: RELOAD.includes(code) ? "reload" : status >= 500 && !code.startsWith("SERVICE_SECRET_") ? "retry" : null };
}

/** PUT /service-settings. */
export function settingsBody({ printedTerms, reminderDays, abandonDays, allowCredit }) {
  const errors = {}, number = (key, value) => { const n = /^\d{1,4}$/.test(value.trim()) ? Number(value) : 0; if (n < 1 || n > 3650) errors[key] = "Escribe un número de días, de 1 a 3650."; return n; };
  const body = { printedTerms: printedTerms.trim() || null, reminderDays: number("reminderDays", reminderDays), abandonDays: number("abandonDays", abandonDays), ...(allowCredit === undefined ? {} : { allowCredit }) };
  if (printedTerms.trim().length > 4000) errors.printedTerms = "Son máximo 4000 letras.";
  if (!errors.reminderDays && !errors.abandonDays && body.reminderDays >= body.abandonDays) errors.reminderDays = "El recordatorio va antes del abandono.";
  return { errors, body: Object.keys(errors).length ? null : body };
}
