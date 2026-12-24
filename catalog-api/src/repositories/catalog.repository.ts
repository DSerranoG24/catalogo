import { prisma } from "../config/prisma";
import { BUSINESS_FIELDS, datosDelNegocio } from "./business-profile.repository";
import { quotationCatalogFieldsSchema } from "../schemas/catalog.schema";
import { assertCatalogThemeCompatibility } from "../schemas/catalog-theme";
import { assertStoreUpdate } from "../services/owner-store";
import { recordActivity } from "./business-activity";

export async function findCatalogsByUser(userId: string) {
  return prisma.catalog.findMany({
    where: {
      userId,
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}

export async function findCatalogById(
  id: string,
  userId: string
) {
  return prisma.catalog.findFirst({
    where: {
      id,
      userId,
    },
  });
}

const BUSINESS_KEYS = ["name", ...BUSINESS_FIELDS] as const;
/** A page opened before C-7 tries to change here what already lives in «Mi negocio». */
export class BusinessElsewhereError extends Error { constructor() { super("BUSINESS_ELSEWHERE"); } }

export async function updateCatalog(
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
    template?: string;
    themePreset?: string | null;
    layoutPreset?: string | null;
  },
  database = prisma
) {
  const touchesBusiness = [data.active, ...BUSINESS_KEYS.map(key => data[key])].some(value => value !== undefined);
  if (touchesBusiness || data.template !== undefined || data.themePreset !== undefined) {
    return database.$transaction(async (tx) => {
      // Validate the merged pair under the same row lock as its write.
      const rows = await tx.$queryRaw<{ template: string; themePreset: string | null; active: boolean }[]>`
        SELECT template, "themePreset", active FROM catalogs
        WHERE id = ${id} AND "userId" = ${userId} FOR UPDATE
      `;
      const current = rows[0];
      if (!current) return { count: 0 };
      if (data.template !== undefined || data.themePreset !== undefined) assertCatalogThemeCompatibility(
        data.template ?? current.template,
        data.themePreset === undefined ? current.themePreset : data.themePreset
      );
      // M-1: choosing any other template leaves «Tecnología Pro». Its brand stays saved, to come back to it.
      const patch = { ...data, ...(data.template === undefined ? {} : { designTemplate: null }) };
      if (touchesBusiness) {
        const business = await datosDelNegocio(userId, tx);
        if (business.saved) for (const key of BUSINESS_KEYS) {
          // The same data arrive with each change of design of an old page: they are left out. Other data would be saved where nobody reads them.
          if (patch[key] !== undefined && (key === "logoUrl" || (patch[key]?.trim() || null) !== (business[key]?.trim() || null))) throw new BusinessElsewhereError();
          delete patch[key];
        }
        if (data.active !== undefined || data.whatsappPhone !== undefined) assertStoreUpdate({ active: current.active, name: business.name, whatsappPhone: business.whatsappPhone }, patch);
      }
      const updated = await tx.catalog.updateMany({
        where: { id, userId },
        data: { ...patch, ...quotationCatalogFieldsSchema.parse(patch) },
      });
      await recordActivity(tx, userId, "STORE_UPDATED", "STORE", id);
      return updated;
    });
  }
  return database.$transaction(async tx => {
    const updated = await tx.catalog.updateMany({
      where: { id, userId },
      data: { ...data, ...quotationCatalogFieldsSchema.parse(data) },
    });
    if (updated.count) await recordActivity(tx, userId, "STORE_UPDATED", "STORE", id);
    return updated;
  });
}

