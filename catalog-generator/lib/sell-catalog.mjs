// Vender, I-7 (docs/inventory-v2-contract.md 5.1 and 9.8): the product grid by reference. A card is a reference with its photo and price
// range; with several variants it opens chips («diseño · precio · disponible») to pick one with a tap. Money stays as digit strings.
import { formatPesos } from "./pos-ui.mjs";
import { formatCopCompact } from "./dashboard-ui.mjs";
import { parseCurrentPrice } from "./inventory-v2-ui.mjs";

const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const digits = value => typeof value === "string" && /^[0-9]+$/.test(value);
const int = value => Number.isSafeInteger(value);
const KINDS = ["QUANTITY", "UNIT", "SERVICE"];
const CONDITIONS = { NEW: "Nuevo", USED: "Usado", REFURBISHED: "Reacondicionado" };
const label = attributes => Array.isArray(attributes) ? attributes.filter(pair => object(pair) && text(pair.value)).map(pair => pair.value).join(" · ") : "";

function variant(raw, product, stock) {
  if (!object(raw) || !text(raw.id) || !text(raw.sku)) return null;
  // C-5: what is charged today is the price; the list price is shown crossed out next to an offer.
  const listPrice = digits(raw.price) ? raw.price : null, { currentPrice, offerApplied } = parseCurrentPrice(raw, listPrice);
  return { id: raw.id, productId: product.id, name: text(raw.name) ? raw.name : product.name, sku: raw.sku, label: label(raw.attributes), condition: text(raw.condition) ? raw.condition : "NEW",
    price: currentPrice, listPrice, offerApplied, stock: int(stock) ? stock : 0, minimumStock: int(raw.minimumStock) ? raw.minimumStock : 0, kind: product.kind,
    imageUrl: text(raw.imageUrl) ? raw.imageUrl : product.imageUrl,
    // I-10: the models the search found it by («sirve para A37»); [] without a search or before I-10.
    servesFor: Array.isArray(raw.matchedModels) ? raw.matchedModels.filter(text) : [] };
}
// C-10: the photo of the card as the server chose it: the search sends `imageUrl`; the list, `cardImage` (`primaryImage` before I-8a).
const cardUrl = raw => [raw.imageUrl, raw.cardImage?.imageUrl, raw.primaryImage?.imageUrl].find(text) ?? null;
function group(raw, variants) {
  const product = { id: raw.id, name: raw.name, kind: KINDS.includes(raw.kind) ? raw.kind : "QUANTITY", imageUrl: cardUrl(raw),
    categoryId: object(raw.category) && text(raw.category.id) ? raw.category.id : null };
  return { ...product, variants: variants.map(entry => variant(entry, product, entry.stock ?? entry.available)).filter(Boolean) };
}
/** GET /inventory/products (active references): one card per reference. */
export function parseSellProducts(value) {
  const products = value?.result?.products;
  if (!Array.isArray(products)) throw new Error("No se pudo validar la lista de productos.");
  return { groups: products.filter(row => object(row) && text(row.id) && text(row.name) && Array.isArray(row.variants)).map(row => group(row, row.variants)).filter(row => row.variants.length), hasMore: value.result.hasMore === true };
}
/** GET /inventory/search: the references that match (with their matching variants) and an exact code (SKU, barcode, IMEI or serial). */
export function parseSellSearch(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.products)) throw new Error("No se pudo validar la búsqueda.");
  const exact = object(result.exact) && text(result.exact.productId) && text(result.exact.variantId) ? { productId: result.exact.productId, variantId: result.exact.variantId, matchedBy: result.exact.matchedBy,
    unitId: text(result.exact.unitId) ? result.exact.unitId : null } : null;
  return { exact, groups: result.products.filter(row => object(row) && text(row.id) && text(row.name) && Array.isArray(row.variants)).map(row => group(row, row.variants)).filter(row => row.variants.length) };
}
/** An API before I-7 (GET /inventory/items only): each item is a card of one variant, as before. */
export function groupsFromItems(items) {
  return items.map(item => ({ id: item.id, name: item.name, kind: item.kind ?? "QUANTITY", imageUrl: item.imageUrl ?? null, categoryId: null,
    variants: [{ ...item, productId: item.id, label: "", condition: "NEW", kind: item.kind ?? "QUANTITY", imageUrl: item.imageUrl ?? null, servesFor: [] }] }));
}
/** I-10: the models the search found the card by, once each. */
export const groupServesFor = group => [...new Set(group.variants.flatMap(variant => variant.servesFor ?? []))];
/** «$ 25.000», «$ 25.000 – 45.000», «$ 1,2 – 1,5 M» or «Sin precio». */
export function groupPrice(group) {
  const prices = group.variants.map(v => v.price).filter(Boolean).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!prices.length) return null;
  const low = prices[0].toString(), high = prices.at(-1).toString();
  if (low === high) return formatPesos(low);
  if (prices.at(-1) >= 1000000n) return `${formatCopCompact(low).replace(/\sM$/, "")} – ${formatCopCompact(high).replace(/^\$\s/, "")}`;
  return `${formatPesos(low)} – ${formatPesos(high).replace(/^\$\s/, "")}`;
}
/** A variant's chip: «Mármol negro · $ 35.000 · 2» (a phone also says its condition when not new). */
export function chipText(variant) {
  return [variant.label || variant.name, variant.kind === "UNIT" && variant.condition !== "NEW" ? CONDITIONS[variant.condition] : null].filter(Boolean).join(" · ");
}
/** Every variant of the cards, for the stock facts of the ticket. */
export const variantsOf = groups => groups.flatMap(row => row.variants);
/** After a sale: the confirmed lines lower the stock on screen at once (services have none). */
export function applySoldGroups(groups, lines) {
  const sold = new Map();
  for (const line of lines) sold.set(line.inventoryItemId, (sold.get(line.inventoryItemId) ?? 0) + line.quantity);
  return groups.map(row => row.kind === "SERVICE" ? row : { ...row, variants: row.variants.map(v => sold.has(v.id) ? { ...v, stock: Math.max(v.stock - sold.get(v.id), 0) } : v) });
}
/** GET /inventory/categories → the chips of Vender (the owner's order). */
export function parseSellCategories(value) {
  const list = value?.result?.categories;
  if (!Array.isArray(list)) throw new Error("No se pudo validar las categorías.");
  return list.filter(row => object(row) && text(row.id) && text(row.name)).map(row => ({ id: row.id, name: row.name, icon: text(row.icon) ? row.icon : null }));
}
/**
 * A service's price typed in the ticket: whole pesos from 0 to 1.000.000.000.000 (the server checks it again). Returns the digits or
 * the error to show.
 */
export function servicePrice(input) {
  const raw = String(input ?? "").trim().replace(/[.\s$]/g, "");
  if (!/^\d{1,13}$/.test(raw)) return { error: "Escribe el precio en pesos, sin decimales." };
  const value = BigInt(raw);
  return value > 1000000000000n ? { error: "El precio no puede pasar de $ 1.000.000.000.000." } : { price: value.toString() };
}
