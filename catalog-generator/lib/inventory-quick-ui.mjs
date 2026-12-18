// Inventario I-8b (docs/inventory-v2-contract.md, 9.11): the rules of «Nuevo producto» with quick variants, kept pure so they are tested
// without a browser. The common values are copied to each row (owner's decision of 09/12/2026: copied, not inherited); after saving,
// every variant is on its own. Money stays as text of digits; arithmetic is BigInt; the server checks everything again.
import { amountText, parseAmountText } from "./pos-ui.mjs";
import { modelsBody, modelsProblem, pastedModels } from "./quick-models-ui.mjs";

// I-9: up to 100 variants per operation (the API's QUICK_VARIANTS_MAX); 50 before.
export const QUICK_MAX = 100;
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
  // I-9: two attributes with the same name are not combined until the owner says so (see repeatedAttribute).
  const repeated = repeatedAttribute(attributes);
  if (repeated) return { rows: [], total, tooMany: false, repeated };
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
/** F4-3: a spare part has no sale price; the cost is kept with a price of 0, which is never shown. */
const partPrice = cost => cost === null ? null : 0n;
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
  if (!summary.variants) return "Aún no hay variantes para crear.";
  const variants = `Se ${summary.variants === 1 ? "crea 1 variante" : `crean ${summary.variants} variantes`}`;
  if (kind !== "QUANTITY") return `${variants}${kind === "UNIT" ? ", sin existencias: registra los IMEI después" : ", sin existencias"}.`;
  if (!summary.stock) return `${variants}, sin stock inicial.`;
  return `${variants}. Entran ${summary.stock} ${summary.stock === 1 ? "unidad" : "unidades"}${summary.withoutCost ? ` (${summary.withoutCost === 1 ? "1 fila" : `${summary.withoutCost} filas`} sin costo: escríbelo para guardar)` : ""}.`;
}

/**
 * The form → the body of POST /inventory/products/quick (or of /variants/bulk without `product`), or the errors to show: general ones
 * and, per row (by key), the ones of that row.
 */
export function quickRequest({ mode = "new", kind, name, categoryId = null, brand = "", description = "", attributes, common, rows, forAll = [], part = false }) {
  const errors = [], rowErrors = {};
  if (mode === "new" && !String(name ?? "").trim()) errors.push(`Escribe el nombre del ${part ? "repuesto" : "producto"}.`);
  // An attribute with a name and no values is left out (the form starts with «Diseño»); values without a name are an error.
  const named = attributes.filter(attribute => splitValues(attribute.values).length);
  if (named.some(attribute => !String(attribute.name ?? "").trim())) errors.push("Escribe el nombre de cada atributo (por ejemplo, Diseño).");
  const repeated = repeatedAttribute(attributes);
  if (repeated) errors.push(repeatedAttributeText(repeated));
  if (named.some(attribute => String(attribute.name ?? "").trim().length > 40 || splitValues(attribute.values).some(value => value.length > 80))) errors.push("El nombre de un atributo va hasta 40 caracteres y cada valor hasta 80.");
  if (repeated) { /* no rows until the owner chooses */ }
  else if (combinationCount(attributes) > QUICK_MAX) errors.push(`Son ${combinationCount(attributes)} combinaciones: el máximo es ${QUICK_MAX}. Quita valores.`);
  else if (!rows.length) errors.push("No queda ninguna variante: agrega valores o vuelve a generar las filas.");
  const warranty = whole(common.warrantyDays);
  if (warranty === null || warranty > 3650) errors.push("La garantía va de 0 a 3650 días.");
  const skus = new Map();
  for (const row of rows) { const sku = row.sku.trim().toUpperCase(); if (sku) skus.set(sku, (skus.get(sku) ?? 0) + 1); }
  const variants = rows.map(row => {
    const problems = [];
    const cost = amount(row.cost), price = part ? partPrice(cost) : amount(row.price), minimum = kind === "SERVICE" ? 0 : whole(row.minimumStock), initial = kind === "QUANTITY" ? whole(row.initialStock) : 0;
    if (!row.sku.trim()) problems.push("Falta el SKU.");
    else if (row.sku.trim().length > 80) problems.push("El SKU va hasta 80 caracteres.");
    else if ((skus.get(row.sku.trim().toUpperCase()) ?? 0) > 1) problems.push("SKU repetido en la lista.");
    else if (row.skuState?.reason === "TAKEN") problems.push("Ese SKU ya existe en tu inventario.");
    if (row.barcode.trim() && !/^[!-~]{1,64}$/.test(row.barcode.trim())) problems.push("El código de barras va sin espacios, hasta 64 caracteres.");
    if (!part && String(row.price ?? "").trim() && price === null) problems.push("Precio no válido.");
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
  errors.push(...forAllErrors(forAll));
  if (Object.keys(rowErrors).length) errors.push(Object.keys(rowErrors).length === 1 ? "Revisa la fila marcada." : `Revisa las ${Object.keys(rowErrors).length} filas marcadas.`);
  if (errors.length) return { errors, rowErrors, body: null };
  const product = { name: String(name).trim(), kind, ...(part ? { internalUse: true } : {}), categoryId: categoryId || null, brand: String(brand ?? "").trim() || null, description: String(description ?? "").trim() || null };
  return { errors, rowErrors, body: { ...(mode === "new" ? { product } : {}), variants, ...forAllBody(forAll) } };
}
// I-10b: «Todas sirven también para». Sent only when there is something, so a creation without models is the earlier one.
const forAllBody = forAll => forAll.length ? { compatibleModelsForAll: modelsBody(forAll) } : {};
const CHECKING = "Espera un momento: se están comprobando los modelos.";
function forAllErrors(forAll) {
  const problem = modelsProblem(forAll);
  return [...(problem ? [`Todas sirven también para: ${problem}`] : []), ...(forAll.some(model => model.state === "checking") ? [CHECKING] : [])];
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
  return { productId: result.product.id, variantIds: result.variantIds, totals: result.totals, compatibilities: Number.isSafeInteger(result.compatibilities?.added) ? { added: result.compatibilities.added } : null };
}
/** What the page says after saving. */
export function createdMessage(kind, totals, mode = "new", compatibilities = null, part = false) {
  const base = createdText(kind, totals, mode, part);
  return compatibilities?.added ? `${base} ${compatibilities.added === 1 ? "Quedó 1 compatibilidad" : `Quedaron ${compatibilities.added} compatibilidades`} en «También sirve para».` : base;
}
function createdText(kind, totals, mode, part) {
  const what = mode === "new" ? (part ? "Repuesto creado" : "Producto creado") : totals.variants === 1 ? "Variante agregada" : "Variantes agregadas";
  const count = `${totals.variants} ${totals.variants === 1 ? "variante" : "variantes"}`;
  if (kind === "UNIT") return `${what} con ${count}. Registra los IMEI de cada equipo en la pestaña Equipos.`;
  if (kind === "SERVICE") return `${what} con ${count}.`; // F4-7: only an old service gets variants; Vender no longer shows services.
  return totals.stock ? `${what} con ${count} y ${totals.stock} ${totals.stock === 1 ? "unidad" : "unidades"} en existencia.` : `${what} con ${count}. Registra una entrada para cargar existencias.`;
}

/**
 * «Editar varias»: price (optional), cost and minimum stock of the chosen variants → the body of POST /inventory/prices, or the errors.
 * An empty field does not change. Services have no minimum.
 */
export function bulkEditRequest(variants, { change = null, cost = "", minimumStock = "" }, kind = "QUANTITY", part = false) {
  const errors = [];
  const costValue = String(cost).trim() ? parseAmountText(cost) : undefined;
  if (String(cost).trim() && costValue === null) errors.push("Escribe el costo en pesos.");
  const minimum = String(minimumStock).trim() ? whole(minimumStock) : undefined;
  if (String(minimumStock).trim() && minimum === null) errors.push("El stock mínimo es un número entero, 0 o más.");
  if (minimum !== undefined && kind === "SERVICE") errors.push("Un servicio no lleva stock mínimo.");
  if (!change && costValue === undefined && minimum === undefined) errors.push(part ? "Escribe al menos un cambio: costo o stock mínimo." : "Escribe al menos un cambio: precio, costo o stock mínimo.");
  if (!part && !change && typeof costValue === "bigint" && variants.some(variant => variant.price === null)) errors.push("Alguna variante no tiene precio: el costo necesita un precio de venta. Pon también un precio fijo.");
  if (errors.length) return { errors, body: null };
  return { errors, body: { items: variants.map(variant => ({ itemId: variant.id, expectedTermsVersion: variant.termsVersion, ...(minimum !== undefined ? { expectedDataVersion: variant.dataVersion } : {}) })),
    ...(change ? { change } : {}), ...(typeof costValue === "bigint" ? { cost: costValue.toString() } : {}), ...(minimum !== undefined ? { minimumStock: minimum } : {}) } };
}

// ---- I-9: «Lista de variantes» (docs/inventory-v2-contract.md, 9.14) ----
// One attribute for every row (by default «Modelo»), and per row its name, its code (empty: the automatic SKU) and its initial stock.
// Price, cost and minimum are the common values, copied (as in I-8b); «Más» lets a row have its own. Pasting several lines in the first
// cell makes one row per line; tabs split name, code and stock (a copy from Excel).

export const LIST_ATTRIBUTE = "Modelo";
/** Fields a list row takes from the common values (the initial stock is a column of its own). */
export const LIST_COMMON_FIELDS = ["price", "cost", "minimumStock"];
const fold = text => String(text ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("es");
const typedName = text => String(text ?? "").trim().replace(/\s+/g, " ");

/** Two attributes with the same name (with values), as typed the first time; null if none. */
export function repeatedAttribute(attributes) {
  const seen = new Map();
  for (const attribute of attributes) {
    const name = typedName(attribute.name);
    if (!name || !splitValues(attribute.values).length) continue;
    if (seen.has(fold(name))) return seen.get(fold(name));
    seen.set(fold(name), name);
  }
  return null;
}
export const repeatedAttributeText = name => `Repetiste «${name}». ¿Querías variantes separadas? Usa la lista.`;
/** «Usar la lista»: the values of every attribute with that name, one row each, without repeats. */
export function valuesOfAttribute(attributes, name) {
  return splitValues(attributes.filter(attribute => fold(attribute.name) === fold(name)).map(attribute => attribute.values).join("\n"));
}
/** «Combinar de todos modos»: the repeated names get a number («Diseño 2»), which the owner can change. */
export function renameRepeated(attributes) {
  const counts = new Map();
  return attributes.map(attribute => {
    const name = typedName(attribute.name);
    if (!name || !splitValues(attribute.values).length) return attribute;
    const count = (counts.get(fold(name)) ?? 0) + 1; counts.set(fold(name), count);
    return count === 1 ? attribute : { ...attribute, name: `${name} ${count}`.slice(0, 40) };
  });
}

let listSequence = 0;
/** An empty row of the list with the common values. */
export function listRow(common, values = {}) {
  return { key: `list-${++listSequence}`, name: "", attributes: [], price: common.price, cost: common.cost, minimumStock: common.minimumStock, initialStock: "",
    sku: "", barcode: "", touched: [], skuEdited: false, skuState: null, suggested: "", models: [], ...values };
}
/** A row without anything typed: it is left out. */
export const blankRow = row => !typedName(row.name) && !row.sku.trim() && !row.barcode.trim() && !String(row.initialStock ?? "").trim() && !row.models?.length;

/**
 * Text pasted from Excel or from a list → one line per non-empty line, with the cells split by tab: the name and up to three more
 * columns (code, stock and, since I-10b, the models of «También sirve para»).
 */
export function parsePaste(text) {
  const lines = [];
  for (const raw of String(text ?? "").split(/\r\n|\n|\r/)) {
    const cells = raw.split("\t").map(cell => cell.trim());
    if (cells.some(Boolean)) lines.push({ name: typedName(cells[0]), cells: cells.slice(1, 4) });
  }
  return lines;
}
/** Several lines or a tab: the paste makes rows (one line without tabs is typed as usual). */
export const pasteMakesRows = text => /[\t\r\n]/.test(String(text ?? "").replace(/[\r\n]+$/, ""));
const asStock = cell => cell.replace(/[.,]0+$/, "");
const COLUMN_ROLES = ["sku", "initialStock", "models"];
/**
 * What each column after the name is, until the owner says otherwise: code and stock, as in I-9. I-10b: a second column with lists («A37,
 * A57») or a third one that is not a number are the models; a fourth one always is.
 */
export function guessColumns(lines) {
  const count = Math.max(0, ...lines.map(line => line.cells.length)), column = at => lines.map(line => line.cells[at] ?? "").filter(Boolean);
  if (count === 1) return [column(0).some(cell => /[,;]\s*\p{L}/u.test(cell)) ? "models" : "sku"];
  if (count === 2) return ["sku", column(1).some(cell => /\p{L}/u.test(cell)) ? "models" : "initialStock"];
  return COLUMN_ROLES.slice(0, count);
}
/** The cells of a row in their fields. `reset`: the fields without a column go back to empty (the owner changed what a column is). */
function fillCells(row, cells, roles, reset) {
  const cell = role => { const at = roles.indexOf(role); return at === -1 ? (reset ? "" : undefined) : cells[at] ?? (reset ? "" : undefined); };
  const sku = cell("sku"), stock = cell("initialStock"), models = cell("models");
  return { ...row, ...(sku !== undefined ? { sku, skuEdited: sku !== "", skuState: null } : {}), ...(stock !== undefined ? { initialStock: asStock(stock) } : {}),
    ...(models !== undefined ? { models: pastedModels(models) } : {}) };
}
/**
 * The paste at row `index`: the first line goes to that row, the others become rows right after it; the empty rows after it are dropped.
 * At most QUICK_MAX rows with something typed: `overflow` says how many lines were left out.
 */
export function pasteIntoList(rows, index, text, common) {
  const lines = parsePaste(text);
  if (!lines.length) return { rows, pasted: 0, overflow: 0, columns: null };
  const before = rows.slice(0, index), after = rows.slice(index + 1).filter(row => !blankRow(row));
  const room = Math.max(0, QUICK_MAX - before.filter(row => !blankRow(row)).length - after.length);
  const kept = lines.slice(0, room);
  if (!kept.length) return { rows, pasted: 0, overflow: lines.length, columns: null };
  const target = rows[index] ?? listRow(common);
  const roles = guessColumns(lines), fill = (row, line) => fillCells({ ...row, name: line.name }, line.cells, roles, false);
  const filled = [fill(target, kept[0]), ...kept.slice(1).map(line => fill(listRow(common), line))];
  // The form asks in one line what each column is (owner's decision of 11/12/2026 for two columns; I-10b: also when one is the models).
  // Name, code and stock, as always: nothing to ask.
  const ask = roles.length === 1 || roles.includes("models");
  return { rows: [...before, ...filled, ...after], pasted: kept.length, overflow: lines.length - kept.length, columns: ask ? { roles, cells: Object.fromEntries(filled.map((row, at) => [row.key, kept[at].cells])) } : null };
}
/** The answer to «La 2.ª columna es: …»: another column with that role takes the earlier one of this. */
export const columnAs = (columns, at, role) => ({ ...columns, roles: columns.roles.map((other, index) => index === at ? role : other === role ? columns.roles[at] : other) });
/** The rows of the last paste with their cells where the columns say; a field without a column goes back to empty (the code, to automatic). */
export const applyColumns = (rows, columns) => rows.map(row => row.key in columns.cells ? fillCells(row, columns.cells[row.key], columns.roles, true) : row);
export const overflowText = (pasted, overflow) =>
  `Pegaste ${pasted + overflow} filas y el máximo es ${QUICK_MAX} por operación: ${overflow === 1 ? "sobra 1" : `sobran ${overflow}`}. Guarda estas y agrega el resto después con «Agregar variantes».`;
/** A cell of a list row: the price, cost and minimum count as touched (the common value no longer goes there). */
export function editListRow(rows, key, field, value) {
  return rows.map(row => row.key !== key ? row : { ...row, [field]: value, touched: !LIST_COMMON_FIELDS.includes(field) || row.touched.includes(field) ? row.touched : [...row.touched, field],
    ...(field === "sku" ? { skuEdited: value.trim() !== "", skuState: null } : {}) });
}
/** Whether a row has values of its own (shown next to «Más»). */
export const ownValues = row => LIST_COMMON_FIELDS.some(field => row.touched.includes(field)) || Boolean(row.barcode.trim());

/**
 * The variants the list gives: the rows with a name, each with its attribute. In «Nuevo producto», a list without names is the product
 * with a single variant (its first row, without attributes), as a product without variants.
 */
export function listVariants(rows, attributeName, mode = "new") {
  const named = rows.filter(row => typedName(row.name));
  const attribute = typedName(attributeName);
  if (!named.length) return mode === "new" && rows[0] ? [{ ...rows[0], attributes: [] }] : [];
  return named.map(row => ({ ...row, attributes: [{ name: attribute, value: typedName(row.name) }] }));
}
/** The rows for POST /inventory/skus/suggest: a code typed is checked; the others get the automatic one. */
export const listSkuRows = variants => variants.map(row => ({ attributes: row.attributes, sku: row.sku.trim() || null }));
/** The suggestions, by key, on the rows of the list: the automatic code goes to `suggested`; a typed code gets its state. */
export function applyListSuggestions(rows, variants, value) {
  const list = value?.result?.rows;
  if (!Array.isArray(list) || list.length !== variants.length || !list.every(row => row && typeof row.sku === "string" && typeof row.available === "boolean")) return rows;
  const byKey = new Map(variants.map((variant, index) => [variant.key, list[index]]));
  return rows.map(row => {
    const answer = byKey.get(row.key);
    return answer ? { ...row, suggested: row.sku.trim() ? row.suggested : answer.sku, skuState: row.sku.trim() ? { available: answer.available, reason: answer.reason ?? null } : null } : row;
  });
}
/** The code a variant is saved with: the typed one or the automatic one. */
export const listSku = row => row.sku.trim() || row.suggested || "";

/**
 * The list → the body of POST /inventory/products/quick (or of /variants/bulk), or its errors. The row errors are the ones to show while
 * typing; `pending` are the ones that only show after trying to save (a row without a name, a code not suggested yet).
 * `existing` are the names of the variants the reference already has (to add to it).
 */
export function listRequest({ mode = "new", kind, name, categoryId = null, brand = "", description = "", attributeName, common, rows, existing = [], referenceName = "", forAll = [], part = false }) {
  const errors = [], rowErrors = {}, pending = {};
  const add = (target, key, problem) => { (target[key] ??= []).push(problem); };
  if (mode === "new" && !String(name ?? "").trim()) errors.push(`Escribe el nombre del ${part ? "repuesto" : "producto"}.`);
  const variants = listVariants(rows, attributeName, mode);
  const withAttribute = variants.some(row => row.attributes.length);
  const attribute = typedName(attributeName);
  if (withAttribute && !attribute) errors.push("Escribe el nombre del atributo (por ejemplo, Modelo, Diseño o Color).");
  else if (attribute.length > 40) errors.push("El nombre del atributo va hasta 40 caracteres.");
  if (!variants.length) errors.push("Escribe al menos una variante.");
  if (variants.length > QUICK_MAX) errors.push(`Son ${variants.length} variantes y el máximo es ${QUICK_MAX} por operación. Quita ${variants.length - QUICK_MAX === 1 ? "1 fila" : `${variants.length - QUICK_MAX} filas`}.`);
  const warranty = whole(common.warrantyDays);
  if (warranty === null || warranty > 3650) errors.push("La garantía va de 0 a 3650 días.");
  // A row with something typed but no name, when the list has names: it would be left out without saying so.
  if (withAttribute) for (const row of rows) if (!typedName(row.name) && !blankRow(row)) add(pending, row.key, "Escribe el nombre de la variante o quita la fila.");
  const names = new Map(), skus = new Map(), taken = new Set(existing.map(fold));
  const reference = typedName(mode === "new" ? name : referenceName);
  for (const row of variants) { const key = fold(row.name); if (row.attributes.length) names.set(key, (names.get(key) ?? 0) + 1); const sku = row.sku.trim().toUpperCase(); if (sku) skus.set(sku, (skus.get(sku) ?? 0) + 1); }
  const body = variants.map(row => {
    const cost = amount(row.cost), price = part ? partPrice(cost) : amount(row.price), minimum = kind === "SERVICE" ? 0 : whole(row.minimumStock);
    const stockText = String(row.initialStock ?? "").trim(), initial = kind === "QUANTITY" ? (stockText ? whole(stockText) : 0) : 0;
    const say = problem => add(rowErrors, row.key, problem);
    if (row.attributes.length) {
      const value = typedName(row.name);
      if (value.length > 80) say("El nombre va hasta 80 caracteres.");
      else if ((names.get(fold(value)) ?? 0) > 1) say("Nombre repetido en la lista.");
      else if (taken.has(fold([reference, value].join(" · ")))) say("Ese nombre ya existe en este producto.");
      else if (reference && [reference, value].join(" · ").length > 160) say("El nombre completo (producto · variante) pasa de 160 caracteres.");
    }
    const typed = row.sku.trim();
    if (typed.length > 80) say("El código va hasta 80 caracteres.");
    else if (typed && (skus.get(typed.toUpperCase()) ?? 0) > 1) say("Código repetido en la lista.");
    else if (typed && row.skuState?.reason === "TAKEN") say("Ese código ya existe en tu inventario.");
    else if (!listSku(row)) add(pending, row.key, "Escribe un código o espera el automático.");
    if (row.barcode.trim() && !/^[!-~]{1,64}$/.test(row.barcode.trim())) say("El código de barras va sin espacios, hasta 64 caracteres.");
    if (!part && String(row.price ?? "").trim() && price === null) say("Precio no válido.");
    if (String(row.cost ?? "").trim() && cost === null) say("Costo no válido.");
    if (cost !== null && price === null) say("El costo necesita un precio.");
    if (minimum === null) say("El mínimo es un número entero, 0 o más.");
    if (initial === null) say("El stock inicial es un número entero, 0 o más.");
    // I-8c: stock that enters needs its cost (0 is a cost).
    else if (initial > 0 && cost === null && !String(row.cost ?? "").trim()) say("Con stock inicial, escribe el costo (puede ser 0).");
    const models = row.models ?? [], modelProblem = modelsProblem(models, forAll);
    if (modelProblem) say(modelProblem);
    if (models.some(model => model.state === "checking")) add(pending, row.key, CHECKING);
    return { sku: listSku(row), ...(row.barcode.trim() ? { barcode: row.barcode.trim() } : {}), attributes: row.attributes, condition: common.condition, minimumStock: minimum ?? 0,
      ...(warranty !== null ? { warrantyDays: warranty } : {}), ...(price !== null ? { price: price.toString() } : {}), ...(cost !== null ? { cost: cost.toString() } : {}), initialStock: initial ?? 0,
      ...(models.length ? { compatibleModels: modelsBody(models) } : {}) };
  });
  errors.push(...forAllErrors(forAll));
  const marked = new Set([...Object.keys(rowErrors), ...Object.keys(pending)]).size;
  if (marked) errors.push(marked === 1 ? "Revisa la fila marcada." : `Revisa las ${marked} filas marcadas.`);
  const summary = quickSummary(variants.map(row => ({ ...row, initialStock: kind === "QUANTITY" ? (String(row.initialStock ?? "").trim() || "0") : "0" })), kind);
  if (errors.length) return { errors, rowErrors, pending, body: null, variants, summary };
  const product = { name: String(name).trim(), kind, ...(part ? { internalUse: true } : {}), categoryId: categoryId || null, brand: String(brand ?? "").trim() || null, description: String(description ?? "").trim() || null };
  return { errors, rowErrors, pending, variants, summary, body: { ...(mode === "new" ? { product } : {}), variants: body, ...forAllBody(forAll) } };
}
/** The attribute the list uses to add to a reference: the first one of its variants, else «Modelo». */
export const listAttributeOf = product => product?.variants?.find(variant => variant.attributes.length)?.attributes[0]?.name ?? LIST_ATTRIBUTE;
/** The names of the variants a reference already has: to mark a name that already exists. */
export const existingNames = product => (product?.variants ?? []).map(variant => variant.name);
