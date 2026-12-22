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
/**
 * How the purchase is paid. F2c-3 has only «De contado»; F2c-4 adds «Fiado» (credit) here, with its due date and the part paid.
 * The screen draws one option per entry, so adding it is a change of this list and of the body, not of the layout.
 */
export const PAYMENT_MODES = [{ id: "CASH", label: "De contado", detail: "Pagas todo hoy." }];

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
  if (!PAYMENT_METHODS.includes(form.method)) errors.push("Elige el medio de pago.");
  const methodNote = String(form.methodNote ?? "").trim();
  if (form.method === "OTHER" && (methodNote.length < 3 || methodNote.length > 80)) errors.push("Con «Otro», describe el medio de pago (3 a 80 caracteres).");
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
  const preview = purchasePreview(form.lines, form.freight);
  if (preview.complete && preview.total > PURCHASE_AMOUNT_MAX) errors.push("El valor de la compra supera el límite permitido. Divídela en varias compras.");
  const ok = !errors.length && !Object.keys(lineErrors).length && preview.complete;
  const body = ok ? { supplierId: form.supplierId, purchasedOn: form.purchasedOn, freight: freight.toString(),
    payment: { method: form.method, ...(form.method === "OTHER" ? { methodNote } : {}) },
    ...(invoice ? { invoiceReference: invoice } : {}), ...(note ? { note } : {}),
    expectedTotal: preview.total.toString(), lines: bodyLines } : null;
  return { errors, lineErrors, warnings, preview, body };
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
      quantity: line.quantity, unitCost: line.unitCost, lineValue: pesos(line.lineValue) ? line.lineValue : "0", freightShare: pesos(line.freightShare) ? line.freightShare : "0", landedTotal: line.landedTotal,
      landedUnitCost: pesos(line.landedUnitCost) ? line.landedUnitCost : "0", stockBefore: int(line.stockBefore) ? line.stockBefore : 0,
      costBefore: pesos(line.costBefore) ? line.costBefore : null, costAfter: pesos(line.costAfter) ? line.costAfter : null, newSalePrice: pesos(line.newSalePrice) ? line.newSalePrice : null,
      units: Array.isArray(line.units) ? line.units.map(unit => ({ unitId: unit.unitId, position: unit.position, landedUnitCost: pesos(unit.landedUnitCost) ? unit.landedUnitCost : "0", imei1: text(unit.imei1) ? unit.imei1 : "", imei2: text(unit.imei2) ? unit.imei2 : null, serial: text(unit.serial) ? unit.serial : null })) : [] };
  });
  return { purchase: { id: p.id, number: p.number, label: text(p.label) ? p.label : purchaseLabel(p.number), status: p.status === "VOIDED" ? "VOIDED" : "REGISTERED", purchasedOn: p.purchasedOn,
    supplier: { id: p.supplier.id, name: p.supplier.name, active: p.supplier.active !== false }, invoiceReference: text(p.invoiceReference) ? p.invoiceReference : null, note: text(p.note) ? p.note : null,
    subtotal: pesos(p.subtotal) ? p.subtotal : "0", freight: pesos(p.freight) ? p.freight : "0", total: p.total, paidAmount: pesos(p.paidAmount) ? p.paidAmount : "0",
    paidMethod: text(p.paidMethod) ? p.paidMethod : null, paidMethodNote: text(p.paidMethodNote) ? p.paidMethodNote : null, createdAt: text(p.createdAt) ? p.createdAt : null, lines },
    idempotent: r.idempotent === true };
}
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
  BUCKET_LIMIT: "Cantidad demasiado grande", TOTAL_CHANGED: "El total cambió", IDEMPOTENCY_CONFLICT: "Esta compra ya se registró con otros datos",
};
const ACTIONS = { SUPPLIER_INACTIVE: "reactivate", TOTAL_CHANGED: "confirmTotal", VERSION_CONFLICT: "reload", IDEMPOTENCY_CONFLICT: "list", INVALID_SUPPLIER_TRANSITION: "reload", SUPPLIER_DUPLICATE: "useExisting" };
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
