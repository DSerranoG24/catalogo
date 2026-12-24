import { normalizeCatalogLayout } from "./catalog-layout";
import { isPublicBusiness, optionalText, publicBanners, publicRecord, text } from "./public-record";
import type { PublicAvailability, PublicCatalog, PublicProduct, PublicVariant } from "./api";
import { BRAND_TEMPLATE, normalizeDesign } from "./store-brand.mjs";
import type { CartQuote } from "./public-cart-quote.mjs";

/**
 * The store read from the inventory (C-4). The API says so with `source: "INVENTORY"`; without it, the answer is the previous one
 * (an API not deployed yet, or the switch back). Both become the same `PublicCatalog`: here money arrives as text and a product is a
 * reference, whose variants are chosen in its page and are what the cart keeps.
 */
export const isInventoryStore = (value: unknown) => publicRecord(value) && value.source === "INVENTORY";
/** The references have a UUID; the catalog products, a slug. */
export const isStoreProductId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const money = (value: unknown): value is string => text(value) && /^\d{1,19}$/.test(value);
const day = (value: unknown) => value === null || (text(value) && /^\d{4}-\d{2}-\d{2}$/.test(value));
const availability = (value: unknown): value is PublicAvailability => value === "AVAILABLE" || value === "LOW" || value === "OUT";
const named = (value: unknown): value is { id: string; name: string } => publicRecord(value) && text(value.id) && text(value.name);
const images = (value: unknown): value is PublicProduct["images"] => Array.isArray(value) && value.every(image => publicRecord(image) && text(image.id) && text(image.url) && optionalText(image.alt));

function pricing(price: string, listPrice: string | null, offerEndsOn: string | null) {
  const current = Number(price), regular = listPrice === null ? null : Number(listPrice);
  const onOffer = regular !== null && regular > current;
  return { price: current, regularPrice: onOffer ? regular : null, discountPercent: onOffer ? Math.max(1, Math.round((regular - current) / regular * 100)) : null, saleEndsAt: null, offerEndsOn: onOffer ? offerEndsOn : null };
}
/** C-9b: an API before it sends only the names: the selector searches by them. */
function modelLabels(value: unknown, names: string[]): PublicVariant["modelLabels"] {
  if (!Array.isArray(value)) return names.map(name => ({ name, labels: [name] }));
  return value.flatMap(model => publicRecord(model) && text(model.name) && Array.isArray(model.labels) ? [{ name: model.name, labels: model.labels.filter(text) }] : []);
}
function variant(value: unknown): PublicVariant | null {
  if (!publicRecord(value) || !text(value.id) || !optionalText(value.label) || !images(value.images) || !money(value.price)
    || (value.listPrice !== null && !money(value.listPrice)) || !day(value.offerEndsOn) || !availability(value.availability)) return null;
  const compatibleModels = Array.isArray(value.compatibleModels) ? value.compatibleModels.filter(text) : [];
  return { id: value.id, label: value.label as string | null, images: value.images, availability: value.availability, ...pricing(value.price, value.listPrice, value.offerEndsOn as string | null),
    compatibleModels, modelLabels: modelLabels(value.modelLabels, compatibleModels) };
}
function product(value: unknown): PublicProduct | null {
  if (!publicRecord(value) || !text(value.id) || !text(value.name) || !optionalText(value.brand) || !optionalText(value.description) || !named(value.category) || !images(value.images)
    || !publicRecord(value.price) || !money(value.price.min) || !money(value.price.max) || (value.price.listPrice !== null && !money(value.price.listPrice)) || !day(value.price.offerEndsOn)
    || typeof value.hasOffer !== "boolean" || !availability(value.availability) || !optionalText(value.variantId)) return null;
  return {
    id: value.id, slug: value.id, name: value.name, brand: value.brand as string | null, description: value.description as string | null, model: null,
    categoryId: value.category.id, category: { id: value.category.id, name: value.category.name }, images: value.images, availability: value.availability,
    ...pricing(value.price.min, value.price.listPrice, value.price.offerEndsOn as string | null),
    priceFrom: value.price.min !== value.price.max, hasOffer: value.hasOffer, variantId: value.variantId as string | null,
    // Absent in the detail of a product and with an API before C-6.
    variantLabels: Array.isArray(value.variantLabels) ? value.variantLabels.filter(text) : [],
    // I-10: absent in the detail and with an API before I-10.
    modelNames: Array.isArray(value.modelNames) ? value.modelNames.filter(text) : [],
  };
}

/** The business and the design, without products: what the product page and the cart receive. */
export function normalizeStoreBusiness(value: unknown): PublicCatalog | null {
  if (!isInventoryStore(value) || !isPublicBusiness(value)) return null;
  // M-1: with a design this page does not know, the store has its `template`, as before.
  const design = normalizeDesign(value.design);
  return { ...value, source: "INVENTORY", layoutPreset: normalizeCatalogLayout(value.layoutPreset), categories: [], products: [], featuredProducts: [], banners: [], design: design ?? undefined, ...(design ? { template: BRAND_TEMPLATE } : {}) };
}

export function normalizeStore(value: unknown): PublicCatalog | null {
  const business = normalizeStoreBusiness(value);
  if (!business || !publicRecord(value) || !Array.isArray(value.categories) || !value.categories.every(named) || !Array.isArray(value.products)) return null;
  const products = value.products.map(product);
  if (!products.every(item => item !== null)) return null;
  const byId = new Map(products.map(item => [item.id, item]));
  const featured = Array.isArray(value.featuredProductIds) ? [...new Set(value.featuredProductIds)].flatMap(id => byId.get(id as string) ?? []).slice(0, 5) : [];
  return {
    ...business, products, ...(business.design ? { design: normalizeDesign(value.design, products.map(item => item.id)) ?? undefined } : {}),
    categories: value.categories.map(({ id, name }, position) => ({ id, name, slug: id, imageUrl: null, position })),
    featuredProducts: featured.length >= 3 ? featured : [],
    banners: publicBanners(value.banners, id => byId.has(id), new Set(value.categories.map(({ id }) => id))),
  };
}

export function normalizeStoreProduct(value: unknown): PublicProduct | null {
  const reference = product(value);
  if (!reference || !publicRecord(value) || !Array.isArray(value.variants) || !value.variants.length) return null;
  const variants = value.variants.map(variant);
  return variants.every(item => item !== null) ? { ...reference, variants } : null;
}

/** The one a buyer sees first: with stock if there is any. */
export const initialVariant = (variants: PublicVariant[]) => variants.find(item => item.availability !== "OUT") ?? variants[0]!;
export const variantText = (variants: PublicVariant[], id: string) => { const index = variants.findIndex(item => item.id === id); return variants[index]?.label ?? `Opción ${index + 1}`; };

// ---- Cart ----

type CartItem = { productId: string; quantity: number };
type Request = (body: { items: { inventoryItemId: string; quantity: number }[] }) => Promise<{ quote: unknown }>;
const invalid = () => new Error("No se pudo validar la cotización. Intenta actualizarla.");

/** The quote of the API as the cart uses it: each line with its variant as a product (its link is the one of the reference). */
export function parseStoreQuote(value: unknown, items: CartItem[]): { quote: CartQuote; products: PublicProduct[] } {
  if (!publicRecord(value) || !Array.isArray(value.lines) || value.lines.length !== items.length) throw invalid();
  const products: PublicProduct[] = [];
  const lines = items.map(({ productId, quantity }) => {
    const line: unknown = (value.lines as unknown[]).find(row => publicRecord(row) && row.inventoryItemId === productId);
    if (!publicRecord(line) || line.quantity !== quantity) throw invalid();
    if (line.variant === null) return { productId, quantity, product: null };
    const raw = line.variant, parsed = variant(raw);
    if (!parsed || !publicRecord(raw) || parsed.id !== productId || !text(raw.name) || !text(raw.productId) || !named(raw.category)) throw invalid();
    const row: PublicProduct = { id: parsed.id, images: parsed.images, availability: parsed.availability, price: parsed.price, regularPrice: parsed.regularPrice, discountPercent: parsed.discountPercent, saleEndsAt: null, offerEndsOn: parsed.offerEndsOn, name: raw.name, slug: raw.productId, brand: null, description: null, model: null, categoryId: raw.category.id, category: raw.category };
    products.push(row);
    return { productId, quantity, product: { id: row.id, name: row.name, price: row.price, regularPrice: row.regularPrice, discountPercent: row.discountPercent, saleEndsAt: null, availability: row.availability } };
  });
  const token = JSON.stringify(lines.map(line => [line.productId, line.quantity, line.product?.price ?? null]));
  return { quote: { token, available: lines.every(line => line.product !== null), lines }, products };
}

/** The prices are compared with the ones of the cart on screen, so the quote is asked without them. What is not in the store is left as unavailable. */
export async function requestStoreQuote(request: Request, items: CartItem[]) {
  const ask = async (asked: CartItem[]) => asked.length ? (await request({ items: asked.map(({ productId, quantity }) => ({ inventoryItemId: productId, quantity })) })).quote : { lines: [] };
  try { return parseStoreQuote(await ask(items), items); }
  catch (error) {
    const missing = storeErrorItems(error);
    if (!missing.length) throw error;
    const found = await ask(items.filter(item => !missing.includes(item.productId)));
    if (!publicRecord(found) || !Array.isArray(found.lines)) throw invalid();
    return parseStoreQuote({ lines: [...found.lines, ...items.filter(item => missing.includes(item.productId)).map(item => ({ inventoryItemId: item.productId, quantity: item.quantity, variant: null }))] }, items);
  }
}
function storeErrorItems(error: unknown): string[] {
  const detail = publicRecord(error) && error.code === "VARIANT_NOT_FOUND" ? error.details : null;
  return publicRecord(detail) && Array.isArray(detail.inventoryItemIds) ? detail.inventoryItemIds.filter(text) : [];
}
/** After these the cart asks for the prices and the availability of now. */
export const asksNewQuote = (code: string | undefined) => code === "PRICE_CHANGED" || code === "VARIANT_UNAVAILABLE" || code === "VARIANT_NOT_FOUND" || code?.startsWith("QUOTE_") === true;
