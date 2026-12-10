// Inventario I-8b (docs/inventory-v2-contract.md, 9.11): the rules of «Nuevo producto» with quick variants, kept pure so they are tested
// without a browser. The common values are copied to each row (owner's decision of 09/12/2026: copied, not inherited); after saving,
// every variant is on its own. Money stays as text of digits; arithmetic is BigInt; the server checks everything again.
import { amountText, parseAmountText } from "./pos-ui.mjs";

export const QUICK_MAX = 50;
export const ATTRIBUTES_MAX = 3;
/** Fields of a row that the common values fill. */
export const COMMON_FIELDS = ["price", "cost", "minimumStock", "initialStock"];
// I-8a: the photos of the quick form are the general ones of the product.
export const PHOTO_NOTICE = "Son las fotos para todas las variantes: la primera es la principal y la tienda la muestra en la tarjeta. Cada variante puede tener las suyas desde la ficha.";
export const PHOTOS_MAX = 8;

/** «Transparente, Mármol negro» or one per line → the values, trimmed, without repeats (case and accents count as typed). */
export function splitValues(text) {
  const seen = new Set(), values = [];
  for (const raw of String(text ?? "").split(/[,\n]/)) {
    const value = raw.trim().replace(/\s+/g, " ");
    const key = value.toLocaleLowerCase("es");
    if (value && !seen.has(key)) { seen.add(key); values.push(value); }
  }
  return values;
}
/** The attributes that count: a name and at least one value. */
export function activeAttributes(attributes) {
  return attributes.map(attribute => ({ name: String(attribute.name ?? "").trim(), values: splitValues(attribute.values) })).filter(attribute => attribute.name && attribute.values.length);
}
/** How many rows the attributes give (the product of their counts), without building them. */
export function combinationCount(attributes) {
  return activeAttributes(attributes).reduce((total, attribute) => total * attribute.values.length, 1);
}
/** Every combination, in the order typed (the first attribute changes slowest). No attribute: one row without attributes. */
export function combinations(attributes) {
  return activeAttributes(attributes).reduce((rows, attribute) => rows.flatMap(row => attribute.values.map(value => [...row, { name: attribute.name, value }])), [[]]);
}
export const rowKey = attributes => attributes.map(pair => pair.value.toLocaleLowerCase("es")).join("\u0001");

const emptyRow = (attributes, common) => ({ key: rowKey(attributes), attributes, price: common.price, cost: common.cost, minimumStock: common.minimumStock, initialStock: common.initialStock,
  sku: "", barcode: "", touched: [], skuEdited: false, skuState: null });
/**
 * The rows for the attributes: a row that already existed (same values) keeps what was typed in it; a new one takes the common values;
 * a removed one stays out. More than 50 gives no rows and `tooMany`.
 */
export function buildRows(attributes, previous, common, removed = []) {
  const total = combinationCount(attributes);
  if (total > QUICK_MAX) return { rows: [], total, tooMany: true };
  const before = new Map(previous.map(row => [row.key, row])), skip = new Set(removed);
  const rows = combinations(attributes).filter(list => !skip.has(rowKey(list))).map(list => {
    const old = before.get(rowKey(list));
    return old ? { ...old, attributes: list } : emptyRow(list, common);
  });
  return { rows, total, tooMany: false };
}
/** A change typed in one row: the field is marked as touched (a SKU typed by hand is not replaced by the suggestion). */
export function editRow(rows, key, field, value) {
  return rows.map(row => row.key !== key ? row : { ...row, [field]: value, touched: row.touched.includes(field) ? row.touched : [...row.touched, field],
    ...(field === "sku" ? { skuEdited: value.trim() !== "", skuState: null } : {}) });
}
/**
 * A common value changed: it goes to every row that was not touched in that field. `differing` counts the touched rows with another
 * value, to ask whether to apply it to them too.
 */
export function setCommon(rows, field, value) {
  const next = rows.map(row => row.touched.includes(field) ? row : { ...row, [field]: value });
  return { rows: next, differing: next.filter(row => row.touched.includes(field) && row[field] !== value).length };
}
/** «Aplicar a todas»: every row, touched or not, and they stop counting as touched in that field. */
export function applyCommonToAll(rows, field, value) {
  return rows.map(row => ({ ...row, [field]: value, touched: row.touched.filter(name => name !== field) }));
}
/** The warranty a new variant gets by default: UNIT new 180, used or refurbished 30, others 0 (contract 3.2). */
export const defaultWarranty = (kind, condition) => kind === "UNIT" ? (condition === "NEW" ? 180 : 30) : 0;
/** The common values of «Copiar valores de…»: the ones of the chosen variant, with no initial stock. */
export function commonFromVariant(variant) {
  return { price: variant.price ? amountText(variant.price) : "", cost: variant.cost ? amountText(variant.cost) : "", minimumStock: String(variant.minimumStock), initialStock: "0",
    warrantyDays: String(variant.warrantyDays), condition: variant.condition };
}
const amount = text => String(text ?? "").trim() ? parseAmountText(text) : null;
const whole = text => /^\d{1,9}$/.test(String(text ?? "").trim()) ? Number(String(text).trim()) : null;
/** Before saving: how many variants, the stock that enters and its value at cost (only QUANTITY has stock). */
export function quickSummary(rows, kind) {
  let stock = 0, value = 0n, withoutCost = 0;
  if (kind === "QUANTITY") for (const row of rows) {
    const quantity = whole(row.initialStock) ?? 0, cost = amount(row.cost);
    stock += quantity;
    if (quantity > 0 && cost === null) withoutCost++;
    if (quantity > 0 && cost !== null) value += cost * BigInt(quantity);
  }
  return { variants: rows.length, stock, valueAtCost: value.toString(), withoutCost };
}
/** The words of the summary. */
export function summaryText(summary, kind) {
  const variants = `Se ${summary.variants === 1 ? "crea 1 variante" : `crean ${summary.variants} variantes`}`;
  if (kind !== "QUANTITY") return `${variants}${kind === "UNIT" ? ", sin existencias: registra los IMEI después" : ", sin existencias"}.`;
  if (!summary.stock) return `${variants}, sin stock inicial.`;
  return `${variants}. Entran ${summary.stock} ${summary.stock === 1 ? "unidad" : "unidades"}${summary.withoutCost ? ` (${summary.withoutCost === 1 ? "1 fila" : `${summary.withoutCost} filas`} sin costo: escríbelo para guardar)` : ""}.`;
}

/**
 * The form → the body of POST /inventory/products/quick (or of /variants/bulk without `product`), or the errors to show: general ones
 * and, per row (by key), the ones of that row.
 */
export function quickRequest({ mode = "new", kind, name, categoryId = null, brand = "", description = "", attributes, common, rows }) {
  const errors = [], rowErrors = {};
  if (mode === "new" && !String(name ?? "").trim()) errors.push("Escribe el nombre del producto.");
  // An attribute with a name and no values is left out (the form starts with «Diseño»); values without a name are an error.
  const named = attributes.filter(attribute => splitValues(attribute.values).length);
  if (named.some(attribute => !String(attribute.name ?? "").trim())) errors.push("Escribe el nombre de cada atributo (por ejemplo, Diseño).");
  const names = named.map(attribute => String(attribute.name ?? "").trim().toLocaleLowerCase("es")).filter(Boolean);
  if (new Set(names).size !== names.length) errors.push("Dos atributos tienen el mismo nombre.");
  if (named.some(attribute => String(attribute.name ?? "").trim().length > 40 || splitValues(attribute.values).some(value => value.length > 80))) errors.push("El nombre de un atributo va hasta 40 caracteres y cada valor hasta 80.");
  if (combinationCount(attributes) > QUICK_MAX) errors.push(`Son ${combinationCount(attributes)} combinaciones: el máximo es ${QUICK_MAX}. Quita valores.`);
  else if (!rows.length) errors.push("No queda ninguna variante: agrega valores o vuelve a generar las filas.");
  const warranty = whole(common.warrantyDays);
  if (warranty === null || warranty > 3650) errors.push("La garantía va de 0 a 3650 días.");
  const skus = new Map();
  for (const row of rows) { const sku = row.sku.trim().toUpperCase(); if (sku) skus.set(sku, (skus.get(sku) ?? 0) + 1); }
  const variants = rows.map(row => {
    const problems = [];
    const price = amount(row.price), cost = amount(row.cost), minimum = kind === "SERVICE" ? 0 : whole(row.minimumStock), initial = kind === "QUANTITY" ? whole(row.initialStock) : 0;
    if (!row.sku.trim()) problems.push("Falta el SKU.");
    else if (row.sku.trim().length > 80) problems.push("El SKU va hasta 80 caracteres.");
    else if ((skus.get(row.sku.trim().toUpperCase()) ?? 0) > 1) problems.push("SKU repetido en la lista.");
    else if (row.skuState?.reason === "TAKEN") problems.push("Ese SKU ya existe en tu inventario.");
    if (row.barcode.trim() && !/^[!-~]{1,64}$/.test(row.barcode.trim())) problems.push("El código de barras va sin espacios, hasta 64 caracteres.");
    if (String(row.price ?? "").trim() && price === null) problems.push("Precio no válido.");
    if (String(row.cost ?? "").trim() && cost === null) problems.push("Costo no válido.");
    if (cost !== null && price === null) problems.push("El costo necesita un precio.");
    if (minimum === null) problems.push("El mínimo es un número entero, 0 o más.");
    if (initial === null) problems.push("El stock inicial es un número entero, 0 o más.");
    // I-8c (owner's decision of 10/12/2026): stock that enters needs its cost; 0 is a cost. The server refuses it too (COST_REQUIRED).
    else if (initial > 0 && cost === null && !String(row.cost ?? "").trim()) problems.push("Con stock inicial, escribe el costo (puede ser 0).");
    if (problems.length) rowErrors[row.key] = problems;
    return { sku: row.sku.trim(), ...(row.barcode.trim() ? { barcode: row.barcode.trim() } : {}), attributes: row.attributes, condition: common.condition, minimumStock: minimum ?? 0,
      ...(warranty !== null ? { warrantyDays: warranty } : {}), ...(price !== null ? { price: price.toString() } : {}), ...(cost !== null ? { cost: cost.toString() } : {}), initialStock: initial ?? 0 };
  });
  if (Object.keys(rowErrors).length) errors.push(Object.keys(rowErrors).length === 1 ? "Revisa la fila marcada." : `Revisa las ${Object.keys(rowErrors).length} filas marcadas.`);
  if (errors.length) return { errors, rowErrors, body: null };
  const product = { name: String(name).trim(), kind, categoryId: categoryId || null, brand: String(brand ?? "").trim() || null, description: String(description ?? "").trim() || null };
  return { errors, rowErrors, body: mode === "new" ? { product, variants } : { variants } };
}
/** The rows for POST /inventory/skus/suggest: a SKU typed by hand is checked; the others get one. */
export const skuRows = rows => rows.map(row => ({ attributes: row.attributes, sku: row.skuEdited ? row.sku.trim() : null }));
/** The answer of the suggestions on the rows: a SKU not typed by hand takes the suggested one; each row keeps its state. */
export function applySkuSuggestions(rows, value) {
  const list = value?.result?.rows;
  if (!Array.isArray(list) || list.length !== rows.length || !list.every(row => row && typeof row.sku === "string" && typeof row.available === "boolean")) return rows;
  return rows.map((row, index) => ({ ...row, sku: row.skuEdited ? row.sku : list[index].sku, skuState: { available: list[index].available, reason: list[index].reason ?? null } }));
}
/** The answer of a quick creation: the reference, the new variants, the entries and their totals. */
export function parseQuickResult(value) {
  const result = value?.result?.result;
  if (!result || typeof result !== "object" || typeof result.product?.id !== "string" || !Array.isArray(result.variantIds) || !result.totals) throw new Error("No se pudo validar la respuesta.");
  return { productId: result.product.id, variantIds: result.variantIds, totals: result.totals };
}
/** What the page says after saving. */
export function createdMessage(kind, totals, mode = "new") {
  const what = mode === "new" ? "Producto creado" : totals.variants === 1 ? "Variante agregada" : "Variantes agregadas";
  const count = `${totals.variants} ${totals.variants === 1 ? "variante" : "variantes"}`;
  if (kind === "UNIT") return `${what} con ${count}. Registra los IMEI de cada equipo en la pestaña Equipos.`;
  if (kind === "SERVICE") return `${what} con ${count}. Ya aparece en Vender con su precio de lista.`;
  return totals.stock ? `${what} con ${count} y ${totals.stock} ${totals.stock === 1 ? "unidad" : "unidades"} en existencia.` : `${what} con ${count}. Registra una entrada para cargar existencias.`;
}

/**
 * «Editar varias»: price (optional), cost and minimum stock of the chosen variants → the body of POST /inventory/prices, or the errors.
 * An empty field does not change. Services have no minimum.
 */
export function bulkEditRequest(variants, { change = null, cost = "", minimumStock = "" }, kind = "QUANTITY") {
  const errors = [];
  const costValue = String(cost).trim() ? parseAmountText(cost) : undefined;
  if (String(cost).trim() && costValue === null) errors.push("Escribe el costo en pesos.");
  const minimum = String(minimumStock).trim() ? whole(minimumStock) : undefined;
  if (String(minimumStock).trim() && minimum === null) errors.push("El stock mínimo es un número entero, 0 o más.");
  if (minimum !== undefined && kind === "SERVICE") errors.push("Un servicio no lleva stock mínimo.");
  if (!change && costValue === undefined && minimum === undefined) errors.push("Escribe al menos un cambio: precio, costo o stock mínimo.");
  if (!change && typeof costValue === "bigint" && variants.some(variant => variant.price === null)) errors.push("Alguna variante no tiene precio: el costo necesita un precio de venta. Pon también un precio fijo.");
  if (errors.length) return { errors, body: null };
  return { errors, body: { items: variants.map(variant => ({ itemId: variant.id, expectedTermsVersion: variant.termsVersion, ...(minimum !== undefined ? { expectedDataVersion: variant.dataVersion } : {}) })),
    ...(change ? { change } : {}), ...(typeof costValue === "bigint" ? { cost: costValue.toString() } : {}), ...(minimum !== undefined ? { minimumStock: minimum } : {}) } };
}
