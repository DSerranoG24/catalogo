import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { lockAccountForMoney, lockInventoryOwner } from "./account-lock";
import { lockInventoryIdentity } from "./inventory.repository";
import {
  adjustPrice, attributeColumns, attributesOf, BUCKET_ACTIONS, canonicalRequest, defaultWarrantyDays, planBucketAction, planCompatibilityCopies, PRICE_MAX, searchTerms, variantName, VARIANT_NAME_MAX,
  type CompatibilityRow, type PriceChange, type VariantAttribute,
} from "../services/inventory-v2";
import type {
  archiveProductSchema, bucketActionSchema, bulkPriceSchema, createCategorySchema, createProductSchema, createVariantSchema, deleteCategorySchema, groupVariantsSchema,
  ProductListQuery, reorderCategoriesSchema, updateCategorySchema, updateProductSchema, updateVariantSchema, VariantInput,
} from "../schemas/inventory-v2.schema";

/**
 * Inventario v2, I-2 (docs/inventory-v2-contract.md, section 9.2): categories, references, variants, grouping, quick
 * search and bulk price. Every write runs in one transaction: users FOR SHARE (open account), the per-owner advisory
 * locks, the idempotency receipt and then rows FOR UPDATE by kind and id (category → reference → item). The bulk price
 * takes the account money lock first, like every operation on the items' commercial terms that sales read.
 *
 * Receipts live in compatibility_operations (owner's decision of 02/12/2026, no migration) with their own resourceKind;
 * the hash leaves requestId and operationId out. Reads never write.
 */
export class InventoryV2Error extends Error {
  constructor(public readonly code: string, public readonly details: Record<string, unknown> = {}) { super(code); }
}
const fail = (code: string, details?: Record<string, unknown>): never => { throw new InventoryV2Error(code, details); };
type Tx = Prisma.TransactionClient;
type EventDraft = { setId?: string; entityKind: string; entityId: string; eventType: string; before?: unknown; after: unknown };
const json = (value: unknown): Prisma.InputJsonObject => z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(value)));
const PAGE_SIZE = 24;
const ACTIVE_COMPATIBILITY = ["PENDING", "VERIFIED"] as const;

// ---- Views (money as strings, dates as ISO; imagePath is turned into a signed imageUrl by the route) ----
const variantInclude = { commercialTerms: true, images: { where: { isPrimary: true }, orderBy: [{ position: "asc" as const }, { id: "asc" as const }], take: 1, select: { storagePath: true } } } satisfies Prisma.InventoryItemInclude;
const productInclude = {
  category: { select: { id: true, name: true } },
  primaryImage: { select: { id: true, storagePath: true } },
  variants: { include: variantInclude, orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.InventoryProductInclude;
type VariantRow = Prisma.InventoryItemGetPayload<{ include: typeof variantInclude }>;
type ProductRow = Prisma.InventoryProductGetPayload<{ include: typeof productInclude }>;

export function variantView(item: VariantRow, fallbackImage: string | null = null) {
  return {
    id: item.id, productId: item.productId, name: item.name, sku: item.sku, barcode: item.barcode, attributes: attributesOf(item), condition: item.condition,
    warrantyDays: item.warrantyDays, stock: item.stock, damagedStock: item.damagedStock, atSupplierStock: item.atSupplierStock, minimumStock: item.minimumStock, dataVersion: item.dataVersion, stockVersion: item.stockVersion,
    price: item.commercialTerms?.unitSalePrice.toString() ?? null, cost: item.commercialTerms?.referenceUnitCost?.toString() ?? null,
    termsVersion: item.commercialTerms?.version ?? null, imagePath: item.images[0]?.storagePath ?? fallbackImage,
  };
}
export function productView(product: ProductRow) {
  const variants = product.variants.map(variant => variantView(variant, product.primaryImage?.storagePath ?? null));
  const prices = variants.flatMap(variant => variant.price === null ? [] : [BigInt(variant.price)]).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  return {
    id: product.id, name: product.name, kind: product.kind, status: product.status, archivedAt: product.archivedAt?.toISOString() ?? null, version: product.version,
    brand: product.brand, description: product.description, category: product.category ? { id: product.category.id, name: product.category.name } : null,
    primaryImage: product.primaryImage ? { id: product.primaryImage.id, imagePath: product.primaryImage.storagePath } : null,
    summary: { variantCount: variants.length, stock: variants.reduce((total, variant) => total + variant.stock, 0),
      damagedStock: variants.reduce((total, variant) => total + variant.damagedStock, 0), atSupplierStock: variants.reduce((total, variant) => total + variant.atSupplierStock, 0),
      minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, withoutPrice: variants.filter(variant => variant.price === null).length },
    variants,
  };
}
const categoryView = (row: { id: string; name: string; icon: string | null; position: number; version: number }, productCount: number) =>
  ({ id: row.id, name: row.name, icon: row.icon, position: row.position, version: row.version, productCount });

/** The search condition on inventory_items i: the compact text or every word inside the search key. */
export function searchCondition(q: string) {
  const { compact, words } = searchTerms(q);
  if (!compact) return null;
  const all = words.length > 1 ? Prisma.sql` OR (${Prisma.join(words.map(word => Prisma.sql`i."searchKey" LIKE ${`%${word}%`}`), " AND ")})` : Prisma.empty;
  return { compact, sql: Prisma.sql`(i."searchKey" LIKE ${`%${compact}%`}${all})` };
}

/**
 * Quick search (contract 6): one query over the precomputed key, grouped by reference. Order: an exact SKU or barcode
 * first, then relevance (the compact text at the start of a part, then anywhere, then only its words), then references
 * with stock first, then name. Only active references.
 */
export function searchSql(ownerId: string, q: string, limit: number) {
  const condition = searchCondition(q);
  if (!condition) return null;
  const raw = q.trim(), sku = raw.toUpperCase();
  return Prisma.sql`
    WITH v AS (
      SELECT i.id, i."productId", p.name AS "productName", i.stock,
             (i.sku = ${sku} OR i.barcode = ${raw}) AS exact,
             CASE WHEN i."searchKey" LIKE ${`%|${condition.compact}%`} THEN 1 WHEN i."searchKey" LIKE ${`%${condition.compact}%`} THEN 2 ELSE 3 END AS relevance
        FROM inventory_items i
        JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
       WHERE i."userId" = ${ownerId} AND p.status = 'ACTIVE'
         AND (i.sku = ${sku} OR i.barcode = ${raw} OR ${condition.sql})
    )
    SELECT v."productId" AS "productId", bool_or(v.exact) AS exact, min(v.relevance)::int AS relevance, bool_or(v.stock > 0) AS available,
           array_agg(v.id ORDER BY v.exact DESC, v.relevance, (v.stock > 0) DESC, v.id) AS "variantIds"
      FROM v
     GROUP BY v."productId", v."productName"
     ORDER BY exact DESC, relevance, available DESC, v."productName", v."productId"
     LIMIT ${limit}`;
}

export function makeInventoryV2Repository(database = prisma) {
  /** "money": the account money lock first (prices that sales read, and stock moves: Agents.md lock order). */
  type Locks = "standard" | "money" | "group";
  async function lock(tx: Tx, ownerId: string, kind: Locks) {
    if (kind === "money") await lockAccountForMoney(tx, ownerId); else await lockInventoryOwner(tx, ownerId);
    await lockInventoryIdentity(tx, ownerId);
    if (kind === "group") await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('compatibility-v1'), hashtext(${ownerId}))`;
  }
  /** One idempotent write: locks, receipt (replayed when the same operationId comes back with the same body), work, events. */
  async function write<T extends object>(ownerId: string, operationId: string, resourceKind: string, resourceId: string, input: unknown, locks: Locks,
    work: (tx: Tx) => Promise<{ result: T; events?: EventDraft[] }>): Promise<{ result: T; idempotent: boolean }> {
    const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind, resourceId, input })).digest("hex");
    return database.$transaction(async tx => {
      await lock(tx, ownerId, locks);
      const prior = await tx.compatibilityOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId } } });
      if (prior) {
        if (prior.requestHash !== requestHash || prior.resourceKind !== resourceKind || prior.resourceId !== resourceId) fail("IDEMPOTENCY_CONFLICT");
        return { result: prior.responseSnapshot as T, idempotent: true };
      }
      const { result, events = [] } = await work(tx);
      await tx.compatibilityOperation.create({ data: { ownerId, operationId, resourceKind, resourceId, requestHash, responseSnapshot: json(result) } });
      for (const event of events) await tx.compatibilityEvent.create({ data: {
        ownerId, operationId, setId: event.setId, actorId: ownerId, entityKind: event.entityKind, entityId: event.entityId, eventType: event.eventType,
        before: event.before === undefined ? Prisma.DbNull : json(event.before), after: json(event.after),
      } });
      return { result: JSON.parse(JSON.stringify(result)) as T, idempotent: false };
    }, { timeout: 30000 });
  }
  const read = <T>(work: (tx: Tx) => Promise<T>) => database.$transaction(work, { isolationLevel: "RepeatableRead" });

  async function loadProduct(tx: Tx, ownerId: string, id: string) {
    const row = await tx.inventoryProduct.findFirst({ where: { id, ownerId }, include: productInclude });
    return row ?? fail("PRODUCT_NOT_FOUND");
  }
  async function lockProducts(tx: Tx, ownerId: string, ids: string[]) {
    if (!ids.length) return [];
    return tx.$queryRaw<{ id: string; name: string; status: string; version: number; kind: string }[]>(Prisma.sql`
      SELECT id, name, status::text AS status, version, kind::text AS kind FROM inventory_products WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY id FOR UPDATE`);
  }
  async function lockItems(tx: Tx, ownerId: string, ids: string[]) {
    if (!ids.length) return [];
    return tx.$queryRaw<{ id: string; productId: string; stock: number; damagedStock: number; atSupplierStock: number; dataVersion: number }[]>(Prisma.sql`
      SELECT id, "productId", stock, "damagedStock", "atSupplierStock", "dataVersion" FROM inventory_items WHERE "userId" = ${ownerId} AND id IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY id FOR UPDATE`);
  }
  async function category(tx: Tx, ownerId: string, id: string | null | undefined) {
    if (!id) return;
    if (!await tx.inventoryCategory.findFirst({ where: { id, ownerId }, select: { id: true } })) fail("CATEGORY_NOT_FOUND");
  }
  /** SKU and barcode are unique per owner: a clear 409 before the insert (the identity lock keeps it true until commit). */
  async function identityFree(tx: Tx, ownerId: string, values: { sku?: string; barcode?: string | null }, exceptId?: string) {
    if (values.sku !== undefined && await tx.inventoryItem.findFirst({ where: { userId: ownerId, sku: values.sku, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } })) fail("SKU_TAKEN");
    if (values.barcode && await tx.inventoryItem.findFirst({ where: { userId: ownerId, barcode: values.barcode, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } })) fail("BARCODE_TAKEN");
  }
  const checkedName = (reference: string, attributes: VariantAttribute[]) => {
    const name = variantName(reference, attributes);
    return name.length > VARIANT_NAME_MAX ? fail("VARIANT_NAME_TOO_LONG", { maxLength: VARIANT_NAME_MAX }) : name;
  };
  /** Creates one variant of a QUANTITY reference (I-2 creates no other kind), with its commercial terms when it has a price. */
  async function insertVariant(tx: Tx, ownerId: string, product: { id: string; name: string }, input: VariantInput) {
    await identityFree(tx, ownerId, { sku: input.sku, barcode: input.barcode ?? null });
    const item = await tx.inventoryItem.create({ data: {
      userId: ownerId, productId: product.id, name: checkedName(product.name, input.attributes), sku: input.sku, barcode: input.barcode ?? null,
      minimumStock: input.minimumStock, condition: input.condition, warrantyDays: input.warrantyDays ?? defaultWarrantyDays("QUANTITY", input.condition), ...attributeColumns(input.attributes),
    } });
    if (input.price != null) await tx.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: BigInt(input.price), referenceUnitCost: input.cost == null ? null : BigInt(input.cost) } });
    return item.id;
  }

  return {
    // ---- Categories ----
    listCategories(ownerId: string) {
      return read(async tx => {
        const rows = await tx.inventoryCategory.findMany({ where: { ownerId }, orderBy: [{ position: "asc" }, { id: "asc" }] });
        const counts = await tx.inventoryProduct.groupBy({ by: ["categoryId"], where: { ownerId, categoryId: { not: null } }, _count: { _all: true } });
        const byId = new Map(counts.map(count => [count.categoryId, count._count._all]));
        return { categories: rows.map(row => categoryView(row, byId.get(row.id) ?? 0)) };
      });
    },
    createCategory(ownerId: string, input: z.infer<typeof createCategorySchema>) {
      return write(ownerId, input.operationId, "INVENTORY_CATEGORY_CREATE", ownerId, input, "standard", async tx => {
        const taken = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_categories WHERE "ownerId" = ${ownerId} AND lower(btrim(name)) = lower(btrim(${input.name})) LIMIT 1`;
        if (taken.length) fail("CATEGORY_NAME_TAKEN");
        const last = await tx.inventoryCategory.aggregate({ where: { ownerId }, _max: { position: true } });
        const row = await tx.inventoryCategory.create({ data: { ownerId, name: input.name, icon: input.icon ?? null, position: (last._max.position ?? -1) + 1 } });
        return { result: { category: categoryView(row, 0) } };
      });
    },
    updateCategory(ownerId: string, id: string, input: z.infer<typeof updateCategorySchema>) {
      return write(ownerId, input.operationId, "INVENTORY_CATEGORY_UPDATE", id, input, "standard", async tx => {
        const [current] = await tx.$queryRaw<{ version: number }[]>`SELECT version FROM inventory_categories WHERE id = ${id} AND "ownerId" = ${ownerId} FOR UPDATE`;
        if (!current) fail("CATEGORY_NOT_FOUND");
        if (current!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (input.name !== undefined) {
          const taken = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_categories WHERE "ownerId" = ${ownerId} AND id <> ${id} AND lower(btrim(name)) = lower(btrim(${input.name})) LIMIT 1`;
          if (taken.length) fail("CATEGORY_NAME_TAKEN");
        }
        const row = await tx.inventoryCategory.update({ where: { id }, data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.icon !== undefined ? { icon: input.icon } : {}), version: { increment: 1 } } });
        return { result: { category: categoryView(row, await tx.inventoryProduct.count({ where: { ownerId, categoryId: id } })) } };
      });
    },
    reorderCategories(ownerId: string, input: z.infer<typeof reorderCategoriesSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_CATEGORY_ORDER", ownerId, input, "standard", async tx => {
        const rows = await tx.$queryRaw<{ id: string; position: number }[]>`SELECT id, position FROM inventory_categories WHERE "ownerId" = ${ownerId} ORDER BY id FOR UPDATE`;
        if (rows.length !== input.ids.length || !rows.every(row => input.ids.includes(row.id))) fail("CATEGORY_LIST_CHANGED");
        const positions = new Map(rows.map(row => [row.id, row.position]));
        for (const [index, id] of input.ids.entries()) if (positions.get(id) !== index) await tx.inventoryCategory.update({ where: { id }, data: { position: index, version: { increment: 1 } } });
        const after = await tx.inventoryCategory.findMany({ where: { ownerId }, orderBy: [{ position: "asc" }, { id: "asc" }] });
        const counts = await tx.inventoryProduct.groupBy({ by: ["categoryId"], where: { ownerId, categoryId: { not: null } }, _count: { _all: true } });
        const byId = new Map(counts.map(count => [count.categoryId, count._count._all]));
        return { result: { categories: after.map(row => categoryView(row, byId.get(row.id) ?? 0)) } };
      });
    },
    deleteCategory(ownerId: string, id: string, input: z.infer<typeof deleteCategorySchema>) {
      return write(ownerId, input.operationId, "INVENTORY_CATEGORY_DELETE", id, input, "standard", async tx => {
        const [current] = await tx.$queryRaw<{ version: number }[]>`SELECT version FROM inventory_categories WHERE id = ${id} AND "ownerId" = ${ownerId} FOR UPDATE`;
        if (!current) fail("CATEGORY_NOT_FOUND");
        if (current!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        const productCount = await tx.inventoryProduct.count({ where: { ownerId, categoryId: id } });
        if (productCount > 0) fail("CATEGORY_IN_USE", { productCount });
        await tx.inventoryCategory.delete({ where: { id } });
        return { result: { deleted: { id } } };
      });
    },

    // ---- References ----
    listProducts(ownerId: string, query: ProductListQuery) {
      return read(async tx => {
        const variantFilters: Prisma.Sql[] = [];
        if (query.condition) variantFilters.push(Prisma.sql`i.condition = ${query.condition}::"InventoryItemCondition"`);
        if (query.lowStock) variantFilters.push(Prisma.sql`i."minimumStock" > 0 AND i.stock > 0 AND i.stock <= i."minimumStock"`);
        if (query.outOfStock) variantFilters.push(Prisma.sql`i.stock = 0`);
        if (query.damaged) variantFilters.push(Prisma.sql`i."damagedStock" > 0`);
        if (query.noPrice) variantFilters.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM item_commercial_terms t WHERE t."itemId" = i.id)`);
        if (query.compatibleModelId) variantFilters.push(Prisma.sql`EXISTS (SELECT 1 FROM compatibility_sets s JOIN item_compatibilities c ON c."setId" = s.id AND c."ownerId" = s."ownerId"
          WHERE s."inventoryItemId" = i.id AND s."ownerId" = ${ownerId} AND s."retiredAt" IS NULL AND c."modelId" = ${query.compatibleModelId} AND c.status::text IN ('PENDING', 'VERIFIED'))`);
        const search = query.q ? searchCondition(query.q) : null;
        if (search) variantFilters.push(search.sql);
        const productFilters: Prisma.Sql[] = [Prisma.sql`p."ownerId" = ${ownerId}`];
        if (query.status !== "all") productFilters.push(Prisma.sql`p.status = ${query.status === "active" ? "ACTIVE" : "ARCHIVED"}::"InventoryProductStatus"`);
        if (query.categoryId === "none") productFilters.push(Prisma.sql`p."categoryId" IS NULL`);
        else if (query.categoryId) productFilters.push(Prisma.sql`p."categoryId" = ${query.categoryId}`);
        if (variantFilters.length) productFilters.push(Prisma.sql`EXISTS (SELECT 1 FROM inventory_items i WHERE i."productId" = p.id AND i."userId" = ${ownerId} AND ${Prisma.join(variantFilters, " AND ")})`);
        const ids = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT p.id FROM inventory_products p WHERE ${Prisma.join(productFilters, " AND ")}
          ORDER BY p.name, p.id LIMIT ${PAGE_SIZE + 1} OFFSET ${(query.page - 1) * PAGE_SIZE}`);
        const page = ids.slice(0, PAGE_SIZE).map(row => row.id);
        const rows = await tx.inventoryProduct.findMany({ where: { ownerId, id: { in: page } }, include: productInclude });
        const byId = new Map(rows.map(row => [row.id, row]));
        return { products: page.map(id => productView(byId.get(id)!)), page: query.page, pageSize: PAGE_SIZE, hasMore: ids.length > PAGE_SIZE };
      });
    },
    getProduct(ownerId: string, id: string) {
      return read(async tx => {
        const product = await loadProduct(tx, ownerId, id);
        const compatibilities = await tx.itemCompatibility.findMany({
          where: { ownerId, status: { in: [...ACTIVE_COMPATIBILITY] }, set: { ownerId, retiredAt: null, inventoryItemId: { in: product.variants.map(variant => variant.id) } } },
          include: { set: { select: { inventoryItemId: true } }, model: { include: { names: { where: { isCanonical: true, retiredAt: null }, take: 1 }, brand: { include: { names: { where: { isCanonical: true, retiredAt: null }, take: 1 } } } } } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        const models = new Map<string, { modelId: string; name: string; brand: string; status: string; variantIds: string[] }>();
        for (const row of compatibilities) {
          const entry = models.get(row.modelId) ?? { modelId: row.modelId, name: row.model.names[0]?.label ?? "", brand: row.model.brand.names[0]?.label ?? "", status: row.status, variantIds: [] };
          if (row.status === "VERIFIED") entry.status = "VERIFIED";
          entry.variantIds.push(row.set.inventoryItemId);
          models.set(row.modelId, entry);
        }
        return { product: productView(product), compatibleModels: [...models.values()].map(model => ({ ...model, variantIds: model.variantIds.sort() })) };
      });
    },
    createProduct(ownerId: string, input: z.infer<typeof createProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_CREATE", ownerId, input, "standard", async tx => {
        await category(tx, ownerId, input.categoryId);
        const product = await tx.inventoryProduct.create({ data: { ownerId, name: input.name, kind: "QUANTITY", categoryId: input.categoryId ?? null, brand: input.brand ?? null, description: input.description ?? null } });
        const variantId = await insertVariant(tx, ownerId, product, input.variant);
        return { result: { product: productView(await loadProduct(tx, ownerId, product.id)), variantId } };
      });
    },
    updateProduct(ownerId: string, id: string, input: z.infer<typeof updateProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_UPDATE", id, input, "standard", async tx => {
        const [current] = await lockProducts(tx, ownerId, [id]);
        if (!current) fail("PRODUCT_NOT_FOUND");
        if (current!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (current!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (input.categoryId !== undefined) await category(tx, ownerId, input.categoryId);
        if (input.primaryImageId && !await tx.inventoryItemImage.findFirst({ where: { id: input.primaryImageId, item: { userId: ownerId, productId: id } }, select: { id: true } })) fail("IMAGE_NOT_FOUND");
        const renames: { id: string; name: string }[] = [];
        if (input.name !== undefined && input.name !== current!.name) {
          const variants = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: id }, orderBy: { id: "asc" } });
          await lockItems(tx, ownerId, variants.map(variant => variant.id));
          // A variant with attributes is «reference · values»; the only variant of a reference follows its name; a variant
          // without attributes among several keeps its own name (grouped items that were named on their own).
          for (const variant of variants) {
            const attributes = attributesOf(variant);
            const next = attributes.length ? checkedName(input.name, attributes) : variants.length === 1 ? input.name : null;
            if (next !== null && next !== variant.name) renames.push({ id: variant.id, name: next });
          }
        }
        await tx.inventoryProduct.update({ where: { id }, data: {
          ...(input.name !== undefined ? { name: input.name } : {}), ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.brand !== undefined ? { brand: input.brand } : {}), ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.primaryImageId !== undefined ? { primaryImageId: input.primaryImageId } : {}), version: { increment: 1 },
        } });
        for (const rename of renames) await tx.inventoryItem.update({ where: { id: rename.id }, data: { name: rename.name } });
        return { result: { product: productView(await loadProduct(tx, ownerId, id)) } };
      });
    },
    archiveProduct(ownerId: string, id: string, input: z.infer<typeof archiveProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_ARCHIVE", id, input, "standard", async tx => {
        const [current] = await lockProducts(tx, ownerId, [id]);
        if (!current) fail("PRODUCT_NOT_FOUND");
        if (current!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (current!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        const variants = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: id }, select: { id: true } });
        // Every bucket must be empty (contract 8): available, damaged and at the supplier.
        const locked = await lockItems(tx, ownerId, variants.map(variant => variant.id));
        const stock = locked.reduce((total, item) => total + item.stock, 0), damagedStock = locked.reduce((total, item) => total + item.damagedStock, 0), atSupplierStock = locked.reduce((total, item) => total + item.atSupplierStock, 0);
        if (stock + damagedStock + atSupplierStock > 0) fail("PRODUCT_HAS_STOCK", { stock, damagedStock, atSupplierStock });
        await tx.inventoryProduct.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date(), version: { increment: 1 } } });
        return { result: { product: productView(await loadProduct(tx, ownerId, id)) } };
      });
    },

    // ---- Variants ----
    createVariant(ownerId: string, productId: string, input: z.infer<typeof createVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_CREATE", productId, input, "standard", async tx => {
        const [product] = await lockProducts(tx, ownerId, [productId]);
        if (!product) fail("PRODUCT_NOT_FOUND");
        if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (product!.kind !== "QUANTITY") fail("KIND_NOT_SUPPORTED");
        const variantId = await insertVariant(tx, ownerId, product!, input.variant);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: productView(await loadProduct(tx, ownerId, productId)), variantId } };
      });
    },
    updateVariant(ownerId: string, id: string, input: z.infer<typeof updateVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_UPDATE", id, input, "standard", async tx => {
        const [locked] = await lockItems(tx, ownerId, [id]);
        if (!locked) fail("VARIANT_NOT_FOUND");
        const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id }, include: { commercialTerms: true, product: { select: { name: true } } } });
        if (item.dataVersion !== input.expectedDataVersion) fail("VERSION_CONFLICT");
        if (input.terms && (item.commercialTerms?.version ?? null) !== input.terms.expectedVersion) fail("TERMS_VERSION_CONFLICT");
        await identityFree(tx, ownerId, { sku: input.sku, barcode: input.barcode }, id);
        await tx.inventoryItem.update({ where: { id }, data: {
          ...(input.sku !== undefined ? { sku: input.sku } : {}), ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
          ...(input.attributes !== undefined ? { ...attributeColumns(input.attributes), name: checkedName(item.product.name, input.attributes) } : {}),
          ...(input.condition !== undefined ? { condition: input.condition } : {}), ...(input.minimumStock !== undefined ? { minimumStock: input.minimumStock } : {}),
          ...(input.warrantyDays !== undefined ? { warrantyDays: input.warrantyDays } : {}),
        } });
        if (input.terms) {
          const terms = { unitSalePrice: BigInt(input.terms.price), referenceUnitCost: input.terms.cost === null ? null : BigInt(input.terms.cost) };
          await tx.itemCommercialTerms.upsert({ where: { itemId: id }, create: { itemId: id, userId: ownerId, ...terms }, update: terms });
        }
        const product = await tx.inventoryProduct.findUniqueOrThrow({ where: { id: item.productId }, select: { primaryImage: { select: { storagePath: true } } } });
        return { result: { variant: variantView(await tx.inventoryItem.findUniqueOrThrow({ where: { id }, include: variantInclude }), product.primaryImage?.storagePath ?? null) } };
      });
    },

    // ---- Grouping ----
    groupVariants(ownerId: string, targetId: string, input: z.infer<typeof groupVariantsSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_GROUP", targetId, input, "group", async tx => {
        const ids = input.variants.map(variant => variant.itemId);
        const owners = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: ids } }, select: { id: true, productId: true } });
        if (owners.length !== ids.length) fail("VARIANT_NOT_FOUND");
        const sourceIds = [...new Set(owners.map(item => item.productId))].filter(id => id !== targetId);
        const products = await lockProducts(tx, ownerId, [targetId, ...sourceIds]);
        const target = products.find(product => product.id === targetId);
        if (!target) fail("PRODUCT_NOT_FOUND");
        if (target!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (target!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (products.some(product => product.kind !== target!.kind)) fail("KIND_MISMATCH");
        const items = await lockItems(tx, ownerId, ids);
        const already = items.filter(item => item.productId === targetId).map(item => item.id);
        if (already.length) fail("VARIANT_ALREADY_IN_PRODUCT", { itemIds: already.sort() });
        const stale = input.variants.filter(variant => items.find(item => item.id === variant.itemId)!.dataVersion !== variant.expectedDataVersion).map(variant => variant.itemId);
        if (stale.length) fail("VERSION_CONFLICT", { itemIds: stale.sort() });

        for (const variant of [...input.variants].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
          await tx.inventoryItem.update({ where: { id: variant.itemId }, data: {
            productId: targetId, ...(variant.attributes ? { ...attributeColumns(variant.attributes), name: checkedName(target!.name, variant.attributes) } : {}),
          } });
        }
        const archived: string[] = [];
        for (const sourceId of sourceIds.sort()) {
          const left = await tx.inventoryItem.count({ where: { userId: ownerId, productId: sourceId } });
          // A reference left without variants has no stock in any bucket: it is archived, as history.
          await tx.inventoryProduct.update({ where: { id: sourceId }, data: left ? { version: { increment: 1 } } : { status: "ARCHIVED", archivedAt: new Date(), version: { increment: 1 } } });
          if (!left) archived.push(sourceId);
        }
        await tx.inventoryProduct.update({ where: { id: targetId }, data: { version: { increment: 1 } } });

        // Compatibilities (no migration): every variant of the reference receives in its own set the active
        // compatibilities it lacks, each with a COPIED_FROM event naming its source. Nothing is retired or deleted.
        const members = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: targetId }, select: { id: true }, orderBy: { id: "asc" } });
        const memberIds = members.map(member => member.id);
        const sets = await tx.compatibilitySet.findMany({ where: { ownerId, inventoryItemId: { in: memberIds } } });
        const setOf = new Map(sets.map(set => [set.inventoryItemId, set]));
        const rows = await tx.itemCompatibility.findMany({ where: { ownerId, set: { ownerId, retiredAt: null, inventoryItemId: { in: memberIds } } },
          include: { set: { select: { inventoryItemId: true } }, model: { select: { retiredAt: true, brand: { select: { retiredAt: true } } } } } });
        const usable = rows.filter(row => !row.model.retiredAt && !row.model.brand.retiredAt);
        const plan = planCompatibilityCopies(memberIds, usable.map(row => ({ id: row.id, itemId: row.set.inventoryItemId, setId: row.setId, modelId: row.modelId, status: row.status, createdAt: row.createdAt }) satisfies CompatibilityRow));
        const conflicts: { itemId: string; modelId: string; reason: string; sourceCompatibilityId: string }[] = plan.conflicts.map(conflict => ({ itemId: conflict.itemId, modelId: conflict.modelId, reason: conflict.status, sourceCompatibilityId: conflict.sourceCompatibilityId }));
        const events: EventDraft[] = [];
        const full = new Map(usable.map(row => [row.id, row]));
        let copied = 0;
        for (const itemId of memberIds) {
          const copies = plan.copies.filter(copy => copy.itemId === itemId);
          if (!copies.length) continue;
          let set = setOf.get(itemId);
          if (set?.retiredAt) { for (const copy of copies) conflicts.push({ itemId, modelId: copy.source.modelId, reason: "SET_RETIRED", sourceCompatibilityId: copy.source.id }); continue; }
          const before = set ? { id: set.id, version: set.version } : undefined;
          set = set ? await tx.compatibilitySet.update({ where: { id_ownerId: { id: set.id, ownerId } }, data: { version: { increment: 1 }, updatedById: ownerId } })
            : await tx.compatibilitySet.create({ data: { ownerId, inventoryItemId: itemId, createdById: ownerId, updatedById: ownerId } });
          events.push({ setId: set.id, entityKind: "SET", entityId: set.id, eventType: before ? "UPDATED" : "CREATED", before, after: { id: set.id, version: set.version, inventoryItemId: itemId } });
          for (const copy of copies) {
            const source = full.get(copy.source.id)!;
            const row = await tx.itemCompatibility.create({ data: {
              id: randomUUID(), ownerId, setId: set.id, modelId: source.modelId, status: source.status, evidenceType: source.evidenceType, evidenceReference: source.evidenceReference,
              note: source.note, verifiedById: source.verifiedById, verifiedAt: source.verifiedAt, createdById: ownerId, updatedById: ownerId,
            } });
            copied++;
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "COPIED_FROM",
              after: { id: row.id, modelId: row.modelId, status: row.status, copiedFrom: { compatibilityId: source.id, setId: source.setId, inventoryItemId: source.set.inventoryItemId }, groupedInto: targetId } });
          }
        }
        return { result: { product: productView(await loadProduct(tx, ownerId, targetId)), moved: [...ids].sort(), archivedProducts: archived,
          compatibilities: { copied, conflicts } }, events };
      });
    },

    // ---- Figures of the Inventario page (I-3; GET, never writes) ----
    /**
     * Over active references: how many references and variants; stock valued at reference cost and at sale price (whole
     * pesos, as strings), with how many variants with stock lack a cost or a price; low stock (minimum > 0 and
     * 0 < stock ≤ minimum, the rule of Inicio) and out of stock (stock = 0).
     */
    summary(ownerId: string) {
      return read(async tx => {
        const [row] = await tx.$queryRaw<{ products: bigint; variants: bigint; valueAtCost: string; valueAtPrice: string; withoutCost: bigint; withoutPrice: bigint; lowStock: bigint; outOfStock: bigint;
          damagedUnits: bigint; damagedValueAtCost: string; atSupplierUnits: bigint }[]>`
          SELECT count(DISTINCT p.id) AS products, count(i.id) AS variants,
                 coalesce(sum(i.stock::numeric * t."referenceUnitCost") FILTER (WHERE t."referenceUnitCost" IS NOT NULL), 0)::text AS "valueAtCost",
                 coalesce(sum(i.stock::numeric * t."unitSalePrice") FILTER (WHERE t."itemId" IS NOT NULL), 0)::text AS "valueAtPrice",
                 count(i.id) FILTER (WHERE i.stock > 0 AND t."referenceUnitCost" IS NULL) AS "withoutCost",
                 count(i.id) FILTER (WHERE i.stock > 0 AND t."itemId" IS NULL) AS "withoutPrice",
                 count(i.id) FILTER (WHERE i."minimumStock" > 0 AND i.stock > 0 AND i.stock <= i."minimumStock") AS "lowStock",
                 count(i.id) FILTER (WHERE i.id IS NOT NULL AND i.stock = 0) AS "outOfStock",
                 coalesce(sum(i."damagedStock"), 0) AS "damagedUnits",
                 coalesce(sum(i."damagedStock"::numeric * t."referenceUnitCost") FILTER (WHERE t."referenceUnitCost" IS NOT NULL), 0)::text AS "damagedValueAtCost",
                 coalesce(sum(i."atSupplierStock"), 0) AS "atSupplierUnits"
            FROM inventory_products p
            LEFT JOIN inventory_items i ON i."productId" = p.id AND i."userId" = p."ownerId"
            LEFT JOIN item_commercial_terms t ON t."itemId" = i.id AND t."userId" = i."userId"
           WHERE p."ownerId" = ${ownerId} AND p.status = 'ACTIVE'`;
        // I-4: write-offs of this month (Bogotá) over every item of the owner: the copied loss and how many had no cost.
        const [losses] = await tx.$queryRaw<{ lossesThisMonth: string; writeOffsThisMonth: bigint; writeOffsWithoutCost: bigint }[]>`
          SELECT coalesce(sum(m."lossTotal"), 0)::text AS "lossesThisMonth", count(*) AS "writeOffsThisMonth", count(*) FILTER (WHERE m."lossTotal" IS NULL) AS "writeOffsWithoutCost"
            FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId"
           WHERE i."userId" = ${ownerId} AND m.type = 'OUT' AND m.bucket <> 'AVAILABLE'
             AND m."createdAt" >= (date_trunc('month', now() AT TIME ZONE 'America/Bogota') AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'`;
        const n = (value: bigint | undefined) => Number(value ?? 0);
        return { products: n(row?.products), variants: n(row?.variants), valueAtCost: row?.valueAtCost ?? "0", valueAtPrice: row?.valueAtPrice ?? "0",
          withoutCost: n(row?.withoutCost), withoutPrice: n(row?.withoutPrice), lowStock: n(row?.lowStock), outOfStock: n(row?.outOfStock),
          damagedUnits: n(row?.damagedUnits), damagedValueAtCost: row?.damagedValueAtCost ?? "0", atSupplierUnits: n(row?.atSupplierUnits),
          lossesThisMonth: losses?.lossesThisMonth ?? "0", writeOffsThisMonth: n(losses?.writeOffsThisMonth), writeOffsWithoutCostThisMonth: n(losses?.writeOffsWithoutCost) };
      });
    },

    // ---- Quick search (GET, never writes) ----
    search(ownerId: string, q: string, limit: number) {
      return read(async tx => {
        const sql = searchSql(ownerId, q, limit);
        if (!sql) return { exact: null, products: [] };
        const hits = await tx.$queryRaw<{ productId: string; exact: boolean; relevance: number; available: boolean; variantIds: string[] }[]>(sql);
        const products = await tx.inventoryProduct.findMany({ where: { ownerId, id: { in: hits.map(hit => hit.productId) } }, include: productInclude });
        const byId = new Map(products.map(product => [product.id, productView(product)]));
        const raw = q.trim(), sku = raw.toUpperCase();
        const exacts: { productId: string; variantId: string; matchedBy: "SKU" | "BARCODE" }[] = [];
        const groups = hits.map(hit => {
          const product = byId.get(hit.productId)!;
          const variants = hit.variantIds.map(id => product.variants.find(variant => variant.id === id)!).filter(Boolean).map(variant => {
            const matchedBy = variant.sku === sku ? "SKU" as const : variant.barcode !== null && variant.barcode === raw ? "BARCODE" as const : null;
            if (matchedBy) exacts.push({ productId: product.id, variantId: variant.id, matchedBy });
            return { id: variant.id, name: variant.name, sku: variant.sku, attributes: variant.attributes, condition: variant.condition, price: variant.price,
              available: variant.stock, damaged: variant.damagedStock, imagePath: variant.imagePath, exact: matchedBy !== null };
          });
          return { id: product.id, name: product.name, category: product.category, brand: product.brand, imagePath: product.primaryImage?.imagePath ?? null,
            exact: hit.exact, relevance: hit.relevance, available: hit.available, variantCount: product.summary.variantCount, variants };
        });
        return { exact: exacts[0] ?? null, products: groups };
      });
    },

    // ---- I-4: buckets (contract 4) ----
    /**
     * One action of section 4 on a QUANTITY variant: a TRANSFER (two rows with one transferId, out of a bucket and into another)
     * or a write-off (OUT of the damaged or at-supplier bucket) with its loss copied from the reference cost. Under the account
     * money lock, then the item FOR UPDATE; the origin bucket must hold the quantity. The item's three counters change in the
     * same transaction (stockVersion follows, trigger inventory_versions).
     */
    bucketAction(ownerId: string, itemId: string, input: z.infer<typeof bucketActionSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_BUCKET_ACTION", itemId, input, "money", async tx => {
        const [locked] = await lockItems(tx, ownerId, [itemId]);
        if (!locked) fail("VARIANT_NOT_FOUND");
        const product = await tx.inventoryProduct.findUniqueOrThrow({ where: { id: locked!.productId }, select: { kind: true, status: true, primaryImage: { select: { storagePath: true } } } });
        if (product.kind !== "QUANTITY") fail("KIND_NOT_SUPPORTED");
        const terms = await tx.itemCommercialTerms.findUnique({ where: { itemId } });
        const plan = planBucketAction({ stock: locked!.stock, damagedStock: locked!.damagedStock, atSupplierStock: locked!.atSupplierStock }, input.action, input.quantity, terms?.referenceUnitCost ?? null);
        if ("error" in plan) return fail(plan.error!, { bucket: plan.bucket, available: plan.available });
        if (plan.loss && plan.loss.total > PRICE_MAX) fail("BUCKET_LIMIT");
        const transferId = plan.writeOff ? null : randomUUID();
        const supplier = BUCKET_ACTIONS[input.action].supplier ? { supplierName: input.supplierName ?? null, supplierNote: input.supplierNote ?? null } : { supplierName: null, supplierNote: null };
        const movements = [];
        for (const [index, row] of plan.rows.entries()) {
          movements.push(await tx.inventoryMovement.create({ data: {
            itemId, key: index === 0 ? input.operationId : `${input.operationId}:2`, type: row.type, quantity: input.quantity, previousStock: row.previousStock, resultingStock: row.resultingStock,
            delta: row.resultingStock - row.previousStock, reason: input.reason, actorUserId: ownerId, origin: "MANUAL", bucket: row.bucket, transferId,
            ...(row.bucket === "AT_SUPPLIER" ? supplier : {}), ...(plan.writeOff && plan.loss ? { lossUnitCost: plan.loss.unitCost, lossTotal: plan.loss.total } : {}),
          } }));
        }
        await tx.inventoryItem.update({ where: { id: itemId }, data: { stock: plan.counters.stock, damagedStock: plan.counters.damagedStock, atSupplierStock: plan.counters.atSupplierStock } });
        const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: variantInclude });
        return { result: {
          variant: variantView(item, product.primaryImage?.storagePath ?? null),
          movements: movements.map(movement => ({ id: movement.id, type: movement.type, bucket: movement.bucket, quantity: movement.quantity, previousStock: movement.previousStock,
            resultingStock: movement.resultingStock, transferId: movement.transferId, createdAt: movement.createdAt.toISOString() })),
          loss: plan.loss ? { unitCost: plan.loss.unitCost.toString(), total: plan.loss.total.toString() } : null,
          writeOffWithoutCost: plan.writeOff && !plan.loss,
        } };
      });
    },

    // ---- Bulk price ----
    bulkPrice(ownerId: string, input: z.infer<typeof bulkPriceSchema>) {
      const ids = input.items.map(item => item.itemId).sort();
      return write(ownerId, input.operationId, "INVENTORY_PRICE_BULK", ownerId, input, "money", async tx => {
        const locked = await lockItems(tx, ownerId, ids);
        if (locked.length !== ids.length) fail("VARIANT_NOT_FOUND");
        const terms = new Map((await tx.itemCommercialTerms.findMany({ where: { userId: ownerId, itemId: { in: ids } } })).map(row => [row.itemId, row]));
        const stale = input.items.filter(item => (terms.get(item.itemId)?.version ?? null) !== item.expectedTermsVersion).map(item => item.itemId).sort();
        if (stale.length) fail("PRICE_VERSION_CONFLICT", { itemIds: stale });
        const change: PriceChange = input.change.mode === "ADD" ? { mode: "ADD", amount: input.change.amount.replace(/^\+/, "") } : input.change;
        const plan = ids.map(itemId => ({ itemId, current: terms.get(itemId) ?? null, next: adjustPrice(terms.get(itemId)?.unitSalePrice ?? null, change) }));
        const missing = plan.filter(row => row.next === "PRICE_REQUIRED").map(row => row.itemId);
        if (missing.length) fail("PRICE_REQUIRED", { itemIds: missing });
        const outOfRange = plan.filter(row => row.next === null).map(row => row.itemId);
        if (outOfRange.length) fail("PRICE_OUT_OF_RANGE", { itemIds: outOfRange });
        const results = [];
        for (const row of plan) {
          const price = row.next as bigint;
          const saved = row.current
            ? await tx.itemCommercialTerms.update({ where: { itemId: row.itemId }, data: { unitSalePrice: price } })
            : await tx.itemCommercialTerms.create({ data: { itemId: row.itemId, userId: ownerId, unitSalePrice: price, referenceUnitCost: null } });
          results.push({ itemId: row.itemId, previousPrice: row.current?.unitSalePrice.toString() ?? null, price: saved.unitSalePrice.toString(), termsVersion: saved.version,
            changed: row.current?.unitSalePrice !== price });
        }
        return { result: { items: results, changed: results.filter(row => row.changed).length } };
      });
    },
  };
}
export type InventoryV2Repository = ReturnType<typeof makeInventoryV2Repository>;
