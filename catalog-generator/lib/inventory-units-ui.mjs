// Inventario v2, I-5b (docs/inventory-v2-contract.md 9.5 and 9.6): pure rules of the phones by IMEI shared by Inventario, Vender
// and the sale detail. IMEIs are private: they are only read and shown in the dashboard, never in the store or the orders.

const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const int = value => Number.isSafeInteger(value);
const nullable = (value, check) => value === null || check(value);
const digits = value => typeof value === "string" && /^[0-9]+$/.test(value);
const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };

/** Status of a unit as the owner reads it, and its tone. IN_REPAIR shows only if the workshop (F4) ever sets it. */
export const UNIT_STATUS = {
  AVAILABLE: { label: "Disponible", tone: "ok" }, RESERVED: { label: "Apartado", tone: "low" }, SOLD: { label: "Vendido", tone: "muted" },
  DAMAGED: { label: "Averiado", tone: "out" }, IN_REPAIR: { label: "En reparación", tone: "out" }, AT_SUPPLIER: { label: "En proveedor", tone: "low" }, WRITTEN_OFF: { label: "Dado de baja", tone: "muted" },
  IN_SERVICE: { label: "En servicio técnico", tone: "low" },
};
/** The status filter of the «Equipos» tab (IN_REPAIR joins «Averiado»: no action of this phase sets it). */
export const UNIT_FILTERS = [["", "Todos"], ["AVAILABLE", "Disponibles"], ["RESERVED", "Apartados"], ["SOLD", "Vendidos"], ["DAMAGED", "Averiados"], ["IN_SERVICE", "En servicio técnico"], ["AT_SUPPLIER", "En proveedor"], ["WRITTEN_OFF", "Dados de baja"]];

/** What each event of a unit's history says (inventory_unit_events.action). */
export const UNIT_EVENTS = {
  RECEIVED: "Registrado", CONVERTED: "Registrado al pasar a por unidad", SUPPLIER_REPLACEMENT: "Llegó como reposición del proveedor",
  SALE_RESERVED: "Apartado en una venta", SALE_SOLD: "Vendido", SALE_DELIVERED: "Entregado", SALE_CANCELLED: "Venta cancelada: vuelve a disponible",
  SALE_RETURN_RESELLABLE: "Devuelto, revendible", SALE_RETURN_DAMAGED: "Devuelto dañado", DAMAGE: "Marcado como averiado", REPAIR: "Reparado",
  SEND_TO_SUPPLIER: "Enviado al proveedor", RETURN_FROM_SUPPLIER: "Volvió del proveedor", SUPPLIER_WRITE_OFF: "Baja (proveedor no respondió)", WRITE_OFF: "Dado de baja",
  REPLACED_BY_SUPPLIER: "Reemplazado por el proveedor", PURCHASE_VOIDED: "Baja por anular su compra", SUPPLIER_RETURNED: "Devuelto al proveedor", SUPPLIER_RETURN_REVERSED: "Volvió: se revirtió la devolución",
  SEND_TO_SERVICE: "Entró a servicio técnico por garantía", RETURN_FROM_SERVICE: "Salió de servicio técnico", SERVICE_REENTRY: "Volvió a ingresar: lo abandonaron en el taller",
};

/** From which statuses each action of section 4 takes a unit (the «Unidad» column). */
export const UNIT_ACTION_FROM = {
  DAMAGE: ["AVAILABLE"], REPAIR: ["DAMAGED", "IN_REPAIR"], SEND_TO_SUPPLIER: ["DAMAGED", "IN_REPAIR"],
  RETURN_FROM_SUPPLIER: ["AT_SUPPLIER"], SUPPLIER_WRITE_OFF: ["AT_SUPPLIER"], WRITE_OFF: ["DAMAGED", "IN_REPAIR"],
};

/** An IMEI as typed or scanned: spaces and hyphens removed. */
export const normalizeImei = value => String(value ?? "").replace(/[\s-]/g, "");
/** True for 14 to 16 digits, what the API accepts. */
export const isImei = value => /^[0-9]{14,16}$/.test(normalizeImei(value));
/** Luhn check of a 15-digit IMEI; null for other lengths (no check digit). */
export function luhnValid(value) {
  const imei = normalizeImei(value);
  if (!/^[0-9]{15}$/.test(imei)) return null;
  let sum = 0;
  for (let index = 0; index < 15; index++) { let digit = Number(imei[14 - index]); if (index % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; } sum += digit; }
  return sum % 10 === 0;
}

/** Warranty a UNIT variant gets from its condition (contract 1.1): new 180 days, used or refurbished 30. */
export const unitWarranty = condition => condition === "NEW" ? 180 : 30;

export const emptyUnitRow = key => ({ key, imei1: "", imei2: "", serial: "", cost: "" });
/** A scan (the reader types the IMEI and Enter): a new row with it, or the same rows when it is empty. */
export function addScan(rows, scanned, key) {
  const imei = normalizeImei(scanned);
  return imei ? [...rows, { ...emptyUnitRow(key), imei1: imei }] : rows;
}

/**
 * Checks of the «Registrar equipos» rows before sending: per row, an error (missing or malformed IMEI, IMEI 2 equal to IMEI 1,
 * serial with spaces, cost not in pesos) or a repeated IMEI or serial inside the list (both rows marked); a warning when a 15-digit
 * IMEI fails Luhn (it does not block). `parseCost` turns the cost text into digits or null.
 */
export function checkUnitRows(rows, parseCost) {
  const seen = new Map(), serials = new Map();
  const result = rows.map(row => ({ key: row.key, errors: [], warnings: [] }));
  rows.forEach((row, index) => {
    const out = result[index];
    const imei1 = normalizeImei(row.imei1), imei2 = normalizeImei(row.imei2), serial = String(row.serial ?? "").trim();
    if (!imei1) out.errors.push("Falta el IMEI.");
    else if (!isImei(imei1)) out.errors.push("El IMEI lleva de 14 a 16 dígitos.");
    if (imei2 && !isImei(imei2)) out.errors.push("El IMEI 2 lleva de 14 a 16 dígitos.");
    if (imei2 && imei2 === imei1) out.errors.push("El IMEI 2 repite el IMEI 1.");
    if (serial && !/^[!-~]{1,64}$/.test(serial)) out.errors.push("El serial va sin espacios, hasta 64 caracteres.");
    if (String(row.cost ?? "").trim() && parseCost(row.cost) === null) out.errors.push("Escribe el costo en pesos.");
    for (const imei of [imei1, imei2]) {
      if (!isImei(imei)) continue;
      if (luhnValid(imei) === false) out.warnings.push(`El IMEI ${imei} no pasa la verificación (dígito de control). Revísalo; puedes registrarlo igual.`);
      if (seen.has(imei)) { out.errors.push(`El IMEI ${imei} está repetido en la lista.`); const first = result[seen.get(imei)]; if (!first.errors.some(e => e.includes(imei))) first.errors.push(`El IMEI ${imei} está repetido en la lista.`); }
      else seen.set(imei, index);
    }
    if (serial) {
      if (serials.has(serial)) { out.errors.push(`El serial ${serial} está repetido en la lista.`); const first = result[serials.get(serial)]; if (!first.errors.some(e => e.includes(serial))) first.errors.push(`El serial ${serial} está repetido en la lista.`); }
      else serials.set(serial, index);
    }
  });
  return result;
}
/** The units body of POST /inventory/variants/:id/units (or a conversion), from rows already checked. */
export function unitsBody(rows, parseCost) {
  return rows.map(row => {
    const imei2 = normalizeImei(row.imei2), serial = String(row.serial ?? "").trim(), cost = String(row.cost ?? "").trim() ? parseCost(row.cost) : null;
    return { imei1: normalizeImei(row.imei1), ...(imei2 ? { imei2 } : {}), ...(serial ? { serial } : {}), ...(cost !== null ? { purchaseCost: cost.toString() } : {}) };
  });
}

function parseUnit(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.imei1) || !nullable(raw.imei2, text) || !nullable(raw.serial, text) || !text(raw.condition) || !nullable(raw.purchaseCost, digits)
    || !(raw.status in UNIT_STATUS) || !int(raw.version)) invalid("un equipo");
  return { id: raw.id, imei1: raw.imei1, imei2: raw.imei2, serial: raw.serial, condition: raw.condition, purchaseCost: raw.purchaseCost, note: text(raw.note) ? raw.note : null,
    status: raw.status, version: raw.version, createdAt: text(raw.createdAt) ? raw.createdAt : null, saleId: text(raw.saleId) ? raw.saleId : null };
}
/** GET /inventory/variants/:id/units. */
export function parseUnitList(value) {
  const r = value?.result;
  if (!object(r) || !object(r.variant) || !Array.isArray(r.units) || !object(r.counts) || typeof r.hasMore !== "boolean") invalid("los equipos");
  return { variant: { id: r.variant.id, name: r.variant.name, sku: r.variant.sku, kind: r.variant.kind }, counts: r.counts, units: r.units.map(parseUnit), page: r.page, hasMore: r.hasMore };
}
/** GET /inventory/units/:id: the unit, its history and its sales. */
export function parseUnitDetail(value) {
  const r = value?.result?.unit;
  if (!object(r) || !Array.isArray(r.events) || !Array.isArray(r.sales)) invalid("el equipo");
  return { ...parseUnit(r), variant: r.variant, product: r.product,
    events: r.events.map(event => { if (!object(event) || !int(event.version) || !text(event.action) || !text(event.toStatus) || !text(event.createdAt)) invalid("el historial");
      return { version: event.version, action: event.action, fromStatus: event.fromStatus ?? null, toStatus: event.toStatus, reason: text(event.reason) ? event.reason : "", saleId: text(event.saleId) ? event.saleId : null, createdAt: event.createdAt }; }) };
}
/** GET /inventory/units/lookup: the owner's unit with that exact IMEI or serial, or null. */
export function parseLookup(value) {
  const r = value?.result;
  if (!object(r) || !("unit" in r)) invalid("la búsqueda del IMEI");
  if (r.unit === null) return null;
  const unit = parseUnit(r.unit);
  if (!object(r.unit.variant) || !object(r.unit.product)) invalid("la búsqueda del IMEI");
  // I-6: a sold phone brings its sale and its warranty (null before I-6 or without one).
  const w = r.unit.warranty;
  const warranty = object(w) && text(w.saleId) && text(w.endsOn) ? { saleId: w.saleId, endsOn: w.endsOn.slice(0, 10), inWarranty: w.inWarranty === true } : null;
  return { ...unit, matchedBy: r.unit.matchedBy, variant: { id: r.unit.variant.id, name: r.unit.variant.name, sku: r.unit.variant.sku }, product: { id: r.unit.product.id, name: r.unit.product.name, kind: r.unit.product.kind },
    saleId: text(r.unit.saleId) ? r.unit.saleId : warranty?.saleId ?? null, warranty,
    // F2c-5b: the voided purchases where a phone with this IMEI was (none with an API before it).
    voidedPurchases: Array.isArray(r.unit.voidedPurchases) ? r.unit.voidedPurchases.filter(row => object(row) && text(row.id) && text(row.label)).map(row => ({ id: row.id, label: row.label })) : [],
    // F2c-8: the returns to a supplier in force where one was (none with an older API).
    supplierReturns: Array.isArray(r.unit.supplierReturns) ? r.unit.supplierReturns.filter(row => object(row) && text(row.id) && text(row.label)).map(row => ({ id: row.id, label: row.label })) : [] };
}
/**
 * F2c-5b: what a search by IMEI says about its voided purchases, before their links. The phone that takes the IMEI now goes first; when only the one of
 * the voided purchase is left, its IMEI is free.
 */
export function voidedText(unit) {
  if (!unit.voidedPurchases.length) return null;
  const many = unit.voidedPurchases.length > 1;
  return unit.status === "WRITTEN_OFF" ? { before: many ? "Estuvo en las compras anuladas" : "Es de la compra anulada", after: "Puedes volver a registrar este IMEI." }
    : { before: many ? "También estuvo en las compras anuladas" : "También estuvo en la compra anulada", after: "" };
}
/** F2c-8: the same about the returns to a supplier. The phone that is no longer here frees its IMEI. */
export function returnedText(unit) {
  if (!unit.supplierReturns.length) return null;
  const labels = unit.supplierReturns.map(row => row.label).join(", "), many = unit.supplierReturns.length > 1;
  return unit.status === "WRITTEN_OFF" ? `Se devolvió al proveedor en ${labels}. Puedes volver a registrar este IMEI.` : `Antes se devolvió al proveedor en ${many ? "las devoluciones" : "la devolución"} ${labels}.`;
}
/** «Negro · Nuevo · 128 GB…»: the line of a unit in a selector. */
export const unitLine = (unit, conditions) => [unit.imei1, conditions[unit.condition] ?? unit.condition, unit.serial ? `Serial ${unit.serial}` : null].filter(Boolean).join(" · ");
/** Last 6 digits of an IMEI, for compact chips («…643809»). */
export const shortImei = imei => imei.length > 6 ? `…${imei.slice(-6)}` : imei;

/** Registered phones of a UNIT variant still in the business (not sold, not written off). */
export const inBusiness = units => units ? units.available + units.reserved + units.damaged + units.inRepair + units.atSupplier : 0;

/**
 * Lines of a ticket that still need their phones before confirming: a UNIT line whose chosen units are not as many as its quantity.
 */
export function linesNeedingUnits(lines) {
  return lines.filter(line => line.kind === "UNIT" && (line.units?.length ?? 0) !== line.quantity);
}
/** The units body of a confirmation: one entry per UNIT line with its chosen ids; omitted when the ticket has none. */
export function saleUnitsBody(lines) {
  const picks = lines.filter(line => line.kind === "UNIT" && line.units?.length).map(line => ({ inventoryItemId: line.itemId, unitIds: line.units.map(unit => unit.id) }));
  return picks.length ? { units: picks } : {};
}
/** Removes from the ticket the chosen units the server said are no longer available, so the selector asks again. */
export function dropUnits(lines, unitIds) {
  const gone = new Set(unitIds);
  return lines.map(line => line.units?.some(unit => gone.has(unit.id)) ? { ...line, units: line.units.filter(unit => !gone.has(unit.id)) } : line);
}

/**
 * A return of a sale's UNIT line, unit by unit. `open`: the line's units still in the sale; `marks`: unitId → "RESELLABLE" | "DAMAGED".
 * Returns the API line (quantities from the marks) or null when nothing is marked.
 */
export function unitReturnLine(saleLineId, marks) {
  const units = Object.entries(marks).filter(([, disposition]) => disposition === "RESELLABLE" || disposition === "DAMAGED").map(([unitId, disposition]) => ({ unitId, disposition }));
  if (!units.length) return null;
  const resellable = units.filter(unit => unit.disposition === "RESELLABLE").length;
  return { saleLineId, receivedQuantity: units.length, resellableQuantity: resellable, damagedQuantity: units.length - resellable, units };
}
/** A return of a line sold before its variant was by unit: each returned phone with its IMEI (it is registered now). */
export function legacyReturnLine(saleLineId, rows, parseCost) {
  const units = rows.filter(row => normalizeImei(row.imei1)).map(row => ({ newUnit: unitsBody([row], parseCost)[0], disposition: row.disposition }));
  if (!units.length) return null;
  const resellable = units.filter(unit => unit.disposition === "RESELLABLE").length;
  return { saleLineId, receivedQuantity: units.length, resellableQuantity: resellable, damagedQuantity: units.length - resellable, units };
}
