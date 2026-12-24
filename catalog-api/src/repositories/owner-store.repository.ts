import { NOT_A_PART } from "../services/spare-parts";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import type { createStoreSchema, storeCategoriesSchema, storeFeaturedSchema, storeProductsQuerySchema, storePublicationSchema } from "../schemas/owner-store.schema";
import { toPersistedTemplate } from "../services/catalog.service";
import { bogotaToday } from "../services/expense-dates";
import { matchesFilter, ownerStoreCategories, ownerStoreRow, storeCounts, storeMissing } from "../services/owner-store";
import { storeCatalogSelect } from "../services/public-store";
import { datosDelNegocio, withBusiness, type BusinessData } from "./business-profile.repository";
import { InventoryV2Error, searchCondition } from "./inventory-v2.repository";
import { findDesignData, findStoreReferences } from "./public-store.repository";
import type { saveBrandSchema } from "../schemas/store-brand.schema";
import { colorProblems } from "../services/brand-colors";
import { DESIGN_TEMPLATE, FALLBACK_TEMPLATE, hasOwnBrand, resolveBrand } from "../services/store-brand";
import { makeStoreWrite } from "./store-operations";

/**
 * Catálogo, C-6 (docs/catalog-contract.md, 4.6 and 4.7b): the only store of the owner, its featured products and its categories. It never
 * writes a product's data: only `featuredAt` and `store_category_settings`; «Mostrar en tienda» is the route of C-5. Every query
 * filters by the owner; the writes keep their receipt in store_operations (C-7b: ids, states and counts only), and the ones of the store take the account money
 * lock first, like its deletion and the closure of the account.
 */
const fail = (code: string, details?: Record<string, unknown>): never => { throw new InventoryV2Error(code, details); };
type Tx = Prisma.TransactionClient;
export const MAX_FEATURED = 5;
export const MIN_FEATURED = 3;
const PAGE_SIZE = 24;
/** Archived references, services and spare parts never go to the store. */
const candidates = { status: "ACTIVE", kind: { not: "SERVICE" }, ...NOT_A_PART } satisfies Prisma.InventoryProductWhereInput;

const storeSelect = {
  id: true, publicId: true, name: true, slug: true, description: true, logoUrl: true, nit: true, quotationTerms: true, whatsappPhone: true, whatsappMessage: true, phone: true, address: true,
  businessHours: true, instagramUrl: true, facebookUrl: true, tiktokUrl: true, email: true, mapUrl: true, template: true, themePreset: true, layoutPreset: true, designTemplate: true, brandVersion: true, active: true, archivedAt: true,
} satisfies Prisma.CatalogSelect;
type StoreRow = Prisma.CatalogGetPayload<{ select: typeof storeSelect }>;
/** `logoUrl` is the private path: the route signs it. The data of the business are the ones of «Mi negocio» (C-7). */
const storeView = (row: StoreRow, business: BusinessData) => {
  const store = withBusiness(row, business);
  return { ...store, archivedAt: store.archivedAt?.toISOString() ?? null, published: store.active && !store.archivedAt, missing: storeMissing(store), businessSaved: business.saved };
};

export function makeOwnerStoreRepository(database = prisma, today: () => string = () => bogotaToday()) {
  const write = makeStoreWrite(database);
  const retry = readRetryFor(database);
  const read = <T>(work: (tx: Tx) => Promise<T>) => retry("store.read", () => database.$transaction(work, { isolationLevel: "RepeatableRead" }));
  const rows = async (tx: Tx, ownerId: string, where: Prisma.InventoryProductWhereInput = candidates) => { const day = today(); return (await findStoreReferences(ownerId, tx, where)).map(reference => ({ reference, row: ownerStoreRow(reference, day) })); };
  const current = (ownerId: string) => read(async tx => {
    const store = await tx.catalog.findFirst({ where: { userId: ownerId }, select: storeSelect });
    return { store: store ? storeView(store, await datosDelNegocio(ownerId, tx)) : null };
  });
  /** The receipt keeps no data of the business (C-7b): the answer is the store as it is now. */
  async function saved(ownerId: string, idempotent: boolean) {
    const { store } = await current(ownerId);
    return store ? { result: { store }, idempotent } : fail("STORE_NOT_FOUND");
  }
  async function categories(tx: Tx, ownerId: string) {
    const list = await tx.inventoryCategory.findMany({ where: { ownerId }, select: { id: true, name: true, icon: true, position: true, storeSettings: { select: { hidden: true, position: true } } } });
    const products = (await rows(tx, ownerId)).map(({ row }) => row);
    return { categories: ownerStoreCategories(list, products), withoutCategory: { productCount: products.filter(row => !row.category).length, visibleCount: products.filter(row => !row.category && row.store.visible).length } };
  }

  return {
    store: current,
    async linkAvailable(link: string) {
      return { link, available: !await database.catalog.findUnique({ where: { publicId: link }, select: { id: true } }) };
    },
    /** A draft: it is not public until `publish`. Its link is its public id, so nobody else can have it. */
    async create(ownerId: string, input: z.infer<typeof createStoreSchema>) {
      const { idempotent } = await write(ownerId, input.operationId, "STORE_CREATE", ownerId, input, "money", async tx => {
        if (await tx.catalog.findFirst({ where: { userId: ownerId }, select: { id: true } })) fail("STORE_EXISTS");
        if (await tx.catalog.findUnique({ where: { publicId: input.link }, select: { id: true } })) fail("STORE_LINK_TAKEN");
        // What «Mi negocio» lacks is saved there; what it already has wins.
        const business = await datosDelNegocio(ownerId, tx), name = business.name || input.name, whatsappPhone = business.whatsappPhone ?? input.whatsappPhone ?? null;
        if (!name) return fail("INVALID_STORE_INPUT");
        if (!business.saved) await tx.businessProfile.create({ data: { ownerId, businessName: name, whatsappPhone } });
        else if (name !== business.name || whatsappPhone !== business.whatsappPhone) await tx.businessProfile.update({ where: { ownerId }, data: { businessName: name, whatsappPhone, version: { increment: 1 } } });
        // The table asks for a name; nobody reads it while there is a ficha.
        const store = await tx.catalog.create({ data: { userId: ownerId, name, slug: input.link, publicId: input.link, template: toPersistedTemplate(input.template === DESIGN_TEMPLATE ? FALLBACK_TEMPLATE : input.template)!, ...(input.template === DESIGN_TEMPLATE ? { designTemplate: DESIGN_TEMPLATE } : {}), active: false }, select: { id: true } });
        return { result: { storeId: store.id } };
      });
      return saved(ownerId, idempotent);
    },
    async publish(ownerId: string, input: z.infer<typeof storePublicationSchema>) {
      const { idempotent } = await write(ownerId, input.operationId, "STORE_PUBLICATION", ownerId, input, "money", async tx => {
        const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM catalogs WHERE "userId" = ${ownerId} FOR UPDATE`;
        if (!locked) return fail("STORE_NOT_FOUND");
        const missing = storeMissing(await datosDelNegocio(ownerId, tx));
        if (input.published && missing.length) fail("STORE_INCOMPLETE", { missing });
        // An archived catalog of before is published like any other: there is only one store.
        await tx.catalog.update({ where: { id: locked.id }, data: input.published ? { active: true, archivedAt: null } : { active: false } });
        return { result: { published: input.published } };
      });
      return saved(ownerId, idempotent);
    },

    /** The figures are the ones of all the store; the list, what the search and the filters leave. */
    products(ownerId: string, query: z.infer<typeof storeProductsQuerySchema>) {
      return read(async tx => {
        const all = (await rows(tx, ownerId)).map(({ row }) => row);
        const search = query.q ? searchCondition(query.q) : null;
        const found = search ? new Set((await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT DISTINCT i."productId" AS id FROM inventory_items i WHERE i."userId" = ${ownerId} AND ${search.sql}`)).map(row => row.id)) : null;
        const list = all.filter(row => matchesFilter(row, query.filter) && (!found || found.has(row.id)) && (!query.categoryId || (row.category?.id ?? "none") === query.categoryId))
          .sort((left, right) => left.name.localeCompare(right.name, "es") || (left.id < right.id ? -1 : 1));
        const start = (query.page - 1) * PAGE_SIZE;
        return { counts: storeCounts(all), products: list.slice(start, start + PAGE_SIZE), total: list.length, page: query.page, pageSize: PAGE_SIZE, hasMore: list.length > start + PAGE_SIZE };
      });
    },

    /** The last highlighted first, as in the store, also the ones that are not shown now: they take a place until they are removed. */
    featured(ownerId: string) {
      return read(async tx => ({ products: (await rows(tx, ownerId, { featuredAt: { not: null }, ...NOT_A_PART })).sort((left, right) => right.reference.featuredAt!.getTime() - left.reference.featuredAt!.getTime()).map(({ row }) => row), limit: MAX_FEATURED, minimum: MIN_FEATURED }));
    },
    setFeatured(ownerId: string, input: z.infer<typeof storeFeaturedSchema>) {
      return write(ownerId, input.operationId, "STORE_FEATURED", input.productId, input, "standard", async tx => {
        const [product] = await tx.$queryRaw<{ status: string; kind: string; internalUse: boolean; featuredAt: Date | null }[]>`SELECT status::text AS status, kind::text AS kind, "internalUse", "featuredAt" FROM inventory_products WHERE id = ${input.productId} AND "ownerId" = ${ownerId} FOR UPDATE`;
        if (!product) return fail("PRODUCT_NOT_FOUND");
        if (input.featured && !product.featuredAt) {
          if (product.status === "ARCHIVED" || product.kind === "SERVICE" || product.internalUse) fail("FEATURED_NOT_ALLOWED");
          // The identity lock of the owner keeps this count true until the commit.
          if (await tx.inventoryProduct.count({ where: { ownerId, featuredAt: { not: null } } }) >= MAX_FEATURED) fail("FEATURED_LIMIT", { limit: MAX_FEATURED });
        }
        if (input.featured !== Boolean(product.featuredAt)) await tx.inventoryProduct.update({ where: { id: input.productId }, data: { featuredAt: input.featured ? new Date() : null } });
        return { result: { productId: input.productId, featured: input.featured, count: await tx.inventoryProduct.count({ where: { ownerId, featuredAt: { not: null } } }) } };
      });
    },

    categories: (ownerId: string) => read(tx => categories(tx, ownerId)),
    /**
     * All of them at once, in their order. Positions start at 1: a category created later (position 0) goes first until it is ordered.
     * The receipt keeps how many were saved, not their names: the answer is the list as it is now.
     */
    async setCategories(ownerId: string, input: z.infer<typeof storeCategoriesSchema>) {
      const { idempotent } = await write(ownerId, input.operationId, "STORE_CATEGORIES", ownerId, input, "standard", async tx => {
        const own = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_categories WHERE "ownerId" = ${ownerId} ORDER BY id FOR UPDATE`;
        const sent = new Set(input.categories.map(category => category.id));
        if (own.length !== sent.size || own.some(category => !sent.has(category.id))) fail("CATEGORY_LIST_CHANGED");
        for (const [index, { id, hidden }] of input.categories.entries()) {
          const data = { hidden, position: index + 1 };
          await tx.storeCategorySettings.upsert({ where: { ownerId_categoryId: { ownerId, categoryId: id } }, create: { ownerId, categoryId: id, ...data }, update: data });
        }
        return { result: { count: input.categories.length } };
      });
      return { result: await read(tx => categories(tx, ownerId)), idempotent };
    },

    /** The store as the public one, also while it is a draft. It is a read of its owner: it neither publishes nor changes anything. */
    preview(ownerId: string) {
      return read(async tx => {
        const catalog = await tx.catalog.findFirst({ where: { userId: ownerId }, select: storeCatalogSelect });
        if (!catalog) return fail("STORE_NOT_FOUND");
        const references = await findStoreReferences(ownerId, tx);
        return { catalog: withBusiness(catalog, await datosDelNegocio(ownerId, tx)), references, day: today(), data: await findDesignData(ownerId, catalog.brand, references, tx, { all: true }) };
      });
    },

    /** M-1 (contract 13): the brand as it is saved, or the one by default. A read: it neither creates nor changes anything. */
    brand(ownerId: string) {
      return read(async tx => {
        const store = await tx.catalog.findFirst({ where: { userId: ownerId }, select: { designTemplate: true, brand: true, brandVersion: true } });
        return store ? { active: hasOwnBrand(store), saved: store.brand !== null, version: store.brandVersion, brand: resolveBrand(store.brand) } : fail("STORE_NOT_FOUND");
      });
    },
    /** Saves the brand and leaves the store with «Tecnología Pro». The receipt keeps only the version: the texts are of the business. */
    async setBrand(ownerId: string, input: z.infer<typeof saveBrandSchema>) {
      const { idempotent } = await write(ownerId, input.operationId, "STORE_BRAND", ownerId, { expectedVersion: input.expectedVersion, brand: input.brand }, "money", async tx => {
        const [store] = await tx.$queryRaw<{ id: string; brandVersion: number }[]>`SELECT id, "brandVersion" FROM catalogs WHERE "userId" = ${ownerId} FOR UPDATE`;
        if (!store) return fail("STORE_NOT_FOUND");
        if (store.brandVersion !== input.expectedVersion) fail("BRAND_VERSION_CONFLICT");
        const problems = colorProblems(input.brand.colors);
        if (problems.length) fail("BRAND_COLOR_CONTRAST", { fields: Object.fromEntries(problems.map(({ field, message }) => [`colors.${field}`, message])), suggestions: Object.fromEntries(problems.map(({ field, suggestion }) => [field, suggestion])) });
        // The destinations are of this account: neither a category nor a banner of another one is ever saved.
        const categoryIds = [...new Set(input.brand.cover.buttons.flatMap(button => button.categoryId ?? []))], { bannerId } = input.brand.cover;
        if (categoryIds.length && await tx.inventoryCategory.count({ where: { ownerId, id: { in: categoryIds } } }) !== categoryIds.length) fail("BRAND_TARGET_INVALID", { fields: { "cover.buttons": "Una de las categorías ya no existe. Elige otra." } });
        if (bannerId && !await tx.catalogBanner.findFirst({ where: { id: bannerId, catalogId: store.id }, select: { id: true } })) fail("BRAND_TARGET_INVALID", { fields: { "cover.bannerId": "Ese banner ya no existe. Elige otra imagen." } });
        await tx.catalog.update({ where: { id: store.id }, data: { designTemplate: DESIGN_TEMPLATE, template: toPersistedTemplate(FALLBACK_TEMPLATE)!, themePreset: null, brand: input.brand, brandVersion: { increment: 1 } } });
        return { result: { version: store.brandVersion + 1 } };
      });
      return { result: await this.brand(ownerId), idempotent };
    },
  };
}
export type OwnerStoreRepository = ReturnType<typeof makeOwnerStoreRepository>;
