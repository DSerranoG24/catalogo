import { normalizeCatalogLayout } from "./catalog-layout";
import { isPublicBusiness, number, optionalText, publicBanners, publicRecord, text } from "./public-record";
import { isInventoryStore, normalizeStore } from "./public-store";
import type { PublicCatalog, PublicProduct, Category } from "./api";

export { publicRecord };

function category(v: unknown): v is Category {
  return publicRecord(v) && text(v.id) && text(v.name) && text(v.slug) && optionalText(v.imageUrl) && number(v.position);
}
function product(v: unknown): v is PublicProduct {
  return publicRecord(v) && [v.id, v.name, v.slug].every(text)
    && [v.description, v.brand, v.model, v.categoryId, v.saleEndsAt].every(optionalText)
    && number(v.price) && (v.regularPrice === null || number(v.regularPrice))
    && (v.discountPercent === null || number(v.discountPercent))
    && (v.category === null || (publicRecord(v.category) && text(v.category.id) && text(v.category.name)))
    && Array.isArray(v.images) && v.images.every(i => publicRecord(i) && text(i.id) && text(i.url) && optionalText(i.alt));
}
function baseCatalog(v: unknown): v is Omit<PublicCatalog, "banners" | "featuredProducts"> {
  return publicRecord(v) && Array.isArray(v.categories) && v.categories.every(category)
    && Array.isArray(v.products) && v.products.every(product) && isPublicBusiness(v);
}
export function normalizePublicCatalog(value: unknown): PublicCatalog | null {
  if (!publicRecord(value)) return null;
  if (isInventoryStore(value)) return normalizeStore(value);
  const rawFeatured = value.featuredProducts, rawBanners = value.banners;
  if (!baseCatalog(value)) return null;
  const products = new Map(value.products.map(item => [item.id, item]));
  const selected = new Map<string, PublicProduct>();
  if (Array.isArray(rawFeatured)) for (const entry of rawFeatured) {
    if (!product(entry)) continue;
    const canonical = products.get(entry.id);
    if (canonical && selected.size < 5) selected.set(entry.id, canonical);
  }
  const banners = publicBanners(rawBanners, id => products.has(id), new Set(value.categories.map(item => item.id)));
  return { ...value, layoutPreset: normalizeCatalogLayout(value.layoutPreset), banners, featuredProducts: selected.size >= 3 ? [...selected.values()] : [] };
}
