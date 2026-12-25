// Compras F2c-3 (docs/purchases-contract.md, 6 and 16): the pure rules of the screens of Compras and Proveedores. The summary
// repeats the server's arithmetic (6.1 to 6.3) only to show it: the server computes again and answers TOTAL_CHANGED if it differs.
// Whole pesos in BigInt, never a float.
import { formatCop } from "./sales-ui.mjs";
import { bogotaToday, minExpenseDate, PAYMENT_LABELS, PAYMENT_METHODS } from "./expenses-ui.mjs";
import { checkUnitRows, normalizeImei } from "./inventory-units-ui.mjs";

export { formatCop, bogotaToday, minExpenseDate, PAYMENT_LABELS, PAYMENT_METHODS };

export const PURCHASE_LINES_MAX = 200;
export const PURCHASE_UNITS_MAX = 500;
export const LINE_UNITS_MAX = 100;
export const LINE_QUANTITY_MAX = 100000;
export const PURCHASE_AMOUNT_MAX = 1000000000000000n;
export const SALE_PRICE_MAX = 1000000000000n;
/** How the purchase is paid (F2c-4). The screen draws one option per entry. */
export const PAYMENT_MODES = [
  { id: "CASH", label: "De contado", detail: "Pagas todo hoy." },
  { id: "CREDIT", label: "Fiado", detail: "Quedas debiendo todo." },
  { id: "MIXED", label: "Una parte y otra", detail: "Pagas algo y debes el resto." },
];

// ---- The arithmetic of the server (catalog-api/src/services/purchases.ts), the same rules ----
/** n / d to the nearest peso, half up: (2n + d) / 2d. */
export function roundHalfUp(n, d) {
  if (d <= 0n || n < 0n) throw new RangeError("roundHalfUp: n >= 0 and d > 0");
  return (2n * n + d) / (2n * d);
}
/** The weighted average (6.1): with no stock or no cost, the entry's own cost. */
export function averageCost(stock, cost, landed, quantity) {
  if (quantity <= 0n || landed < 0n) throw new RangeError("averageCost: quantity > 0 and landed >= 0");
  if (stock <= 0n || cost === null) return roundHalfUp(landed, quantity);
  return roundHalfUp(stock * cost + landed, stock + quantity);
}
/** The freight (6.2): floor(F × value / V) per line, the rest on the last one; all at $0, by quantity. */
export function shareFreight(lines, freight) {
  if (freight < 0n) throw new RangeError("shareFreight: freight >= 0");
  if (!lines.length) return [];
  if (freight === 0n) return lines.map(() => 0n);
  const total = lines.reduce((sum, line) => sum + line.value, 0n);
  const weights = total > 0n ? lines.map(line => line.value) : lines.map(line => BigInt(line.quantity));
  const base = weights.reduce((sum, weight) => sum + weight, 0n);
  const parts = weights.map(weight => (freight * weight) / base);
  parts[parts.length - 1] = freight - parts.slice(0, -1).reduce((sum, part) => sum + part, 0n);
  return parts;
}
/** The cost of each phone (6.3): floor(landed / q), the rest on the last one. */
export function unitCosts(landed, quantity) {
  if (quantity <= 0 || landed < 0n) throw new RangeError("unitCosts: quantity > 0 and landed >= 0");
  const each = landed / BigInt(quantity);
  return Array.from({ length: quantity }, (_, index) => index === quantity - 1 ? landed - each * BigInt(quantity - 1) : each);
}
export const purchaseLabel = number => `CP-${String(number).padStart(4, "0")}`;

/**
 * The base of the average of a variant (6.1), as the server counts it: by quantity, the three buckets; a phone, its units in the shop
 * (available, reserved, damaged, in repair and at the supplier).
 */
export function averageBase(variant, kind) {
  if (kind === "UNIT") {
    const u = variant.units;
    return u ? u.available + u.reserved + u.damaged + u.inRepair + u.atSupplier : variant.stock + variant.damagedStock + variant.atSupplierStock;
  }
  return variant.stock + variant.damagedStock + variant.atSupplierStock;
}

// ---- Inputs ----
export const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
export const DUE_DATE_MAX = "2100-12-31";
const digitsOnly = text => String(text ?? "").trim().replaceAll(".", "").replace(/\s/g, "");
/** Pesos typed with or without thousands separators: 0 or more, up to `max`; null otherwise. Empty is `empty`. */
export function parsePesos(text, { max = PURCHASE_AMOUNT_MAX, empty = null } = {}) {
  const raw = digitsOnly(text);
  if (!raw) return empty;
  if (!/^\d{1,16}$/.test(raw)) return null;
  const value = BigInt(raw);
  return value > max ? null : value;
}
export function parseQuantity(text) {
  const raw = String(text ?? "").trim();
  if (!/^[1-9]\d{0,5}$/.test(raw)) return null;
  const value = Number(raw);
  return value > LINE_QUANTITY_MAX ? null : value;
}
/** A line asks for the sale price when its variant is sold (not a spare part) and has none yet (contract 6.7). */
export const needsPrice = line => !line.part && line.price === null;
export const lineQuantity = line => line.kind === "UNIT" ? line.units.length : parseQuantity(line.quantity);
export const emptyUnit = key => ({ key, imei1: "", imei2: "", serial: "" });

/**
 * The summary of the purchase (contract 6.1 to 6.3): per line its value, its freight, its cost with freight and how its average moves,
 * and the totals. `complete` is false while a line lacks a valid quantity or cost: then there is nothing to add up.
 */
export function purchasePreview(lines, freightText) {
  const freight = parsePesos(freightText, { empty: 0n });
  const rows = lines.map(line => ({ line, quantity: lineQuantity(line), cost: parsePesos(line.unitCost) }));
  const complete = lines.length > 0 && freight !== null && rows.every(row => row.quantity !== null && row.quantity > 0 && row.cost !== null);
  if (!complete) return { complete: false, lines: [], subtotal: null, freight, total: null };
  const values = rows.map(row => row.cost * BigInt(row.quantity));
  const shares = shareFreight(rows.map((row, index) => ({ value: values[index], quantity: row.quantity })), freight);
  const out = rows.map((row, index) => {
    const landed = values[index] + shares[index], quantity = BigInt(row.quantity), before = row.line.cost === null ? null : BigInt(row.line.cost);
    return { key: row.line.key, quantity: row.quantity, value: values[index], share: shares[index], landed, landedUnit: roundHalfUp(landed, quantity),
      costBefore: before, costAfter: averageCost(BigInt(row.line.base), before, landed, quantity), units: row.line.kind === "UNIT" ? unitCosts(landed, row.quantity) : null };
  });
  const subtotal = values.reduce((sum, value) => sum + value, 0n);
  return { complete: true, lines: out, subtotal, freight, total: subtotal + freight };
}

/**
 * What is paid now and what stays owed for a total: { paid, credit }, or the reason it cannot be. «De contado» owes nothing, «Fiado»
 * pays nothing, and the mixed one needs both parts (contract 18).
 */
export function splitPayment(mode, paidText, whole, favour = 0n) {
  if (whole === null || whole === undefined) return { paid: null, credit: null, favour: 0n, error: null };
  // F2c-7: the credit in favour with the supplier pays first, up to the total; the form of payment is for the rest.
  const used = favour < whole ? favour : whole, split = splitRest(mode, paidText, whole - used, used);
  return { ...split, favour: used };
}
function splitRest(mode, paidText, total, used) {
  if (used > 0n && total === 0n) return { paid: 0n, credit: 0n, error: null };
  if (mode === "CREDIT") return total > 0n ? { paid: 0n, credit: total, error: null } : { paid: null, credit: null, error: "La compra vale $ 0: no queda nada por deber. Elige «De contado»." };
  if (mode !== "MIXED") return { paid: total, credit: 0n, error: null };
  const paid = parsePesos(paidText);
  if (paid === null) return { paid: null, credit: null, error: "Escribe cuánto pagaste, en pesos y sin decimales." };
  if (paid === 0n) return { paid: null, credit: null, error: "Si no pagaste nada, elige «Fiado»." };
  if (paid >= total) return { paid: null, credit: null, error: `Lo que pagaste debe ser menor que ${used > 0n ? "lo que falta" : "el total"} (${formatCop(total)}). Si pagaste todo, elige «De contado».` };
  return { paid, credit: total - paid, error: null };
}
/**
 * The same purchase for the total the server computed (TOTAL_CHANGED): what was paid stays, what is owed takes the difference. Null when
 * what was paid is no longer less than the total: the owner corrects it.
 */
export function bodyForTotal(body, total) {
  const payment = body.payment;
  if (payment.creditAmount === undefined) return { ...body, expectedTotal: total };
  if (payment.supplierCreditAmount !== undefined) {
    // With the credit in favour: what was not owed stays so, and the money takes the difference.
    const rest = BigInt(total) - BigInt(payment.supplierCreditAmount);
    if (payment.creditAmount === "0") return rest > 0n && payment.method ? { ...body, expectedTotal: total, payment: { ...payment, paidAmount: rest.toString() } } : null;
    const owed = rest - BigInt(payment.paidAmount); return owed > 0n ? { ...body, expectedTotal: total, payment: { ...payment, creditAmount: owed.toString() } } : null;
  }
  const credit = BigInt(total) - BigInt(payment.paidAmount);
  return credit > 0n ? { ...body, expectedTotal: total, payment: { ...payment, creditAmount: credit.toString() } } : null;
}

/**
 * Checks the form before sending (the server checks again) and builds the body of POST /purchases without the keys: per line its errors
 * (keyed by line), the general ones, the warnings of the IMEI (Luhn, they do not block) and the body when nothing blocks.
 */
export function validatePurchase(form, today = bogotaToday()) {
  const errors = [], lineErrors = {}, warnings = {};
  if (!form.supplierId) errors.push("Elige el proveedor.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.purchasedOn ?? "") || form.purchasedOn > today || form.purchasedOn < minExpenseDate(today)) errors.push("La fecha de la compra debe ser de hoy o de los últimos cinco años.");
  if (!form.lines.length) errors.push("Agrega al menos un producto.");
  if (form.lines.length > PURCHASE_LINES_MAX) errors.push(`Una compra lleva hasta ${PURCHASE_LINES_MAX} productos. Divídela en varias.`);
  const freight = parsePesos(form.freight, { empty: 0n });
  if (freight === null) errors.push("Escribe el flete en pesos, sin decimales.");
  const preview = purchasePreview(form.lines, form.freight), split = splitPayment(form.mode ?? "CASH", form.paidAmount, preview.total, form.useCredit && pesos(form.credit) ? BigInt(form.credit) : 0n);
  // The credit in favour pays all of it: there is no method, no debt and no due date.
  const covered = split.favour > 0n && split.paid === 0n && split.credit === 0n;
  // «Fiado» pays nothing now: it has no payment method. The due date is optional and only for what is owed.
  const mode = form.mode ?? "CASH", pays = mode !== "CREDIT" && !covered, dueDate = mode === "CASH" || covered ? "" : String(form.dueDate ?? "");
  if (pays && !PAYMENT_METHODS.includes(form.method)) errors.push("Elige el medio de pago.");
  const methodNote = String(form.methodNote ?? "").trim();
  if (dueDate && (!isDay(dueDate) || dueDate < form.purchasedOn || dueDate > DUE_DATE_MAX)) errors.push("El vencimiento no puede ser anterior a la compra.");
  if (pays && form.method === "OTHER" && (methodNote.length < 3 || methodNote.length > 80)) errors.push("Con «Otro», describe el medio de pago (3 a 80 caracteres).");
  const invoice = String(form.invoiceReference ?? "").trim(), note = String(form.note ?? "").trim();
  if (invoice.length > 60) errors.push("La factura del proveedor lleva hasta 60 caracteres.");
  if (note.length > 300) errors.push("La nota lleva hasta 300 caracteres.");
  let units = 0;
  const bodyLines = form.lines.map(line => {
    const problems = [];
    const cost = parsePesos(line.unitCost);
    if (!String(line.unitCost ?? "").trim()) problems.push("Escribe el costo unitario (puede ser 0 si fue un regalo).");
    else if (cost === null) problems.push("El costo va en pesos, sin decimales.");
    let quantity = null, unitsBody;
    if (line.kind === "UNIT") {
      quantity = line.units.length; units += quantity;
      if (!quantity) problems.push("Escribe el IMEI de cada equipo.");
      if (quantity > LINE_UNITS_MAX) problems.push(`Hasta ${LINE_UNITS_MAX} equipos por línea.`);
      const checked = checkUnitRows(line.units.map(unit => ({ ...unit, cost: "" })), () => null);
      const unitProblems = [...new Set(checked.flatMap(row => row.errors))], unitWarnings = [...new Set(checked.flatMap(row => row.warnings))];
      problems.push(...unitProblems);
      if (unitWarnings.length) warnings[line.key] = unitWarnings;
      unitsBody = line.units.map(unit => {
        const imei2 = normalizeImei(unit.imei2), serial = String(unit.serial ?? "").trim();
        return { imei1: normalizeImei(unit.imei1), ...(imei2 ? { imei2 } : {}), ...(serial ? { serial } : {}) };
      });
    } else {
      quantity = parseQuantity(line.quantity);
      if (quantity === null) problems.push(`La cantidad va de 1 a ${LINE_QUANTITY_MAX.toLocaleString("es-CO")}, sin decimales.`);
    }
    let price;
    if (needsPrice(line)) {
      price = parsePesos(line.newSalePrice, { max: SALE_PRICE_MAX });
      if (!String(line.newSalePrice ?? "").trim()) problems.push("No tiene precio de venta: escríbelo para registrar la compra.");
      else if (price === null || price < 1n) problems.push("El precio de venta va de $ 1 a $ 1.000.000.000.000, sin decimales.");
    }
    if (problems.length) lineErrors[line.key] = problems;
    return { itemId: line.itemId, quantity: quantity ?? 0, unitCost: (cost ?? 0n).toString(), ...(price ? { newSalePrice: price.toString() } : {}), ...(unitsBody ? { units: unitsBody } : {}) };
  });
  if (units > PURCHASE_UNITS_MAX) errors.push(`Una compra lleva hasta ${PURCHASE_UNITS_MAX} equipos con IMEI. Divídela en varias.`);
  if (preview.complete && preview.total > PURCHASE_AMOUNT_MAX) errors.push("El valor de la compra supera el límite permitido. Divídela en varias compras.");
  if (split.error) errors.push(split.error);
  const ok = !errors.length && !Object.keys(lineErrors).length && preview.complete;
  const body = ok ? { supplierId: form.supplierId, purchasedOn: form.purchasedOn, freight: freight.toString(),
    // «De contado» sends what the published panel sends, so an API before F2c-4 takes it too.
    payment: { ...(pays ? { method: form.method, ...(form.method === "OTHER" ? { methodNote } : {}) } : {}),
      ...(mode === "CASH" && split.favour === 0n ? {} : { paidAmount: split.paid.toString(), creditAmount: split.credit.toString(), ...(split.favour > 0n ? { supplierCreditAmount: split.favour.toString() } : {}), ...(dueDate ? { dueDate } : {}) }) },
    ...(invoice ? { invoiceReference: invoice } : {}), ...(note ? { note } : {}),
    expectedTotal: preview.total.toString(), lines: bodyLines } : null;
  return { errors, lineErrors, warnings, preview, split, body };
}

/** «Nombre», «teléfono» and «nota» of a supplier, as the API takes them (null clears). */
export function validateSupplier(form) {
  const errors = [];
  const name = String(form.name ?? "").normalize("NFC").trim().replace(/\s+/g, " "), phone = String(form.phone ?? "").trim(), note = String(form.note ?? "").trim();
  if (name.length < 2 || name.length > 120) errors.push("El nombre lleva de 2 a 120 caracteres.");
  const digits = phone.replace(/[^0-9]/g, "");
  if (phone && (!/^\+?[0-9 ().-]+$/.test(phone) || digits.length < 7 || digits.length > 15)) errors.push("El teléfono lleva de 7 a 15 dígitos.");
  if (note.length > 300) errors.push("La nota lleva hasta 300 caracteres.");
  return { errors, body: errors.length ? null : { name, phone: phone || null, note: note || null } };
}

// ---- Lo que debo (F2c-4, contract 18) ----
export const documentKey = document => `${document.type}:${document.id}`;
/** An abono, checked before sending: { errors, body }. `owed` is the debt it goes to (the chosen document or all of it); `total`: «Abonar el total», which sends what the screen showed. */
export function validatePayment(form, documents, today = bogotaToday(), total = null) {
  const errors = [], target = documents.find(document => documentKey(document) === form.target) ?? null;
  const owed = target ? BigInt(target.balance) : documents.reduce((sum, document) => sum + BigInt(document.balance), 0n);
  const amount = total === null ? parsePesos(form.amount) : BigInt(total);
  if (amount === null || amount < 1n) errors.push("Escribe el monto del abono, en pesos y sin decimales.");
  else if (total === null && amount > owed) errors.push(`El abono supera lo que debes${target ? ` en ${target.label}` : ""} (${formatCop(owed)}).`);
  if (!PAYMENT_METHODS.includes(form.method)) errors.push("Elige el medio de pago.");
  const methodNote = String(form.methodNote ?? "").trim(), reference = String(form.reference ?? "").trim();
  if (form.method === "OTHER" && (methodNote.length < 3 || methodNote.length > 80)) errors.push("Con «Otro», escribe cómo le pagaste (3 a 80 caracteres).");
  if (reference.length > 100) errors.push("La nota lleva hasta 100 caracteres.");
  if (!isDay(form.paidOn)) errors.push("Elige la fecha del abono."); else if (form.paidOn > today) errors.push("La fecha del abono no puede ser futura.");
  return { errors, body: errors.length ? null : { amount: amount.toString(), method: form.method, ...(form.method === "OTHER" ? { methodNote } : {}), ...(reference ? { reference } : {}), paidOn: form.paidOn,
    ...(target ? (target.type === "PURCHASE" ? { purchaseId: target.id } : { openingDebtId: target.id }) : {}), ...(total !== null ? { expectedDebt: total } : {}) } };
}
/** F2c-7: an abono with the credit in favour with the supplier: up to what there is in favour and to what is owed. */
export function validateCreditPayment(form, documents, credit) {
  const errors = [], target = documents.find(document => documentKey(document) === form.target) ?? null, owed = target ? BigInt(target.balance) : documents.reduce((sum, document) => sum + BigInt(document.balance), 0n);
  const amount = parsePesos(form.amount);
  if (amount === null || amount < 1n) errors.push("Escribe cuánto usas de tu saldo a favor, en pesos y sin decimales.");
  else if (amount > BigInt(credit)) errors.push(`Tu saldo a favor es de ${formatCop(credit)}.`);
  else if (amount > owed) errors.push(`Supera lo que debes${target ? ` en ${target.label}` : ""} (${formatCop(owed)}).`);
  return { errors, body: errors.length ? null : { amount: amount.toString(), fromCredit: true, ...(target ? (target.type === "PURCHASE" ? { purchaseId: target.id } : { openingDebtId: target.id }) : {}) } };
}
export function validateOpeningDebt(form) {
  const errors = [], amount = parsePesos(form.amount), dueDate = String(form.dueDate ?? ""), note = String(form.note ?? "").trim();
  if (amount === null || amount < 1n) errors.push("Escribe el monto de la deuda, en pesos y sin decimales.");
  if (dueDate && (!isDay(dueDate) || dueDate < "2000-01-01" || dueDate > DUE_DATE_MAX)) errors.push("El vencimiento no es una fecha válida.");
  if (note.length > 300) errors.push("La nota lleva hasta 300 caracteres.");
  return { errors, body: errors.length ? null : { amount: amount.toString(), ...(dueDate ? { dueDate } : {}), ...(note ? { note } : {}) } };
}
export function reversalReasonError(reason) {
  const length = String(reason ?? "").trim().length;
  return length < 3 || length > 300 ? "Escribe el motivo (3 a 300 caracteres)." : null;
}
const daysText = n => `${n} ${n === 1 ? "día" : "días"}`;
export function payableStatusLabel(document) {
  if (document.status === "OVERDUE") return `Vencida · ${daysText(document.daysOverdue)}`;
  if (document.status === "DUE_SOON") return document.daysToDue === 0 ? "Vence hoy" : `Vence en ${daysText(document.daysToDue)}`;
  return document.status === "CURRENT" ? "Al día" : "Sin vencimiento";
}
const MOVEMENT_TEXT = { PURCHASE: label => `Compra fiada ${label}`, PURCHASE_VOIDED: label => `Compra ${label} anulada`, OPENING_DEBT: () => "Deuda inicial", OPENING_DEBT_VOIDED: () => "Deuda inicial anulada",
  PAYMENT: () => "Abono", REVERSAL: () => "Reverso de un abono" };
/** The movements as the screen lists them, the newest first as in Cartera: what it was, its sign, the balance after it and, in an abono, where it went. */
export function movementRows(statement) {
  const payments = new Map(statement.payments.map(payment => [payment.id, payment])), debts = new Map((statement.openingDebts ?? []).map(debt => [debt.id, debt]));
  const undone = new Set(statement.movements.filter(row => row.kind === "PURCHASE_VOIDED").map(row => row.id));
  return statement.movements.map(row => {
    const payment = row.kind === "PAYMENT" ? payments.get(row.id) ?? null : null, debt = row.kind === "OPENING_DEBT" ? debts.get(row.id) ?? null : null;
    return { key: `${row.kind}:${row.id}`, kind: row.kind, id: row.id, date: row.date, label: payment?.supplierReturn ? `Devolución ${payment.supplierReturn.label}` : payment?.fromCredit ? "Pago con saldo a favor" : MOVEMENT_TEXT[row.kind](row.label), adds: !row.amount.startsWith("-"), amount: row.amount.replace("-", ""), balance: row.balance,
      payment, debt, reversed: Boolean(payment?.reversal || debt?.voided || (row.kind === "PURCHASE" && undone.has(row.id))) };
  }).reverse();
}

// ---- Dates of the list ----
/** «Hoy», «Este mes» or a range, as the from/to of GET /purchases. A range with the dates reversed is null. */
export function periodRange(period, today, from = "", to = "") {
  if (period === "today") return { from: today, to: today };
  if (period === "month") return { from: `${today.slice(0, 7)}-01`, to: today };
  if (period === "range") {
    const valid = value => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!valid(from) || !valid(to) || (from && to && from > to)) return null;
    return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }
  return {};
}
export function formatDay(value) {
  return new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

// ---- Answers of the API (docs/purchases-contract.md, 16) ----
const object = value => typeof value === "object" && value !== null && !Array.isArray(value);
const text = value => typeof value === "string";
const pesos = value => text(value) && /^\d+$/.test(value);
const int = value => Number.isInteger(value);
function invalid(what) { throw new Error(`La respuesta del servidor no trae ${what} esperado.`); }
const resultOf = value => object(value) && object(value.result) ? value.result : invalid("el resultado");

function parseSupplier(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || typeof raw.active !== "boolean" || !int(raw.version)) invalid("un proveedor");
  return { id: raw.id, name: raw.name, phone: text(raw.phone) ? raw.phone : null, note: text(raw.note) ? raw.note : null, active: raw.active, version: raw.version,
    purchases: int(raw.purchases) ? raw.purchases : 0, lastPurchasedOn: text(raw.lastPurchasedOn) ? raw.lastPurchasedOn : null };
}
/** GET /suppliers. */
export function parseSupplierList(value) {
  const r = resultOf(value);
  if (!Array.isArray(r.items)) invalid("la lista de proveedores");
  return { items: r.items.map(parseSupplier), page: int(r.page) ? r.page : 1, hasMore: r.hasMore === true };
}
/** GET /suppliers/:id or the answer of a write: { supplier }. */
export function parseSupplierReply(value) {
  const r = resultOf(value);
  return parseSupplier(object(r.supplier) ? r.supplier : r);
}
function parsePurchaseRow(raw) {
  if (!object(raw) || !text(raw.id) || !int(raw.number) || !text(raw.purchasedOn) || !pesos(raw.total) || !object(raw.supplier) || !text(raw.supplier.name)) invalid("una compra");
  return { id: raw.id, number: raw.number, label: text(raw.label) ? raw.label : purchaseLabel(raw.number), status: raw.status === "VOIDED" ? "VOIDED" : "REGISTERED",
    purchasedOn: raw.purchasedOn, supplier: { id: raw.supplier.id, name: raw.supplier.name, active: raw.supplier.active !== false }, total: raw.total,
    lines: int(raw.lines) ? raw.lines : 0,
    /** F2c-4: what is still owed; "0" with an API before it, which has only purchases paid in full. */ balance: pesos(raw.balance) ? raw.balance : "0",
    /** F2c-3: Σ quantity; null with an API before it (the row then shows its lines). */ units: int(raw.units) ? raw.units : null };
}
/** GET /purchases. */
export function parsePurchaseList(value) {
  const r = resultOf(value);
  if (!Array.isArray(r.items)) invalid("la lista de compras");
  return { items: r.items.map(parsePurchaseRow), page: int(r.page) ? r.page : 1, hasMore: r.hasMore === true };
}
/** GET /purchases/:id ({ result: purchase }) or POST /purchases ({ result: { purchase, idempotent } }). */
export function parsePurchaseDetail(value) {
  const r = resultOf(value), p = object(r.purchase) ? r.purchase : r;
  if (!text(p.id) || !int(p.number) || !Array.isArray(p.lines) || !pesos(p.total) || !object(p.supplier)) invalid("la compra");
  const lines = p.lines.map(line => {
    if (!object(line) || !text(line.itemId) || !int(line.quantity) || !pesos(line.unitCost) || !pesos(line.landedTotal)) invalid("una línea");
    return { id: text(line.id) ? line.id : `${p.id}:${line.position}`, position: int(line.position) ? line.position : 0, itemId: line.itemId, itemName: text(line.itemName) ? line.itemName : "", sku: text(line.sku) ? line.sku : "",
      /** F2c-6: for the link to its ficha; null with an API before it. */ productId: text(line.productId) ? line.productId : null, part: line.part === true,
      quantity: line.quantity, unitCost: line.unitCost, lineValue: pesos(line.lineValue) ? line.lineValue : "0", freightShare: pesos(line.freightShare) ? line.freightShare : "0", landedTotal: line.landedTotal,
      /** F2c-7: units given back to the supplier. */ returned: int(line.returned) ? line.returned : 0,
      landedUnitCost: pesos(line.landedUnitCost) ? line.landedUnitCost : "0", stockBefore: int(line.stockBefore) ? line.stockBefore : 0,
      costBefore: pesos(line.costBefore) ? line.costBefore : null, costAfter: pesos(line.costAfter) ? line.costAfter : null, newSalePrice: pesos(line.newSalePrice) ? line.newSalePrice : null,
      /** F2c-5: what voiding did to the line; null while registered or with an API before it. */ voided: object(line.voided) && int(line.voided.stockAfter) ? { stockAfter: line.voided.stockAfter, costBefore: pesos(line.voided.costBefore) ? line.voided.costBefore : null, costAfter: pesos(line.voided.costAfter) ? line.voided.costAfter : null } : null,
      units: Array.isArray(line.units) ? line.units.map(unit => ({ unitId: unit.unitId, position: unit.position, landedUnitCost: pesos(unit.landedUnitCost) ? unit.landedUnitCost : "0", imei1: text(unit.imei1) ? unit.imei1 : "", imei2: text(unit.imei2) ? unit.imei2 : null, serial: text(unit.serial) ? unit.serial : null })) : [] };
  });
  return { purchase: { id: p.id, number: p.number, label: text(p.label) ? p.label : purchaseLabel(p.number), status: p.status === "VOIDED" ? "VOIDED" : "REGISTERED", purchasedOn: p.purchasedOn,
    supplier: { id: p.supplier.id, name: p.supplier.name, active: p.supplier.active !== false }, invoiceReference: text(p.invoiceReference) ? p.invoiceReference : null, note: text(p.note) ? p.note : null,
    subtotal: pesos(p.subtotal) ? p.subtotal : "0", freight: pesos(p.freight) ? p.freight : "0", total: p.total, paidAmount: pesos(p.paidAmount) ? p.paidAmount : "0",
    creditAmount: pesos(p.creditAmount) ? p.creditAmount : "0", balance: pesos(p.balance) ? p.balance : "0", dueDate: text(p.dueDate) ? p.dueDate : null,
    /** F2c-7: what the credit in favour paid of it, and its returns; null with an API before it («Devolver» is then not offered). */
    paidWithCredit: pesos(p.paidWithCredit) ? p.paidWithCredit : "0", returns: Array.isArray(p.returns) ? p.returns.map(parseReturnRow) : null,
    voidedOn: dayOf(p.voidedAt), voidReason: text(p.voidReason) ? p.voidReason : null,
    paidMethod: text(p.paidMethod) ? p.paidMethod : null, paidMethodNote: text(p.paidMethodNote) ? p.paidMethodNote : null, createdAt: text(p.createdAt) ? p.createdAt : null, lines },
    idempotent: r.idempotent === true };
}
/** A return to the supplier as its purchase and the account of the supplier list it (F2c-7). */
function parseReturnRow(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.label) || !pesos(raw.amount) || !text(raw.returnedOn)) invalid("una devolución");
  return { id: raw.id, label: raw.label, status: raw.status === "REVERSED" ? "REVERSED" : "REGISTERED", settlement: raw.settlement === "REFUND" ? "REFUND" : "CREDIT", amount: raw.amount, returnedOn: raw.returnedOn };
}
/** The day in Bogotá of a moment of the API; null when it brings none. */
const dayOf = value => text(value) && !Number.isNaN(Date.parse(value)) ? bogotaToday(new Date(value)) : null;

// ---- Voiding (F2c-5, contract 19) ----
const OUTCOMES = ["RESTORED", "KEPT_BLANK", "KEPT_NEGATIVE", "AVERAGED"];
/** GET /purchases/:id/void-preview: what voiding would do and, when it cannot be, why. */
export function parseVoidPreview(value) {
  const r = resultOf(value);
  if (!text(r.purchaseId) || !int(r.version) || !text(r.revision) || typeof r.canVoid !== "boolean" || !object(r.supplier) || !Array.isArray(r.lines) || !Array.isArray(r.blockers)) invalid("la vista previa de la anulación");
  const cost = raw => pesos(raw) ? raw : null;
  return { purchaseId: r.purchaseId, label: text(r.label) ? r.label : "", version: r.version, revision: r.revision, status: r.status === "VOIDED" ? "VOIDED" : "REGISTERED", canVoid: r.canVoid,
    supplier: { id: r.supplier.id, name: text(r.supplier.name) ? r.supplier.name : "" }, paidAmount: cost(r.paidAmount) ?? "0", creditAmount: cost(r.creditAmount) ?? "0", appliedPayments: cost(r.appliedPayments) ?? "0",
    /** F2c-7: returns in force: they are reversed first. */ activeReturns: Array.isArray(r.activeReturns) ? r.activeReturns.filter(row => object(row) && text(row.label)).map(row => ({ id: row.id, label: row.label })) : [],
    blockers: r.blockers.map(row => { if (!object(row) || !text(row.itemId) || !text(row.message)) invalid("un motivo"); return { itemId: row.itemId, productId: text(row.productId) ? row.productId : "", itemName: text(row.itemName) ? row.itemName : "", part: row.part === true, message: row.message }; }),
    lines: r.lines.map(row => {
      if (!object(row) || !text(row.itemId) || !int(row.quantity) || !int(row.stockBefore) || (r.canVoid && (!int(row.stockAfter) || !OUTCOMES.includes(row.outcome)))) invalid("una línea");
      return { itemId: row.itemId, itemName: text(row.itemName) ? row.itemName : "", quantity: row.quantity, stockBefore: row.stockBefore, stockAfter: int(row.stockAfter) ? row.stockAfter : null, costBefore: cost(row.costBefore), costAfter: cost(row.costAfter),
        outcome: OUTCOMES.includes(row.outcome) ? row.outcome : null, units: Array.isArray(row.units) ? row.units.filter(object).map(unit => ({ unitId: unit.unitId, imei1: text(unit.imei1) ? unit.imei1 : "" })) : [] };
    }) };
}
/** Why the cost of a line does not simply go back; null when there is nothing to explain. */
export function voidCostNote(line) {
  if (line.outcome === "KEPT_NEGATIVE") return "El costo cambió después de esta compra y no se puede deshacer: se queda como está. Revísalo en la ficha.";
  if (line.outcome === "KEPT_BLANK") return "Hoy no tiene costo y seguirá sin costo. Escríbelo en la ficha si lo sabes.";
  if (line.outcome === "RESTORED" && line.costAfter === null) return "Antes de esta compra no tenía costo: vuelve a quedar sin costo.";
  if (line.outcome === "AVERAGED") return "Hubo movimientos después de esta compra: el costo se recalcula quitando lo que ella aportó.";
  return null;
}
/** The ficha of a variant, in Inventario or in Repuestos. */
export const fichaPath = row => `/dashboard/inventario${row.part ? "/repuestos" : ""}?${new URLSearchParams({ producto: row.productId, variante: row.itemId })}`;

const STATUSES = ["OVERDUE", "DUE_SOON", "CURRENT", "NO_DUE_DATE"];
function parseDocument(raw) {
  if (!object(raw) || !["PURCHASE", "OPENING_DEBT"].includes(raw.type) || !text(raw.id) || !text(raw.since) || !pesos(raw.amount) || !pesos(raw.balance) || !STATUSES.includes(raw.status)) invalid("una deuda");
  return { type: raw.type, id: raw.id, label: text(raw.label) ? raw.label : "Deuda", since: raw.since, dueDate: text(raw.dueDate) ? raw.dueDate : null, status: raw.status,
    daysOverdue: int(raw.daysOverdue) ? raw.daysOverdue : 0, daysToDue: int(raw.daysToDue) ? raw.daysToDue : 0, amount: raw.amount, balance: raw.balance };
}
function parseOwedSupplier(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name)) invalid("un proveedor");
  return { id: raw.id, name: raw.name, phone: text(raw.phone) ? raw.phone : null, active: raw.active !== false };
}
/** GET /payables: «Lo que debo». */
export function parsePayables(value) {
  const r = resultOf(value);
  if (!pesos(r.total) || !int(r.suppliers) || !Array.isArray(r.items)) invalid("lo que debes");
  // F2c-7: the credit in favour with each supplier, also with those to whom nothing is owed.
  const favour = object(r.credit) && pesos(r.credit.total) && Array.isArray(r.credit.items) ? { total: r.credit.total, items: r.credit.items.filter(row => object(row) && text(row.supplierId) && text(row.name) && pesos(row.credit)).map(row => ({ supplierId: row.supplierId, name: row.name, credit: row.credit })) } : { total: "0", items: [] };
  return { total: r.total, suppliers: r.suppliers, credit: favour, page: int(r.page) ? r.page : 1, hasMore: r.hasMore === true, items: r.items.map(row => {
    if (!object(row) || !pesos(row.debt)) invalid("una deuda");
    const last = object(row.lastPayment) && pesos(row.lastPayment.amount) && text(row.lastPayment.paidOn) ? { id: row.lastPayment.id, amount: row.lastPayment.amount, paidOn: row.lastPayment.paidOn } : null;
    return { supplier: parseOwedSupplier(row.supplier), debt: row.debt, overdue: pesos(row.overdue) ? row.overdue : "0", documents: int(row.documents) ? row.documents : 0, oldest: parseDocument(row.oldest),
      oldestPurchase: row.oldestPurchase ? parseDocument(row.oldestPurchase) : null, lastPayment: last };
  }) };
}
function parsePayment(raw) {
  if (!object(raw) || !text(raw.id) || !pesos(raw.amount) || !text(raw.method) || !text(raw.paidOn)) invalid("un abono");
  return { id: raw.id, amount: raw.amount, method: raw.method, methodNote: text(raw.methodNote) ? raw.methodNote : null, reference: text(raw.reference) ? raw.reference : null, paidOn: raw.paidOn,
    /** F2c-7: with the credit in favour, not with money; and the return that applied it, if it was one. */ fromCredit: raw.fromCredit === true, supplierReturn: object(raw.supplierReturn) && text(raw.supplierReturn.label) ? { id: raw.supplierReturn.id, label: raw.supplierReturn.label } : null,
    allocations: Array.isArray(raw.allocations) ? raw.allocations.filter(object).map(part => ({ type: part.type, id: part.id, label: text(part.label) ? part.label : "", amount: text(part.amount) ? part.amount : "0" })) : [],
    reversal: object(raw.reversal) ? { reason: text(raw.reversal.reason) ? raw.reversal.reason : "", date: text(raw.reversal.date) ? raw.reversal.date : null } : null };
}
/** An opening debt. An API before F2c-5 does not send voidedAt: then «Anular deuda inicial» is not offered. */
function parseOpeningDebt(raw) {
  if (!object(raw) || !text(raw.id) || !pesos(raw.amount)) invalid("una deuda inicial");
  const active = raw.status !== "VOIDED";
  return { id: raw.id, amount: raw.amount, note: text(raw.note) ? raw.note : null, applied: active && pesos(raw.balance) ? (BigInt(raw.amount) - BigInt(raw.balance)).toString() : "0", canVoid: active && Object.hasOwn(raw, "voidedAt"),
    voided: active ? null : { date: dayOf(raw.voidedAt), reason: text(raw.voidReason) ? raw.voidReason : "" } };
}
/** GET /suppliers/:id/payables: what is owed to one supplier and its movements. */
export function parseSupplierPayables(value) {
  const r = resultOf(value);
  if (!pesos(r.debt) || !Array.isArray(r.documents) || !Array.isArray(r.movements) || !Array.isArray(r.payments)) invalid("la cuenta del proveedor");
  return { supplier: parseOwedSupplier(r.supplier), credit: object(r.credit) && pesos(r.credit.balance) ? r.credit.balance : "0", returns: Array.isArray(r.returns) ? r.returns.map(parseReturnRow) : [], debt: r.debt, overdue: pesos(r.overdue) ? r.overdue : "0", documents: r.documents.map(parseDocument), payments: r.payments.map(parsePayment), openingDebts: Array.isArray(r.openingDebts) ? r.openingDebts.map(parseOpeningDebt) : [],
    movements: r.movements.map(row => {
      if (!object(row) || !Object.hasOwn(MOVEMENT_TEXT, row.kind) || !text(row.id) || !text(row.date) || !text(row.amount) || !/^-?\d+$/.test(row.amount) || !pesos(row.balance)) invalid("un movimiento");
      return { kind: row.kind, id: row.id, date: row.date, label: text(row.label) ? row.label : "", amount: row.amount, balance: row.balance };
    }) };
}
/** What is owed to the supplier after an abono, a reversal or an opening debt; null if the answer does not bring it. */
export const debtAfter = value => pesos(value?.result?.supplier?.debt) ? value.result.supplier.debt : null;
/** An API before F2c-4 does not know these routes: a 404 that is not one of its own. */
export const payablesUnavailable = error => error?.status === 404 && !TITLES[error.code];

/** GET /inventory/variants/:id/suppliers: «A quién le compro esto». */
export function parseVariantSuppliers(value) {
  const r = resultOf(value);
  if (!Array.isArray(r.suppliers)) invalid("los proveedores de la variante");
  return { itemId: r.itemId, suppliers: r.suppliers.map(row => {
    if (!object(row) || !text(row.supplierId) || !text(row.name)) invalid("un proveedor de la variante");
    const last = object(row.last) && pesos(row.last.unitCost) ? { purchaseId: row.last.purchaseId, label: text(row.last.label) ? row.last.label : "", purchasedOn: row.last.purchasedOn,
      unitCost: row.last.unitCost, landedUnitCost: pesos(row.last.landedUnitCost) ? row.last.landedUnitCost : row.last.unitCost } : null;
    return { supplierId: row.supplierId, name: row.name, active: row.active !== false, purchases: int(row.purchases) ? row.purchases : 0, last };
  }) };
}
/**
 * GET /inventory/search (the one of Vender), of Inventario or of Repuestos: the variants as one flat list for the picker; `exact` is a
 * variant found by its exact SKU, barcode or IMEI (what a reader types).
 */
export function parseVariantSearch(value, part = false) {
  const r = resultOf(value);
  const products = Array.isArray(r.products) ? r.products : [];
  const hits = products.flatMap(product => !object(product) || !Array.isArray(product.variants) ? [] : product.variants.filter(object).map(variant => ({
    productId: product.id, variantId: variant.id, productName: text(product.name) ? product.name : "", name: text(variant.name) ? variant.name : "", sku: text(variant.sku) ? variant.sku : "",
    kind: product.kind === "UNIT" ? "UNIT" : product.kind === "SERVICE" ? "SERVICE" : "QUANTITY", part, price: text(variant.price) ? variant.price : null,
    attributes: Array.isArray(variant.attributes) ? variant.attributes.filter(object).map(a => `${a.value}`).join(" · ") : "", exact: variant.exact === true })));
  const exact = object(r.exact) && text(r.exact.variantId) ? hits.find(hit => hit.variantId === r.exact.variantId) ?? null : null;
  return { hits: hits.filter(hit => hit.kind !== "SERVICE"), exact: exact && exact.kind !== "SERVICE" ? exact : null };
}
/** The last cost of this variant with this supplier, from «A quién le compro esto». */
export function lastWith(suppliers, supplierId) {
  return suppliers?.find(row => row.supplierId === supplierId)?.last ?? null;
}

// ---- Errors: the server's sentence, a title and the way out (16.3) ----
const TITLES = {
  INVALID_PURCHASE_INPUT: "Revisa los datos de la compra", INVALID_PURCHASE_QUERY: "Revisa los filtros", INVALID_SUPPLIER_INPUT: "Revisa los datos del proveedor",
  INVALID_PURCHASE_DATE: "Fecha no válida", DUPLICATE_ITEM: "Producto repetido", AMOUNT_TOO_LARGE: "Compra demasiado grande", UNITS_COUNT_MISMATCH: "Faltan IMEI",
  UNITS_NOT_ALLOWED: "Ese producto no lleva IMEI", PRICE_NOT_FOR_PART: "Los repuestos no tienen precio", IMEI_REPEATED: "IMEI repetido", SERIAL_REPEATED: "Serial repetido",
  SUPPLIER_NOT_FOUND: "Proveedor no encontrado", PURCHASE_NOT_FOUND: "Compra no encontrada", VARIANT_NOT_FOUND: "Producto no encontrado",
  SUPPLIER_DUPLICATE: "Ese proveedor ya existe", SUPPLIER_INACTIVE: "El proveedor está inactivo", INVALID_SUPPLIER_TRANSITION: "El proveedor ya cambió",
  VERSION_CONFLICT: "Los datos cambiaron", VARIANT_ARCHIVED: "Un producto se quitó del inventario", KIND_NOT_SUPPORTED: "Los servicios no se compran",
  PRICE_REQUIRED: "Falta el precio de venta", PRICE_ALREADY_SET: "Ya tiene precio de venta", IMEI_TAKEN: "IMEI ya registrado", SERIAL_TAKEN: "Serial ya registrado",
  BUCKET_LIMIT: "Cantidad demasiado grande", TOTAL_CHANGED: "El total cambió", IDEMPOTENCY_CONFLICT: "Esta acción ya se registró con otros datos",
  PAYMENT_EXCEEDS_TOTAL: "Pagaste más que el total", CREDIT_AMOUNT_MISMATCH: "El total cambió", INVALID_DUE_DATE: "Vencimiento no válido",
  INVALID_DEBT_INPUT: "Revisa los datos", INVALID_REVERSAL_INPUT: "Revisa el motivo", INVALID_PAYMENT_DATE: "Fecha no válida", PAYMENT_NOT_FOUND: "Abono no encontrado", OPENING_DEBT_NOT_FOUND: "Deuda no encontrada",
  PAYMENT_EXCEEDS_DEBT: "El abono supera lo que debes", NO_OPEN_DEBT: "No hay nada que abonar", BALANCE_CHANGED: "Lo que debes cambió", ALREADY_REVERSED: "Ese abono ya se revirtió", PAYMENT_NOT_REVERSIBLE: "Ese movimiento no se revierte",
  INVALID_VOID_INPUT: "Revisa el motivo", PURCHASE_ALREADY_VOIDED: "Esa compra ya estaba anulada", PURCHASE_HAS_PAYMENTS: "La compra tiene abonos", PURCHASE_STOCK_GONE: "Ya no tienes todo lo que entró",
  VOID_PREVIEW_CHANGED: "Algo cambió desde que la revisaste", OPENING_DEBT_ALREADY_VOIDED: "Esa deuda ya estaba anulada", OPENING_DEBT_HAS_PAYMENTS: "La deuda tiene abonos",
  INVALID_RETURN_INPUT: "Revisa la devolución", INVALID_RETURN_DATE: "Fecha no válida", INVALID_RETURN_REVERSAL_INPUT: "Revisa el motivo", RETURN_NOT_FOUND: "Devolución no encontrada", RETURN_LINE_NOT_FOUND: "Ese producto no está en la compra",
  RETURN_UNIT_NOT_FOUND: "Ese equipo no está en la compra", RETURN_UNITS_REQUIRED: "Elige los equipos por su IMEI", RETURN_STOCK_GONE: "Ya no tienes esas unidades", RETURN_NOT_AT_SUPPLIER: "Aún no está donde el proveedor", RETURN_HAS_PURCHASE: "Ese equipo tiene su compra",
  RETURN_EXCEEDS_PURCHASE: "Es más de lo que queda por devolver", RETURN_COST_REQUIRED: "Ese producto no tiene costo", RETURN_VARIANT_CHANGED: "El producto cambió", RETURN_AMOUNT_EXCEEDS: "Es más de lo que vale", RETURN_PREVIEW_CHANGED: "Algo cambió desde que la revisaste",
  RETURN_ALREADY_REVERSED: "Esa devolución ya se revirtió", RETURN_IMEI_REUSED: "Ese equipo ya volvió a entrar", RETURN_CREDIT_USED: "Ya usaste ese saldo a favor", CREDIT_EXCEEDED: "No te alcanza el saldo a favor", PURCHASE_HAS_RETURNS: "La compra tiene devoluciones",
};
const ACTIONS = { SUPPLIER_INACTIVE: "reactivate", TOTAL_CHANGED: "confirmTotal", VERSION_CONFLICT: "reload", IDEMPOTENCY_CONFLICT: "list", INVALID_SUPPLIER_TRANSITION: "reload", SUPPLIER_DUPLICATE: "useExisting",
  CREDIT_AMOUNT_MISMATCH: "confirmTotal", NO_OPEN_DEBT: "reload", BALANCE_CHANGED: "reload", ALREADY_REVERSED: "reload", PAYMENT_NOT_REVERSIBLE: "reload", PAYMENT_NOT_FOUND: "reload", OPENING_DEBT_NOT_FOUND: "reload",
  PURCHASE_ALREADY_VOIDED: "reload", PURCHASE_HAS_PAYMENTS: "reload", PURCHASE_STOCK_GONE: "reload", VOID_PREVIEW_CHANGED: "reload", OPENING_DEBT_ALREADY_VOIDED: "reload", OPENING_DEBT_HAS_PAYMENTS: "reload",
  RETURN_STOCK_GONE: "reload", RETURN_UNIT_NOT_FOUND: "reload", RETURN_EXCEEDS_PURCHASE: "reload", RETURN_PREVIEW_CHANGED: "reload", RETURN_ALREADY_REVERSED: "reload", RETURN_VARIANT_CHANGED: "reload", PURCHASE_HAS_RETURNS: "reload", CREDIT_EXCEEDED: "reload" };
/**
 * A failure of Compras: { title, detail, action, code, details }. `detail` is the server's sentence when it sends one for a known code
 * (never a raw code); without connection or with a 5xx, «Reintentar» resends the same operation.
 */
export function describePurchaseFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  if (status === null) return { title: "Sin conexión con el servidor", detail: "No sabemos si la acción se registró. Reintenta: se enviará la misma operación y no se duplicará.", action: "retry", code: null, details: null };
  if (status === 401) return { title: "Tu sesión expiró", detail: "Inicia sesión de nuevo para continuar.", action: "login", code: null, details: null };
  const code = typeof error.code === "string" ? error.code : null, payload = object(error.details) ? error.details : {};
  const details = object(payload.details) ? payload.details : null;
  const message = text(payload.message) && / /.test(payload.message) && !/[A-Z]{2,}_[A-Z]/.test(payload.message) ? payload.message : null;
  if (code && TITLES[code]) return { title: TITLES[code], detail: message ?? "Revisa los datos e intenta de nuevo.", action: ACTIONS[code] ?? null, code, details };
  if (status >= 500) return { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry", code, details };
  return { title: "No se pudo completar la acción", detail: message ?? "Revisa los datos e intenta de nuevo.", action: null, code, details };
}
/** The items a failure points to (details.itemIds), to mark their lines. */
export const failedItems = failure => Array.isArray(failure?.details?.itemIds) ? failure.details.itemIds.filter(text) : [];
/** The total the server computed (TOTAL_CHANGED). */
export const serverTotal = failure => pesos(failure?.details?.total) ? failure.details.total : null;
/** What is owed according to the server (PAYMENT_EXCEEDS_DEBT, BALANCE_CHANGED). */
export const serverDebt = failure => pesos(failure?.details?.debt) ? failure.details.debt : null;
