import type { PublicCatalog, PublicCatalogBanner } from "./api";

// Checks shared by the two formats of the public store.
export const publicRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const text = (v: unknown): v is string => typeof v === "string";
export const optionalText = (v: unknown) => v === null || text(v);
export const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function isPublicBusiness(v: unknown): v is Omit<PublicCatalog, "banners" | "featuredProducts" | "categories" | "products"> {
  return publicRecord(v) && [v.publicId, v.name, v.slug].every(text)
    && [v.description, v.logoUrl, v.whatsappPhone, v.whatsappMessage, v.phone, v.address,
      v.businessHours, v.instagramUrl, v.facebookUrl, v.tiktokUrl, v.email, v.mapUrl].every(optionalText)
    && ["TECNOLOGICA", "TECH", "FASHION", "BEAUTY", "GLAMOUR", "EDITORIAL", "GRID", "BOUTIQUE"].includes(String(v.template))
    && (v.themePreset === undefined || optionalText(v.themePreset));
}

function httpUrl(value: unknown): value is string {
  if (!text(value)) return false;
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
}
function banner(v: unknown): v is PublicCatalogBanner {
  return publicRecord(v) && text(v.id) && v.id.length > 0 && text(v.title) && v.title.trim().length > 0 && v.title.length <= 150
    && optionalText(v.subtitle) && (v.subtitle === null || (text(v.subtitle) && v.subtitle.length <= 300))
    && httpUrl(v.imageUrl) && ["PRODUCT", "CATEGORY", "EXTERNAL"].includes(String(v.linkType))
    && text(v.linkValue) && v.linkValue.length > 0 && v.linkValue.length <= 2048
    && number(v.position) && Number.isInteger(v.position) && v.position >= 0 && v.position <= 2;
}
/** Up to 3 valid banners, one per position, whose destination is in the store. */
export function publicBanners(value: unknown, hasProduct: (id: string) => boolean, categoryIds: Set<string>): PublicCatalogBanner[] {
  const banners: PublicCatalogBanner[] = [], seen = new Set<string>(), positions = new Set<number>();
  const candidates = Array.isArray(value) ? value.filter(banner).sort((a, b) => a.position - b.position) : [];
  for (const entry of candidates) {
    if (seen.has(entry.id) || positions.has(entry.position)) continue;
    if (entry.linkType === "PRODUCT" ? !hasProduct(entry.linkValue) : entry.linkType === "CATEGORY" ? !categoryIds.has(entry.linkValue) : !httpUrl(entry.linkValue)) continue;
    seen.add(entry.id); positions.add(entry.position);
    banners.push({ id: entry.id, title: entry.title, subtitle: entry.subtitle, imageUrl: entry.imageUrl, linkType: entry.linkType, linkValue: entry.linkValue, position: entry.position });
    if (banners.length === 3) break;
  }
  return banners;
}
