import type { InventoryProductKind, InventoryProductStatus, Prisma } from "@prisma/client";
import type { PricedTerms } from "./current-price";

/**
 * What the store shows (docs/catalog-contract.md, 4.4), in one place: the store, the cart and the orders ask here. A variant has no
 * archived state of its own: it is active while its reference is.
 */
export type StoreExclusion = "ARCHIVED" | "HIDDEN" | "SERVICE" | "CATEGORY_HIDDEN" | "NO_PRICE" | "NO_PHOTO";

type Reference = {
  status: InventoryProductStatus; storeHidden: boolean; kind: InventoryProductKind;
  category: { storeSettings: { hidden: boolean }[] } | null;
  primaryImage: object | null;
};
type Variant = { commercialTerms: PricedTerms | null; images: readonly object[] };

/** Every reason why a variant is not in the store, the ones of its reference first. None: it is shown and can be ordered, even without stock. */
export function variantExclusions(reference: Reference, variant: Variant): StoreExclusion[] {
  const reasons: StoreExclusion[] = [];
  if (reference.status === "ARCHIVED") reasons.push("ARCHIVED");
  if (reference.storeHidden) reasons.push("HIDDEN");
  if (reference.kind === "SERVICE") reasons.push("SERVICE");
  if (reference.category?.storeSettings.some(setting => setting.hidden)) reasons.push("CATEGORY_HIDDEN");
  // It has a price, whatever the day: an offer is always above 0 (CHECK item_commercial_terms_offer_check). What it costs is precioVigente.
  if (!variant.commercialTerms || variant.commercialTerms.unitSalePrice <= 0n) reasons.push("NO_PRICE");
  if (!variant.images.length && !reference.primaryImage) reasons.push("NO_PHOTO");
  return reasons;
}

/** The variants of a reference that the store shows. None: the reference is not in the store. */
export function eligibleVariants<V extends Variant>(reference: Reference & { variants: V[] }): V[] {
  return reference.variants.filter(variant => variantExclusions(reference, variant).length === 0);
}

/** The rules of the reference for the database, so the store does not read what it will not show. `variantExclusions` still decides. */
export const visibleReferenceWhere = {
  status: "ACTIVE", storeHidden: false, kind: { not: "SERVICE" },
  OR: [{ categoryId: null }, { category: { storeSettings: { none: { hidden: true } } } }],
} satisfies Prisma.InventoryProductWhereInput;
