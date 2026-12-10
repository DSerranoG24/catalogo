/**
 * I-8a (docs/inventory-v2-contract.md, 9.12): the only place that chooses which photos are shown. A reference has general photos
 * (inventory_product_images, up to 8, one main) and each variant may have its own ("InventoryItemImage"). The store, its eligibility,
 * Vender, Inventario and the preview of Catálogo ask here.
 *
 * Every list comes from the database in PHOTO_ORDER: the main one first, then by position and id.
 */
export const PHOTO_ORDER = [{ isPrimary: "desc" as const }, { position: "asc" as const }, { id: "asc" as const }];
/** How many general photos a reference may have (also checked by the database). */
export const GENERAL_PHOTOS_MAX = 8;
/** I-8c (owner's decision of 10/12/2026): how many photos of its own a variant may have. Checked by the API, not the database: a variant
 * that already had more keeps them, and only new uploads are refused. */
export const VARIANT_PHOTOS_MAX = 8;

type WithPhotos<P> = { images: readonly P[] };

/**
 * The photos of a variant: its own ones; without any, the general ones of its reference. They are never mixed.
 * `source` says where they come from (NONE: the variant has no photo and does not go to the store).
 */
export function variantPhotos<P>(reference: WithPhotos<P>, variant: WithPhotos<P>): { photos: P[]; source: "VARIANT" | "GENERAL" | "NONE" } {
  if (variant.images.length) return { photos: [...variant.images], source: "VARIANT" };
  if (reference.images.length) return { photos: [...reference.images], source: "GENERAL" };
  return { photos: [], source: "NONE" };
}
/** The first photo of a variant (its thumbnail in Vender and Inventario). */
export const variantPhoto = <P>(reference: WithPhotos<P>, variant: WithPhotos<P>): P | null => variantPhotos(reference, variant).photos[0] ?? null;

/**
 * The photo of the card of the reference: the main general one; without general photos, the main one of the first variant of the list
 * that has its own. The store passes its eligible variants (so, the first eligible one).
 */
export function cardPhoto<P>(reference: WithPhotos<P>, variants: readonly WithPhotos<P>[]): P | null {
  return reference.images[0] ?? variants.find(variant => variant.images.length)?.images[0] ?? null;
}
