// Inventario v2, I-3 (docs/inventory-v2-contract.md section 9.3): pure rules and reply validators of the Inventario page.
// Money stays as strings of digits; arithmetic is BigInt. Figures (totals, values) come from the server.
import { describeFailure } from "./sales-ui.mjs";
import { formatPesos } from "./pos-ui.mjs";
import { formatCopCompact } from "./dashboard-ui.mjs";
import { bogotaToday, formatDay, isCalendarDay } from "./fiado-ui.mjs";
import { parseCompatibleModels, parseMatchedModels } from "./item-compatibilities-ui.mjs";
import { MODELS_MAX } from "./quick-models-ui.mjs";

const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };
const digits = value => typeof value === "string" && /^[0-9]+$/.test(value);
const int = value => Number.isSafeInteger(value);
const text = value => typeof value === "string";
const nullable = (value, check) => value === null || check(value);
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const CONDITIONS = { NEW: "Nuevo", USED: "Usado", REFURBISHED: "Reacondicionado" };
export const KINDS = { QUANTITY: "Por cantidad", UNIT: "Por unidad · IMEI", SERVICE: "Servicio" };
const UNIT_COUNT_KEYS = ["available", "reserved", "sold", "damaged", "inRepair", "atSupplier", "writtenOff"];
/** I-5b: units per status of a UNIT variant; null for other kinds or an API before I-5a. */
const parseUnitCounts = raw => object(raw) && UNIT_COUNT_KEYS.every(key => int(raw[key])) ? { ...Object.fromEntries(UNIT_COUNT_KEYS.map(key => [key, raw[key]])), ...(int(raw.inService) ? { inService: raw.inService } : {}) } : null;

const STORE_REASONS = ["ARCHIVED", "HIDDEN", "SERVICE", "INTERNAL_USE", "CATEGORY_HIDDEN", "NO_PRICE", "NO_PHOTO"];
const OFFER_STATUSES = ["ACTIVE", "SCHEDULED", "EXPIRED", "PAUSED"];
/** C-5: { visible, reasons } of a reference, or { eligible, reasons } of a variant; null with an API before C-5. */
const parseStore = (raw, flag) => object(raw) && typeof raw[flag] === "boolean" && Array.isArray(raw.reasons) ? { [flag]: raw[flag], reasons: raw.reasons.filter(reason => STORE_REASONS.includes(reason)) } : null;
/** C-3: the price of today and the offer, as the server computed them. An API before C-3 has no offers: the price is the list price. */
export function parseCurrentPrice(raw, listPrice) {
  const offer = object(raw.offer) && digits(raw.offer.price) && isCalendarDay(raw.offer.startsOn) && isCalendarDay(raw.offer.endsOn) && OFFER_STATUSES.includes(raw.offer.status)
    ? { price: raw.offer.price, startsOn: raw.offer.startsOn, endsOn: raw.offer.endsOn, status: raw.offer.status } : null;
  return { currentPrice: digits(raw.currentPrice) ? raw.currentPrice : listPrice, offerApplied: raw.offerApplied === true, offer };
}

const PHOTO_SOURCES = ["VARIANT", "GENERAL", "NONE"];
/** I-8a: a general photo of a product; the main one is the first. */
const parsePhoto = raw => object(raw) && text(raw.id) ? { id: raw.id, imageUrl: text(raw.imageUrl) ? raw.imageUrl : null, alt: text(raw.alt) ? raw.alt : null } : null;
function parseVariant(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || !text(raw.sku) || !nullable(raw.barcode, text) || !Array.isArray(raw.attributes)
    || !raw.attributes.every(pair => object(pair) && text(pair.name) && text(pair.value)) || !(raw.condition in CONDITIONS) || !int(raw.warrantyDays)
    || !int(raw.stock) || !int(raw.minimumStock) || !int(raw.dataVersion) || !int(raw.stockVersion) || !nullable(raw.price, digits) || !nullable(raw.cost, digits)
    || !nullable(raw.termsVersion, int) || !(raw.imageUrl === undefined || nullable(raw.imageUrl, text))) invalid("una variante");
  return { id: raw.id, productId: raw.productId, name: raw.name, sku: raw.sku, barcode: raw.barcode, attributes: raw.attributes.map(pair => ({ name: pair.name, value: pair.value })),
    condition: raw.condition, warrantyDays: raw.warrantyDays, stock: raw.stock, minimumStock: raw.minimumStock,
    // I-4 buckets; an API before I-4 has none (0).
    damagedStock: int(raw.damagedStock) ? raw.damagedStock : 0, atSupplierStock: int(raw.atSupplierStock) ? raw.atSupplierStock : 0, dataVersion: raw.dataVersion, stockVersion: raw.stockVersion,
    price: raw.price, cost: raw.cost, termsVersion: raw.termsVersion, imageUrl: raw.imageUrl ?? null, units: parseUnitCounts(raw.units),
    // I-8a: VARIANT (its own photos), GENERAL (those of the product) or NONE; null with an API before I-8a.
    photoSource: PHOTO_SOURCES.includes(raw.photoSource) ? raw.photoSource : null,
    ...parseCurrentPrice(raw, raw.price), store: parseStore(raw.store, "eligible"),
    // I-10: «También sirve para» and, in a search, the models it was found by («sirve para A37»). [] before I-10.
    compatibleModels: parseCompatibleModels(raw.compatibleModels), matchedModels: parseMatchedModels(raw.matchedModels) };
}
/** I-12: a variant removed with «Quitar variante» and archived, as the ficha lists it to reactivate it. */
const parseArchivedVariant = raw => object(raw) && text(raw.id) && text(raw.name) && text(raw.sku) && Array.isArray(raw.attributes) && int(raw.stock) && text(raw.archivedAt)
  ? { id: raw.id, name: raw.name, sku: raw.sku, attributes: raw.attributes.filter(pair => object(pair) && text(pair.name) && text(pair.value)).map(pair => ({ name: pair.name, value: pair.value })),
      stock: raw.stock, damagedStock: int(raw.damagedStock) ? raw.damagedStock : 0, atSupplierStock: int(raw.atSupplierStock) ? raw.atSupplierStock : 0, archivedAt: raw.archivedAt } : null;
export function parseProduct(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || !(raw.kind in KINDS) || !["ACTIVE", "ARCHIVED"].includes(raw.status) || !int(raw.version)
    || !nullable(raw.brand, text) || !nullable(raw.description, text) || !nullable(raw.category, value => object(value) && text(value.id) && text(value.name))
    || !nullable(raw.primaryImage, value => object(value) && text(value.id)) || !object(raw.summary) || !Array.isArray(raw.variants)) invalid("un producto");
  const summary = raw.summary;
  if (!int(summary.variantCount) || !int(summary.stock) || !nullable(summary.minPrice, digits) || !nullable(summary.maxPrice, digits) || !int(summary.withoutPrice)) invalid("un producto");
  return { id: raw.id, name: raw.name, kind: raw.kind, status: raw.status, archivedAt: raw.archivedAt ?? null, version: raw.version, brand: raw.brand, description: raw.description,
    // F4-3: a spare part; null with an API before it.
    internalUse: typeof raw.internalUse === "boolean" ? raw.internalUse : null,
    category: raw.category ? { id: raw.category.id, name: raw.category.name } : null,
    primaryImage: raw.primaryImage ? { id: raw.primaryImage.id, imageUrl: text(raw.primaryImage.imageUrl) ? raw.primaryImage.imageUrl : null } : null,
    // I-8a: the general photos (the first is the main one) and the photo of the card in the store. An API before I-8a has neither:
    // the general photo is primaryImage and the card falls back to it or to the first variant with a photo.
    images: Array.isArray(raw.images) ? raw.images.map(parsePhoto).filter(Boolean) : (raw.primaryImage ? [{ id: raw.primaryImage.id, imageUrl: text(raw.primaryImage.imageUrl) ? raw.primaryImage.imageUrl : null, alt: null }] : []),
    cardImage: object(raw.cardImage) && text(raw.cardImage.id) ? { id: raw.cardImage.id, imageUrl: text(raw.cardImage.imageUrl) ? raw.cardImage.imageUrl : null, source: raw.cardImage.source === "VARIANT" ? "VARIANT" : "GENERAL" } : null,
    summary: { variantCount: summary.variantCount, stock: summary.stock, minPrice: summary.minPrice, maxPrice: summary.maxPrice, withoutPrice: summary.withoutPrice,
      damagedStock: int(summary.damagedStock) ? summary.damagedStock : 0, atSupplierStock: int(summary.atSupplierStock) ? summary.atSupplierStock : 0,
      reservedUnits: int(summary.reservedUnits) ? summary.reservedUnits : 0 },
    store: parseStore(raw.store, "visible"), variants: raw.variants.map(parseVariant),
    // I-12: only the ficha brings them; null in a list or with an API before I-12 (then «Variantes quitadas» is not shown).
    archivedVariants: Array.isArray(raw.archivedVariants) ? raw.archivedVariants.map(parseArchivedVariant).filter(Boolean) : null };
}

// ---- I-12: «Quitar variante» (docs/inventory-v2-contract.md, 9.21) ----
const REMOVAL_ACTIONS = ["DELETE", "CORRECT_AND_ARCHIVE", "ARCHIVE"];
/** GET /inventory/variants/:id/removal → what «Quitar variante» would do now. */
export function parseVariantRemoval(value) {
  const r = value?.result, h = r?.history;
  if (!object(r) || !text(r.variantId) || !REMOVAL_ACTIONS.includes(r.action) || !(r.blocked === null || r.blocked === "LAST_VARIANT" || r.blocked === "HAS_STOCK")
    || ![r.stock, r.damagedStock, r.atSupplierStock, r.stockVersion].every(int) || !object(h) || ![h.movements, h.sales, h.orders, h.serviceOrders, h.units].every(int)) invalid("qué se hará con la variante");
  return { variantId: r.variantId, action: r.action, blocked: r.blocked, stock: r.stock, damagedStock: r.damagedStock, atSupplierStock: r.atSupplierStock, stockVersion: r.stockVersion,
    history: { movements: h.movements, sales: h.sales, orders: h.orders, serviceOrders: h.serviceOrders, units: h.units, compatibilities: h.compatibilities === true } };
}
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** «2 disponibles, 1 averiada y 1 en el proveedor»: only the buckets that are not 0. */
export function bucketsText({ stock, damagedStock, atSupplierStock }) {
  const parts = [stock ? count(stock, "disponible", "disponibles") : "", damagedStock ? count(damagedStock, "averiada", "averiadas") : "", atSupplierStock ? `${atSupplierStock} en el proveedor` : ""].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}` : parts[0] ?? "0";
}
function historyText(h) {
  const parts = [h.movements ? count(h.movements, "movimiento", "movimientos") : "", h.sales ? count(h.sales, "venta", "ventas") : "", h.orders ? count(h.orders, "pedido", "pedidos") : "",
    h.serviceOrders ? count(h.serviceOrders, "uso en servicio técnico", "usos en servicio técnico") : "", h.units ? count(h.units, "equipo con IMEI", "equipos con IMEI") : "", h.compatibilities ? "compatibilidades registradas" : ""].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}` : parts[0] ?? "";
}
/**
 * What the dialog says before confirming, in the words of the owner's rule: what will happen and why, and the button. `confirm` null: it
 * cannot be removed now (the reason says what to do).
 */
export function removalView(plan) {
  if (plan.blocked === "LAST_VARIANT") return { title: "No se puede quitar", detail: "Es la única variante activa de este producto. Si ya no lo vendes, archiva el producto completo.", confirm: null, done: "" };
  if (plan.blocked === "HAS_STOCK") return { title: "Primero deja sus existencias en cero", detail: `Tiene historial (${historyText(plan.history)}), así que se archiva, y para eso no puede tener existencias. Tiene ${bucketsText(plan)}: ajústalas a 0 en Existencias y vuelve a quitarla.`, confirm: null, done: "" };
  if (plan.action === "DELETE") return { title: "Se borrará", detail: "Nunca tuvo movimientos, ventas, pedidos ni órdenes de servicio. Se borra con su precio y sus fotos propias, y no queda en ninguna parte.", confirm: "Borrar variante", done: "Variante borrada." };
  if (plan.action === "CORRECT_AND_ARCHIVE") return { title: "Se corregirá el alta y se archivará",
    detail: `Su único movimiento es el alta inicial de ${count(plan.stock, "unidad", "unidades")}. Se registra un ajuste a 0 con el motivo «Corrección de alta» (el alta queda en el historial) y la variante se archiva: no se vende, no está en la tienda ni en las búsquedas. Puedes reactivarla cuando quieras.`,
    confirm: "Corregir y archivar", done: "Alta corregida y variante archivada." };
  return { title: "Se archivará", detail: `Tiene historial (${historyText(plan.history)}), que se conserva. La variante se archiva: no se vende, no se mueve, no está en la tienda ni en las búsquedas. Puedes reactivarla cuando quieras.`,
    confirm: "Archivar variante", done: "Variante archivada." };
}
/** The body of POST /inventory/variants/:id/remove: what the owner read. If it changed, the API answers REMOVAL_CHANGED with the new plan. */
export const removalBody = plan => ({ expectedAction: plan.action, expectedStockVersion: plan.stockVersion });
/** An API before I-12 has neither route: a 404 without a code. */
export const removalUnavailable = error => error?.status === 404 && !error?.code;
/** GET /inventory/products → { products, page, hasMore }. */
export function parseProductPage(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.products) || !int(result.page) || typeof result.hasMore !== "boolean") invalid("la lista de productos");
  return { products: result.products.map(parseProduct), page: result.page, hasMore: result.hasMore };
}
/** GET /inventory/products/:id → { product, compatibleModels }. */
export function parseProductDetail(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.compatibleModels)) invalid("el producto");
  const compatibleModels = result.compatibleModels.map(model => {
    if (!object(model) || !text(model.modelId) || !text(model.name) || !text(model.brand) || !Array.isArray(model.variantIds)) invalid("las compatibilidades");
    return { modelId: model.modelId, name: model.name, brand: model.brand, status: model.status, variantIds: model.variantIds.filter(text) };
  });
  return { product: parseProduct(result.product), compatibleModels };
}
/** GET /inventory/summary. */
export function parseInventorySummary(value) {
  const r = value?.result;
  if (!object(r) || ![r.products, r.variants, r.withoutCost, r.withoutPrice, r.lowStock, r.outOfStock].every(int) || !digits(r.valueAtCost) || !digits(r.valueAtPrice)) invalid("las cifras del inventario");
  // I-4: damaged, at the supplier and the month's losses. Null when the API is older (the card stays hidden).
  const buckets = [r.damagedUnits, r.atSupplierUnits, r.writeOffsThisMonth, r.writeOffsWithoutCostThisMonth].every(int) && digits(r.damagedValueAtCost) && digits(r.lossesThisMonth)
    ? { damagedUnits: r.damagedUnits, damagedValueAtCost: r.damagedValueAtCost, atSupplierUnits: r.atSupplierUnits, lossesThisMonth: r.lossesThisMonth, writeOffsThisMonth: r.writeOffsThisMonth,
        writeOffsWithoutCostThisMonth: r.writeOffsWithoutCostThisMonth } : null;
  return { products: r.products, variants: r.variants, valueAtCost: r.valueAtCost, valueAtPrice: r.valueAtPrice, withoutCost: r.withoutCost, withoutPrice: r.withoutPrice, lowStock: r.lowStock, outOfStock: r.outOfStock, buckets };
}
/** GET /inventory/categories. */
export function parseCategories(value) {
  const list = value?.result?.categories;
  if (!Array.isArray(list)) invalid("las categorías");
  return list.map(row => {
    if (!object(row) || !text(row.id) || !text(row.name) || !nullable(row.icon, text) || !int(row.position) || !int(row.version) || !int(row.productCount)) invalid("una categoría");
    return { id: row.id, name: row.name, icon: row.icon, position: row.position, version: row.version, productCount: row.productCount };
  });
}
/** GET /inventory/search: only the exact match matters to the page (the list comes from /products with the same key). */
export function parseSearch(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.products)) invalid("la búsqueda");
  const exact = result.exact;
  // I-5b: an exact IMEI or serial of a unit also names the unit.
  if (exact !== null && !(object(exact) && text(exact.productId) && text(exact.variantId) && ["SKU", "BARCODE", "IMEI", "SERIAL"].includes(exact.matchedBy))) invalid("la búsqueda");
  return { exact: exact ? { productId: exact.productId, variantId: exact.variantId, matchedBy: exact.matchedBy, unitId: text(exact.unitId) ? exact.unitId : null } : null, count: result.products.length };
}
/** The body of a v2 write: { result: { result, idempotent } }. */
export function writeResult(value) {
  const inner = value?.result?.result;
  if (!object(inner)) invalid("la respuesta");
  return inner;
}

/** Stock tone of a variant: out (red) at 0; low (orange) at or under a minimum above 0; ok otherwise. */
export function stockTone(variant) {
  if (variant.stock <= 0) return "out";
  return variant.minimumStock > 0 && variant.stock <= variant.minimumStock ? "low" : "ok";
}
/** Status pill of a reference, the most urgent first. */
export function productStatus(product) {
  if (product.status === "ARCHIVED") return { tone: "muted", label: "Archivado" };
  // I-7: a service has no stock: never «Agotado» nor «Stock bajo».
  if (product.kind === "SERVICE") return product.summary.withoutPrice > 0 ? { tone: "muted", label: "Sin precio" } : { tone: "ok", label: "Servicio" };
  const tones = product.variants.map(stockTone);
  if (tones.length && tones.every(tone => tone === "out")) return { tone: "out", label: "Agotado" };
  if (tones.some(tone => tone !== "ok")) return { tone: "low", label: "Stock bajo" };
  // F4-3: a spare part has no sale price to miss.
  if (product.summary.withoutPrice > 0 && !product.internalUse) return { tone: "muted", label: "Sin precio" };
  return { tone: "ok", label: "Disponible" };
}
/** Price as shown in a row: full with thousands separators, or the short form («$ 1,2 M») from a million. */
export function shortPesos(value) {
  return BigInt(value) >= 1000000n ? formatCopCompact(value) : formatPesos(value);
}
/** «$ 25.000 – 45.000», «$ 1,2 – 1,5 M», a single price, or «Sin precio». */
export function priceRange(product) {
  const { minPrice, maxPrice } = product.summary;
  if (minPrice === null || maxPrice === null) return "Sin precio";
  if (minPrice === maxPrice) return shortPesos(minPrice);
  if (BigInt(maxPrice) >= 1000000n) return `${formatCopCompact(minPrice).replace(/\sM$/, "")} – ${formatCopCompact(maxPrice).replace(/^\$\s/, "")}`;
  return `${formatPesos(minPrice)} – ${formatPesos(maxPrice).replace(/^\$\s/, "")}`;
}
/** Margin over the sale price, in whole percent (BigInt, rounded down), for variants with price > 0 and cost. */
export function marginOf(price, cost) {
  if (price === null || cost === null || BigInt(price) <= 0n) return null;
  return Number((BigInt(price) - BigInt(cost)) * 100n / BigInt(price));
}
export function marginRange(product) {
  const margins = product.variants.map(variant => marginOf(variant.price, variant.cost)).filter(value => value !== null);
  if (!margins.length) return null;
  const low = Math.min(...margins), high = Math.max(...margins);
  return low === high ? `Margen ${low} %` : `Margen ${low} – ${high} %`;
}
/** Stock of a reference against its minimum: total units, the bar width (the minimum sits at half) and its tone. */
export function stockBar(product) {
  const stock = product.variants.reduce((total, variant) => total + variant.stock, 0);
  const minimum = product.variants.reduce((total, variant) => total + variant.minimumStock, 0);
  const width = minimum > 0 ? Math.min(100, Math.round(stock * 50 / minimum)) : stock > 0 ? 100 : 0;
  return { stock, minimum, width, tone: stock <= 0 ? "out" : minimum > 0 && stock <= minimum ? "low" : "ok" };
}
export const attributesText = variant => variant.attributes.map(pair => pair.value).join(" · ");
/** Short label of a variant inside its reference: its attribute values, or its own name when it has none. */
export function variantLabel(variant, product) {
  if (variant.attributes.length) return attributesText(variant);
  const prefix = `${product.name} · `;
  return variant.name.startsWith(prefix) ? variant.name.slice(prefix.length) : variant.name;
}

/**
 * I-8c (owner's decision of 10/12/2026): the text of a photo is never asked for; it is «product · variant», or the product name for a
 * general photo (and for a variant that has nothing of its own to tell it apart).
 */
export function photoAlt(product, variant = null) {
  const name = String(product.name ?? "").trim();
  const label = variant ? String(variantLabel(variant, product) ?? "").trim() : "";
  return label && label !== name ? `${name} · ${label}` : name;
}

/**
 * Bulk price input → the change the API takes, or an error in Spanish. SET: a whole price; ADD: signed pesos (not 0);
 * PERCENT: signed, up to two decimals, -100 to 1000 (comma or dot).
 */
export function priceChange(mode, input) {
  const raw = String(input ?? "").trim().replace(/\s+/g, "");
  if (mode === "SET") {
    const value = raw.replace(/\./g, "");
    return /^\d{1,13}$/.test(value) ? { change: { mode, price: BigInt(value).toString() } } : { error: "Escribe el precio nuevo en pesos." };
  }
  if (mode === "ADD") {
    const value = raw.replace(/\./g, "");
    return /^[-+]?\d{1,13}$/.test(value) && BigInt(value.replace(/^\+/, "")) !== 0n ? { change: { mode, amount: value.replace(/^\+/, "") } } : { error: "Escribe cuánto sumar o restar en pesos (por ejemplo, 5.000 o -2.000)." };
  }
  const value = raw.replace(",", ".");
  if (!/^[-+]?\d{1,3}(\.\d{1,2})?$/.test(value) || Number(value) === 0 || Number(value) < -100 || Number(value) > 1000) return { error: "Escribe un porcentaje entre -100 y 1000, con hasta dos decimales." };
  return { change: { mode, percent: value.replace(/^\+/, "") } };
}
/** Preview of the new price with the server's rule (whole pesos, half away from zero). null: below 0; "PRICE_REQUIRED": no price. */
export function previewPrice(current, change) {
  let next;
  if (change.mode === "SET") next = BigInt(change.price);
  else if (current === null) return "PRICE_REQUIRED";
  else if (change.mode === "ADD") next = BigInt(current) + BigInt(change.amount);
  else {
    const [whole, fraction = ""] = change.percent.replace(/^-/, "").split(".");
    const basisPoints = BigInt(`${whole}${fraction.padEnd(2, "0")}`) * (change.percent.startsWith("-") ? -1n : 1n);
    const scaled = BigInt(current) * (10000n + basisPoints), quotient = scaled / 10000n, remainder = scaled % 10000n;
    next = remainder * 2n >= 10000n ? quotient + 1n : quotient;
  }
  return next < 0n ? null : next.toString();
}

export const MOVEMENT_LABELS = { IN: "Entrada", OUT: "Salida", ADJUSTMENT: "Ajuste", TRANSFER: "Traslado" };
export const BUCKETS = { AVAILABLE: "Disponible", DAMAGED: "Averiado", AT_SUPPLIER: "En proveedor" };
/** A movement of the published history (GET /inventory/items/:id/movements); bucket and loss since I-4 (AVAILABLE before). */
export function parseMovements(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.movements) || !int(result.total)) invalid("los movimientos");
  return { total: result.total, movements: result.movements.map(row => {
    if (!object(row) || !text(row.id) || !(row.type in MOVEMENT_LABELS) || !int(row.quantity) || !int(row.previousStock) || !int(row.resultingStock) || !text(row.reason) || !text(row.createdAt)
      || ![row.unitCost, row.costBefore, row.costAfter].every(value => value === undefined || nullable(value, digits))
      || !(row.bucket === undefined || row.bucket in BUCKETS) || !(row.lossTotal === undefined || nullable(row.lossTotal, digits))) invalid("un movimiento");
    return { id: row.id, type: row.type, quantity: row.quantity, previousStock: row.previousStock, resultingStock: row.resultingStock, reason: row.reason, createdAt: row.createdAt,
      bucket: row.bucket ?? "AVAILABLE", transferId: text(row.transferId) ? row.transferId : null, lossTotal: row.lossTotal ?? null, supplierName: text(row.supplierName) ? row.supplierName : null,
      // The cost of an entry (F2c-2) and, since F2c-2b, how it moved the one of the variant; absent with an API before them.
      unitCost: row.unitCost ?? null, costBefore: row.costBefore ?? null, costAfter: row.costAfter ?? null,
      /** F2c-6: the purchase it came from, or was voided with. */ purchaseId: text(row.purchaseId) ? row.purchaseId : null, /** F2c-7. */ supplierReturnId: text(row.supplierReturnId) ? row.supplierReturnId : null,
      saleMovementRole: text(row.saleMovementRole) ? row.saleMovementRole : null };
  }) };
}

/** The six actions of contract section 4 for QUANTITY: from which bucket, to which (null: a write-off), and their wording. */
export const BUCKET_ACTIONS = {
  DAMAGE: { from: "AVAILABLE", to: "DAMAGED", label: "Marcar averiado", done: "Marcado como averiado", supplier: false },
  REPAIR: { from: "DAMAGED", to: "AVAILABLE", label: "Reparar", done: "Reparado", supplier: false },
  SEND_TO_SUPPLIER: { from: "DAMAGED", to: "AT_SUPPLIER", label: "Enviar al proveedor", done: "Enviado al proveedor", supplier: true },
  RETURN_FROM_SUPPLIER: { from: "AT_SUPPLIER", to: "AVAILABLE", label: "Vuelve del proveedor", done: "Volvió del proveedor", supplier: true },
  SUPPLIER_WRITE_OFF: { from: "AT_SUPPLIER", to: null, label: "Proveedor no responde", done: "Baja (proveedor)", supplier: true },
  WRITE_OFF: { from: "DAMAGED", to: null, label: "Dar de baja", done: "Dado de baja", supplier: false },
};
const COUNTER = { AVAILABLE: "stock", DAMAGED: "damagedStock", AT_SUPPLIER: "atSupplierStock" };
/** How many units the action can move: what its origin bucket holds. */
export function bucketAvailable(variant, action) { return variant[COUNTER[BUCKET_ACTIONS[action].from]]; }
/** Loss shown before confirming a write-off: the reference cost × quantity, or null without a cost («baja sin costo»). */
export function lossPreview(cost, quantity) {
  return cost === null || !Number.isSafeInteger(quantity) || quantity < 1 ? null : (BigInt(cost) * BigInt(quantity)).toString();
}
/**
 * History rows: the two rows of a transfer (same transferId) become one line «Disponible → Averiado»; a write-off shows its loss;
 * a damaged sale return says so. Unpaired transfer rows (a page boundary) stay as they are.
 */
/** «A $ 9.500 c/u · costo $ 9.000 → $ 9.167» of an entry with its cost. A purchase keeps before and after in its own page. */
function entryCostText(row) {
  if (row.type !== "IN" || !digits(row.unitCost)) return null;
  const each = `A ${formatPesos(row.unitCost)} c/u`;
  return !digits(row.costAfter) ? each : `${each} · ${digits(row.costBefore) ? `costo ${formatPesos(row.costBefore)}` : "sin costo"} → ${formatPesos(row.costAfter)}`;
}
export function movementLines(movements) {
  const lines = [], seen = new Set();
  for (const row of movements) {
    if (row.transferId && seen.has(row.transferId)) continue;
    if (row.type === "TRANSFER" && row.transferId) {
      const pair = movements.find(other => other !== row && other.transferId === row.transferId);
      seen.add(row.transferId);
      if (pair) {
        const out = row.resultingStock < row.previousStock ? row : pair, into = out === row ? pair : row;
        const action = Object.values(BUCKET_ACTIONS).find(rule => rule.from === out.bucket && rule.to === into.bucket);
        lines.push({ id: row.id, title: action?.done ?? "Traslado", detail: `${BUCKETS[out.bucket]} → ${BUCKETS[into.bucket]}`, delta: row.quantity, sign: "move", reason: row.reason, createdAt: row.createdAt, loss: null, supplierName: out.supplierName ?? into.supplierName });
        continue;
      }
    }
    const delta = row.resultingStock - row.previousStock;
    const returned = Boolean(row.supplierReturnId), writeOff = row.type === "OUT" && row.bucket !== "AVAILABLE" && !returned;
    const title = returned ? (row.type === "OUT" ? "Devuelto al proveedor" : "Devolución revertida") : writeOff ? (row.bucket === "AT_SUPPLIER" ? "Baja (proveedor)" : "Dado de baja") : row.saleMovementRole === "SALE_RETURN_DAMAGED" ? "Devolución dañada" : row.type === "TRANSFER" ? "Traslado" : MOVEMENT_LABELS[row.type];
    lines.push({ id: row.id, title: row.type === "ADJUSTMENT" ? `Ajuste · conteo ${row.quantity}` : title, detail: `${row.bucket === "AVAILABLE" ? "" : `${BUCKETS[row.bucket]} · `}${row.previousStock} → ${row.resultingStock}`,
      delta: Math.abs(delta), sign: delta >= 0 ? "in" : "out", reason: row.reason, createdAt: row.createdAt, loss: writeOff ? row.lossTotal : null, writeOffWithoutCost: writeOff && row.lossTotal === null, supplierName: row.supplierName, cost: entryCostText(row), purchaseId: row.purchaseId ?? null });
  }
  return lines;
}

// ---- C-5: the store and the offers (docs/catalog-contract.md, 4.3 and 4.4). The server decides; these only put it in words. ----
const STORE_LABELS = { HIDDEN: "Oculto", NO_PHOTO: "Sin foto", NO_PRICE: "Sin precio", CATEGORY_HIDDEN: "Categoría oculta" };
export const SHOWN_LATER = "Se mostrará cuando tenga foto y precio";
/** True while the owner shows the reference (the switch), whether it is in the store or not. */
export const shownByOwner = store => !store.reasons.includes("HIDDEN");
/** Label of a row: «En tienda» or the first reason. None for a service, an archived reference or an API before C-5. */
export function storeTag(product) {
  if (!product.store || product.kind === "SERVICE" || product.internalUse || product.status === "ARCHIVED") return null;
  if (product.store.visible) return { tone: "in", label: "En tienda" };
  const reason = ["HIDDEN", "NO_PHOTO", "NO_PRICE", "CATEGORY_HIDDEN"].find(code => product.store.reasons.includes(code));
  return reason ? { tone: reason === "HIDDEN" ? "hidden" : "missing", label: STORE_LABELS[reason] } : null;
}
/** Under the switch of the ficha: what the customers see now and what is missing. */
export function storeDetail(product) {
  const { store } = product;
  if (!store) return null;
  if (store.visible) {
    const out = product.variants.filter(variant => variant.store && !variant.store.eligible).length;
    return out ? `Sale en la tienda. ${out === 1 ? "1 variante no sale" : `${out} variantes no salen`}: revisa su foto y su precio.` : "Sale en la tienda.";
  }
  const has = code => store.reasons.includes(code);
  const missing = [has("NO_PHOTO") && "foto", has("NO_PRICE") && "precio"].filter(Boolean).join(" y ");
  const parts = [has("HIDDEN") ? "Oculto: tus clientes no lo ven." : "No sale en la tienda.", missing && `Le falta ${missing}.`, has("CATEGORY_HIDDEN") && "Su categoría está oculta en la tienda.",
    missing && !has("HIDDEN") && `${SHOWN_LATER}.`];
  return parts.filter(Boolean).join(" ");
}
/** The reasons of a variant of its own: the ones of the reference are said once, above. */
export const variantStoreText = variant => ["NO_PHOTO", "NO_PRICE"].filter(code => variant.store?.reasons.includes(code)).map(code => STORE_LABELS[code]).join(" · ") || null;
/** POST /inventory/products/store-visibility → the store state of each reference. */
export function parseStoreVisibility(value) {
  const list = value?.result?.result?.products;
  if (!Array.isArray(list)) invalid("la respuesta");
  return list.map(row => { const store = parseStore(row?.store, "visible"); if (!text(row?.id) || !store) invalid("la respuesta"); return { id: row.id, store }; });
}
/** What happened after showing or hiding: how many are in the store and how many wait for something. */
export function visibilityMessage(rows, hidden) {
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (hidden) return rows.length === 1 ? "Producto oculto de la tienda." : `${rows.length} productos ocultos de la tienda.`;
  const shown = rows.filter(row => row.store.visible).length, waiting = rows.filter(row => row.store.reasons.some(code => code === "NO_PHOTO" || code === "NO_PRICE")).length, blocked = rows.length - shown - waiting;
  if (rows.length === 1) return shown ? "El producto ya sale en la tienda." : waiting ? `${SHOWN_LATER}.` : "No sale todavía: su categoría está oculta en la tienda.";
  return [shown && `${count(shown, "producto sale", "productos salen")} en la tienda.`, waiting && (waiting === 1 ? "1 producto se mostrará cuando tenga foto y precio." : `${waiting} productos se mostrarán cuando tengan foto y precio.`),
    blocked && `${count(blocked, "producto no sale", "productos no salen")} porque su categoría está oculta.`].filter(Boolean).join(" ");
}

/** «31/12», with the year only when it is not the current one. */
export function offerDay(day, today = bogotaToday()) {
  const full = formatDay(day);
  return full && day.slice(0, 4) === today.slice(0, 4) ? full.slice(0, 5) : full;
}
/** The four states of an offer in words. */
export function offerStatus(offer, today = bogotaToday()) {
  if (offer.status === "ACTIVE") return { tone: "active", label: `Activa (hasta ${offerDay(offer.endsOn, today)})`, detail: null };
  if (offer.status === "SCHEDULED") return { tone: "scheduled", label: `Programada (desde ${offerDay(offer.startsOn, today)})`, detail: null };
  if (offer.status === "EXPIRED") return { tone: "expired", label: "Vencida", detail: `Terminó el ${offerDay(offer.endsOn, today)}. Cambia las fechas para usarla de nuevo.` };
  return { tone: "paused", label: "En pausa: el precio de lista es igual o menor que la oferta",
    detail: `No se borró: volverá a aplicar si subes el precio de lista por encima de ${formatPesos(offer.price)} y sigue en fecha (hasta el ${offerDay(offer.endsOn, today)}).` };
}
/** The offer a new list price would pause: the active one now, or the scheduled one when it starts. Null: none (or it already was). */
export function offerPausedBy(variant, nextPrice) {
  const offer = variant.offer;
  return offer && digits(nextPrice) && (offer.status === "ACTIVE" || offer.status === "SCHEDULED") && BigInt(nextPrice) <= BigInt(offer.price) ? offer : null;
}
export const pauseWarning = offer => offer.status === "SCHEDULED"
  ? `Con este precio, la oferta programada de ${formatPesos(offer.price)} no aplicará: quedará en pausa.`
  : `Con este precio, la oferta de ${formatPesos(offer.price)} quedará en pausa: se cobrará el precio de lista.`;
/** The offer form → what the API takes, or the errors. The server checks everything again. */
export function offerInput({ price, startsOn, endsOn, listPrice }, today = bogotaToday()) {
  const errors = [], raw = String(price ?? "").trim().replace(/[.\s$]/g, ""), value = /^\d{1,13}$/.test(raw) ? BigInt(raw) : null;
  if (value === null || value <= 0n) errors.push("Escribe el precio de oferta en pesos, mayor que cero.");
  else if (value >= BigInt(listPrice)) errors.push(`La oferta debe ser menor que el precio de lista (${formatPesos(listPrice)}).`);
  if (!isCalendarDay(startsOn)) errors.push("Elige la fecha de inicio.");
  if (!isCalendarDay(endsOn)) errors.push("Elige la fecha de fin.");
  else if (isCalendarDay(startsOn) && endsOn < startsOn) errors.push("La fecha de fin no puede ser anterior a la de inicio.");
  else if (endsOn < today) errors.push("La fecha de fin ya pasó: elige hoy o un día posterior.");
  return errors.length ? { errors, offer: null } : { errors, offer: { price: value.toString(), startsOn, endsOn } };
}

// I-14: the texts of the limit of models per variant («Máximo 30 modelos por variante»).
const modelLimitDetail = max => `Máximo ${max} modelos por variante en «También sirve para», contando los de «Todas sirven también para». No se creó nada: quita algunos.`;
const fullDetail = (max, count) => count > 1 ? `Máximo ${max} modelos por variante. ${count} de las variantes elegidas ya tienen ${max} en «También sirve para»: quita uno en cada una antes de agregar otro. No se agregó nada.`
  : `Máximo ${max} modelos por variante. Esta variante ya tiene ${max} en «También sirve para»: quita uno antes de agregar otro.`;

const ERRORS = {
  // C-5: offers.
  OFFER_LIST_PRICE_REQUIRED: { title: "La variante no tiene precio de lista", detail: "Ponle un precio de lista antes de crear la oferta.", action: "reload" },
  OFFER_NOT_BELOW_LIST_PRICE: { title: "La oferta debe ser menor que el precio de lista", detail: "Baja el precio de oferta o recarga el producto si su precio cambió.", action: "reload" },
  OFFER_DATES_INVALID: { title: "Revisa las fechas de la oferta", detail: "La fecha de fin no puede ser anterior a la de inicio.", action: null },
  CATEGORY_NAME_TAKEN: { title: "Ya tienes una categoría con ese nombre", detail: "Usa otro nombre o renombra la que ya existe.", action: null },
  CATEGORY_IN_USE: { title: "La categoría tiene productos", detail: "Cámbialos de categoría antes de eliminarla.", action: null },
  CATEGORY_LIST_CHANGED: { title: "Las categorías cambiaron", detail: "Recarga la lista y vuelve a ordenarla.", action: "reload" },
  CATEGORY_NOT_FOUND: { title: "No encontramos esa categoría", detail: "Recarga la lista de categorías.", action: "reload" },
  PRODUCT_NOT_FOUND: { title: "No encontramos ese producto", detail: "Puede que se haya archivado o agrupado. Recarga la lista.", action: "reload" },
  VARIANT_NOT_FOUND: { title: "No encontramos una de las variantes", detail: "Recarga el producto y vuelve a intentarlo.", action: "reload" },
  SUPPLIER_NOT_FOUND: { title: "No encontramos ese proveedor", detail: "Cierra, vuelve a abrir la acción y elígelo otra vez.", action: null },
  IMAGE_NOT_FOUND: { title: "No encontramos esa foto", detail: "Puede que ya se haya quitado. Recarga el producto.", action: "reload" },
  // I-8a: photos for all the variants.
  // I-8c: the same code for the 8 general photos and the 8 of a variant.
  IMAGE_LIMIT: { title: "Ya tiene 8 fotos", detail: "Quita una antes de subir otra.", action: null },
  IMAGE_LIST_CHANGED: { title: "Las fotos cambiaron", detail: "Otra pestaña las modificó. Recarga el producto y vuelve a ordenarlas.", action: "reload" },
  IMAGE_REQUIRED: { title: "Elige una foto", detail: "No llegó ninguna foto.", action: null },
  IMAGE_INVALID: { title: "Esa foto no sirve", detail: "La foto debe ser JPG, PNG o WebP.", action: null },
  // P-1: the panel reduces the photos, so only a page opened before it (or another program) sends one this heavy.
  IMAGE_TOO_LARGE: { title: "La foto pesa demasiado", detail: "Pesa más de 1,5 MB. Recarga la página y vuelve a elegirla: el panel la reduce antes de subirla.", action: "reload" },
  IMAGE_UPLOAD_FAILED: { title: "No se pudo subir la foto", detail: "Reintenta en un momento: no se guardó nada.", action: "retry" },
  SKU_TAKEN: { title: "Ese SKU ya está en uso", detail: "Cada variante necesita un SKU distinto en tu inventario.", action: null },
  BARCODE_TAKEN: { title: "Ese código de barras ya está en uso", detail: "Otro producto de tu inventario ya lo tiene.", action: null },
  VERSION_CONFLICT: { title: "Los datos cambiaron", detail: "Otra pestaña o persona los modificó. Recarga y revisa antes de seguir.", action: "reload" },
  TERMS_VERSION_CONFLICT: { title: "El precio cambió", detail: "Recarga el producto antes de guardar el precio.", action: "reload" },
  PRICE_VERSION_CONFLICT: { title: "El precio de algunas variantes cambió", detail: "No se aplicó ningún cambio. Recarga el producto y vuelve a intentarlo.", action: "reload" },
  PRICE_REQUIRED: { title: "Algunas variantes no tienen precio", detail: "Un ajuste en pesos o en porcentaje necesita un precio. Usa un precio fijo o quítalas de la selección. No se aplicó ningún cambio.", action: null },
  PRICE_OUT_OF_RANGE: { title: "El ajuste deja algún precio por debajo de cero", detail: "Revisa el ajuste. No se aplicó ningún cambio.", action: null },
  PRODUCT_ARCHIVED: { title: "El producto está archivado", detail: "Ya no admite cambios.", action: "reload" },
  PRODUCT_HAS_STOCK: { title: "El producto tiene existencias", detail: "Déjalas en cero (disponibles, averiadas y en el proveedor) antes de archivarlo.", action: null },
  // F2c-2b: an entry with its cost.
  ENTRY_PRICE_REQUIRED: { title: "Falta el precio de venta", detail: "Este producto no tiene precio. Escríbelo en la entrada: el costo se guarda junto con él. No se registró nada.", action: "reload" },
  ENTRY_PRICE_ALREADY_SET: { title: "Ya tiene precio de venta", detail: "Recarga el producto y registra la entrada solo con su costo. El precio se cambia en la ficha.", action: "reload" },
  ENTRY_AMOUNT_TOO_LARGE: { title: "El valor de la entrada es demasiado grande", detail: "Revisa el costo y la cantidad, o divídela en varias entradas.", action: null },
  // I-12: «Quitar variante» and «Reactivar».
  VARIANT_ARCHIVED: { title: "Esta variante está quitada", detail: "Está archivada: reactívala en «Variantes quitadas» de su producto para cambiarla o venderla.", action: "reload" },
  VARIANT_NOT_ARCHIVED: { title: "Esta variante ya está activa", detail: "Recarga el producto.", action: "reload" },
  LAST_VARIANT: { title: "Es la única variante activa", detail: "No se puede quitar. Si ya no lo vendes, archiva el producto completo.", action: "reload" },
  VARIANT_HAS_STOCK: { title: "La variante tiene existencias", detail: "Déjalas en cero (disponibles, averiadas y en el proveedor) antes de quitarla.", action: "reload" },
  REMOVAL_CHANGED: { title: "La variante cambió", detail: "Alguien la movió o la vendió mientras la revisabas. Revisa de nuevo qué se hará.", action: null },
  CONVERSION_ARCHIVED_WITH_STOCK: { title: "Una variante quitada tiene existencias", detail: "Reactívala y deja sus existencias en cero antes de convertir el producto.", action: null },
  INSUFFICIENT_BUCKET_STOCK: { title: "No hay suficientes unidades en ese estado", detail: "Otra persona o pestaña movió existencias. Recarga y revisa la cantidad.", action: "reload" },
  BUCKET_LIMIT: { title: "La cantidad supera el límite permitido", detail: "Revisa la cantidad.", action: null },
  KIND_NOT_SUPPORTED: { title: "Ese tipo de producto todavía no admite variantes", detail: "Llegará en una fase próxima.", action: null },
  KIND_MISMATCH: { title: "Solo se agrupan productos del mismo tipo", detail: "Revisa la selección.", action: null },
  VARIANT_ALREADY_IN_PRODUCT: { title: "Alguna variante ya pertenece a ese producto", detail: "Quítala de la selección.", action: "reload" },
  VARIANT_NAME_TOO_LONG: { title: "El nombre queda muy largo", detail: "El nombre del producto y sus atributos no pueden pasar de 160 caracteres.", action: null },
  IDEMPOTENCY_CONFLICT: { title: "Esta operación ya se registró con otros datos", detail: "Recarga antes de volver a intentarlo.", action: "reload" },
  // I-5b: phones by IMEI.
  IMEI_TAKEN: { title: "Ese IMEI ya está registrado", detail: "Está en otro equipo de tu inventario. Revisa el número.", action: null },
  SERIAL_TAKEN: { title: "Ese serial ya está registrado", detail: "Está en otro equipo de tu inventario. Revisa el número.", action: null },
  IMEI_REPEATED: { title: "Hay un IMEI repetido en la lista", detail: "Cada equipo lleva su propio IMEI.", action: null },
  SERIAL_REPEATED: { title: "Hay un serial repetido en la lista", detail: "Cada equipo lleva su propio serial.", action: null },
  UNIT_KIND_REQUIRED: { title: "Este producto es por cantidad", detail: "Sus existencias se cargan con una entrada. Para registrar equipos con IMEI, conviértelo a por unidad.", action: "reload" },
  UNITS_REQUIRED: { title: "Elige los equipos", detail: "Esta acción se hace equipo por equipo: elige cuáles.", action: null },
  UNITS_NOT_ALLOWED: { title: "Este producto no lleva equipos", detail: "Solo los productos por unidad se manejan con IMEI.", action: "reload" },
  UNIT_NOT_FOUND: { title: "No encontramos ese equipo", detail: "Recarga la lista de equipos.", action: "reload" },
  UNIT_WRONG_STATE: { title: "Algún equipo cambió de estado", detail: "Recarga la lista de equipos y elige de nuevo.", action: "reload" },
  PRODUCT_ALREADY_UNIT: { title: "El producto ya es por unidad", detail: "Recarga la ficha.", action: "reload" },
  CONVERSION_VARIANTS_MISMATCH: { title: "Las variantes del producto cambiaron", detail: "Recarga la ficha y vuelve a empezar la conversión.", action: "reload" },
  UNITS_COUNT_MISMATCH: { title: "Faltan o sobran IMEI", detail: "Registra un IMEI por cada unidad disponible de cada variante. Si las existencias cambiaron, recarga.", action: "reload" },
  CONVERSION_HAS_DAMAGED: { title: "Hay unidades averiadas o en el proveedor", detail: "Repáralas, recíbelas o dalas de baja (pestaña Existencias) antes de pasar a por unidad.", action: null },
  VARIANT_HAS_OPEN_SALES: { title: "Hay ventas por entregar con este producto", detail: "Entrégalas o cancélalas en Historial antes de pasar a por unidad: al cancelarlas no habría equipo que devolver.", action: null },
  UNIT_TRACKED: { title: "Este producto es por unidad", detail: "Sus existencias cambian al registrar, vender o marcar equipos, no con entradas o salidas.", action: "reload" },
  // I-8b: quick creation and bulk edit.
  // I-10: «También sirve para».
  COMPATIBILITY_LIMIT: { title: "Son demasiadas variantes", detail: "Puedes agregar un modelo a hasta 100 variantes a la vez. Quita algunas y agrega el resto después.", action: null },
  MODEL_NOT_FOUND: { title: "No encontramos ese modelo", detail: "Búscalo de nuevo en «Agregar modelo».", action: null },
  DEVICE_RETIRED: { title: "Ese modelo ya no está en uso", detail: "Elige otro modelo o créalo con otro nombre.", action: null },
  MODEL_LIMIT: { title: "Son demasiados modelos", detail: modelLimitDetail(MODELS_MAX), action: null },
  VARIANT_MODELS_FULL: { title: "Son demasiados modelos", detail: fullDetail(MODELS_MAX, 1), action: null },
  COMPATIBILITY_NOT_FOUND: { title: "La variante ya no tiene ese modelo", detail: "Recarga la ficha para ver la lista actual.", action: "reload" },
  // I-12 (contract 9.21): the detail names the variants when the API says them (ownModelDetail).
  COMPATIBILITY_OWN_MODEL: { title: "Esta variante ya es de ese modelo; no hace falta agregarlo", detail: "Quítalo de «También sirve para». No se guardó nada.", action: null },
  VARIANT_LIMIT: { title: "Son demasiadas variantes", detail: "Puedes crear hasta 100 variantes a la vez. Quita filas o crea el resto después.", action: null },
  VARIANT_REPEATED: { title: "Dos variantes quedan con el mismo nombre", detail: "Cambia sus atributos o quita una. Si agregas a un producto, puede que ya tenga ese diseño.", action: null },
  SKU_REPEATED: { title: "Hay un SKU repetido en la lista", detail: "Cada variante necesita un SKU distinto. Las filas repetidas están marcadas.", action: null },
  BARCODE_REPEATED: { title: "Hay un código de barras repetido en la lista", detail: "Cada variante lleva su propio código de barras.", action: null },
  STOCK_NOT_ALLOWED: { title: "Este tipo de producto no lleva ese stock", detail: "Los celulares se registran por IMEI y los servicios no tienen existencias ni stock mínimo.", action: null },
  // F4-3: spare parts.
  SECTION_MISMATCH: { title: "Hay repuestos y productos en la selección", detail: "Solo se agrupan referencias de la misma sección. Pasa primero una de ellas a la otra sección.", action: null },
  SECTION_SAME: { title: "Ya está en esa sección", detail: "Otra pestaña lo movió. Recarga la ficha.", action: "reload" },
  PART_KIND: { title: "Un repuesto se maneja por cantidad", detail: "Un celular con IMEI o un servicio no pueden ser repuestos.", action: null },
  PART_REQUIRED: { title: "Ya no es un repuesto", detail: "Otra pestaña lo pasó a Inventario. Recarga la ficha.", action: "reload" },
  PRODUCT_MOVE_CONFIRM: { title: "Revisa antes de pasarlo", detail: "Este producto ya se usó. Lee el aviso y confirma.", action: null },
  COST_REQUIRED: { title: "Falta el costo", detail: "Las variantes con stock inicial necesitan su costo (puede ser 0). Escríbelo o deja el stock inicial en 0.", action: null },
  COST_NEEDS_PRICE: { title: "Algunas variantes no tienen precio", detail: "El costo necesita un precio de venta: pon también un precio fijo. No se aplicó ningún cambio.", action: null },
  INVALID_INVENTORY_INPUT: { title: "Revisa los datos", detail: "Algún campo no es válido.", action: null },
  INVENTORY_UNAVAILABLE: { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" },
};
/** I-8a: what deleting a photo would do; the server counts it. */
export function photoImpactText(impact) {
  if (!object(impact) || !int(impact.variantsWithoutPhoto) || impact.variantsWithoutPhoto === 0) return "Ninguna variante se queda sin foto.";
  const n = impact.variantsWithoutPhoto, leaving = int(impact.variantsLeavingStore) ? impact.variantsLeavingStore : 0;
  const without = n === 1 ? "1 variante se queda sin foto" : `${n} variantes se quedan sin foto`;
  if (impact.referenceLeavesStore === true) return `${without} y el producto sale de la tienda.`;
  if (leaving > 0) return `${without}; ${leaving === 1 ? "1 sale" : `${leaving} salen`} de la tienda.`;
  return `${without}.`;
}
/** I-8a: the photo the store shows on the card, as the server chose it. An API before I-8a: the general one or the first variant with a photo. */
export function cardPhoto(product) {
  if (product.cardImage) return { imageUrl: product.cardImage.imageUrl, source: product.cardImage.source };
  const general = product.images?.[0]?.imageUrl ?? product.primaryImage?.imageUrl ?? null;
  if (general) return { imageUrl: general, source: "GENERAL" };
  const variant = product.variants.find(item => item.imageUrl)?.imageUrl ?? null;
  return variant ? { imageUrl: variant, source: "VARIANT" } : null;
}
/** I-12: «Forro · IP 14 Pro» ya es de Apple iPhone 14 Pro. Quítalo de su «También sirve para». No se guardó nada. */
export function ownModelDetail(details) {
  const rows = Array.isArray(details?.variants) ? details.variants.filter(row => object(row) && typeof row.name === "string" && typeof row.model === "string") : [];
  if (!rows.length) return ERRORS.COMPATIBILITY_OWN_MODEL.detail;
  const count = int(details.count) ? details.count : rows.length, shown = rows.slice(0, 3).map(row => `«${row.name}» ya es de ${row.model}`).join("; ");
  return `${shown}${count > 3 ? ` y ${count - 3} más` : ""}. Quítalo de su «También sirve para». No se guardó nada.`;
}
/**
 * Failure of an inventory action, never a raw code. The published movements route answers 409 without a code when the
 * movement exceeds the stock.
 */
export function inventoryFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  // I-9: the limit the API answers with (100; 50 with an API before I-9, while it is published).
  const max = error?.details?.max;
  if (status !== null && error.code === "VARIANT_LIMIT" && Number.isInteger(max)) return { ...ERRORS.VARIANT_LIMIT, detail: `Puedes crear hasta ${max} variantes a la vez. Quita filas o crea el resto después.` };
  if (status !== null && error.code === "COMPATIBILITY_OWN_MODEL") return { ...ERRORS.COMPATIBILITY_OWN_MODEL, detail: ownModelDetail(error.details) };
  // I-14: the limit the API answers with (30; 10 before I-14), and from the ficha the variants that are full.
  if (status !== null && error.code === "MODEL_LIMIT" && Number.isInteger(max)) return { ...ERRORS.MODEL_LIMIT, detail: modelLimitDetail(max) };
  if (status !== null && error.code === "VARIANT_MODELS_FULL") return { ...ERRORS.VARIANT_MODELS_FULL, detail: fullDetail(Number.isInteger(max) ? max : MODELS_MAX, Array.isArray(error.details?.itemIds) ? error.details.itemIds.length : 1) };
  if (status !== null && ERRORS[error.code]) return { ...ERRORS[error.code] };
  if (status === 409 && !error.code) return { title: "El movimiento no cabe en las existencias", detail: "Una salida no puede dejar el stock por debajo de cero. Revisa la cantidad o recarga las existencias.", action: "reload" };
  if (status === 400) return { title: "Revisa los datos", detail: "Algún campo no es válido.", action: null };
  return describeFailure(error);
}
