import { findCatalogsByUser, updateCatalog } from "../repositories/catalog.repository";
import { datosDelNegocio, withBusiness } from "../repositories/business-profile.repository";
import { createThumbnailSignedUrls } from "./storage.service";

type CatalogTemplate = string;

export function toPersistedTemplate(template?: CatalogTemplate): string | undefined {
  if (!template) return undefined;
  if (template === "TECH") return "GRID";
  if (template === "FASHION") return "EDITORIAL";
  if (template === "BEAUTY") return "BOUTIQUE";
  return template;
}

export async function getCatalogsService(userId: string) {
  const catalogs = await findCatalogsByUser(userId);
  if (!catalogs.length) return catalogs;
  const business = await datosDelNegocio(userId);
  return catalogs.map(catalog => withBusiness(catalog, business));
}

export async function updateCatalogService(
  id: string,
  userId: string,
  data: {
    name?: string;
    slug?: string;
    description?: string | null;
    nit?: string | null;
    quotationTerms?: string | null;
    whatsappMessage?: string | null;
    logoUrl?: string | null;
    active?: boolean;
    whatsappPhone?: string | null;
    phone?: string | null;
    address?: string | null;
    businessHours?: string | null;
    instagramUrl?: string | null;
    facebookUrl?: string | null;
    tiktokUrl?: string | null;
    email?: string | null;
    mapUrl?: string | null;
    template?: CatalogTemplate;
    themePreset?: string | null;
    layoutPreset?: string | null;
  }
) {
  return updateCatalog(id, userId, { ...data, template: toPersistedTemplate(data.template) });
}

export async function signCatalogLogo<T extends { logoUrl: string | null }>(catalog: T) {
  return { ...catalog, logoUrl: catalog.logoUrl ? (await createThumbnailSignedUrls([catalog.logoUrl])).get(catalog.logoUrl) ?? null : null };
}

