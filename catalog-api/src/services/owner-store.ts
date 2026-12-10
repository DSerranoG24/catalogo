import { bestAvailability, publicAvailability } from "./public-availability";
import { compareStoreCategories, priceOf, referenceView, type SignedUrl, type StoreReferenceWithVariants } from "./public-store";
import { eligibleVariants, storeState, type StoreExclusion } from "./store-eligibility";
import { cardPhoto } from "./inventory-photos";

/**
 * What the owner reads in Catálogo (C-6, docs/catalog-contract.md, 4.6 and 5). Nothing is decided here: the store and its prices come
 * from public-store.ts and the reasons from store-eligibility.ts, so this screen cannot say something different from the store.
 */

export const STORE_FILTERS = ["all", "visible", "hidden", "noPhoto", "noPrice", "offer"] as const;
export type StoreFilter = (typeof STORE_FILTERS)[number];
/** The group of a reference: each is in one, so the four figures add up to the total. */
export type StoreGroup = "visible" | "hidden" | "noPhoto" | "noPrice";

/** What the owner hid (the reference or its category) goes first; then the photo and the price. */
export function storeGroup(store: { visible: boolean; reasons: StoreExclusion[] }): StoreGroup {
  if (store.visible) return "visible";
  if (store.reasons.includes("HIDDEN") || store.reasons.includes("CATEGORY_HIDDEN")) return "hidden";
  return store.reasons.includes("NO_PHOTO") ? "noPhoto" : "noPrice";
}

const noUrl: SignedUrl = () => null;
/** Catálogo shows references that are active and are not services: the rest never go to the store. */
export function ownerStoreRow(reference: StoreReferenceWithVariants, day: string) {
  const { store } = storeState(reference), eligible = eligibleVariants(reference);
  // Out of the store, the price it would have: the one of the variants that have one.
  const priced = eligible.length ? eligible : reference.variants.filter(variant => variant.commercialTerms && variant.commercialTerms.unitSalePrice > 0n);
  const view = priced.length ? referenceView(reference, priced, day, noUrl) : null;
  const states = (priced.length ? priced : reference.variants).map(variant => publicAvailability(variant.stock, variant.minimumStock));
  return {
    id: reference.id, name: reference.name, category: reference.category ? { id: reference.category.id, name: reference.category.name } : null,
    // I-8a: the photo of the card in the store; out of the store, the one it would have (any variant with a photo).
    imagePath: cardPhoto(reference, eligible.length ? eligible : reference.variants)?.storagePath ?? null,
    featured: reference.featuredAt !== null, storeHidden: reference.storeHidden, store, group: storeGroup(store),
    variantCount: reference.variants.length, visibleVariants: eligible.length,
    price: view?.price ?? null, offerVariants: priced.filter(variant => priceOf(variant, day).offerApplied).length,
    availability: bestAvailability(states), lowVariants: states.filter(state => state === "LOW").length, outVariants: states.filter(state => state === "OUT").length,
  };
}
export type OwnerStoreRow = ReturnType<typeof ownerStoreRow>;

export const onOffer = (row: OwnerStoreRow) => row.group === "visible" && row.offerVariants > 0;
export const matchesFilter = (row: OwnerStoreRow, filter: StoreFilter) => filter === "all" || (filter === "offer" ? onOffer(row) : row.group === filter);
export function storeCounts(rows: OwnerStoreRow[]) {
  const count = (filter: StoreFilter) => rows.filter(row => matchesFilter(row, filter)).length;
  return { all: rows.length, visible: count("visible"), hidden: count("hidden"), noPhoto: count("noPhoto"), noPrice: count("noPrice"), offer: count("offer"),
    featured: rows.filter(row => row.featured && row.group === "visible").length };
}

type CategoryRow = { id: string; name: string; icon: string | null; position: number; storeSettings: { hidden: boolean; position: number }[] };
/** The categories of the inventory in the order of the store, with what each one shows. */
export function ownerStoreCategories(categories: CategoryRow[], rows: OwnerStoreRow[]) {
  return [...categories].sort(compareStoreCategories).map(category => {
    const own = rows.filter(row => row.category?.id === category.id);
    return { id: category.id, name: category.name, icon: category.icon, hidden: category.storeSettings[0]?.hidden ?? false, productCount: own.length, visibleCount: own.filter(row => row.store.visible).length };
  });
}

/** What a store needs to be public. Until C-7 both are kept in the store itself. */
export type StoreMissing = "NAME" | "WHATSAPP";
export function storeMissing(store: { name: string; whatsappPhone: string | null }): StoreMissing[] {
  return [...(store.name.trim() ? [] : ["NAME" as const]), ...(store.whatsappPhone?.trim() ? [] : ["WHATSAPP" as const])];
}
export class StoreIncompleteError extends Error {
  constructor(readonly missing: StoreMissing[]) { super("STORE_INCOMPLETE"); }
}
export const incompleteMessage = (missing: StoreMissing[]) => `Para publicar la tienda falta ${missing.map(field => field === "NAME" ? "el nombre" : "el WhatsApp").join(" y ")}.`;

type Published = { name: string; whatsappPhone: string | null; active: boolean };
/** An update cannot publish an incomplete store nor leave a public one without what it had. A store already public without WhatsApp stays as it is. */
export function assertStoreUpdate(current: Published, data: Partial<Published>) {
  const next = { name: data.name ?? current.name, whatsappPhone: data.whatsappPhone === undefined ? current.whatsappPhone : data.whatsappPhone, active: data.active ?? current.active };
  if (!next.active) return;
  const before = current.active ? storeMissing(current) : [], missing = storeMissing(next).filter(field => !before.includes(field));
  if (missing.length) throw new StoreIncompleteError(missing);
}
