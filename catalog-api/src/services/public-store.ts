import { InventoryItemCondition, type Prisma } from "@prisma/client";
import { precioVigente, pricedTermsSelect } from "./current-price";
import { attributesOf } from "./inventory-v2";
import { bestAvailability, publicAvailability } from "./public-availability";
import { resolvePublicHighlights } from "./public-catalog-highlights";
import { eligibleVariants, variantExclusions } from "./store-eligibility";
import { cardPhoto, PHOTO_ORDER, variantPhotos } from "./inventory-photos";
import { coverImages, designSummary, hasOwnBrand, publicDesign, type DesignData } from "./store-brand";

/**
 * The public store read from the inventory (docs/catalog-contract.md, 4.1). Every answer is built here field by field: a column
 * added to a query does not reach the store by itself. Never the cost, SKU, barcode, IMEI, supplier nor a number of stock.
 */

const imageSelect = { id: true, storagePath: true, alt: true } as const;
export const storeVariantSelect = {
  // I-12: archivedAt only decides (store-eligibility.ts); no view sends it.
  id: true, condition: true, stock: true, minimumStock: true, archivedAt: true,
  attribute1Name: true, attribute1Value: true, attribute2Name: true, attribute2Value: true, attribute3Name: true, attribute3Value: true,
  commercialTerms: { select: pricedTermsSelect },
  images: { select: imageSelect, orderBy: PHOTO_ORDER },
} satisfies Prisma.InventoryItemSelect;
export const storeReferenceSelect = {
  id: true, name: true, brand: true, description: true, kind: true, internalUse: true, status: true, storeHidden: true, featuredAt: true,
  category: { select: { id: true, name: true, position: true, storeSettings: { select: { hidden: true, position: true } } } },
  // I-8a: the general photos (inventory-photos.ts chooses).
  images: { select: imageSelect, orderBy: PHOTO_ORDER },
} satisfies Prisma.InventoryProductSelect;
export const storeCatalogSelect = {
  id: true, userId: true, publicId: true, name: true, slug: true, description: true, logoUrl: true,
  whatsappPhone: true, whatsappMessage: true, phone: true, address: true, businessHours: true,
  instagramUrl: true, facebookUrl: true, tiktokUrl: true, email: true, mapUrl: true,
  template: true, themePreset: true, layoutPreset: true, designTemplate: true, brand: true, brandVersion: true,
  banners: {
    where: { active: true },
    select: { id: true, imagePath: true, title: true, subtitle: true, linkType: true, linkValue: true, position: true },
    orderBy: [{ position: "asc" }, { id: "asc" }], take: 3,
  },
} satisfies Prisma.CatalogSelect;

/** I-10: the models a variant also fits («También sirve para»), read apart by the repository: names and aliases only. */
export type StoreCompatibleModel = { name: string; labels: string[] };
export type StoreVariant = Prisma.InventoryItemGetPayload<{ select: typeof storeVariantSelect }> & { compatibleModels?: StoreCompatibleModel[] };
export type StoreReference = Prisma.InventoryProductGetPayload<{ select: typeof storeReferenceSelect }>;
export type StoreReferenceWithVariants = StoreReference & { variants: StoreVariant[] };
export type StoreCatalog = Prisma.CatalogGetPayload<{ select: typeof storeCatalogSelect }>;
type StoreImage = { id: string; storagePath: string; alt: string | null };
/** The signed URL of a Storage path; null leaves the image out, as with a file missing in Storage. */
export type SignedUrl = (path: string) => string | null;

/** References without a category (contract 4.6). It is not the id of any row. */
export const OTHER_CATEGORY = { id: "otros", name: "Otros" } as const;

const CONDITION_LABEL: Record<InventoryItemCondition, string | null> = { NEW: null, USED: "Usado", REFURBISHED: "Reacondicionado" };

/** «Negro · Reacondicionado»: the values of its attributes and its condition, unless it is new. Null: nothing tells it apart. */
export function variantLabel(variant: Parameters<typeof attributesOf>[0] & { condition: InventoryItemCondition }) {
  return [...attributesOf(variant).map(attribute => attribute.value.trim()), CONDITION_LABEL[variant.condition]].filter(Boolean).join(" · ") || null;
}
export const orderedName = (referenceName: string, label: string | null) => label ? `${referenceName.trim()} · ${label}` : referenceName.trim();

const categoryOf = (reference: StoreReference) => reference.category ? { id: reference.category.id, name: reference.category.name } : { ...OTHER_CATEGORY };
// I-8c (owner's decision of 10/12/2026): the text of a photo is never typed; it is «product · variant» (the card: the product name).
// A stored alt is ignored, so a renamed product or variant is never described with its old name.
// P-1: `url` is the size the screen shows; `thumbUrl`, only in the page of a product, the small one of its strip of photos.
const imageView = (images: StoreImage[], url: SignedUrl, alt: string, small?: SignedUrl) => images.flatMap(image => { const signed = url(image.storagePath); return signed ? [{ id: image.id, url: signed, alt, ...(small ? { thumbUrl: small(image.storagePath) ?? signed } : {}) }] : []; });

/** The price of an eligible variant. The list price and the last day are only known while the offer is charged. */
export function priceOf(variant: StoreVariant, day: string) {
  const { currentPrice, listPrice, offerApplied, offer } = precioVigente(variant.commercialTerms!, day);
  return { price: currentPrice, listPrice: offerApplied ? listPrice : null, offerEndsOn: offerApplied ? offer!.endsOn : null, offerApplied };
}
const money = (value: bigint | null) => value === null ? null : value.toString();

export function referenceView(reference: StoreReference, variants: StoreVariant[], day: string, url: SignedUrl) {
  const prices = variants.map(variant => priceOf(variant, day));
  const cheapest = prices.reduce((best, price) => price.price < best.price ? price : best);
  const highest = prices.reduce((best, price) => price.price > best.price ? price : best);
  const cover = cardPhoto(reference, variants);
  return {
    id: reference.id, name: reference.name, brand: reference.brand, description: reference.description,
    category: categoryOf(reference),
    images: imageView(cover ? [cover] : [], url, reference.name.trim()),
    featured: reference.featuredAt !== null,
    // listPrice and offerEndsOn are the ones of the cheapest variant, whose price the card shows.
    price: { min: cheapest.price.toString(), max: highest.price.toString(), listPrice: money(cheapest.listPrice), offerEndsOn: cheapest.offerEndsOn },
    hasOffer: prices.some(price => price.offerApplied),
    availability: bestAvailability(variants.map(variant => publicAvailability(variant.stock, variant.minimumStock))),
    variantCount: variants.length,
    // C-6: what the search of the store looks in, besides the name. Never the SKU, the barcode nor the search key of Inventario.
    variantLabels: [...new Set(variants.flatMap(variant => variantLabel(variant) ?? []))],
    // I-10: the names and aliases of the models its variants also fit, for the search. Only names of models.
    modelNames: [...new Set(variants.flatMap(variant => variant.compatibleModels?.flatMap(model => model.labels) ?? []))],
    // Only when there is nothing to choose: the card adds it to the cart directly.
    variantId: variants.length === 1 ? variants[0]!.id : null,
  };
}
function variantView(reference: StoreReference, variant: StoreVariant, day: string, url: SignedUrl, small?: SignedUrl) {
  const price = priceOf(variant, day);
  return {
    id: variant.id, label: variantLabel(variant), images: imageView(variantPhotos(reference, variant).photos, url, orderedName(reference.name, variantLabel(variant)), small),
    price: price.price.toString(), listPrice: money(price.listPrice), offerEndsOn: price.offerEndsOn,
    availability: publicAvailability(variant.stock, variant.minimumStock),
    // I-10: «También sirve para: A37» (the selector of C-9 reads it too). Only the canonical names.
    compatibleModels: variant.compatibleModels?.map(model => model.name) ?? [],
    // C-9b: the same models, each with its names, aliases and brand, for the search of the selector («Samsung A37»), as `modelNames` of the card.
    modelLabels: variant.compatibleModels?.map(({ name, labels }) => ({ name, labels })) ?? [],
  };
}

/** The business and the design of the store. The query already put the data of «Mi negocio» (C-7). */
export function storeView(catalog: StoreCatalog, url: SignedUrl) {
  const { publicId, name, slug, description, logoUrl, whatsappPhone, whatsappMessage, phone, address, businessHours, instagramUrl, facebookUrl, tiktokUrl, email, mapUrl, template, themePreset, layoutPreset } = catalog;
  return { source: "INVENTORY" as const, publicId, name, slug, description, logoUrl: logoUrl ? url(logoUrl) : null, whatsappPhone, whatsappMessage, phone, address, businessHours, instagramUrl, facebookUrl, tiktokUrl, email, mapUrl, template, themePreset, layoutPreset,
    // M-1: the store with its own brand. `template` stays as one that a page before M-1 can show.
    ...(hasOwnBrand(catalog) ? { design: designSummary(catalog) } : {}) };
}

const inStore = (references: StoreReferenceWithVariants[]) => references.flatMap(reference => {
  const variants = eligibleVariants(reference);
  return variants.length ? [{ reference, variants }] : [];
});

type OrderedCategory = { id: string; name: string; position: number; storeSettings: { position: number }[] };
/** The order of the store. Without settings: position 0, then the order of Inventario. */
export const compareStoreCategories = (left: OrderedCategory, right: OrderedCategory) => (left.storeSettings[0]?.position ?? 0) - (right.storeSettings[0]?.position ?? 0)
  || left.position - right.position || left.name.localeCompare(right.name, "es") || (left.id < right.id ? -1 : 1);

/** Only categories with something to show, in the order of the store («Otros» last). */
function categoriesOf(references: StoreReference[]) {
  const categories = [...new Map(references.flatMap(({ category }) => category ? [[category.id, category] as const] : [])).values()];
  categories.sort(compareStoreCategories);
  return [...categories.map(({ id, name }) => ({ id, name })), ...(references.some(reference => !reference.category) ? [{ ...OTHER_CATEGORY }] : [])];
}

/** The files of the whole store: one photo per reference, the banners and the logo. */
export function storePaths(catalog: StoreCatalog, references: StoreReferenceWithVariants[]) {
  return [
    ...inStore(references).flatMap(({ reference, variants }) => cardPhoto(reference, variants)?.storagePath ?? []),
    ...catalog.banners.map(banner => banner.imagePath),
    ...(catalog.logoUrl ? [catalog.logoUrl] : []),
  ];
}

/** `data`: what the sales say, only read for a store with its own brand (M-1). */
export function storePage(catalog: StoreCatalog, references: StoreReferenceWithVariants[], day: string, url: SignedUrl, data: DesignData | null = null) {
  const shown = inStore(references);
  const categories = categoriesOf(shown.map(({ reference }) => reference));
  const products = shown.map(({ reference, variants }) => referenceView(reference, variants, day, url));
  // The last highlighted first; at most 5, and none below 3 (the rule of the store so far).
  const featured = shown.flatMap(({ reference }) => reference.featuredAt ? [{ id: reference.id, at: reference.featuredAt.getTime() }] : [])
    .sort((left, right) => right.at - left.at).slice(0, 5);
  const { banners } = resolvePublicHighlights(products, categories, catalog.banners);
  return {
    ...storeView(catalog, url), ...(data && hasOwnBrand(catalog) ? { design: publicDesign(catalog, data, coverImages(catalog, url)) } : {}), categories, products,
    featuredProductIds: featured.length >= 3 ? featured.map(({ id }) => id) : [],
    banners: banners.flatMap(({ id, imagePath, title, subtitle, linkType, linkValue, position }) => { const imageUrl = url(imagePath); return imageUrl ? [{ id, title, subtitle, linkType, linkValue, position, imageUrl }] : []; }),
  };
}

/** The files of the page of a product: its cover (C-10: no variant shows the general photos when all have their own), the ones of each variant and the logo. */
export function productPaths(catalog: StoreCatalog, reference: StoreReferenceWithVariants) {
  const variants = eligibleVariants(reference), cover = cardPhoto(reference, variants);
  return [
    ...(cover ? [cover.storagePath] : []),
    ...variants.flatMap(variant => variantPhotos(reference, variant).photos.map(image => image.storagePath)),
    ...(catalog.logoUrl ? [catalog.logoUrl] : []),
  ];
}
/** The reference with its eligible variants. Null: it is not in the store. */
export function productPage(reference: StoreReferenceWithVariants, day: string, url: SignedUrl, small?: SignedUrl) {
  const variants = eligibleVariants(reference);
  if (!variants.length) return null;
  return { ...referenceView(reference, variants, day, url), variants: variants.map(variant => variantView(reference, variant, day, url, small)) };
}

// ---- Cart and orders ----

export type VariantCartItem = { inventoryItemId: string; quantity: number; unitPrice?: string | undefined };
export type CartVariant = StoreVariant & { product: StoreReference };
const MAX_MONEY = 9_223_372_036_854_775_807n;

/** A cart that cannot be ordered as it is. The message is for the buyer; `quote` has the prices of now and `inventoryItemIds` what to take out. */
export class StoreCartError extends Error {
  constructor(readonly code: "VARIANT_NOT_FOUND" | "VARIANT_UNAVAILABLE" | "PRICE_CHANGED" | "STORE_UPDATED", readonly status: 404 | 409, message: string,
    readonly detail: { quote?: object; inventoryItemIds?: string[] } = {}) { super(message); }
}
/** The cart has lines of the other source of the store (contract, D18): a page opened before the change. */
export const storeUpdated = () => new StoreCartError("STORE_UPDATED", 409, "La tienda se actualizó. Recarga la página y vuelve a agregar los productos.");

/** Each line at the price of `day`. `variants` are the ones of the owner of the store: any other is not found. */
export function resolveVariantCart(items: VariantCartItem[], variants: CartVariant[], day: string) {
  const byId = new Map(variants.map(variant => [variant.id, variant]));
  const missing = items.filter(item => !byId.has(item.inventoryItemId)).map(item => item.inventoryItemId);
  if (missing.length) throw new StoreCartError("VARIANT_NOT_FOUND", 404, "Uno o más productos no existen en esta tienda. Retíralos del carrito para continuar.", { inventoryItemIds: missing });
  return items.map(({ inventoryItemId, quantity, unitPrice }) => {
    const variant = byId.get(inventoryItemId)!, reference = variant.product;
    if (variantExclusions(reference, variant).length) return { inventoryItemId, quantity, sale: null };
    const { price, offerApplied } = priceOf(variant, day);
    return { inventoryItemId, quantity, sale: { variant, reference, price, offerApplied, subtotal: price * BigInt(quantity), priceChanged: unitPrice !== undefined && BigInt(unitPrice) !== price } };
  });
}
export type ResolvedCart = ReturnType<typeof resolveVariantCart>;
const cartTotal = (cart: ResolvedCart) => cart.reduce((sum, line) => sum + (line.sale?.subtotal ?? 0n), 0n);

export const cartPaths = (cart: ResolvedCart) => cart.flatMap(({ sale }) => sale ? variantPhotos(sale.reference, sale.variant).photos.slice(0, 1).map(image => image.storagePath) : []);

export function cartQuoteView(cart: ResolvedCart, day: string, url: SignedUrl) {
  return {
    available: cart.every(line => line.sale !== null), priceChanged: cart.some(line => line.sale?.priceChanged === true), total: cartTotal(cart).toString(),
    lines: cart.map(({ inventoryItemId, quantity, sale }) => {
      if (!sale) return { inventoryItemId, quantity, priceChanged: false, subtotal: null, variant: null };
      const view = variantView(sale.reference, sale.variant, day, url);
      return { inventoryItemId, quantity, priceChanged: sale.priceChanged, subtotal: sale.subtotal.toString(),
        variant: { ...view, images: view.images.slice(0, 1), productId: sale.reference.id, name: orderedName(sale.reference.name, view.label), category: categoryOf(sale.reference) } };
    }),
  };
}
const noImages: SignedUrl = () => null;

/** The price the buyer saw is not the one of now: the answer brings the new one, and the buyer confirms it. */
export function assertSeenPrices(cart: ResolvedCart, day: string, url: SignedUrl = noImages) {
  if (cart.some(line => line.sale?.priceChanged)) throw new StoreCartError("PRICE_CHANGED", 409, "El precio de uno o más productos cambió. Revisa los precios nuevos y confírmalos para continuar.", { quote: cartQuoteView(cart, day, url) });
}

/** The lines of the order: the variant, its reference, its name and the price charged, copied. It neither reserves nor moves stock. */
export function variantOrder(cart: ResolvedCart, day: string) {
  const unavailable = cart.filter(line => !line.sale).map(line => line.inventoryItemId);
  if (unavailable.length) throw new StoreCartError("VARIANT_UNAVAILABLE", 409, "Uno o más productos ya no están disponibles. Retíralos del carrito para continuar.", { quote: cartQuoteView(cart, day, noImages), inventoryItemIds: unavailable });
  assertSeenPrices(cart, day);
  const total = cartTotal(cart);
  if (total > MAX_MONEY) throw new Error("ORDER_TOTAL_INVALID");
  return { total, items: cart.map(({ quantity, sale }) => {
    const { variant, reference, price, subtotal, offerApplied } = sale!, label = variantLabel(variant);
    return { inventoryItemId: variant.id, productRefId: reference.id, variantLabel: label, productName: orderedName(reference.name, label), quantity, unitPrice: price, subtotal, offerApplied };
  }) };
}
