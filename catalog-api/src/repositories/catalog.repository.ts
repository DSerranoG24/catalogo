import { prisma } from "../config/prisma";
import { BUSINESS_FIELDS, datosDelNegocio, withBusiness } from "./business-profile.repository";
import { quotationCatalogFieldsSchema } from "../schemas/catalog.schema";
import { assertCatalogThemeCompatibility } from "../schemas/catalog-theme";
import { assertStoreUpdate } from "../services/owner-store";
import { resolvePublicHighlights } from "../services/public-catalog-highlights";
import { publicAvailability } from "../services/public-availability";
import { resolvePublicProductPrice } from "../services/public-product-price";
import { pricedTermsSelect } from "../services/current-price";

export async function createCatalog(data: {
  userId: string;
  name: string;
  slug: string;
  description?: string | null;
  nit?: string | null;
  quotationTerms?: string | null;
  whatsappMessage?: string | null;
  whatsappPhone?: string;
  phone?: string;
  address?: string;
  businessHours?: string;
  instagramUrl?: string;
  facebookUrl?: string;
  tiktokUrl?: string;
  email?: string;
  mapUrl?: string;
  template?: string;
  themePreset?: string | null;
  layoutPreset?: string | null;
  active?: boolean;
}, database = prisma) {
  assertCatalogThemeCompatibility(data.template ?? "EDITORIAL", data.themePreset);
  return database.catalog.create({
    data: { ...data, ...quotationCatalogFieldsSchema.parse(data) },
  });
}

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
      const patch = { ...data };
      if (touchesBusiness) {
        const business = await datosDelNegocio(userId, tx);
        if (business.saved) for (const key of BUSINESS_KEYS) {
          // The same data arrive with each change of design of an old page: they are left out. Other data would be saved where nobody reads them.
          if (patch[key] !== undefined && (key === "logoUrl" || (patch[key]?.trim() || null) !== (business[key]?.trim() || null))) throw new BusinessElsewhereError();
          delete patch[key];
        }
        if (data.active !== undefined || data.whatsappPhone !== undefined) assertStoreUpdate({ active: current.active, name: business.name, whatsappPhone: business.whatsappPhone }, patch);
      }
      return tx.catalog.updateMany({
        where: { id, userId },
        data: { ...patch, ...quotationCatalogFieldsSchema.parse(patch) },
      });
    });
  }
  return database.catalog.updateMany({
    where: {
      id,
      userId,
    },
    data: { ...data, ...quotationCatalogFieldsSchema.parse(data) },
  });
}

export async function archiveCatalog(
  id: string,
  userId: string
) {
  return prisma.catalog.updateMany({
    where: { id, userId },
    data: { archivedAt: new Date() },
  });
}

export async function reactivateCatalog(
  id: string,
  userId: string
) {
  return prisma.catalog.updateMany({
    where: { id, userId },
    data: { archivedAt: null },
  });
}

export async function countCatalogOrders(
  catalogId: string
) {
  return prisma.order.count({ where: { catalogId } });
}

export async function findPublicCatalog(publicId: string, database = prisma) {
  const catalog = await database.catalog.findFirst({
    where: { publicId, active: true, archivedAt: null },
    select: {
      userId: true,
      publicId: true,
      name: true,
      slug: true,
      description: true,
      logoUrl: true,
      whatsappPhone: true,
      whatsappMessage: true,
      phone: true,
      address: true,
      businessHours: true,
      instagramUrl: true,
      facebookUrl: true,
      tiktokUrl: true,
      email: true,
      mapUrl: true,
      template: true,
      themePreset: true,
      layoutPreset: true,
      banners: {
        where: { active: true },
        select: { id: true, imagePath: true, title: true, subtitle: true, linkType: true, linkValue: true, position: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
        take: 3,
      },
      categories: {
        where: { active: true },
        select: { id: true, name: true, slug: true, imageUrl: true, position: true },
        orderBy: { position: "asc" },
      },
      products: {
        where: { active: true },
        select: {
          id: true,
          featured: true,
          categoryId: true,
          name: true,
          slug: true,
          description: true,
          brand: true,
          model: true,
          stock: true,
          price: true,
          salePrice: true,
          saleStartsAt: true,
          saleEndsAt: true,
          category: { select: { id: true, name: true } },
          inventoryItem: {
            select: {
              userId: true,
              stock: true,
              minimumStock: true,
              commercialTerms: { select: { userId: true, ...pricedTermsSelect } },
              images: {
                where: { isPrimary: true },
                select: { id: true, storagePath: true, alt: true, position: true },
                orderBy: [{ position: "asc" }, { id: "asc" }],
                take: 1,
              },
            },
          },
          publication: { select: { userId: true, priceOverride: true } },
          images: {
            select: { id: true, url: true, alt: true, position: true },
            orderBy: { position: "asc" },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!catalog) return null;
  const products = catalog.products.flatMap(({ inventoryItem, publication, stock, ...product }) => {
    const ownedInventory = inventoryItem?.userId === catalog.userId ? inventoryItem : null;
    if (inventoryItem && !ownedInventory) return [];
    const price = resolvePublicProductPrice({ ...product, inventoryItem, publication }, catalog.userId);
    if (price === null) return [];
    const inheritedImage = ownedInventory?.images[0];
    return [{
      ...product,
      price,
      availability: publicAvailability(ownedInventory?.stock ?? stock, ownedInventory?.minimumStock),
      images: inheritedImage
        ? [{ id: inheritedImage.id, url: inheritedImage.storagePath, alt: inheritedImage.alt, position: inheritedImage.position }]
        : product.images,
    }];
  });
  const { userId: _userId, ...publicCatalog } = withBusiness(catalog, await datosDelNegocio(catalog.userId, database));
  return { ...publicCatalog, products, ...resolvePublicHighlights(products, catalog.categories, catalog.banners) };
}
