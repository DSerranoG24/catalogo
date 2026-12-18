import type { InventoryProductKind, InventoryProductStatus, Prisma } from "@prisma/client";
import type { PricedTerms } from "./current-price";
import { variantPhotos } from "./inventory-photos";
import { NOT_A_PART } from "./spare-parts";

/**
 * What the store shows (docs/catalog-contract.md, 4.4), in one place: the store, the cart and the orders ask here. Since I-12 a variant
 * archived with «Quitar variante» is out too (ARCHIVED), whatever its reference.
 */
export type StoreExclusion = "ARCHIVED" | "HIDDEN" | "SERVICE" | "INTERNAL_USE" | "CATEGORY_HIDDEN" | "NO_PRICE" | "NO_PHOTO";

type Reference = {
  status: InventoryProductStatus; storeHidden: boolean; kind: InventoryProductKind; internalUse: boolean;
  category: { storeSettings: { hidden: boolean }[] } | null;
  /** I-8a: the general photos of the reference (inventory-photos.ts chooses which ones a variant shows). */
  images: readonly object[];
};
type Variant = { commercialTerms: PricedTerms | null; images: readonly object[]; archivedAt?: Date | null };

/** The reasons of the reference, which leave out all its variants. */
function referenceExclusions(reference: Reference): StoreExclusion[] {
  const reasons: StoreExclusion[] = [];
  if (reference.status === "ARCHIVED") reasons.push("ARCHIVED");
  if (reference.storeHidden) reasons.push("HIDDEN");
  if (reference.kind === "SERVICE") reasons.push("SERVICE");
  if (reference.internalUse) reasons.push("INTERNAL_USE"); // F4-3: a spare part
  if (reference.category?.storeSettings.some(setting => setting.hidden)) reasons.push("CATEGORY_HIDDEN");
  return reasons;
}

/** Every reason why a variant is not in the store, the ones of its reference first. None: it is shown and can be ordered, even without stock. */
export function variantExclusions(reference: Reference, variant: Variant): StoreExclusion[] {
  const reasons = referenceExclusions(reference);
  if (variant.archivedAt && !reasons.includes("ARCHIVED")) reasons.push("ARCHIVED"); // I-12
  // It has a price, whatever the day: an offer is always above 0 (CHECK item_commercial_terms_offer_check). What it costs is precioVigente.
  if (!variant.commercialTerms || variant.commercialTerms.unitSalePrice <= 0n) reasons.push("NO_PRICE");
  if (variantPhotos(reference, variant).source === "NONE") reasons.push("NO_PHOTO");
  return reasons;
}

/** The variants of a reference that the store shows. None: the reference is not in the store. */
export function eligibleVariants<V extends Variant>(reference: Reference & { variants: V[] }): V[] {
  return reference.variants.filter(variant => variantExclusions(reference, variant).length === 0);
}

/**
 * C-5: what the owner reads in Inventario. The reference is in the store with one eligible variant; if not, its reasons are the ones of
 * all its variants, each once. HIDDEN is there whenever the owner hid it.
 */
export function storeState<V extends Variant & { id: string }>(reference: Reference & { variants: V[] }) {
  const variants = new Map(reference.variants.map(variant => { const reasons = variantExclusions(reference, variant); return [variant.id, { eligible: reasons.length === 0, reasons }]; }));
  const visible = [...variants.values()].some(variant => variant.eligible);
  return { store: { visible, reasons: visible ? [] : [...new Set([...referenceExclusions(reference), ...[...variants.values()].flatMap(variant => variant.reasons)])] }, variants };
}

/** The rules of the reference for the database, so the store does not read what it will not show. `variantExclusions` still decides. */
export const visibleReferenceWhere = {
  status: "ACTIVE", storeHidden: false, kind: { not: "SERVICE" }, ...NOT_A_PART,
  OR: [{ categoryId: null }, { category: { storeSettings: { none: { hidden: true } } } }],
} satisfies Prisma.InventoryProductWhereInput;

/** A reference with one eligible variant, for the database: the same rules as `storeState` (test:store-visibility-postgres compares them). */
const inStoreWhere = {
  AND: [visibleReferenceWhere, { OR: [
    { images: { some: {} }, variants: { some: { archivedAt: null, commercialTerms: { is: { unitSalePrice: { gt: 0n } } } } } },
    { variants: { some: { archivedAt: null, commercialTerms: { is: { unitSalePrice: { gt: 0n } } }, images: { some: {} } } } },
  ] }],
} satisfies Prisma.InventoryProductWhereInput;
/** The filters of Inventario. Neither a service nor a spare part goes to the store, so they are in none of them. «missing»: the owner shows it, but something else keeps it out. */
export const storeFilterWhere = {
  visible: inStoreWhere,
  hidden: { kind: { not: "SERVICE" }, ...NOT_A_PART, storeHidden: true },
  missing: { kind: { not: "SERVICE" }, ...NOT_A_PART, storeHidden: false, NOT: inStoreWhere },
} satisfies Record<string, Prisma.InventoryProductWhereInput>;

/**
 * I-8a: what removing photos would do, before and after (the same rules as `storeState`): the variants that would be left without any
 * photo, the ones of them the store shows today (they would leave it) and whether the whole reference would leave the store.
 */
export function photoRemovalImpact<V extends Variant & { id: string }>(before: Reference & { variants: V[] }, after: Reference & { variants: V[] }) {
  const now = storeState(before), next = storeState(after);
  const withoutPhoto = after.variants.filter(variant => variantPhotos(after, variant).source === "NONE" && variantPhotos(before, before.variants.find(other => other.id === variant.id)!).source !== "NONE");
  const leaving = withoutPhoto.filter(variant => now.variants.get(variant.id)?.eligible);
  return { variantsWithoutPhoto: withoutPhoto.length, variantsLeavingStore: leaving.length, referenceLeavesStore: now.store.visible && !next.store.visible };
}
