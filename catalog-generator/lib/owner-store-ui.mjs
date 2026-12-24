// Catálogo, C-6 (docs/catalog-contract.md, 4.6, 4.7b and 5): reply validators and texts of the store screen. The server decides what is
// shown, its price and its state; here they are only put in words. Money stays as strings of digits.
import { formatPesos } from "./pos-ui.mjs";
import { inventoryFailure, offerDay } from "./inventory-v2-ui.mjs";

const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const int = value => Number.isSafeInteger(value) && value >= 0;
const optional = value => value === null || text(value);
const digits = value => text(value) && /^[0-9]+$/.test(value);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const STORE_FILTERS = ["all", "visible", "hidden", "noPhoto", "noPrice", "offer"];
const REASONS = ["ARCHIVED", "HIDDEN", "SERVICE", "INTERNAL_USE", "CATEGORY_HIDDEN", "NO_PRICE", "NO_PHOTO"];
const PROFILE = ["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "themePreset", "layoutPreset", "archivedAt"];

function parseStoreRow(raw) {
  if (!object(raw) || ![raw.id, raw.publicId, raw.name, raw.slug, raw.template].every(text) || !PROFILE.every(key => optional(raw[key])) || typeof raw.published !== "boolean" || !Array.isArray(raw.missing)) invalid("la tienda");
  // M-1: `template` is the one an older panel can show; the store has the design with its own brand.
  return { ...raw, ...(raw.designTemplate === "TECNOLOGICA" ? { template: "TECNOLOGICA" } : {}), missing: raw.missing.filter(code => code === "NAME" || code === "WHATSAPP") };
}
/** GET /store → the only store of the account, or null. */
export function parseOwnerStore(value) {
  if (!object(value?.result) || value.result.store === undefined) invalid("la tienda");
  return value.result.store === null ? null : parseStoreRow(value.result.store);
}
/** POST /store and PUT /store/publication. */
export const parseSavedStore = value => parseStoreRow(value?.result?.result?.store);

function parseRow(raw) {
  if (!object(raw) || !text(raw.id) || !text(raw.name) || !(raw.category === null || (object(raw.category) && text(raw.category.id) && text(raw.category.name))) || !optional(raw.imageUrl) || typeof raw.featured !== "boolean"
    || !object(raw.store) || typeof raw.store.visible !== "boolean" || !Array.isArray(raw.store.reasons) || ![raw.variantCount, raw.visibleVariants, raw.offerVariants, raw.lowVariants, raw.outVariants].every(int) || !["AVAILABLE", "LOW", "OUT"].includes(raw.availability)
    || !(raw.price === null || (object(raw.price) && digits(raw.price.min) && digits(raw.price.max) && (raw.price.listPrice === null || digits(raw.price.listPrice)) && optional(raw.price.offerEndsOn)))) invalid("un producto");
  return { id: raw.id, name: raw.name, category: raw.category, imageUrl: raw.imageUrl, featured: raw.featured, store: { visible: raw.store.visible, reasons: raw.store.reasons.filter(reason => REASONS.includes(reason)) },
    variantCount: raw.variantCount, visibleVariants: raw.visibleVariants, offerVariants: raw.offerVariants, lowVariants: raw.lowVariants, outVariants: raw.outVariants, availability: raw.availability, price: raw.price };
}
const COUNTS = ["all", "visible", "hidden", "noPhoto", "noPrice", "offer", "featured"];
export function parseStoreProducts(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.products) || !object(result.counts) || !COUNTS.every(key => int(result.counts[key])) || !int(result.total) || typeof result.hasMore !== "boolean") invalid("los productos de la tienda");
  return { counts: Object.fromEntries(COUNTS.map(key => [key, result.counts[key]])), products: result.products.map(parseRow), total: result.total, hasMore: result.hasMore };
}
export function parseFeatured(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.products) || !int(result.limit) || !int(result.minimum)) invalid("los destacados");
  return { products: result.products.map(parseRow), limit: result.limit, minimum: result.minimum };
}
/** GET /store/categories, and the same list inside the answer of its PUT. */
export function parseStoreCategories(value) {
  const result = object(value?.result?.result) ? value.result.result : value?.result;
  if (!object(result) || !Array.isArray(result.categories) || !object(result.withoutCategory) || !int(result.withoutCategory.productCount) || !int(result.withoutCategory.visibleCount)) invalid("las categorías de la tienda");
  return { withoutCategory: result.withoutCategory, categories: result.categories.map(row => {
    if (!object(row) || !text(row.id) || !text(row.name) || typeof row.hidden !== "boolean" || !int(row.productCount) || !int(row.visibleCount)) invalid("una categoría");
    return { id: row.id, name: row.name, hidden: row.hidden, productCount: row.productCount, visibleCount: row.visibleCount };
  }) };
}

// ---- Texts of a row ----
const pesos = value => formatPesos(value);
/** «$ 25.000 – 45.000», as in the design: the sign once. */
export function storePrice(row, today) {
  if (!row.price) return { main: null, list: null, detail: null };
  const { min, max, listPrice, offerEndsOn } = row.price;
  if (min !== max) return { main: `${pesos(min)} – ${pesos(max).replace(/^\$\s*/, "")}`, list: null, detail: row.offerVariants ? `${plural(row.offerVariants, "variante", "variantes")} en oferta` : null };
  return { main: pesos(min), list: listPrice ? pesos(listPrice) : null, detail: listPrice && offerEndsOn ? `hasta ${offerDay(offerEndsOn, today)}` : null };
}
/** «Accesorios · 4 variantes en tienda». */
export function rowDetail(row) {
  const variants = row.store.visible && row.visibleVariants < row.variantCount ? `${row.visibleVariants} de ${row.variantCount} variantes en tienda` : row.variantCount > 1 ? `${row.variantCount} variantes${row.store.visible ? " en tienda" : ""}` : null;
  return [row.category?.name ?? "Sin categoría", variants].filter(Boolean).join(" · ");
}
const AVAILABILITY = { AVAILABLE: { tone: "ok", label: "Disponible" }, LOW: { tone: "low", label: "Últimas unidades" }, OUT: { tone: "out", label: "Agotado" } };
/** The card of the store shows the best state of its variants; under it, what some of them say. */
export function clientView(row) {
  const view = AVAILABILITY[row.availability];
  const detail = row.availability === "OUT" ? "se puede pedir" : row.availability === "AVAILABLE" && row.lowVariants ? `últimas unidades en ${plural(row.lowVariants, "variante", "variantes")}`
    : row.outVariants ? (row.outVariants === 1 ? "1 variante agotada" : `${row.outVariants} variantes agotadas`) : null;
  return { ...view, detail };
}

// ---- Wizard ----
export const LINK_MAX = 60;
/** What the owner types, as a link: without accents, capitals nor signs. While typing, a hyphen at the end stays. */
export const linkText = (value, typing = false) => { const link = value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, LINK_MAX); return typing ? link : link.replace(/-$/, ""); };
export const linkError = link => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(link) && link.length >= 3 && link.length <= LINK_MAX ? "" : "El enlace necesita al menos 3 letras o números, sin espacios.";
export const missingText = missing => missing.map(code => code === "NAME" ? "el nombre" : "el WhatsApp").join(" y ");

const ERRORS = {
  STORE_EXISTS: { title: "Ya tienes una tienda", detail: "Cada cuenta tiene una sola. Recarga para verla.", action: "reload" },
  STORE_LINK_TAKEN: { title: "Ese enlace ya está en uso", detail: "Elige otro para tu tienda.", action: null },
  STORE_NOT_FOUND: { title: "Todavía no tienes una tienda", detail: "Recarga para crearla.", action: "reload" },
  STORE_INCOMPLETE: { title: "Falta algo para publicar la tienda", detail: "Completa el nombre y el WhatsApp en Ajustes, en «Mi negocio».", action: null },
  FEATURED_LIMIT: { title: "Ya tienes 5 destacados", detail: "Quita uno para destacar otro.", action: "reload" },
  FEATURED_NOT_ALLOWED: { title: "Ese producto no se puede destacar", detail: "Los servicios y los productos archivados no salen en la tienda.", action: "reload" },
  INVALID_STORE_INPUT: { title: "Revisa los datos", detail: "Algún campo no es válido.", action: null },
  INVALID_BRAND: { title: "Revisa los campos marcados", detail: "Algún texto o color no es válido.", action: null },
  BRAND_COLOR_CONTRAST: { title: "Uno de los colores no se leería bien", detail: "Usa el que te sugerimos o elige otro.", action: null },
  BRAND_TARGET_INVALID: { title: "Un botón o la imagen ya no existe", detail: "Elige otra categoría u otra imagen.", action: null },
  BRAND_VERSION_CONFLICT: { title: "La apariencia cambió en otra parte", detail: "Recarga para ver la actual. Lo que escribiste aquí se pierde.", action: "reload" },
  STORE_UNAVAILABLE: { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" },
  // This screen can arrive before its API during a deployment.
  ROUTE_NOT_FOUND: { title: "Esta pantalla se está publicando", detail: "Inténtalo de nuevo en unos minutos.", action: "reload" },
};
/** Failure of the store screen, never a raw code. */
export const storeFailure = error => typeof error?.status === "number" && ERRORS[error.code] ? { ...ERRORS[error.code] } : inventoryFailure(error);
