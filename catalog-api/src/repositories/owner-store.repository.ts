import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma";
import type { createStoreSchema, storeCategoriesSchema, storeFeaturedSchema, storeProductsQuerySchema, storePublicationSchema } from "../schemas/owner-store.schema";
import { toPersistedTemplate } from "../services/catalog.service";
import { bogotaToday } from "../services/expense-dates";
import { matchesFilter, ownerStoreCategories, ownerStoreRow, storeCounts, storeMissing } from "../services/owner-store";
import { storeCatalogSelect } from "../services/public-store";
import { InventoryV2Error, makeInventoryWrite, searchCondition } from "./inventory-v2.repository";
import { findStoreReferences } from "./public-store.repository";

/**
 * Catálogo, C-6 (docs/catalog-contract.md, 4.6 and 4.7b): the only store of the owner, its featured products and its categories. It never
 * writes a product's data: only `featuredAt` and `store_category_settings`; «Mostrar en tienda» is the route of C-5. Every query
 * filters by the owner; the writes keep their receipt in compatibility_operations, and the ones of the store take the account money
 * lock first, like its deletion and the closure of the account.
 */
const fail = (code: string, details?: Record<string, unknown>): never => { throw new InventoryV2Error(code, details); };
type Tx = Prisma.TransactionClient;
export const MAX_FEATURED = 5;
export const MIN_FEATURED = 3;
const PAGE_SIZE = 24;
/** Archived references and services never go to the store. */
const candidates = { status: "ACTIVE", kind: { not: "SERVICE" } } satisfies Prisma.InventoryProductWhereInput;

const storeSelect = {
  id: true, publicId: true, name: true, slug: true, description: true, logoUrl: true, nit: true, quotationTerms: true, whatsappPhone: true, whatsappMessage: true, phone: true, address: true,
  businessHours: true, instagramUrl: true, facebookUrl: true, tiktokUrl: true, email: true, mapUrl: true, template: true, themePreset: true, layoutPreset: true, active: true, archivedAt: true,
} satisfies Prisma.CatalogSelect;
type StoreRow = Prisma.CatalogGetPayload<{ select: typeof storeSelect }>;
/** `logoUrl` is the private path: the route signs it. */
const storeView = (store: StoreRow) => ({ ...store, archivedAt: store.archivedAt?.toISOString() ?? null, published: store.active && !store.archivedAt, missing: storeMissing(store) });

export function makeOwnerStoreRepository(database = prisma, today: () => string = () => bogotaToday()) {
  const write = makeInventoryWrite(database);
  const read = <T>(work: (tx: Tx) => Promise<T>) => database.$transaction(work, { isolationLevel: "RepeatableRead" });
  const rows = async (tx: Tx, ownerId: string, where: Prisma.InventoryProductWhereInput = candidates) => { const day = today(); return (await findStoreReferences(ownerId, tx, where)).map(reference => ({ reference, row: ownerStoreRow(reference, day) })); };
  async function categories(tx: Tx, ownerId: string) {
    const list = await tx.inventoryCategory.findMany({ where: { ownerId }, select: { id: true, name: true, icon: true, position: true, storeSettings: { select: { hidden: true, position: true } } } });
    const products = (await rows(tx, ownerId)).map(({ row }) => row);
    return { categories: ownerStoreCategories(list, products), withoutCategory: { productCount: products.filter(row => !row.category).length, visibleCount: products.filter(row => !row.category && row.store.visible).length } };
  }

  return {
    async store(ownerId: string) {
      const store = await database.catalog.findFirst({ where: { userId: ownerId }, select: storeSelect });
      return { store: store ? storeView(store) : null };
    },
    async linkAvailable(link: string) {
      return { link, available: !await database.catalog.findUnique({ where: { publicId: link }, select: { id: true } }) };
    },
    /** A draft: it is not public until `publish`. Its link is its public id, so nobody else can have it. */
    create(ownerId: string, input: z.infer<typeof createStoreSchema>) {
      return write(ownerId, input.operationId, "STORE_CREATE", ownerId, input, "money", async tx => {
        if (await tx.catalog.findFirst({ where: { userId: ownerId }, select: { id: true } })) fail("STORE_EXISTS");
        if (await tx.catalog.findUnique({ where: { publicId: input.link }, select: { id: true } })) fail("STORE_LINK_TAKEN");
        const store = await tx.catalog.create({ data: { userId: ownerId, name: input.name, slug: input.link, publicId: input.link, template: toPersistedTemplate(input.template)!, whatsappPhone: input.whatsappPhone ?? null, active: false }, select: storeSelect });
        return { result: { store: storeView(store) } };
      });
    },
    publish(ownerId: string, input: z.infer<typeof storePublicationSchema>) {
      return write(ownerId, input.operationId, "STORE_PUBLICATION", ownerId, input, "money", async tx => {
        const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM catalogs WHERE "userId" = ${ownerId} FOR UPDATE`;
        if (!locked) return fail("STORE_NOT_FOUND");
        const current = await tx.catalog.findUniqueOrThrow({ where: { id: locked.id }, select: storeSelect }), missing = storeMissing(current);
        if (input.published && missing.length) fail("STORE_INCOMPLETE", { missing });
        // An archived catalog of before is published like any other: there is only one store.
        const store = await tx.catalog.update({ where: { id: locked.id }, data: input.published ? { active: true, archivedAt: null } : { active: false }, select: storeSelect });
        return { result: { store: storeView(store) } };
      });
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
      return read(async tx => ({ products: (await rows(tx, ownerId, { featuredAt: { not: null } })).sort((left, right) => right.reference.featuredAt!.getTime() - left.reference.featuredAt!.getTime()).map(({ row }) => row), limit: MAX_FEATURED, minimum: MIN_FEATURED }));
    },
    setFeatured(ownerId: string, input: z.infer<typeof storeFeaturedSchema>) {
      return write(ownerId, input.operationId, "STORE_FEATURED", input.productId, input, "standard", async tx => {
        const [product] = await tx.$queryRaw<{ status: string; kind: string; featuredAt: Date | null }[]>`SELECT status::text AS status, kind::text AS kind, "featuredAt" FROM inventory_products WHERE id = ${input.productId} AND "ownerId" = ${ownerId} FOR UPDATE`;
        if (!product) return fail("PRODUCT_NOT_FOUND");
        if (input.featured && !product.featuredAt) {
          if (product.status === "ARCHIVED" || product.kind === "SERVICE") fail("FEATURED_NOT_ALLOWED");
          // The identity lock of the owner keeps this count true until the commit.
          if (await tx.inventoryProduct.count({ where: { ownerId, featuredAt: { not: null } } }) >= MAX_FEATURED) fail("FEATURED_LIMIT", { limit: MAX_FEATURED });
        }
        if (input.featured !== Boolean(product.featuredAt)) await tx.inventoryProduct.update({ where: { id: input.productId }, data: { featuredAt: input.featured ? new Date() : null } });
        return { result: { productId: input.productId, featured: input.featured, count: await tx.inventoryProduct.count({ where: { ownerId, featuredAt: { not: null } } }) } };
      });
    },

    categories: (ownerId: string) => read(tx => categories(tx, ownerId)),
    /** All of them at once, in their order. Positions start at 1: a category created later (position 0) goes first until it is ordered. */
    setCategories(ownerId: string, input: z.infer<typeof storeCategoriesSchema>) {
      return write(ownerId, input.operationId, "STORE_CATEGORIES", ownerId, input, "standard", async tx => {
        const own = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_categories WHERE "ownerId" = ${ownerId} ORDER BY id FOR UPDATE`;
        const sent = new Set(input.categories.map(category => category.id));
        if (own.length !== sent.size || own.some(category => !sent.has(category.id))) fail("CATEGORY_LIST_CHANGED");
        for (const [index, { id, hidden }] of input.categories.entries()) {
          const data = { hidden, position: index + 1 };
          await tx.storeCategorySettings.upsert({ where: { ownerId_categoryId: { ownerId, categoryId: id } }, create: { ownerId, categoryId: id, ...data }, update: data });
        }
        return { result: await categories(tx, ownerId) };
      });
    },

    /** The store as the public one, also while it is a draft. It is a read of its owner: it neither publishes nor changes anything. */
    preview(ownerId: string) {
      return read(async tx => {
        const catalog = await tx.catalog.findFirst({ where: { userId: ownerId }, select: storeCatalogSelect });
        if (!catalog) return fail("STORE_NOT_FOUND");
        return { catalog, references: await findStoreReferences(ownerId, tx), day: today() };
      });
    },
  };
}
export type OwnerStoreRepository = ReturnType<typeof makeOwnerStoreRepository>;
