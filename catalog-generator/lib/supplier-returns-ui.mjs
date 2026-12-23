// F2c-7 (docs/purchases-contract.md, 23): returns to the supplier in the panel. Pure rules; the server computes every value again.
import { bogotaToday, documentKey, fichaPath, formatCop, isDay, parsePesos, PAYMENT_METHODS, reversalReasonError } from "./purchases-ui.mjs";

const object = value => typeof value === "object" && value !== null && !Array.isArray(value);
const text = value => typeof value === "string";
const pesos = value => text(value) && /^\d+$/.test(value);
const int = value => Number.isInteger(value);
function invalid(what) { throw new Error(`La respuesta del servidor no trae ${what} esperado.`); }
const resultOf = value => object(value) && object(value.result) ? value.result : invalid("el resultado");
const cost = value => pesos(value) ? value : null;
const party = raw => object(raw) && text(raw.id) && text(raw.name) ? { id: raw.id, name: raw.name } : null;
const labelled = raw => object(raw) && text(raw.id) && text(raw.label) ? { id: raw.id, label: raw.label } : null;

export const SETTLEMENTS = [
  { id: "CREDIT", label: "Crédito con el proveedor", detail: "baja lo que le debes; si sobra, te queda a favor" },
  { id: "REFUND", label: "Reembolso", detail: "te devolvió el dinero" },
];
export const settlementLabel = settlement => settlement === "REFUND" ? "Reembolso" : "Crédito con el proveedor";
export const emptyReturnForm = today => ({ quantities: {}, units: [], settlement: "CREDIT", otherAmount: false, amount: "", method: "CASH", methodNote: "", reference: "", reason: "", returnedOn: today });

/** GET /supplier-returns/options of a purchase, or of a variant that is at the supplier. */
export function parsePurchaseReturnOptions(value) {
  const r = resultOf(value), purchase = labelled(r.purchase), supplier = party(r.supplier);
  if (!purchase || !supplier || !Array.isArray(r.lines)) invalid("lo que se puede devolver");
  return { purchase: { ...purchase, purchasedOn: text(r.purchase.purchasedOn) ? r.purchase.purchasedOn : null }, supplier, rows: r.lines.map(line => {
    if (!object(line) || !text(line.itemId) || ![line.left, line.available, line.atSupplier].every(int)) invalid("una línea");
    return { itemId: line.itemId, itemName: text(line.itemName) ? line.itemName : "", kind: line.kind === "UNIT" ? "UNIT" : "QUANTITY", left: line.left, returned: int(line.returned) ? line.returned : 0, damaged: int(line.damaged) ? line.damaged : 0,
      available: line.available, atSupplier: line.atSupplier, unitCost: cost(line.landedUnitCost),
      units: Array.isArray(line.units) ? line.units.filter(object).map(unit => ({ unitId: unit.unitId, imei1: text(unit.imei1) ? unit.imei1 : "", status: unit.status, cost: cost(unit.cost), returnable: unit.returnable === true })) : [] };
  }) };
}
/** The sources of what is at the supplier: each purchase it came in, and «no está en Compras», which needs the supplier. */
export function parseItemReturnOptions(value) {
  const r = resultOf(value);
  if (!object(r.item) || !text(r.item.itemId) || !int(r.item.atSupplier) || !Array.isArray(r.units) || !Array.isArray(r.purchases)) invalid("lo que se puede devolver");
  const { item } = r, kind = item.kind === "UNIT" ? "UNIT" : "QUANTITY";
  const row = (left, units) => ({ itemId: item.itemId, itemName: text(item.itemName) ? item.itemName : "", kind, left, returned: 0, damaged: 0, available: 0, atSupplier: Math.min(item.atSupplier, left), unitCost: cost(item.unitCost), units });
  const phones = r.units.filter(object).map(unit => ({ unitId: unit.unitId, imei1: text(unit.imei1) ? unit.imei1 : "", status: "AT_SUPPLIER", cost: cost(unit.cost), returnable: true, purchase: labelled(unit.purchase) }));
  const sources = [];
  if (kind === "UNIT") {
    for (const purchase of new Map(phones.filter(p => p.purchase).map(p => [p.purchase.id, p.purchase])).values()) { const mine = phones.filter(p => p.purchase?.id === purchase.id); sources.push({ key: purchase.id, purchaseId: purchase.id, label: `Compra ${purchase.label}`, row: row(mine.length, mine) }); }
    const loose = phones.filter(p => !p.purchase); if (loose.length) sources.push({ key: "", purchaseId: null, label: "No está en Compras", row: row(loose.length, loose) });
  } else {
    for (const purchase of r.purchases.filter(object)) if (int(purchase.left) && purchase.left > 0) sources.push({ key: purchase.id, purchaseId: purchase.id, label: `Compra ${purchase.label}${party(purchase.supplier) ? ` · ${purchase.supplier.name}` : ""}`, row: row(purchase.left, []) });
    sources.push({ key: "", purchaseId: null, label: "No está en Compras", row: row(item.atSupplier, []) });
  }
  return { itemName: text(item.itemName) ? item.itemName : "", lastSupplier: party(r.lastSupplier), sources };
}

const quantity = value => { const typed = String(value ?? "").trim(); return typed === "" ? 0 : /^\d{1,6}$/.test(typed) ? Number(typed) : null; };
/**
 * The return, checked before asking the server: { errors, ask, body }. `ask` is what the preview needs (what leaves, the form of settlement
 * and the amount); `errors` are the ones of the whole form, for «Registrar». `source`: { purchaseId } or { supplierId }.
 */
export function buildReturn(source, rows, form, { today = bogotaToday(), since = null } = {}) {
  const what = [], more = [], lines = [];
  for (const row of rows) {
    if (row.kind === "UNIT") {
      const unitIds = row.units.filter(unit => unit.returnable && form.units.includes(unit.unitId)).map(unit => unit.unitId);
      if (unitIds.length) lines.push({ itemId: row.itemId, unitIds });
      continue;
    }
    const typed = form.quantities[row.itemId] ?? {}, available = quantity(typed.available), atSupplier = quantity(typed.atSupplier);
    if (available === null || atSupplier === null) { what.push(`${row.itemName}: escribe cantidades sin decimales.`); continue; }
    if (available > row.available) what.push(`${row.itemName}: solo hay ${row.available} disponibles para devolver.`);
    if (atSupplier > row.atSupplier) what.push(`${row.itemName}: solo hay ${row.atSupplier} donde el proveedor.`);
    if (available <= row.available && atSupplier <= row.atSupplier && available + atSupplier > row.left) what.push(`${row.itemName}: de esa compra quedan ${row.left} por devolver.`);
    if (available + atSupplier > 0) lines.push({ itemId: row.itemId, ...(available ? { available } : {}), ...(atSupplier ? { atSupplier } : {}) });
  }
  if (!lines.length && !what.length) what.push("Elige qué devuelves.");
  if (!source.purchaseId && !source.supplierId) what.push("Elige el proveedor.");
  const amount = form.otherAmount ? parsePesos(form.amount) : undefined;
  if (amount === null) what.push("Escribe cuánto te reconoció el proveedor, en pesos y sin decimales.");
  const ask = what.length ? null : { ...(source.purchaseId ? { purchaseId: source.purchaseId } : { supplierId: source.supplierId }), lines, settlement: form.settlement, ...(amount === undefined ? {} : { amount: amount.toString() }) };
  const reason = reversalReasonError(form.reason); if (reason) more.push(reason);
  if (!isDay(form.returnedOn) || form.returnedOn > today) more.push("La fecha de la devolución no puede ser futura."); else if (since && form.returnedOn < since) more.push("La devolución no puede ser anterior a la compra.");
  const methodNote = String(form.methodNote ?? "").trim(), reference = String(form.reference ?? "").trim(), refund = form.settlement === "REFUND";
  if (refund && !PAYMENT_METHODS.includes(form.method)) more.push("Elige cómo te devolvió el dinero.");
  if (refund && form.method === "OTHER" && (methodNote.length < 3 || methodNote.length > 80)) more.push("Con «Otro», escribe cómo te devolvió el dinero (3 a 80 caracteres).");
  if (refund && reference.length > 100) more.push("La referencia lleva hasta 100 caracteres.");
  const errors = [...what, ...more];
  return { errors, ask, body: errors.length ? null : { ...ask, reason: String(form.reason).trim(), returnedOn: form.returnedOn,
    ...(refund ? { refund: { method: form.method, ...(form.method === "OTHER" ? { methodNote } : {}), ...(reference ? { reference } : {}) } } : {}) } };
}

const parseDocuments = raw => Array.isArray(raw) ? raw.filter(object).map(row => ({ key: documentKey(row), label: text(row.label) ? row.label : "Deuda", amount: pesos(row.amount) ? row.amount : "0" })) : [];
const parseLine = raw => {
  if (!object(raw) || !text(raw.itemId) || !int(raw.quantity)) invalid("una línea de la devolución");
  return { itemId: raw.itemId, productId: text(raw.productId) ? raw.productId : null, part: raw.part === true, itemName: text(raw.itemName) ? raw.itemName : "", quantity: raw.quantity, available: int(raw.available) ? raw.available : 0, atSupplier: int(raw.atSupplier) ? raw.atSupplier : 0,
    value: cost(raw.value) ?? cost(raw.costTotal) ?? "0", stockBefore: int(raw.stockBefore) ? raw.stockBefore : 0, stockAfter: int(raw.stockAfter) ? raw.stockAfter : 0, costBefore: cost(raw.costBefore), costAfter: cost(raw.costAfter), outcome: text(raw.outcome) ? raw.outcome : null,
    units: Array.isArray(raw.units) ? raw.units.filter(object).map(unit => ({ unitId: unit.unitId, imei1: text(unit.imei1) ? unit.imei1 : "", cost: cost(unit.cost) })) : [] };
};
/** POST /supplier-returns/preview. */
export function parseReturnPreview(value) {
  const r = resultOf(value);
  if (!pesos(r.value) || !pesos(r.amount) || !text(r.revision) || !pesos(r.debtBefore) || !pesos(r.debtAfter) || !pesos(r.toCredit) || !Array.isArray(r.lines)) invalid("la vista previa de la devolución");
  return { value: r.value, amount: r.amount, revision: r.revision, supplierName: party(r.supplier)?.name ?? "", debtBefore: r.debtBefore, debtAfter: r.debtAfter, toCredit: r.toCredit, documents: parseDocuments(r.applied?.documents), lines: r.lines.map(parseLine) };
}
/** GET /supplier-returns/:id or the answer of a write: { supplierReturn }. */
export function parseSupplierReturn(value) {
  const r = resultOf(value), x = object(r.supplierReturn) ? r.supplierReturn : r;
  if (!text(x.id) || !text(x.label) || !int(x.version) || !pesos(x.value) || !pesos(x.amount) || !Array.isArray(x.lines) || !party(x.supplier)) invalid("la devolución");
  const day = raw => text(raw) && !Number.isNaN(Date.parse(raw)) ? bogotaToday(new Date(raw)) : null;
  return { id: x.id, label: x.label, status: x.status === "REVERSED" ? "REVERSED" : "REGISTERED", version: x.version, returnedOn: x.returnedOn, reason: text(x.reason) ? x.reason : "", supplier: party(x.supplier), purchase: labelled(x.purchase), settlement: x.settlement === "REFUND" ? "REFUND" : "CREDIT",
    value: x.value, amount: x.amount, refundMethod: text(x.refundMethod) ? x.refundMethod : null, refundMethodNote: text(x.refundMethodNote) ? x.refundMethodNote : null, refundReference: text(x.refundReference) ? x.refundReference : null,
    documents: parseDocuments(x.applied?.documents), toCredit: cost(x.toCredit) ?? "0", reversedOn: day(x.reversedAt), reversalReason: text(x.reversalReason) ? x.reversalReason : null, lines: x.lines.map(parseLine) };
}
/** What the form of settlement does with the money, in a sentence. */
export function settlementText(result, supplierName) {
  if (result.settlement === "REFUND") return `Te devuelve ${formatCop(result.amount)}. No es una venta: aparece en Inicio como «Devuelto al proveedor».`;
  if (result.amount === "0") return "El proveedor no te reconoce nada: solo sale la mercancía.";
  const paid = result.documents.length ? `Paga ${result.documents.map(row => `${formatCop(row.amount)} de ${row.label === "Deuda inicial" ? "la deuda inicial" : row.label}`).join(" y ")}.` : "";
  return [paid, result.toCredit !== "0" ? `Te ${paid ? "quedan" : "queda un saldo a favor de"} ${formatCop(result.toCredit)}${paid ? " a favor" : ""} con ${supplierName}.` : ""].filter(Boolean).join(" ");
}
/** Why the cost moves as it does; null when there is nothing to explain. */
export function returnCostNote(line) {
  if (line.outcome === "KEPT_NEGATIVE") return "El costo cambió después de esa compra y no se puede recalcular: se queda como está. Revísalo en la ficha.";
  if (line.outcome === "KEPT_BLANK") return "Hoy no tiene costo y seguirá sin costo.";
  if (line.outcome === "KEPT_EMPTY") return "No te queda ninguna: el costo se queda como está.";
  if (line.outcome === "RESTORED") return "Devuelves todo lo que entró: el costo vuelve al de antes de la compra.";
  return null;
}
export { fichaPath };

// ---- Gastos: goods that look like an expense (F2c-7, decision 5) ----
const GOODS = /\b(mercanc[ií]as?|surtid[oa]s?|resurtir|inventario|proveedor(es)?|celular(es)?|tel[eé]fonos? (para|de) (la )?vent\w*|forros?|estuches?|fundas?|vidrios? templados?|cargador(es)?|aud[ií]fonos?|repuestos?|accesorios?|pantallas?|cables? usb|bater[ií]as?|compra de (productos?|equipos?))\b/i;
/** Something that is not goods although it names them: the shipping, the bill, a repair, the shop's own things. */
const NOT_GOODS = /\b(recarga|plan|factura|arreglo|reparaci[oó]n|mantenimiento|domicilio|env[ií]o|flete|seguro|software|publicidad)\b/i;
/** Whether the description or the category of an expense reads like goods to sell: only a suggestion, never a block. */
export function looksLikeGoods(description, category = "") {
  const words = String(description ?? "").normalize("NFC"), kind = String(category ?? "").normalize("NFC");
  return !NOT_GOODS.test(words) && (GOODS.test(words) || GOODS.test(kind));
}
