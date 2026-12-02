// Inventario v2, I-3 (docs/inventory-v2-contract.md section 9.3): pure rules and reply validators of the Inventario page.
// Money stays as strings of digits; arithmetic is BigInt. Figures (totals, values) come from the server.
import { describeFailure } from "./sales-ui.mjs";
import { formatPesos } from "./pos-ui.mjs";
import { formatCopCompact } from "./dashboard-ui.mjs";

const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };
const digits = value => typeof value === "string" && /^[0-9]+$/.test(value);
const int = value => Number.isSafeInteger(value);
const text = value => typeof value === "string";
const nullable = (value, check) => value === null || check(value);
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export const CONDITIONS = { NEW: "Nuevo", USED: "Usado", REFURBISHED: "Reacondicionado" };
export const KINDS = { QUANTITY: "Por cantidad", UNIT: "Por unidad", SERVICE: "Servicio" };

function parseVariant(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || !text(raw.sku) || !nullable(raw.barcode, text) || !Array.isArray(raw.attributes)
    || !raw.attributes.every(pair => object(pair) && text(pair.name) && text(pair.value)) || !(raw.condition in CONDITIONS) || !int(raw.warrantyDays)
    || !int(raw.stock) || !int(raw.minimumStock) || !int(raw.dataVersion) || !int(raw.stockVersion) || !nullable(raw.price, digits) || !nullable(raw.cost, digits)
    || !nullable(raw.termsVersion, int) || !(raw.imageUrl === undefined || nullable(raw.imageUrl, text))) invalid("una variante");
  return { id: raw.id, productId: raw.productId, name: raw.name, sku: raw.sku, barcode: raw.barcode, attributes: raw.attributes.map(pair => ({ name: pair.name, value: pair.value })),
    condition: raw.condition, warrantyDays: raw.warrantyDays, stock: raw.stock, minimumStock: raw.minimumStock, dataVersion: raw.dataVersion, stockVersion: raw.stockVersion,
    price: raw.price, cost: raw.cost, termsVersion: raw.termsVersion, imageUrl: raw.imageUrl ?? null };
}
export function parseProduct(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || !(raw.kind in KINDS) || !["ACTIVE", "ARCHIVED"].includes(raw.status) || !int(raw.version)
    || !nullable(raw.brand, text) || !nullable(raw.description, text) || !nullable(raw.category, value => object(value) && text(value.id) && text(value.name))
    || !nullable(raw.primaryImage, value => object(value) && text(value.id)) || !object(raw.summary) || !Array.isArray(raw.variants)) invalid("un producto");
  const summary = raw.summary;
  if (!int(summary.variantCount) || !int(summary.stock) || !nullable(summary.minPrice, digits) || !nullable(summary.maxPrice, digits) || !int(summary.withoutPrice)) invalid("un producto");
  return { id: raw.id, name: raw.name, kind: raw.kind, status: raw.status, archivedAt: raw.archivedAt ?? null, version: raw.version, brand: raw.brand, description: raw.description,
    category: raw.category ? { id: raw.category.id, name: raw.category.name } : null,
    primaryImage: raw.primaryImage ? { id: raw.primaryImage.id, imageUrl: text(raw.primaryImage.imageUrl) ? raw.primaryImage.imageUrl : null } : null,
    summary: { variantCount: summary.variantCount, stock: summary.stock, minPrice: summary.minPrice, maxPrice: summary.maxPrice, withoutPrice: summary.withoutPrice },
    variants: raw.variants.map(parseVariant) };
}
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
  return { products: r.products, variants: r.variants, valueAtCost: r.valueAtCost, valueAtPrice: r.valueAtPrice, withoutCost: r.withoutCost, withoutPrice: r.withoutPrice, lowStock: r.lowStock, outOfStock: r.outOfStock };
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
  if (exact !== null && !(object(exact) && text(exact.productId) && text(exact.variantId) && ["SKU", "BARCODE"].includes(exact.matchedBy))) invalid("la búsqueda");
  return { exact: exact ? { productId: exact.productId, variantId: exact.variantId, matchedBy: exact.matchedBy } : null, count: result.products.length };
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
  const tones = product.variants.map(stockTone);
  if (tones.length && tones.every(tone => tone === "out")) return { tone: "out", label: "Agotado" };
  if (tones.some(tone => tone !== "ok")) return { tone: "low", label: "Stock bajo" };
  if (product.summary.withoutPrice > 0) return { tone: "muted", label: "Sin precio" };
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

export const MOVEMENT_LABELS = { IN: "Entrada", OUT: "Salida", ADJUSTMENT: "Ajuste" };
/** A movement of the published history (GET /inventory/items/:id/movements). */
export function parseMovements(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.movements) || !int(result.total)) invalid("los movimientos");
  return { total: result.total, movements: result.movements.map(row => {
    if (!object(row) || !text(row.id) || !(row.type in MOVEMENT_LABELS) || !int(row.quantity) || !int(row.previousStock) || !int(row.resultingStock) || !text(row.reason) || !text(row.createdAt)) invalid("un movimiento");
    return { id: row.id, type: row.type, quantity: row.quantity, previousStock: row.previousStock, resultingStock: row.resultingStock, reason: row.reason, createdAt: row.createdAt };
  }) };
}

const ERRORS = {
  CATEGORY_NAME_TAKEN: { title: "Ya tienes una categoría con ese nombre", detail: "Usa otro nombre o renombra la que ya existe.", action: null },
  CATEGORY_IN_USE: { title: "La categoría tiene productos", detail: "Cámbialos de categoría antes de eliminarla.", action: null },
  CATEGORY_LIST_CHANGED: { title: "Las categorías cambiaron", detail: "Recarga la lista y vuelve a ordenarla.", action: "reload" },
  CATEGORY_NOT_FOUND: { title: "No encontramos esa categoría", detail: "Recarga la lista de categorías.", action: "reload" },
  PRODUCT_NOT_FOUND: { title: "No encontramos ese producto", detail: "Puede que se haya archivado o agrupado. Recarga la lista.", action: "reload" },
  VARIANT_NOT_FOUND: { title: "No encontramos una de las variantes", detail: "Recarga el producto y vuelve a intentarlo.", action: "reload" },
  IMAGE_NOT_FOUND: { title: "Esa foto no es de este producto", detail: "Elige una foto de una de sus variantes.", action: null },
  SKU_TAKEN: { title: "Ese SKU ya está en uso", detail: "Cada variante necesita un SKU distinto en tu inventario.", action: null },
  BARCODE_TAKEN: { title: "Ese código de barras ya está en uso", detail: "Otro producto de tu inventario ya lo tiene.", action: null },
  VERSION_CONFLICT: { title: "Los datos cambiaron", detail: "Otra pestaña o persona los modificó. Recarga y revisa antes de seguir.", action: "reload" },
  TERMS_VERSION_CONFLICT: { title: "El precio cambió", detail: "Recarga el producto antes de guardar el precio.", action: "reload" },
  PRICE_VERSION_CONFLICT: { title: "El precio de algunas variantes cambió", detail: "No se aplicó ningún cambio. Recarga el producto y vuelve a intentarlo.", action: "reload" },
  PRICE_REQUIRED: { title: "Algunas variantes no tienen precio", detail: "Un ajuste en pesos o en porcentaje necesita un precio. Usa un precio fijo o quítalas de la selección. No se aplicó ningún cambio.", action: null },
  PRICE_OUT_OF_RANGE: { title: "El ajuste deja algún precio por debajo de cero", detail: "Revisa el ajuste. No se aplicó ningún cambio.", action: null },
  PRODUCT_ARCHIVED: { title: "El producto está archivado", detail: "Ya no admite cambios.", action: "reload" },
  PRODUCT_HAS_STOCK: { title: "El producto tiene existencias", detail: "Déjalas en cero antes de archivarlo.", action: null },
  KIND_NOT_SUPPORTED: { title: "Ese tipo de producto todavía no admite variantes", detail: "Llegará en una fase próxima.", action: null },
  KIND_MISMATCH: { title: "Solo se agrupan productos del mismo tipo", detail: "Revisa la selección.", action: null },
  VARIANT_ALREADY_IN_PRODUCT: { title: "Alguna variante ya pertenece a ese producto", detail: "Quítala de la selección.", action: "reload" },
  VARIANT_NAME_TOO_LONG: { title: "El nombre queda muy largo", detail: "El nombre del producto y sus atributos no pueden pasar de 160 caracteres.", action: null },
  IDEMPOTENCY_CONFLICT: { title: "Esta operación ya se registró con otros datos", detail: "Recarga antes de volver a intentarlo.", action: "reload" },
  INVALID_INVENTORY_INPUT: { title: "Revisa los datos", detail: "Algún campo no es válido.", action: null },
  INVENTORY_UNAVAILABLE: { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" },
};
/**
 * Failure of an inventory action, never a raw code. The published movements route answers 409 without a code when the
 * movement exceeds the stock.
 */
export function inventoryFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  if (status !== null && ERRORS[error.code]) return { ...ERRORS[error.code] };
  if (status === 409 && !error.code) return { title: "El movimiento no cabe en las existencias", detail: "Una salida no puede dejar el stock por debajo de cero. Revisa la cantidad o recarga las existencias.", action: "reload" };
  if (status === 400) return { title: "Revisa los datos", detail: "Algún campo no es válido.", action: null };
  return describeFailure(error);
}
