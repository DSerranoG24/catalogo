import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import { lockAccountForMoney, lockInventoryOwner } from "./account-lock";
import { applyInventoryMovement, lockInventoryIdentity, type EntryCost } from "./inventory.repository";
import { keepDraftsOnCostChange, lockDraftSales, onlyCostChanged } from "../services/draft-cost";
import { isReceiptRef, receiptRef, refText, type ReceiptRef } from "../services/receipt-ref";
import { skuBases, suggestSkus } from "../services/inventory-sku";
import {
  adjustPrice, attributeColumns, attributesOf, BUCKET_ACTIONS, BUCKET_COLUMN, canonicalRequest, defaultWarrantyDays, planBucketAction, planCompatibilityCopies, PRICE_MAX, searchTerms, variantName, VARIANT_NAME_MAX,
  type BucketAction, type CompatibilityRow, type InventoryKind, type PriceChange, type VariantAttribute,
} from "../services/inventory-v2";
import { bucketOf, imeiWarnings, REPLACED_BY_SUPPLIER_REASON, repeatedIdentifier, UNIT_ACTIONS, unitCounts, type UnitStatus } from "../services/inventory-units";
import { purchaseLabel } from "../services/purchases";
import { returnLabel } from "../services/supplier-returns";
import { currentUnitFirst, identifierTaken, insertUnit, lockUnits, moveUnit, unitMovement, type LockedUnit } from "./inventory-units";
import { ONLY_PARTS, sectionSql } from "../services/spare-parts";
import { currentPriceView, precioVigente } from "../services/current-price";
import { eligibleVariants, photoRemovalImpact, storeFilterWhere, storeState } from "../services/store-eligibility";
import { cardPhoto, GENERAL_PHOTOS_MAX, PHOTO_ORDER, variantPhotos } from "../services/inventory-photos";
import { toDbDate } from "../services/expense-dates";
import { isStoredFilePath } from "../services/storage-path";
import { enqueueStoredFiles, isStoredFileInUse } from "./product-image-cleanup.repository";
import { unitWarranty } from "../services/warranty.service";
import { compatibleView, matchedModels, type CompatibleModel } from "../services/item-compatibilities";
import { addModelsToNewVariants, compatibleModelsFor, makeItemCompatibilityMethods } from "./item-compatibilities.repository";
import type {
  archiveProductSchema, bucketActionSchema, reactivateVariantSchema, removeVariantSchema, bulkPriceSchema, convertProductSchema, createCategorySchema, createProductSchema, createVariantSchema, deleteCategorySchema, groupVariantsSchema,
  photoOperationSchema, photoOrderSchema, ProductListQuery, QuickVariantInput, addVariantsSchema, quickCreateSchema, skuSuggestSchema, receiveUnitsSchema, removeOfferSchema, reorderCategoriesSchema, setOfferSchema, storeVisibilitySchema, UnitInput, unitListSchema, updateCategorySchema, updateProductSchema, updateVariantSchema, VariantInput, internalUseSchema, partEntrySchema,
} from "../schemas/inventory-v2.schema";
import { authorIn } from "../config/business-context";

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
/** I-8b: the reason of the initial stock of a quick creation (contract 9.11). */
export const INITIAL_ENTRY_REASON = "Alta inicial";
const ACTIVE_COMPATIBILITY = ["PENDING", "VERIFIED"] as const;

// ---- Views (money as strings, dates as ISO; imagePath is turned into a signed imageUrl by the route) ----
// I-8a: which photo is shown is chosen by inventory-photos.ts. A variant needs only its first own photo here (its own list has its
// route); the reference brings its whole general gallery (up to 8).
const variantInclude = { commercialTerms: true, images: { orderBy: PHOTO_ORDER, take: 1, select: { id: true, storagePath: true } } } satisfies Prisma.InventoryItemInclude;
const generalPhotosSelect = { images: { orderBy: PHOTO_ORDER, select: { id: true, storagePath: true, alt: true, position: true, isPrimary: true } } } as const;
const productInclude = {
  category: { select: { id: true, name: true, storeSettings: { select: { hidden: true } } } },
  ...generalPhotosSelect,
  // I-12: only the active ones. The archived ones go apart (archivedVariants), never in a summary, the store nor a search.
  variants: { where: { archivedAt: null }, include: variantInclude, orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.InventoryProductInclude;
/** I-12: what the ficha shows of a variant archived with «Quitar variante», to reactivate it. */
const archivedVariantSelect = {
  id: true, productId: true, name: true, sku: true, stock: true, damagedStock: true, atSupplierStock: true, archivedAt: true,
  attribute1Name: true, attribute1Value: true, attribute2Name: true, attribute2Value: true, attribute3Name: true, attribute3Value: true,
} satisfies Prisma.InventoryItemSelect;
type ArchivedRow = Prisma.InventoryItemGetPayload<{ select: typeof archivedVariantSelect }>;
const archivedVariantView = (row: ArchivedRow) => ({ id: row.id, name: row.name, sku: row.sku, attributes: attributesOf(row), stock: row.stock, damagedStock: row.damagedStock,
  atSupplierStock: row.atSupplierStock, archivedAt: row.archivedAt!.toISOString() });
type VariantRow = Prisma.InventoryItemGetPayload<{ include: typeof variantInclude }>;
type ProductRow = Prisma.InventoryProductGetPayload<{ include: typeof productInclude }>;

type UnitCounts = ReturnType<typeof unitCounts>;
/** I-5a: `units` counts the units of a UNIT variant per status (null for other kinds); stock, damagedStock and atSupplierStock equal its buckets. */
type GeneralPhotos = { images: readonly { id: string; storagePath: string }[] };
/** I-10: `models` are the compatible models of each variant («También sirve para»): names only, never statuses. */
type Models = Map<string, CompatibleModel[]>;
export function variantView(item: VariantRow, reference: GeneralPhotos, units: Map<string, UnitCounts> = new Map(), models: Models = new Map()) {
  const photos = variantPhotos<{ id: string; storagePath: string }>(reference, item);
  return {
    id: item.id, productId: item.productId, name: item.name, sku: item.sku, barcode: item.barcode, attributes: attributesOf(item), condition: item.condition,
    warrantyDays: item.warrantyDays, stock: item.stock, damagedStock: item.damagedStock, atSupplierStock: item.atSupplierStock, minimumStock: item.minimumStock, dataVersion: item.dataVersion, stockVersion: item.stockVersion,
    price: item.commercialTerms?.unitSalePrice.toString() ?? null, cost: item.commercialTerms?.referenceUnitCost?.toString() ?? null,
    // C-3: `price` stays the list price; currentPrice is what is charged today.
    ...currentPriceView(item.commercialTerms),
    termsVersion: item.commercialTerms?.version ?? null, imagePath: photos.photos[0]?.storagePath ?? null,
    // I-8a: VARIANT (its own photos), GENERAL (the ones of the reference) or NONE.
    photoSource: photos.source, units: units.get(item.id) ?? null,
    compatibleModels: (models.get(item.id) ?? []).map(compatibleView),
  };
}
/** `archived` (I-12): the ficha and the answers of its writes bring the archived variants; a list or a search does not. */
export function productView(product: ProductRow, units: Map<string, UnitCounts> = new Map(), models: Models = new Map(), archived?: Map<string, ArchivedRow[]>) {
  // C-5: whether the store shows the reference and each variant, and why not.
  const state = storeState(product);
  const variants = product.variants.map(variant => ({ ...variantView(variant, product, units, models), store: state.variants.get(variant.id)! }));
  // I-8a: the photo of the card in the store; while the reference is not in the store, the one it would have.
  const eligible = eligibleVariants(product), card = cardPhoto<{ id: string; storagePath: string }>(product, eligible.length ? eligible : product.variants);
  const sorted = (key: "price" | "currentPrice") => variants.flatMap(variant => variant[key] === null ? [] : [BigInt(variant[key])]).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const prices = sorted("price"), current = sorted("currentPrice");
  return {
    id: product.id, name: product.name, kind: product.kind, internalUse: product.internalUse, status: product.status, archivedAt: product.archivedAt?.toISOString() ?? null, version: product.version,
    brand: product.brand, description: product.description, category: product.category ? { id: product.category.id, name: product.category.name } : null,
    images: product.images.map(image => ({ id: image.id, imagePath: image.storagePath, alt: image.alt, position: image.position, isPrimary: image.isPrimary })),
    cardImage: card ? { id: card.id, imagePath: card.storagePath, source: product.images[0]?.id === card.id ? "GENERAL" : "VARIANT" } : null,
    // Before I-8a the panel read this field: the main general photo.
    primaryImage: product.images[0] ? { id: product.images[0].id, imagePath: product.images[0].storagePath } : null,
    store: state.store,
    summary: { variantCount: variants.length, stock: variants.reduce((total, variant) => total + variant.stock, 0),
      damagedStock: variants.reduce((total, variant) => total + variant.damagedStock, 0), atSupplierStock: variants.reduce((total, variant) => total + variant.atSupplierStock, 0),
      minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, minCurrentPrice: current[0]?.toString() ?? null, maxCurrentPrice: current.at(-1)?.toString() ?? null, withoutPrice: variants.filter(variant => variant.price === null).length,
      // I-5a: a UNIT reference also counts its reserved units (sold to deliver); null for other kinds.
      reservedUnits: product.kind === "UNIT" ? variants.reduce((total, variant) => total + (variant.units?.reserved ?? 0), 0) : null },
    variants,
    ...(archived ? { archivedVariants: (archived.get(product.id) ?? []).map(archivedVariantView) } : {}),
  };
}
const categoryView = (row: { id: string; name: string; icon: string | null; position: number; version: number }, productCount: number) =>
  ({ id: row.id, name: row.name, icon: row.icon, position: row.position, version: row.version, productCount });

/**
 * I-10: with two words or more, a variant also matches when every word is in the brand or the name of one of its compatible models
 * («Samsung A37»). The search key has the names and aliases of the models but not their brand; this reads it without a migration.
 */
function brandModelCondition(words: string[]) {
  return Prisma.sql` OR EXISTS (
      SELECT 1 FROM compatibility_sets s
        JOIN item_compatibilities c ON c."setId" = s.id AND c."ownerId" = s."ownerId" AND c.status::text IN ('PENDING', 'VERIFIED')
        JOIN device_models m ON m.id = c."modelId" AND m."ownerId" = c."ownerId" AND m."retiredAt" IS NULL
        JOIN device_model_names n ON n."modelId" = m.id AND n."ownerId" = m."ownerId" AND n."retiredAt" IS NULL
        JOIN device_brand_names b ON b."brandId" = m."brandId" AND b."ownerId" = m."ownerId" AND b."retiredAt" IS NULL
       WHERE s."inventoryItemId" = i.id AND s."ownerId" = i."userId" AND s."retiredAt" IS NULL
         AND ${Prisma.join(words.map(word => Prisma.sql`(inventory_search_normalize(b.label) || '|' || inventory_search_normalize(n.label)) LIKE ${`%${word}%`}`), " AND ")})`;
}

/** The search condition on inventory_items i: the compact text or every word inside the search key, or the brand and a model (I-10). */
export function searchCondition(q: string) {
  const { compact, words } = searchTerms(q);
  if (!compact) return null;
  const all = words.length > 1 ? Prisma.sql` OR (${Prisma.join(words.map(word => Prisma.sql`i."searchKey" LIKE ${`%${word}%`}`), " AND ")})${brandModelCondition(words)}` : Prisma.empty;
  return { compact, sql: Prisma.sql`(i."searchKey" LIKE ${`%${compact}%`}${all})` };
}

/**
 * Quick search (contract 6): one query over the precomputed key, grouped by reference. Order: an exact SKU or barcode
 * first, then relevance (the compact text at the start of a part, then anywhere, then only its words), then references
 * with stock first, then name. Only active references, and never a spare part unless the section Repuestos asks (F4-3).
 */
export function searchSql(ownerId: string, q: string, limit: number, parts = false) {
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
       WHERE i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND p.status = 'ACTIVE' AND ${sectionSql("p", parts)}
         AND (i.sku = ${sku} OR i.barcode = ${raw} OR ${condition.sql})
    )
    SELECT v."productId" AS "productId", bool_or(v.exact) AS exact, min(v.relevance)::int AS relevance, bool_or(v.stock > 0) AS available,
           array_agg(v.id ORDER BY v.exact DESC, v.relevance, (v.stock > 0) DESC, v.id) AS "variantIds"
      FROM v
     GROUP BY v."productId", v."productName"
     ORDER BY exact DESC, relevance, available DESC, v."productName", v."productId"
     LIMIT ${limit}`;
}

/**
 * "money": the account money lock first (prices that sales read, and stock moves: Agents.md lock order). "group": also the models.
 * "money-group" (I-10b): a quick creation with compatible models, both in that order.
 */
type Locks = "standard" | "money" | "group" | "money-group";
type QuickModels = Pick<z.infer<typeof addVariantsSchema>, "variants" | "compatibleModelsForAll">;
const withModels = (input: QuickModels) => Boolean(input.compatibleModelsForAll || input.variants.some(row => row.compatibleModels));
const quickLocks = (input: QuickModels): Locks => withModels(input) ? "money-group" : "money";
/** The locks of a write of Inventario v2. The store and «Mi negocio» take them too, with their own receipts (C-7b, store-operations.ts). */
export async function lockInventoryWrite(tx: Tx, ownerId: string, kind: Locks) {
  if (kind === "money" || kind === "money-group") await lockAccountForMoney(tx, ownerId); else await lockInventoryOwner(tx, ownerId);
  await lockInventoryIdentity(tx, ownerId);
  if (kind === "group" || kind === "money-group") await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('compatibility-v1'), hashtext(${ownerId}))`;
}
/**
 * S-2: how a receipt of Inventario keeps an answer that carries IMEI or serial numbers (units received, a supplier's replacement,
 * check-digit warnings): `toRef` keeps ids, counts and amounts only, `fromRef` reads the units again by id. Other writes keep
 * their whole answer, which holds no personal data.
 */
export type InventoryReceiptCodec<T> = { toRef: (tx: Tx, result: T) => Promise<Record<string, unknown>>; fromRef: (tx: Tx, ref: ReceiptRef) => Promise<T> };
/** The history of the dictionary and its compatibilities, after the receipt of its operation. */
export async function writeDictionaryEvents(tx: Tx, ownerId: string, operationId: string, events: EventDraft[]) {
  // In parts: a quick creation with models (I-10b) writes one event per compatibility.
  for (let start = 0; start < events.length; start += 500) await tx.compatibilityEvent.createMany({ data: events.slice(start, start + 500).map(event => ({
    ownerId, operationId, setId: event.setId, actorId: authorIn(ownerId), entityKind: event.entityKind, entityId: event.entityId, eventType: event.eventType,
    before: event.before === undefined ? Prisma.DbNull : json(event.before), after: json(event.after),
  })) });
}
/** The idempotent write of Inventario v2. */
export function makeInventoryWrite(database = prisma) {
  const lock = lockInventoryWrite;
  /** One idempotent write: locks, receipt (replayed when the same operationId comes back with the same body), work, events. */
  return async function write<T extends object>(ownerId: string, operationId: string, resourceKind: string, resourceId: string, input: unknown, locks: Locks,
    work: (tx: Tx) => Promise<{ result: T; events?: EventDraft[] }>,
    codec?: InventoryReceiptCodec<any>): Promise<{ result: T; idempotent: boolean }> {
    const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind, resourceId, input })).digest("hex");
    return database.$transaction(async tx => {
      await lock(tx, ownerId, locks);
      const prior = await tx.compatibilityOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId } } });
      if (prior) {
        if (prior.requestHash !== requestHash || prior.resourceKind !== resourceKind || prior.resourceId !== resourceId) fail("IDEMPOTENCY_CONFLICT");
        if (codec && isReceiptRef(prior.responseSnapshot)) return { result: JSON.parse(JSON.stringify(await codec.fromRef(tx, prior.responseSnapshot))) as T, idempotent: true };
        return { result: prior.responseSnapshot as T, idempotent: true };
      }
      const { result, events = [] } = await work(tx);
      const responseSnapshot = codec ? receiptRef(await codec.toRef(tx, result)) as Prisma.InputJsonObject : json(result);
      await tx.compatibilityOperation.create({ data: { ownerId, operationId, resourceKind, resourceId, requestHash, responseSnapshot } });
      await writeDictionaryEvents(tx, ownerId, operationId, events);
      return { result: JSON.parse(JSON.stringify(result)) as T, idempotent: false };
    }, { timeout: 30000 });
  };
}


// ---- I-8a: general photos (docs/inventory-v2-contract.md, 9.12) ----
function groupRows<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) { const group = groups.get(key(row)); if (group) group.push(row); else groups.set(key(row), [row]); }
  return groups;
}
type GalleryRow = { id: string; storagePath: string; isPrimary: boolean; position: number };
/** The gallery in the given order: positions 0..n-1 and the first one is the main one (the main photo is always the first). */
async function renumberGallery(tx: Tx, productId: string, ordered: { id: string }[]) {
  await tx.inventoryProductImage.updateMany({ where: { productId, isPrimary: true }, data: { isPrimary: false } });
  for (const [position, image] of ordered.entries()) await tx.inventoryProductImage.update({ where: { id: image.id }, data: { position, isPrimary: position === 0 } });
}
const gallery = (tx: Tx, ownerId: string, productId: string): Promise<GalleryRow[]> =>
  tx.inventoryProductImage.findMany({ where: { ownerId, productId }, orderBy: PHOTO_ORDER, select: { id: true, storagePath: true, isPrimary: true, position: true } });
/**
 * A file to the general gallery (a new upload, a variant photo used for all, or the photo of the panel before I-8a). The same file
 * twice is one photo. `first`: it becomes the main one.
 */
async function addToGallery(tx: Tx, ownerId: string, productId: string, storagePath: string, alt: string | null, first: boolean) {
  const current = await gallery(tx, ownerId, productId);
  let image = current.find(row => row.storagePath === storagePath);
  if (!image) {
    if (current.length >= GENERAL_PHOTOS_MAX) fail("IMAGE_LIMIT", { max: GENERAL_PHOTOS_MAX });
    image = await tx.inventoryProductImage.create({ data: { ownerId, productId, storagePath, alt: alt?.slice(0, 200) ?? null, position: current.length, isPrimary: current.length === 0 },
      select: { id: true, storagePath: true, isPrimary: true, position: true } });
    current.push(image);
  }
  if (first) await renumberGallery(tx, productId, [image, ...current.filter(row => row.id !== image!.id)]);
  return image;
}
/** C-1b: a file leaves Storage only when no row names it; the queue checks again right before removing it. */
async function releaseFile(tx: Tx, storagePath: string) {
  if (!isStoredFilePath(storagePath) || await isStoredFileInUse(tx, storagePath)) return;
  await enqueueStoredFiles(tx, [storagePath]);
}

/** I-12: the reason of the adjustment to 0 of «Quitar variante» when its only movement was the initial entry. */
export const INITIAL_CORRECTION_REASON = "Corrección de alta";
export type VariantRemovalAction = "DELETE" | "CORRECT_AND_ARCHIVE" | "ARCHIVE";
/**
 * I-12, the rule of the owner (18/12/2026): never moved nor used anywhere, it is deleted; its only movement is the initial entry (no sales,
 * orders, service orders nor IMEI), its stock is corrected to 0 («Corrección de alta») and it is archived; with any other history, it is
 * archived only with every bucket at 0. Never the last active variant of its reference. A variant with compatibilities keeps their
 * history, which is never deleted: it is archived, not deleted.
 */
async function removalPlan(tx: Tx, ownerId: string, id: string) {
  const item = await tx.inventoryItem.findFirst({ where: { id, userId: ownerId }, select: { id: true, productId: true, name: true, stock: true, damagedStock: true, atSupplierStock: true, stockVersion: true, archivedAt: true,
    product: { select: { status: true } }, compatibilitySet: { select: { id: true } } } });
  if (!item) fail("VARIANT_NOT_FOUND");
  if (item!.archivedAt) fail("VARIANT_ARCHIVED", { itemIds: [id] });
  if (item!.product.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
  const movements = await tx.inventoryMovement.count({ where: { itemId: id } });
  const history = {
    movements,
    sales: await tx.saleLine.count({ where: { inventoryItemId: id } }),
    orders: await tx.orderItem.count({ where: { inventoryItemId: id } }),
    serviceOrders: await tx.serviceOrderCost.count({ where: { itemId: id, ownerId } }) + await tx.serviceOrder.count({ where: { stockItemId: id, ownerId } }),
    units: await tx.inventoryUnit.count({ where: { itemId: id, ownerId } }),
    compatibilities: item!.compatibilitySet !== null,
  };
  const used = history.sales + history.orders + history.serviceOrders + history.units > 0;
  const buckets = item!.stock + item!.damagedStock + item!.atSupplierStock;
  const only = movements === 1 ? await tx.inventoryMovement.findFirst({ where: { itemId: id }, select: { type: true, bucket: true, origin: true, reason: true, unitId: true } }) : null;
  // The initial entry: «Alta inicial» of a quick creation, or the entry of the Excel import that created it.
  const initial = only !== null && only.type === "IN" && only.bucket === "AVAILABLE" && only.unitId === null
    && ((only.origin === "MANUAL" && only.reason === INITIAL_ENTRY_REASON) || only.origin === "INVENTORY_BATCH");
  const action: VariantRemovalAction = movements === 0 && !used && !history.compatibilities && buckets === 0 ? "DELETE"
    : initial && !used && item!.damagedStock === 0 && item!.atSupplierStock === 0 ? "CORRECT_AND_ARCHIVE" : "ARCHIVE";
  const active = await tx.inventoryItem.count({ where: { userId: ownerId, productId: item!.productId, archivedAt: null } });
  const blocked = active <= 1 ? "LAST_VARIANT" as const : action === "ARCHIVE" && buckets > 0 ? "HAS_STOCK" as const : null;
  return { variantId: id, name: item!.name, action, blocked, stock: item!.stock, damagedStock: item!.damagedStock, atSupplierStock: item!.atSupplierStock, stockVersion: item!.stockVersion, history };
}

export function makeInventoryV2Repository(database = prisma) {
  const write = makeInventoryWrite(database);
  // T-4: a read is repeated once if the connection was lost (config/database-recovery.ts).
  const retry = readRetryFor(database);
  const read = <T>(work: (tx: Tx) => Promise<T>) => retry("inventory.read", () => database.$transaction(work, { isolationLevel: "RepeatableRead" }));

  async function loadProduct(tx: Tx, ownerId: string, id: string) {
    const row = await tx.inventoryProduct.findFirst({ where: { id, ownerId }, include: productInclude });
    return row ?? fail("PRODUCT_NOT_FOUND");
  }
  /** I-5a: units per status of the given UNIT variants (every status present). */
  async function unitCountsFor(tx: Tx, ownerId: string, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, UnitCounts>();
    const rows = await tx.inventoryUnit.groupBy({ by: ["itemId", "status"], where: { ownerId, itemId: { in: itemIds } }, _count: { _all: true } });
    return new Map(itemIds.map(id => [id, unitCounts(rows.filter(row => row.itemId === id).map(row => ({ status: row.status as UnitStatus, count: row._count._all })))]));
  }
  async function viewProducts(tx: Tx, ownerId: string, rows: ProductRow[], withArchived = true) {
    const counts = await unitCountsFor(tx, ownerId, rows.filter(row => row.kind === "UNIT").flatMap(row => row.variants.map(variant => variant.id)));
    const models = await compatibleModelsFor(tx, ownerId, rows.flatMap(row => row.variants.map(variant => variant.id)));
    const archived = !withArchived ? undefined : groupRows(rows.length ? await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: { in: rows.map(row => row.id) }, archivedAt: { not: null } },
      select: archivedVariantSelect, orderBy: [{ archivedAt: "desc" }, { id: "asc" }] }) : [], row => row.productId);
    return { views: rows.map(row => productView(row, counts, models, archived)), models };
  }
  const productResult = async (tx: Tx, ownerId: string, id: string) => (await viewProducts(tx, ownerId, [await loadProduct(tx, ownerId, id)])).views[0]!;
  async function viewVariant(tx: Tx, ownerId: string, itemId: string) {
    const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: { ...variantInclude, product: { select: { kind: true, ...generalPhotosSelect } } } });
    return variantView(item, item.product, item.product.kind === "UNIT" ? await unitCountsFor(tx, ownerId, [itemId]) : new Map(), await compatibleModelsFor(tx, ownerId, [itemId]));
  }
  // ---- I-8a: photos ----
  /** The reference of a photo write, locked; another owner's answers as missing. An archived one is read-only. */
  async function photoProduct(tx: Tx, ownerId: string, productId: string) {
    const [product] = await lockProducts(tx, ownerId, [productId]);
    if (!product) fail("PRODUCT_NOT_FOUND");
    if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
    return product!;
  }
  /** The variant of a photo write: its reference first, then the variant (lock order: reference → item). */
  async function photoVariant(tx: Tx, ownerId: string, variantId: string) {
    const item = await tx.inventoryItem.findFirst({ where: { id: variantId, userId: ownerId }, select: { productId: true } });
    if (!item) fail("VARIANT_NOT_FOUND");
    await photoProduct(tx, ownerId, item!.productId);
    const [locked] = await lockItems(tx, ownerId, [variantId]);
    if (!locked || locked.productId !== item!.productId) fail("VERSION_CONFLICT");
    activeOnly([locked!]);
    return { productId: item!.productId };
  }
  /** The reference as it would be without the photo, with every own photo of its variants (not only the first one). */
  async function removalImpact(tx: Tx, ownerId: string, product: ProductRow, target: { productId: string; imageId: string } | { variantId: string; imageId: string }) {
    const own = groupRows(await tx.inventoryItemImage.findMany({ where: { item: { userId: ownerId, productId: product.id } }, select: { id: true, storagePath: true, inventoryItemId: true } }), row => row.inventoryItemId);
    const before = { ...product, variants: product.variants.map(variant => ({ ...variant, images: own.get(variant.id) ?? [] })) };
    if ("productId" in target && !product.images.some(image => image.id === target.imageId)) fail("IMAGE_NOT_FOUND");
    if ("variantId" in target && !(own.get(target.variantId) ?? []).some(image => image.id === target.imageId)) fail("IMAGE_NOT_FOUND");
    const after = "productId" in target
      ? { ...before, images: before.images.filter(image => image.id !== target.imageId) }
      : { ...before, variants: before.variants.map(variant => variant.id === target.variantId ? { ...variant, images: variant.images.filter(image => image.id !== target.imageId) } : variant) };
    return photoRemovalImpact(before, after);
  }
  async function lockProducts(tx: Tx, ownerId: string, ids: string[]) {
    if (!ids.length) return [];
    return tx.$queryRaw<{ id: string; name: string; status: string; version: number; kind: string; internalUse: boolean }[]>(Prisma.sql`
      SELECT id, name, status::text AS status, version, kind::text AS kind, "internalUse" FROM inventory_products WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY id FOR UPDATE`);
  }
  async function lockItems(tx: Tx, ownerId: string, ids: string[]) {
    if (!ids.length) return [];
    return tx.$queryRaw<{ id: string; productId: string; stock: number; damagedStock: number; atSupplierStock: number; dataVersion: number; stockVersion: number; archived: boolean }[]>(Prisma.sql`
      SELECT id, "productId", stock, "damagedStock", "atSupplierStock", "dataVersion", "stockVersion", "archivedAt" IS NOT NULL AS archived FROM inventory_items WHERE "userId" = ${ownerId} AND id IN (${Prisma.join([...new Set(ids)].sort())}) ORDER BY id FOR UPDATE`);
  }
  /** I-12: a variant archived with «Quitar variante» is read-only until it is reactivated. */
  function activeOnly(locked: { id: string; archived: boolean }[]) {
    const archived = locked.filter(item => item.archived).map(item => item.id).sort();
    if (archived.length) fail("VARIANT_ARCHIVED", { itemIds: archived });
  }
  /** The terms of one owned variant, locked, at the version the caller read; null when it has no price yet. */
  async function offerTerms(tx: Tx, ownerId: string, itemId: string, expectedVersion: number) {
    const locked = await lockItems(tx, ownerId, [itemId]);
    if (!locked.length) fail("VARIANT_NOT_FOUND");
    activeOnly(locked);
    const terms = await tx.itemCommercialTerms.findFirst({ where: { itemId, userId: ownerId } });
    if (terms && terms.version !== expectedVersion) fail("TERMS_VERSION_CONFLICT");
    return terms;
  }
  const offerView = (terms: Prisma.ItemCommercialTermsGetPayload<object>) =>
    ({ itemId: terms.itemId, termsVersion: terms.version, listPrice: precioVigente(terms).listPrice.toString(), ...currentPriceView(terms) });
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
  /** Fails with IMEI_REPEATED / SERIAL_REPEATED inside the request and IMEI_TAKEN / SERIAL_TAKEN in the account (with its product). */
  async function identifiersFree(tx: Tx, ownerId: string, units: UnitInput[]) {
    const repeated = repeatedIdentifier(units);
    if (repeated) fail(repeated.kind === "IMEI" ? "IMEI_REPEATED" : "SERIAL_REPEATED", repeated.kind === "IMEI" ? { imei: repeated.value } : { serial: repeated.value });
    const taken = await identifierTaken(tx, ownerId, units);
    if (taken) fail(taken.code, taken.details);
  }
  const unitView = (unit: { id: string; imei1: string; imei2: string | null; serial: string | null; condition: string; purchaseCost: bigint | null; note?: string | null; status: string; version: number; createdAt?: Date; updatedAt?: Date }) => ({
    id: unit.id, imei1: unit.imei1, imei2: unit.imei2, serial: unit.serial, condition: unit.condition, purchaseCost: unit.purchaseCost?.toString() ?? null,
    note: unit.note ?? null, status: unit.status, version: unit.version, createdAt: unit.createdAt?.toISOString() ?? null, updatedAt: unit.updatedAt?.toISOString() ?? null,
  });
  type MovementRow = Awaited<ReturnType<Tx["inventoryMovement"]["create"]>>;
  const movementView = (movement: MovementRow) => ({ id: movement.id, type: movement.type, bucket: movement.bucket, quantity: movement.quantity, previousStock: movement.previousStock,
    resultingStock: movement.resultingStock, transferId: movement.transferId, unitId: movement.unitId, createdAt: movement.createdAt.toISOString() });

  // ---- S-2: receipts with units keep their ids; IMEI, serial and note are read again from the unit ----
  type UnitAnswer = ReturnType<typeof unitView>;
  type Warning = { imei: string; code: "IMEI_CHECK_DIGIT" };
  /** A check-digit warning as the unit and slot of its IMEI (IMEI are unique per account among the units that take theirs). */
  async function warningRefs(tx: Tx, ownerId: string, warnings: Warning[]) {
    if (!warnings.length) return [];
    const imeis = [...new Set(warnings.map(warning => warning.imei))];
    const units = await tx.inventoryUnit.findMany({ where: { ownerId, identityReleasedAt: null, OR: [{ imei1: { in: imeis } }, { imei2: { in: imeis } }] }, select: { id: true, imei1: true, imei2: true } });
    return warnings.map(warning => {
      const unit = units.find(row => row.imei1 === warning.imei || row.imei2 === warning.imei);
      if (!unit) throw new Error("RECEIPT_UNIT_MISSING");
      return { unitId: unit.id, slot: unit.imei1 === warning.imei ? 1 : 2, code: warning.code };
    });
  }
  async function unitsByIds(tx: Tx, ownerId: string, ids: string[]) {
    const rows = await tx.inventoryUnit.findMany({ where: { ownerId, id: { in: ids } } });
    return ids.map(id => { const row = rows.find(unit => unit.id === id); if (!row) throw new Error("RECEIPT_UNIT_MISSING"); return row; });
  }
  async function warningsOf(tx: Tx, ownerId: string, refs: unknown): Promise<Warning[]> {
    const list = refs as { unitId: string; slot: 1 | 2; code: "IMEI_CHECK_DIGIT" }[];
    const units = await unitsByIds(tx, ownerId, [...new Set(list.map(ref => ref.unitId))]);
    return list.map(ref => { const unit = units.find(row => row.id === ref.unitId)!; return { imei: (ref.slot === 1 ? unit.imei1 : unit.imei2)!, code: ref.code }; });
  }
  const unitReceiveReceipt = (ownerId: string): InventoryReceiptCodec<{ variant: { id: string }; units: UnitAnswer[]; movements: unknown[]; warnings: Warning[] }> => ({
    toRef: async (tx, r) => ({ itemId: r.variant.id, unitIds: r.units.map(unit => unit.id), movements: r.movements, warnings: await warningRefs(tx, ownerId, r.warnings) }),
    fromRef: async (tx, ref) => ({ variant: await viewVariant(tx, ownerId, refText(ref, "itemId")), units: (await unitsByIds(tx, ownerId, ref.unitIds as string[])).map(unitView),
      movements: ref.movements as unknown[], warnings: await warningsOf(tx, ownerId, ref.warnings) }) });
  type BucketAnswer = { variant: { id: string }; movements: unknown[]; loss: unknown; writeOffWithoutCost: boolean; units: unknown[]; replacement: UnitAnswer | null; warnings: Warning[] };
  const bucketActionReceipt = (ownerId: string): InventoryReceiptCodec<BucketAnswer> => ({
    toRef: async (tx, r) => ({ itemId: r.variant.id, movements: r.movements, loss: r.loss, writeOffWithoutCost: r.writeOffWithoutCost, units: r.units,
      replacementId: r.replacement?.id ?? null, warnings: await warningRefs(tx, ownerId, r.warnings) }),
    fromRef: async (tx, ref) => ({ variant: await viewVariant(tx, ownerId, refText(ref, "itemId")), movements: ref.movements as unknown[], loss: ref.loss,
      writeOffWithoutCost: ref.writeOffWithoutCost === true, units: ref.units as unknown[],
      replacement: typeof ref.replacementId === "string" ? unitView((await unitsByIds(tx, ownerId, [ref.replacementId]))[0]!) : null,
      warnings: await warningsOf(tx, ownerId, ref.warnings) }) });
  const productConvertReceipt = (ownerId: string): InventoryReceiptCodec<{ product: { id: string }; warnings: Warning[] }> => ({
    toRef: async (tx, r) => ({ productId: r.product.id, warnings: await warningRefs(tx, ownerId, r.warnings) }),
    fromRef: async (tx, ref) => ({ product: await productResult(tx, ownerId, refText(ref, "productId")), warnings: await warningsOf(tx, ownerId, ref.warnings) }) });

  /** The supplier of a row of the at-supplier bucket: free text or, since F2c-7, a registered one of the account with its name copied. */
  async function supplierOf(tx: Tx, ownerId: string, input: z.infer<typeof bucketActionSchema>) {
    if (!BUCKET_ACTIONS[input.action as BucketAction].supplier) return { supplierName: null, supplierNote: null };
    const registered = input.supplierId ? await tx.supplier.findFirst({ where: { id: input.supplierId, ownerId }, select: { id: true, name: true } }) ?? fail("SUPPLIER_NOT_FOUND") : null;
    return { supplierName: registered?.name ?? input.supplierName ?? null, supplierNote: input.supplierNote ?? null, ...(registered ? { supplierId: registered.id } : {}) };
  }

  /**
   * I-5a: one action of section 4 on chosen units of a UNIT variant (the «Unidad» column). Each unit moves alone: a TRANSFER of two
   * rows (its own transferId) or a write-off OUT with the loss at the unit's cost, else the reference cost. RETURN_FROM_SUPPLIER with
   * a replacement brings a new unit with its IMEI into AVAILABLE (the TRANSFER's entry row) and leaves the old one WRITTEN_OFF,
   * «Reemplazada por el proveedor». Units are locked after the item.
   */
  async function unitBucketAction(tx: Tx, ownerId: string, locked: { id: string; stock: number; damagedStock: number; atSupplierStock: number }, input: z.infer<typeof bucketActionSchema>) {
    if (!input.unitIds) return fail("UNITS_REQUIRED", { quantity: input.quantity });
    const rule = BUCKET_ACTIONS[input.action as BucketAction], unitRule = UNIT_ACTIONS[input.action as BucketAction];
    if (input.replacement) await identifiersFree(tx, ownerId, [input.replacement]);
    const units = await lockUnits(tx, ownerId, input.unitIds);
    const missing = input.unitIds.filter(id => units.get(id)?.itemId !== locked.id).sort();
    if (missing.length) fail("UNIT_NOT_FOUND", { unitIds: missing });
    const wrong = input.unitIds.filter(id => !unitRule.from.includes(units.get(id)!.status)).sort();
    if (wrong.length) fail("UNIT_WRONG_STATE", { unitIds: wrong, expected: unitRule.from });
    const terms = await tx.itemCommercialTerms.findUnique({ where: { itemId: locked.id } });
    const variant = await tx.inventoryItem.findUniqueOrThrow({ where: { id: locked.id }, select: { condition: true } });
    const counters = { stock: locked.stock, damagedStock: locked.damagedStock, atSupplierStock: locked.atSupplierStock };
    const supplier = await supplierOf(tx, ownerId, input);
    const movements: MovementRow[] = [];
    const results: { id: string; status: string; loss: string | null; replacedBy: string | null }[] = [];
    let lossTotal = 0n, withoutCost = 0, replacementId: string | null = null;
    const event = (action: string, reason = input.reason) => ({ action, reason, operationId: input.operationId, actorId: authorIn(ownerId) });
    for (const id of [...input.unitIds].sort()) {
      const unit: LockedUnit = units.get(id)!;
      const from = bucketOf(unit.status)!;
      const fromColumn = BUCKET_COLUMN[from];
      if (rule.to === null) {
        // Write-off: OUT of its bucket, the loss at the unit's cost, else the reference cost (copied).
        const cost = unit.purchaseCost ?? terms?.referenceUnitCost ?? null;
        movements.push(await tx.inventoryMovement.create({ data: unitMovement(locked.id, id, `${input.operationId}:${id}`, { type: "OUT", bucket: from, previousStock: counters[fromColumn],
          resultingStock: counters[fromColumn] - 1, reason: input.reason, actorUserId: authorIn(ownerId), origin: "MANUAL", lossUnitCost: cost, lossTotal: cost,
          ...(from === "AT_SUPPLIER" ? supplier : {}) }) }));
        counters[fromColumn] -= 1;
        if (cost === null) withoutCost++; else lossTotal += cost;
        await moveUnit(tx, ownerId, unit, unitRule.to, event(input.action));
        results.push({ id, status: unit.status, loss: cost?.toString() ?? null, replacedBy: null });
        continue;
      }
      // Transfer: out of its bucket and into the target one, two rows with one transferId. A replacement enters as a new unit.
      const toColumn = BUCKET_COLUMN[rule.to];
      if (counters[toColumn] + 1 > 2147483647) fail("BUCKET_LIMIT");
      const transferId = randomUUID();
      const incoming = input.replacement
        ? await insertUnit(tx, ownerId, locked.id, { ...input.replacement, condition: input.replacement.condition ?? unit.condition ?? variant.condition,
            purchaseCost: input.replacement.purchaseCost === undefined ? unit.purchaseCost?.toString() ?? null : input.replacement.purchaseCost }, event("SUPPLIER_REPLACEMENT"))
        : unit;
      movements.push(await tx.inventoryMovement.create({ data: unitMovement(locked.id, id, `${input.operationId}:${id}`, { type: "TRANSFER", bucket: from, previousStock: counters[fromColumn],
        resultingStock: counters[fromColumn] - 1, reason: input.reason, actorUserId: authorIn(ownerId), origin: "MANUAL", transferId, ...(from === "AT_SUPPLIER" ? supplier : {}) }) }));
      counters[fromColumn] -= 1;
      movements.push(await tx.inventoryMovement.create({ data: unitMovement(locked.id, incoming.id, `${input.operationId}:${id}:2`, { type: "TRANSFER", bucket: rule.to, previousStock: counters[toColumn],
        resultingStock: counters[toColumn] + 1, reason: input.reason, actorUserId: authorIn(ownerId), origin: "MANUAL", transferId, ...(rule.to === "AT_SUPPLIER" ? supplier : {}) }) }));
      counters[toColumn] += 1;
      if (input.replacement) {
        replacementId = incoming.id;
        await moveUnit(tx, ownerId, unit, "WRITTEN_OFF", event("REPLACED_BY_SUPPLIER", REPLACED_BY_SUPPLIER_REASON));
      } else await moveUnit(tx, ownerId, unit, unitRule.to, event(input.action));
      results.push({ id, status: unit.status, loss: null, replacedBy: input.replacement ? incoming.id : null });
    }
    await tx.inventoryItem.update({ where: { id: locked.id }, data: counters });
    const replacement = replacementId ? await tx.inventoryUnit.findUniqueOrThrow({ where: { id: replacementId } }) : null;
    return { result: {
      variant: await viewVariant(tx, ownerId, locked.id), movements: movements.map(movementView),
      loss: rule.to === null && withoutCost < input.unitIds.length ? { unitCost: input.unitIds.length === 1 ? lossTotal.toString() : null, total: lossTotal.toString() } : null,
      writeOffWithoutCost: rule.to === null && withoutCost > 0, units: results, replacement: replacement ? unitView(replacement) : null,
      warnings: input.replacement ? imeiWarnings([input.replacement]) : [],
    } };
  }

  /** Creates one variant of a QUANTITY or UNIT reference, with its commercial terms when it has a price; the warranty follows the kind. */
  async function insertVariant(tx: Tx, ownerId: string, product: { id: string; name: string; kind?: string }, input: VariantInput) {
    await identityFree(tx, ownerId, { sku: input.sku, barcode: input.barcode ?? null });
    const item = await tx.inventoryItem.create({ data: {
      userId: ownerId, productId: product.id, name: checkedName(product.name, input.attributes), sku: input.sku, barcode: input.barcode ?? null,
      minimumStock: input.minimumStock, condition: input.condition, warrantyDays: input.warrantyDays ?? defaultWarrantyDays((product.kind ?? "QUANTITY") as InventoryKind, input.condition), ...attributeColumns(input.attributes),
    } });
    if (input.price != null) await tx.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: BigInt(input.price), referenceUnitCost: input.cost == null ? null : BigInt(input.cost) } });
    return item.id;
  }

  /** F2c-2b (docs/purchases-contract.md, 20): an entry with its cost, which is averaged into the cost of the variant. */
  async function costEntry(tx: Tx, ownerId: string, itemId: string, input: { key: string; quantity: number; reason: string }, cost: EntryCost) {
    try { return await applyInventoryMovement(tx, ownerId, itemId, { ...input, type: "IN" }, undefined, cost); } catch (error) {
      if (error instanceof Error && error.message === "ENTRY_AMOUNT_TOO_LARGE") return fail("ENTRY_AMOUNT_TOO_LARGE");
      throw error;
    }
  }

  /**
   * I-8b: the rows of a quick creation (contract 9.11), all or none. Checks the whole list before writing: stock by kind, names, SKUs
   * and barcodes repeated in the list or taken in the account (with every offender, so the form marks each row). Then each variant
   * with its terms and, for QUANTITY with initial stock, an entry «Alta inicial» (option A of 09/12/2026: the cost is the variant's
   * reference cost; the receipt keeps quantity and cost of each entry). The caller holds the money lock and the reference.
   */
  async function insertQuickVariants(tx: Tx, ownerId: string, product: { id: string; name: string; kind: string; internalUse: boolean }, input: QuickVariantInput[], existingNames: string[] = []) {
    // F4-3: a spare part has no sale price: its cost is kept with a price of 0, whatever the form sends.
    const rows = product.internalUse ? input.map(row => ({ ...row, price: row.cost == null ? null : "0" })) : input;
    const offenders = (key: (row: QuickVariantInput) => string | null) => {
      const seen = new Map<string, number>();
      for (const row of rows) { const value = key(row); if (value) seen.set(value, (seen.get(value) ?? 0) + 1); }
      return [...seen].filter(([, count]) => count > 1).map(([value]) => value).sort();
    };
    if (product.kind !== "QUANTITY" && rows.some(row => row.initialStock > 0)) fail("STOCK_NOT_ALLOWED", { kind: product.kind });
    if (product.kind === "SERVICE" && rows.some(row => row.minimumStock > 0)) fail("STOCK_NOT_ALLOWED", { kind: product.kind });
    // I-8c (owner's decision of 10/12/2026): a row with initial stock needs its cost (0 is a cost). With every offender, so the form marks each row.
    const withoutCost = [...new Set(rows.filter(row => row.initialStock > 0 && row.cost == null).map(row => row.sku.toUpperCase()))].sort();
    if (withoutCost.length) fail("COST_REQUIRED", { skus: withoutCost });
    const names = rows.map(row => checkedName(product.name, row.attributes));
    const existing = new Set(existingNames.map(name => name.toLocaleLowerCase("es")));
    const repeatedNames = [...new Set(names.filter((name, index) => existing.has(name.toLocaleLowerCase("es")) || names.findIndex(other => other.toLocaleLowerCase("es") === name.toLocaleLowerCase("es")) !== index))];
    if (repeatedNames.length) fail("VARIANT_REPEATED", { names: repeatedNames });
    const repeatedSkus = offenders(row => row.sku.toUpperCase());
    if (repeatedSkus.length) fail("SKU_REPEATED", { skus: repeatedSkus });
    const repeatedBarcodes = offenders(row => row.barcode ?? null);
    if (repeatedBarcodes.length) fail("BARCODE_REPEATED", { barcodes: repeatedBarcodes });
    const skus = rows.map(row => row.sku.toUpperCase()), barcodes = rows.flatMap(row => row.barcode ? [row.barcode] : []);
    const takenSkus = await tx.$queryRaw<{ sku: string }[]>`SELECT upper(sku) AS sku FROM inventory_items WHERE "userId" = ${ownerId} AND upper(sku) = ANY(${skus}::text[]) ORDER BY 1`;
    if (takenSkus.length) fail("SKU_TAKEN", { skus: takenSkus.map(row => row.sku) });
    const takenBarcodes = barcodes.length ? await tx.$queryRaw<{ barcode: string }[]>`SELECT barcode FROM inventory_items WHERE "userId" = ${ownerId} AND barcode = ANY(${barcodes}::text[]) ORDER BY 1` : [];
    if (takenBarcodes.length) fail("BARCODE_TAKEN", { barcodes: takenBarcodes.map(row => row.barcode) });
    const variantIds: string[] = [], entries: { variantId: string; sku: string; quantity: number; unitCost: string | null }[] = [];
    for (const [index, row] of rows.entries()) {
      const item = await tx.inventoryItem.create({ data: {
        userId: ownerId, productId: product.id, name: names[index]!, sku: row.sku, barcode: row.barcode ?? null, minimumStock: row.minimumStock, condition: row.condition,
        warrantyDays: row.warrantyDays ?? defaultWarrantyDays(product.kind as InventoryKind, row.condition), ...attributeColumns(row.attributes),
      } });
      // F2c-2b: with initial stock, its entry leaves the terms (the first cost of the variant is the one of the entry). A cost always comes with its price (schema).
      if (row.price != null && row.initialStock === 0) await tx.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: BigInt(row.price), referenceUnitCost: row.cost == null ? null : BigInt(row.cost) } });
      variantIds.push(item.id);
      if (row.initialStock > 0) {
        await costEntry(tx, ownerId, item.id, { key: randomUUID(), quantity: row.initialStock, reason: INITIAL_ENTRY_REASON }, { unitCost: BigInt(row.cost!), newSalePrice: BigInt(row.price!), drafts: [] });
        entries.push({ variantId: item.id, sku: item.sku, quantity: row.initialStock, unitCost: row.cost ?? null });
      }
    }
    const valueAtCost = entries.reduce((total, entry) => total + (entry.unitCost === null ? 0n : BigInt(entry.unitCost) * BigInt(entry.quantity)), 0n);
    return { variantIds, entries, totals: { variants: variantIds.length, stock: entries.reduce((total, entry) => total + entry.quantity, 0), valueAtCost: valueAtCost.toString(),
      entriesWithoutCost: entries.filter(entry => entry.unitCost === null).length } };
  }

  /** I-10b (contract 9.16): «También sirve para» of the rows just created, in the same transaction. Without models the answer is the earlier one. */
  async function quickModels(tx: Tx, ownerId: string, variantIds: string[], input: QuickModels) {
    if (!withModels(input)) return { events: [], added: {} };
    const { events, compatibilities } = await addModelsToNewVariants(tx, ownerId, variantIds, input.variants.map(row => row.compatibleModels), input.compatibleModelsForAll, fail);
    return { events, added: { compatibilities } };
  }

  return {
    // I-10: «También sirve para» (contract 9.15).
    ...makeItemCompatibilityMethods(write, read, fail),
    // ---- I-8b: quick creation (contract 9.11) ----
    /** A reference with up to QUICK_VARIANTS_MAX (100 since I-9) variants, their prices and initial stock in one transaction; a repeated operation answers the same. */
    quickCreateProduct(ownerId: string, input: z.infer<typeof quickCreateSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_QUICK_CREATE", ownerId, input, quickLocks(input), async tx => {
        await category(tx, ownerId, input.product.categoryId);
        const product = await tx.inventoryProduct.create({ data: { ownerId, name: input.product.name, kind: input.product.kind, internalUse: input.product.internalUse ?? false, categoryId: input.product.categoryId ?? null,
          brand: input.product.brand ?? null, description: input.product.description ?? null } });
        const created = await insertQuickVariants(tx, ownerId, { id: product.id, name: product.name, kind: product.kind, internalUse: product.internalUse }, input.variants);
        const { events, added } = await quickModels(tx, ownerId, created.variantIds, input);
        return { result: { product: await productResult(tx, ownerId, product.id), ...created, ...added }, events };
      });
    },
    /** More variants for an existing reference, with the same rules; another owner's reference answers as missing. */
    addVariants(ownerId: string, productId: string, input: z.infer<typeof addVariantsSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANTS_QUICK_CREATE", productId, input, quickLocks(input), async tx => {
        const [product] = await lockProducts(tx, ownerId, [productId]);
        if (!product) fail("PRODUCT_NOT_FOUND");
        if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        const existing = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId }, select: { name: true } });
        const created = await insertQuickVariants(tx, ownerId, product!, input.variants, existing.map(row => row.name));
        const { events, added } = await quickModels(tx, ownerId, created.variantIds, input);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), ...created, ...added }, events };
      });
    },
    /** SKU suggestions (a read, no receipt): one query of the account's SKUs that could collide with the list. */
    suggestSkus(ownerId: string, input: z.infer<typeof skuSuggestSchema>) {
      return read(async tx => {
        const written = input.rows.flatMap(row => row.sku ? [row.sku.toUpperCase()] : []);
        const bases = skuBases(input.name, input.rows).map(base => base.toUpperCase());
        const patterns = bases.map(base => `${base.replace(/[\\%_]/g, "\\$&")}-%`);
        const rows = await tx.$queryRaw<{ sku: string }[]>`SELECT upper(sku) AS sku FROM inventory_items WHERE "userId" = ${ownerId}
          AND (upper(sku) = ANY(${[...written, ...bases]}::text[]) OR upper(sku) LIKE ANY(${patterns}::text[]))`;
        return { rows: suggestSkus(input.name, input.rows, new Set(rows.map(row => row.sku))) };
      });
    },

    // ---- I-8a: photos (docs/inventory-v2-contract.md, 9.12) ----
    /** A file already in Storage (uploaded by the route) becomes a general photo. Replayed: the stored answer, and the route removes the new file. */
    addGeneralPhoto(ownerId: string, productId: string, input: { operationId: string; alt: string | null; fileHash: string }, storagePath: string) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_IMAGE_UPLOAD", productId, { alt: input.alt, fileHash: input.fileHash }, "standard", async tx => {
        await photoProduct(tx, ownerId, productId);
        const image = await addToGallery(tx, ownerId, productId, storagePath, input.alt, false);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), imageId: image.id } };
      });
    },
    /** The order of the whole gallery; the first one is the main photo. */
    orderGeneralPhotos(ownerId: string, productId: string, input: z.infer<typeof photoOrderSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_IMAGE_ORDER", productId, input, "standard", async tx => {
        await photoProduct(tx, ownerId, productId);
        const current = await gallery(tx, ownerId, productId);
        if (current.length !== input.imageIds.length || current.some(row => !input.imageIds.includes(row.id))) fail("IMAGE_LIST_CHANGED");
        await renumberGallery(tx, productId, input.imageIds.map(id => ({ id })));
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId) } };
      });
    },
    /** The main general photo: it moves to the first place, the others keep their order. */
    setGeneralPrimary(ownerId: string, productId: string, imageId: string, input: z.infer<typeof photoOperationSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_IMAGE_PRIMARY", imageId, { ...input, productId }, "standard", async tx => {
        await photoProduct(tx, ownerId, productId);
        const current = await gallery(tx, ownerId, productId), image = current.find(row => row.id === imageId);
        if (!image) fail("IMAGE_NOT_FOUND");
        await renumberGallery(tx, productId, [image!, ...current.filter(row => row.id !== imageId)]);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId) } };
      });
    },
    /** What removing a general photo or a photo of a variant would do (a read): variants left without a photo and leaving the store. */
    photoImpact(ownerId: string, target: { productId: string; imageId: string } | { variantId: string; imageId: string }) {
      return read(async tx => {
        const product = "productId" in target ? await loadProduct(tx, ownerId, target.productId)
          : await (async () => { const item = await tx.inventoryItem.findFirst({ where: { id: target.variantId, userId: ownerId }, select: { productId: true } }); if (!item) fail("VARIANT_NOT_FOUND"); return loadProduct(tx, ownerId, item!.productId); })();
        return { impact: await removalImpact(tx, ownerId, product, target) };
      });
    },
    deleteGeneralPhoto(ownerId: string, productId: string, imageId: string, input: z.infer<typeof photoOperationSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_IMAGE_DELETE", imageId, { ...input, productId }, "standard", async tx => {
        await photoProduct(tx, ownerId, productId);
        const current = await gallery(tx, ownerId, productId), image = current.find(row => row.id === imageId);
        if (!image) fail("IMAGE_NOT_FOUND");
        const impact = await removalImpact(tx, ownerId, await loadProduct(tx, ownerId, productId), { productId, imageId });
        await tx.inventoryProductImage.delete({ where: { id: imageId } });
        await renumberGallery(tx, productId, current.filter(row => row.id !== imageId));
        await releaseFile(tx, image!.storagePath);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), impact } };
      });
    },
    /** The photos of a variant, its own ones (the panel shows them in «Fotos de esta variante»). */
    variantPhotos(ownerId: string, variantId: string) {
      return read(async tx => {
        const item = await tx.inventoryItem.findFirst({ where: { id: variantId, userId: ownerId }, select: { id: true, images: { orderBy: PHOTO_ORDER, select: { id: true, storagePath: true, alt: true, position: true, isPrimary: true } } } });
        if (!item) fail("VARIANT_NOT_FOUND");
        return { images: item!.images.map(image => ({ id: image.id, imagePath: image.storagePath, alt: image.alt, position: image.position, isPrimary: image.isPrimary })) };
      });
    },
    deleteVariantPhoto(ownerId: string, variantId: string, imageId: string, input: z.infer<typeof photoOperationSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_IMAGE_DELETE", imageId, { ...input, variantId }, "standard", async tx => {
        const { productId } = await photoVariant(tx, ownerId, variantId);
        const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, inventoryItemId: variantId } });
        if (!image) fail("IMAGE_NOT_FOUND");
        const impact = await removalImpact(tx, ownerId, await loadProduct(tx, ownerId, productId), { variantId, imageId });
        await tx.inventoryItemImage.delete({ where: { id: imageId } });
        if (image!.isPrimary) {
          const next = await tx.inventoryItemImage.findFirst({ where: { inventoryItemId: variantId }, orderBy: PHOTO_ORDER, select: { id: true } });
          if (next) await tx.inventoryItemImage.update({ where: { id: next.id }, data: { isPrimary: true } });
        }
        await releaseFile(tx, image!.storagePath);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), impact } };
      });
    },
    /** «Usar para todas las variantes»: the photo of a variant moves to the general gallery, with the same file (never a copy). */
    promoteVariantPhoto(ownerId: string, variantId: string, imageId: string, input: z.infer<typeof photoOperationSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_IMAGE_PROMOTE", imageId, { ...input, variantId }, "standard", async tx => {
        const { productId } = await photoVariant(tx, ownerId, variantId);
        const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, inventoryItemId: variantId } });
        if (!image) fail("IMAGE_NOT_FOUND");
        const general = await addToGallery(tx, ownerId, productId, image!.storagePath, image!.alt, false);
        await tx.inventoryItemImage.delete({ where: { id: imageId } });
        if (image!.isPrimary) {
          const next = await tx.inventoryItemImage.findFirst({ where: { inventoryItemId: variantId }, orderBy: PHOTO_ORDER, select: { id: true } });
          if (next) await tx.inventoryItemImage.update({ where: { id: next.id }, data: { isPrimary: true } });
        }
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), imageId: general.id } };
      });
    },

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
        // I-7: a service has no stock: never low nor out of stock.
        const notService = Prisma.sql`NOT EXISTS (SELECT 1 FROM inventory_products sp WHERE sp.id = i."productId" AND sp.kind = 'SERVICE')`;
        if (query.lowStock) variantFilters.push(Prisma.sql`i."minimumStock" > 0 AND i.stock > 0 AND i.stock <= i."minimumStock" AND ${notService}`);
        if (query.outOfStock) variantFilters.push(Prisma.sql`i.stock = 0 AND ${notService}`);
        if (query.damaged) variantFilters.push(Prisma.sql`i."damagedStock" > 0`);
        if (query.noPrice) variantFilters.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM item_commercial_terms t WHERE t."itemId" = i.id)`);
        if (query.compatibleModelId) variantFilters.push(Prisma.sql`EXISTS (SELECT 1 FROM compatibility_sets s JOIN item_compatibilities c ON c."setId" = s.id AND c."ownerId" = s."ownerId"
          WHERE s."inventoryItemId" = i.id AND s."ownerId" = ${ownerId} AND s."retiredAt" IS NULL AND c."modelId" = ${query.compatibleModelId} AND c.status::text IN ('PENDING', 'VERIFIED'))`);
        const search = query.q ? searchCondition(query.q) : null;
        if (search) variantFilters.push(search.sql);
        const productFilters: Prisma.Sql[] = [Prisma.sql`p."ownerId" = ${ownerId}`, sectionSql("p", query.section === "parts")];
        if (query.kind) productFilters.push(Prisma.sql`p.kind = ${query.kind}::"InventoryProductKind"`);
        if (query.status !== "all") productFilters.push(Prisma.sql`p.status = ${query.status === "active" ? "ACTIVE" : "ARCHIVED"}::"InventoryProductStatus"`);
        if (query.categoryId === "none") productFilters.push(Prisma.sql`p."categoryId" IS NULL`);
        else if (query.categoryId) productFilters.push(Prisma.sql`p."categoryId" = ${query.categoryId}`);
        if (variantFilters.length) productFilters.push(Prisma.sql`EXISTS (SELECT 1 FROM inventory_items i WHERE i."productId" = p.id AND i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND ${Prisma.join(variantFilters, " AND ")})`);
        // C-5: the rules of the store stay in store-eligibility.ts; here only its ids.
        if (query.store) productFilters.push(Prisma.sql`p.id = ANY(${(await tx.inventoryProduct.findMany({ where: { ownerId, ...storeFilterWhere[query.store] }, select: { id: true } })).map(row => row.id)})`);
        const ids = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT p.id FROM inventory_products p WHERE ${Prisma.join(productFilters, " AND ")}
          ORDER BY p.name, p.id LIMIT ${PAGE_SIZE + 1} OFFSET ${(query.page - 1) * PAGE_SIZE}`);
        const page = ids.slice(0, PAGE_SIZE).map(row => row.id);
        const rows = await tx.inventoryProduct.findMany({ where: { ownerId, id: { in: page } }, include: productInclude });
        const byId = new Map(rows.map(row => [row.id, row]));
        const { views, models } = await viewProducts(tx, ownerId, page.map(id => byId.get(id)!), false);
        // I-10: «sirve para A37» on each variant that the search found by a compatible model.
        const products = query.q ? views.map(view => ({ ...view, variants: view.variants.map(variant => ({ ...variant, matchedModels: matchedModels(models.get(variant.id) ?? [], query.q) })) })) : views;
        return { products, page: query.page, pageSize: PAGE_SIZE, hasMore: ids.length > PAGE_SIZE };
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
        return { product: (await viewProducts(tx, ownerId, [product])).views[0]!, compatibleModels: [...models.values()].map(model => ({ ...model, variantIds: model.variantIds.sort() })) };
      });
    },
    createProduct(ownerId: string, input: z.infer<typeof createProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_CREATE", ownerId, input, "standard", async tx => {
        await category(tx, ownerId, input.categoryId);
        // I-5a: a UNIT reference (phones by IMEI) gets its variant's default warranty from the condition (new 180, else 30).
        const product = await tx.inventoryProduct.create({ data: { ownerId, name: input.name, kind: input.kind ?? "QUANTITY", categoryId: input.categoryId ?? null, brand: input.brand ?? null, description: input.description ?? null } });
        const variantId = await insertVariant(tx, ownerId, product, input.variant);
        return { result: { product: await productResult(tx, ownerId, product.id), variantId } };
      });
    },
    updateProduct(ownerId: string, id: string, input: z.infer<typeof updateProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_UPDATE", id, input, "standard", async tx => {
        const [current] = await lockProducts(tx, ownerId, [id]);
        if (!current) fail("PRODUCT_NOT_FOUND");
        if (current!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (current!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (input.categoryId !== undefined) await category(tx, ownerId, input.categoryId);
        // I-8a: the panel before I-8a names a photo of a variant as the photo of the reference. It becomes the main general photo, with
        // the same file; the column primaryImageId is no longer written. Null changes nothing.
        const legacyPhoto = input.primaryImageId ? await tx.inventoryItemImage.findFirst({ where: { id: input.primaryImageId, item: { userId: ownerId, productId: id } }, select: { storagePath: true, alt: true } }) : null;
        if (input.primaryImageId && !legacyPhoto) fail("IMAGE_NOT_FOUND");
        if (legacyPhoto) await addToGallery(tx, ownerId, id, legacyPhoto.storagePath, legacyPhoto.alt, true);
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
          version: { increment: 1 },
        } });
        for (const rename of renames) await tx.inventoryItem.update({ where: { id: rename.id }, data: { name: rename.name } });
        return { result: { product: await productResult(tx, ownerId, id) } };
      });
    },
    /**
     * C-5 (docs/catalog-contract.md, 4.4): shows or hides references in the store, all or none. It sets a value, so it needs no version
     * and does not change the one of the reference: an edit open in another tab is still valid. One that is not eligible is marked
     * too, and its reasons say what is missing.
     */
    setStoreVisibility(ownerId: string, input: z.infer<typeof storeVisibilitySchema>) {
      return write(ownerId, input.operationId, "INVENTORY_STORE_VISIBILITY", ownerId, input, "standard", async tx => {
        if ((await lockProducts(tx, ownerId, input.productIds)).length !== input.productIds.length) fail("PRODUCT_NOT_FOUND");
        const { count } = await tx.inventoryProduct.updateMany({ where: { ownerId, id: { in: input.productIds }, storeHidden: !input.storeHidden }, data: { storeHidden: input.storeHidden } });
        const rows = new Map((await tx.inventoryProduct.findMany({ where: { ownerId, id: { in: input.productIds } }, include: productInclude })).map(row => [row.id, row]));
        return { result: { products: input.productIds.map(id => { const state = storeState(rows.get(id)!);
          return { id, store: state.store, variants: rows.get(id)!.variants.map(variant => ({ id: variant.id, store: state.variants.get(variant.id)! })) }; }), changed: count } };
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
        return { result: { product: await productResult(tx, ownerId, id) } };
      });
    },

    // ---- Variants ----
    createVariant(ownerId: string, productId: string, input: z.infer<typeof createVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_CREATE", productId, input, "standard", async tx => {
        const [product] = await lockProducts(tx, ownerId, [productId]);
        if (!product) fail("PRODUCT_NOT_FOUND");
        if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        const variantId = await insertVariant(tx, ownerId, product!, input.variant);
        await tx.inventoryProduct.update({ where: { id: productId }, data: { version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), variantId } };
      });
    },
    updateVariant(ownerId: string, id: string, input: z.infer<typeof updateVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_UPDATE", id, input, "standard", async tx => {
        // F2c-2: a change of only the cost keeps the drafts of the variant; they are sales, locked before the item (draft-cost.ts).
        const drafts = input.terms ? await lockDraftSales(tx, ownerId, [id]) : [];
        const [locked] = await lockItems(tx, ownerId, [id]);
        if (!locked) fail("VARIANT_NOT_FOUND");
        activeOnly([locked!]);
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
          const saved = await tx.itemCommercialTerms.upsert({ where: { itemId: id }, create: { itemId: id, userId: ownerId, ...terms }, update: terms });
          if (item.commercialTerms && onlyCostChanged(item.commercialTerms, saved)) await keepDraftsOnCostChange(tx, drafts, id, item.commercialTerms.version, saved.version, saved.referenceUnitCost);
        }
        return { result: { variant: await viewVariant(tx, ownerId, id) } };
      });
    },

    // ---- I-12: «Quitar variante» (contract 9.21) ----
    /** What «Quitar variante» would do now (GET, never writes): the action, why it cannot, and what the variant has. */
    variantRemoval(ownerId: string, id: string) {
      return read(async tx => removalPlan(tx, ownerId, id));
    },
    /**
     * Applies the plan the owner read, in one transaction under the account money lock (the correction moves stock): the reference, then
     * every variant of it FOR UPDATE (the last active one is counted under the lock). If the plan or the stock version changed, nothing is
     * done (REMOVAL_CHANGED with the new plan).
     */
    removeVariant(ownerId: string, id: string, input: z.infer<typeof removeVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_REMOVE", id, input, "money", async tx => {
        const item = await tx.inventoryItem.findFirst({ where: { id, userId: ownerId }, select: { productId: true } });
        if (!item) fail("VARIANT_NOT_FOUND");
        await lockProducts(tx, ownerId, [item!.productId]);
        const siblings = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: item!.productId }, select: { id: true } });
        await lockItems(tx, ownerId, siblings.map(row => row.id));
        const plan = await removalPlan(tx, ownerId, id);
        if (plan.action !== input.expectedAction || plan.stockVersion !== input.expectedStockVersion) fail("REMOVAL_CHANGED", { removal: plan });
        if (plan.blocked === "LAST_VARIANT") fail("LAST_VARIANT");
        if (plan.blocked === "HAS_STOCK") fail("VARIANT_HAS_STOCK", { stock: plan.stock, damagedStock: plan.damagedStock, atSupplierStock: plan.atSupplierStock });
        if (plan.action === "DELETE") {
          const images = await tx.inventoryItemImage.findMany({ where: { inventoryItemId: id }, select: { id: true, storagePath: true } });
          await tx.inventoryItemImage.deleteMany({ where: { inventoryItemId: id } });
          for (const image of images) await releaseFile(tx, image.storagePath);
          await tx.itemCommercialTerms.deleteMany({ where: { itemId: id, userId: ownerId } });
          await tx.inventoryItem.delete({ where: { id } });
        } else {
          // «Corrección de alta»: its only movement was the initial entry; it is not deleted, an adjustment to 0 follows it.
          if (plan.action === "CORRECT_AND_ARCHIVE" && plan.stock > 0) await applyInventoryMovement(tx, ownerId, id, { key: input.operationId, type: "ADJUSTMENT", quantity: 0, reason: INITIAL_CORRECTION_REASON });
          await tx.inventoryItem.update({ where: { id }, data: { archivedAt: new Date(), archivedById: authorIn(ownerId) } });
        }
        await tx.inventoryProduct.update({ where: { id: item!.productId }, data: { version: { increment: 1 } } });
        return { result: { action: plan.action, variantId: id, product: await productResult(tx, ownerId, item!.productId) } };
      });
    },
    /** «Reactivar»: the variant is active again, as it was (its stock, prices and history did not change). */
    reactivateVariant(ownerId: string, id: string, input: z.infer<typeof reactivateVariantSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_VARIANT_REACTIVATE", id, input, "standard", async tx => {
        const item = await tx.inventoryItem.findFirst({ where: { id, userId: ownerId }, select: { productId: true } });
        if (!item) fail("VARIANT_NOT_FOUND");
        const [product] = await lockProducts(tx, ownerId, [item!.productId]);
        if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        const [locked] = await lockItems(tx, ownerId, [id]);
        if (!locked!.archived) fail("VARIANT_NOT_ARCHIVED");
        await tx.inventoryItem.update({ where: { id }, data: { archivedAt: null, archivedById: null } });
        await tx.inventoryProduct.update({ where: { id: item!.productId }, data: { version: { increment: 1 } } });
        return { result: { variantId: id, product: await productResult(tx, ownerId, item!.productId) } };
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
        if (products.some(product => product.internalUse !== target!.internalUse)) fail("SECTION_MISMATCH");
        const items = await lockItems(tx, ownerId, ids);
        activeOnly(items);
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
          const left = await tx.inventoryItem.count({ where: { userId: ownerId, productId: sourceId, archivedAt: null } });
          // A reference left without variants has no stock in any bucket: it is archived, as history. I-12: also one left with archived ones only.
          await tx.inventoryProduct.update({ where: { id: sourceId }, data: left ? { version: { increment: 1 } } : { status: "ARCHIVED", archivedAt: new Date(), version: { increment: 1 } } });
          if (!left) archived.push(sourceId);
        }
        await tx.inventoryProduct.update({ where: { id: targetId }, data: { version: { increment: 1 } } });

        // Compatibilities (no migration): every variant of the reference receives in its own set the active
        // compatibilities it lacks, each with a COPIED_FROM event naming its source. Nothing is retired or deleted.
        const members = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId: targetId, archivedAt: null }, select: { id: true }, orderBy: { id: "asc" } });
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
          set = set ? await tx.compatibilitySet.update({ where: { id_ownerId: { id: set.id, ownerId } }, data: { version: { increment: 1 }, updatedById: authorIn(ownerId) } })
            : await tx.compatibilitySet.create({ data: { ownerId, inventoryItemId: itemId, createdById: authorIn(ownerId), updatedById: authorIn(ownerId) } });
          events.push({ setId: set.id, entityKind: "SET", entityId: set.id, eventType: before ? "UPDATED" : "CREATED", before, after: { id: set.id, version: set.version, inventoryItemId: itemId } });
          for (const copy of copies) {
            const source = full.get(copy.source.id)!;
            const row = await tx.itemCompatibility.create({ data: {
              id: randomUUID(), ownerId, setId: set.id, modelId: source.modelId, status: source.status, evidenceType: source.evidenceType, evidenceReference: source.evidenceReference,
              note: source.note, verifiedById: source.verifiedById, verifiedAt: source.verifiedAt, createdById: authorIn(ownerId), updatedById: authorIn(ownerId),
            } });
            copied++;
            events.push({ setId: set.id, entityKind: "COMPATIBILITY", entityId: row.id, eventType: "COPIED_FROM",
              after: { id: row.id, modelId: row.modelId, status: row.status, copiedFrom: { compatibilityId: source.id, setId: source.setId, inventoryItemId: source.set.inventoryItemId }, groupedInto: targetId } });
          }
        }
        return { result: { product: await productResult(tx, ownerId, targetId), moved: [...ids].sort(), archivedProducts: archived,
          compatibilities: { copied, conflicts } }, events };
      });
    },

    // ---- Figures of the Inventario page (I-3; GET, never writes) ----
    /**
     * Over active references: how many references and variants; stock valued at reference cost and at sale price (whole
     * pesos, as strings), with how many variants with stock lack a cost or a price; low stock (minimum > 0 and
     * 0 < stock ≤ minimum, the rule of Inicio) and out of stock (stock = 0).
     */
    summary(ownerId: string, parts = false) {
      return read(async tx => {
        const [row] = await tx.$queryRaw<{ products: bigint; variants: bigint; valueAtCost: string; valueAtPrice: string; withoutCost: bigint; withoutPrice: bigint; lowStock: bigint; outOfStock: bigint;
          damagedUnits: bigint; damagedValueAtCost: string; atSupplierUnits: bigint }[]>`
          SELECT count(DISTINCT p.id) AS products, count(i.id) AS variants,
                 coalesce(sum(i.stock::numeric * t."referenceUnitCost") FILTER (WHERE t."referenceUnitCost" IS NOT NULL), 0)::text AS "valueAtCost",
                 coalesce(sum(i.stock::numeric * t."unitSalePrice") FILTER (WHERE t."itemId" IS NOT NULL), 0)::text AS "valueAtPrice",
                 count(i.id) FILTER (WHERE i.stock > 0 AND t."referenceUnitCost" IS NULL) AS "withoutCost",
                 count(i.id) FILTER (WHERE i.stock > 0 AND t."itemId" IS NULL) AS "withoutPrice",
                 count(i.id) FILTER (WHERE p.kind <> 'SERVICE' AND i."minimumStock" > 0 AND i.stock > 0 AND i.stock <= i."minimumStock") AS "lowStock",
                 count(i.id) FILTER (WHERE p.kind <> 'SERVICE' AND i.id IS NOT NULL AND i.stock = 0) AS "outOfStock",
                 coalesce(sum(i."damagedStock"), 0) AS "damagedUnits",
                 coalesce(sum(i."damagedStock"::numeric * t."referenceUnitCost") FILTER (WHERE t."referenceUnitCost" IS NOT NULL), 0)::text AS "damagedValueAtCost",
                 coalesce(sum(i."atSupplierStock"), 0) AS "atSupplierUnits"
            FROM inventory_products p
            LEFT JOIN inventory_items i ON i."productId" = p.id AND i."userId" = p."ownerId" AND i."archivedAt" IS NULL
            LEFT JOIN item_commercial_terms t ON t."itemId" = i.id AND t."userId" = i."userId"
           WHERE p."ownerId" = ${ownerId} AND p.status = 'ACTIVE' AND ${sectionSql("p", parts)}`;
        // I-4: write-offs of this month (Bogotá) over every item of the owner: the copied loss and how many had no cost.
        const [losses] = await tx.$queryRaw<{ lossesThisMonth: string; writeOffsThisMonth: bigint; writeOffsWithoutCost: bigint }[]>`
          SELECT coalesce(sum(m."lossTotal"), 0)::text AS "lossesThisMonth", count(*) AS "writeOffsThisMonth", count(*) FILTER (WHERE m."lossTotal" IS NULL) AS "writeOffsWithoutCost"
            FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
           WHERE i."userId" = ${ownerId} AND ${sectionSql("p", parts)} AND m.type = 'OUT' AND m.bucket <> 'AVAILABLE'
             AND m."createdAt" >= (date_trunc('month', now() AT TIME ZONE 'America/Bogota') AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'`;
        const n = (value: bigint | undefined) => Number(value ?? 0);
        // I-5a: units of active UNIT references per status (available, reserved, damaged… as the buckets count them).
        const unitRows = await tx.$queryRaw<{ status: UnitStatus; count: bigint }[]>`
          SELECT u.status::text AS status, count(*) AS count FROM inventory_units u
            JOIN inventory_items i ON i.id = u."itemId" AND i."userId" = u."ownerId" JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
           WHERE u."ownerId" = ${ownerId} AND i."archivedAt" IS NULL AND p.status = 'ACTIVE' GROUP BY u.status`;
        return { units: unitCounts(unitRows.map(unit => ({ status: unit.status, count: Number(unit.count) }))), products: n(row?.products), variants: n(row?.variants), valueAtCost: row?.valueAtCost ?? "0", valueAtPrice: row?.valueAtPrice ?? "0",
          withoutCost: n(row?.withoutCost), withoutPrice: n(row?.withoutPrice), lowStock: n(row?.lowStock), outOfStock: n(row?.outOfStock),
          damagedUnits: n(row?.damagedUnits), damagedValueAtCost: row?.damagedValueAtCost ?? "0", atSupplierUnits: n(row?.atSupplierUnits),
          lossesThisMonth: losses?.lossesThisMonth ?? "0", writeOffsThisMonth: n(losses?.writeOffsThisMonth), writeOffsWithoutCostThisMonth: n(losses?.writeOffsWithoutCost) };
      });
    },

    // ---- Quick search (GET, never writes) ----
    search(ownerId: string, q: string, limit: number, parts = false) {
      return read(async tx => {
        const sql = searchSql(ownerId, q, limit, parts);
        if (!sql) return { exact: null, products: [] };
        const hits = await tx.$queryRaw<{ productId: string; exact: boolean; relevance: number; available: boolean; variantIds: string[] }[]>(sql);
        // I-5a (contract 6): an exact IMEI or serial of one of the owner's units goes straight to its variant and unit.
        const serial = q.trim(), code = serial.replace(/[\s-]/g, "");
        const unit = serial && !parts ? await tx.inventoryUnit.findFirst({ where: { ownerId, OR: [{ imei1: code }, { imei2: code }, { serial }], item: { archivedAt: null, product: { status: "ACTIVE" } } },
          orderBy: currentUnitFirst, select: { id: true, itemId: true, imei1: true, imei2: true, status: true, item: { select: { productId: true, stock: true } } } }) : null;
        if (unit) {
          const hit = hits.find(entry => entry.productId === unit.item.productId);
          if (hit) { hit.exact = true; hit.variantIds = [unit.itemId, ...hit.variantIds.filter(id => id !== unit.itemId)]; hits.splice(hits.indexOf(hit), 1); hits.unshift(hit); }
          else { hits.unshift({ productId: unit.item.productId, exact: true, relevance: 0, available: unit.item.stock > 0, variantIds: [unit.itemId] }); if (hits.length > limit) hits.pop(); }
        }
        const products = await tx.inventoryProduct.findMany({ where: { ownerId, id: { in: hits.map(hit => hit.productId) } }, include: productInclude });
        const models = await compatibleModelsFor(tx, ownerId, hits.flatMap(hit => hit.variantIds));
        const byId = new Map(products.map(product => [product.id, productView(product, new Map(), models)]));
        const raw = q.trim(), sku = raw.toUpperCase();
        const exacts: { productId: string; variantId: string; matchedBy: "SKU" | "BARCODE" }[] = [];
        const groups = hits.map(hit => {
          const product = byId.get(hit.productId)!;
          const variants = hit.variantIds.map(id => product.variants.find(variant => variant.id === id)!).filter(Boolean).map(variant => {
            const matchedBy = variant.sku === sku ? "SKU" as const : variant.barcode !== null && variant.barcode === raw ? "BARCODE" as const : null;
            if (matchedBy) exacts.push({ productId: product.id, variantId: variant.id, matchedBy });
            return { id: variant.id, name: variant.name, sku: variant.sku, attributes: variant.attributes, condition: variant.condition, price: variant.price, currentPrice: variant.currentPrice, offerApplied: variant.offerApplied, offer: variant.offer, minimumStock: variant.minimumStock,
              available: variant.stock, damaged: variant.damagedStock, imagePath: variant.imagePath, exact: matchedBy !== null,
              // I-10: «sirve para A37» when the search found it by a compatible model.
              compatibleModels: variant.compatibleModels, matchedModels: matchedModels(models.get(variant.id) ?? [], q) };
          });
          // I-7: kind tells Vender a service (no stock, editable price) and a phone (its unit).
          return { id: product.id, name: product.name, kind: product.kind, category: product.category, brand: product.brand, imagePath: product.cardImage?.imagePath ?? null,
            exact: hit.exact, relevance: hit.relevance, available: hit.available, variantCount: product.summary.variantCount, variants };
        });
        const unitExact = unit ? { productId: unit.item.productId, variantId: unit.itemId, matchedBy: unit.imei1 === code || unit.imei2 === code ? "IMEI" as const : "SERIAL" as const, unitId: unit.id, unitStatus: unit.status } : null;
        return { exact: unitExact ?? exacts[0] ?? null, products: groups };
      });
    },

    // ---- F4-3: Repuestos (docs/service-contract.md, 19) ----
    /**
     * «Pasar a Repuestos», or back to Inventario. Nothing of its history changes: sales, orders and movements stay. With history the owner has to
     * accept what changes (PRODUCT_MOVE_CONFIRM, with the figures). Under the money lock: a sale confirms with the mark it reads.
     */
    setInternalUse(ownerId: string, productId: string, input: z.infer<typeof internalUseSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_INTERNAL_USE", productId, input, "money", async tx => {
        const [product] = await lockProducts(tx, ownerId, [productId]);
        if (!product) return fail("PRODUCT_NOT_FOUND");
        if (product.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (product.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (product.internalUse === input.internalUse) fail("SECTION_SAME");
        if (product.kind !== "QUANTITY") fail("PART_KIND");
        const item = { inventoryItem: { productId, userId: ownerId } };
        const impact = {
          sales: await tx.sale.count({ where: { userId: ownerId, status: { not: "DRAFT" }, lines: { some: item } } }), drafts: await tx.sale.count({ where: { userId: ownerId, status: "DRAFT", lines: { some: item } } }),
          pendingOrders: await tx.order.count({ where: { catalog: { userId: ownerId }, status: "PENDING", items: { some: item } } }),
          serviceOrders: await tx.serviceOrder.count({ where: { ownerId, costs: { some: { item: { productId } } } } }),
          withoutPrice: input.internalUse ? 0 : await tx.inventoryItem.count({ where: { userId: ownerId, productId, OR: [{ commercialTerms: { is: null } }, { commercialTerms: { is: { unitSalePrice: 0n } } }] } }),
        };
        const warn = input.internalUse ? impact.sales + impact.drafts + impact.pendingOrders : impact.sales + impact.serviceOrders + impact.withoutPrice;
        if (warn && !input.accept) fail("PRODUCT_MOVE_CONFIRM", { impact });
        // A featured product takes one of the five places of the store: a part gives it back.
        await tx.inventoryProduct.update({ where: { id: productId }, data: { internalUse: input.internalUse, ...(input.internalUse ? { featuredAt: null } : {}), version: { increment: 1 } } });
        return { result: { product: await productResult(tx, ownerId, productId), impact } };
      });
    },
    /** Parts that come in with their cost: one entry, averaged into the cost of the variant since F2c-2b (the orders keep the one they copied). */
    partEntry(ownerId: string, itemId: string, input: z.infer<typeof partEntrySchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PART_ENTRY", itemId, input, "money", async tx => {
        const drafts = await lockDraftSales(tx, ownerId, [itemId]); // A product that was sold before it became a part.
        const [locked] = await lockItems(tx, ownerId, [itemId]);
        if (!locked) return fail("VARIANT_NOT_FOUND");
        activeOnly([locked]);
        const product = await tx.inventoryProduct.findUniqueOrThrow({ where: { id: locked.productId }, select: { internalUse: true, status: true } });
        if (!product.internalUse) fail("PART_REQUIRED");
        if (product.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (locked.stock + input.quantity > 2147483647) fail("BUCKET_LIMIT");
        const movement = await costEntry(tx, ownerId, itemId, { key: input.operationId, quantity: input.quantity, reason: input.reason }, { unitCost: BigInt(input.unitCost), drafts });
        return { result: { variant: await viewVariant(tx, ownerId, itemId), movement: movementView(movement), cost: { before: movement.costBefore?.toString() ?? null, after: movement.costAfter!.toString() } } };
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
        activeOnly([locked!]);
        const product = await tx.inventoryProduct.findUniqueOrThrow({ where: { id: locked!.productId }, select: { kind: true, status: true, ...generalPhotosSelect } });
        // I-5a: on a UNIT variant the action takes the chosen units (contract 4, column «Unidad»).
        if (product.kind === "UNIT") return unitBucketAction(tx, ownerId, locked!, input);
        if (product.kind !== "QUANTITY") fail("KIND_NOT_SUPPORTED");
        if (input.unitIds || input.replacement) fail("UNITS_NOT_ALLOWED");
        const terms = await tx.itemCommercialTerms.findUnique({ where: { itemId } });
        const plan = planBucketAction({ stock: locked!.stock, damagedStock: locked!.damagedStock, atSupplierStock: locked!.atSupplierStock }, input.action, input.quantity, terms?.referenceUnitCost ?? null);
        if ("error" in plan) return fail(plan.error!, { bucket: plan.bucket, available: plan.available });
        if (plan.loss && plan.loss.total > PRICE_MAX) fail("BUCKET_LIMIT");
        const transferId = plan.writeOff ? null : randomUUID();
        const supplier = await supplierOf(tx, ownerId, input);
        const movements = [];
        for (const [index, row] of plan.rows.entries()) {
          movements.push(await tx.inventoryMovement.create({ data: {
            itemId, key: index === 0 ? input.operationId : `${input.operationId}:2`, type: row.type, quantity: input.quantity, previousStock: row.previousStock, resultingStock: row.resultingStock,
            delta: row.resultingStock - row.previousStock, reason: input.reason, actorUserId: authorIn(ownerId), origin: "MANUAL", bucket: row.bucket, transferId,
            ...(row.bucket === "AT_SUPPLIER" ? supplier : {}), ...(plan.writeOff && plan.loss ? { lossUnitCost: plan.loss.unitCost, lossTotal: plan.loss.total } : {}),
          } }));
        }
        await tx.inventoryItem.update({ where: { id: itemId }, data: { stock: plan.counters.stock, damagedStock: plan.counters.damagedStock, atSupplierStock: plan.counters.atSupplierStock } });
        const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: variantInclude });
        return { result: {
          variant: variantView(item, product, undefined, await compatibleModelsFor(tx, ownerId, [itemId])),
          movements: movements.map(movementView),
          loss: plan.loss ? { unitCost: plan.loss.unitCost.toString(), total: plan.loss.total.toString() } : null,
          writeOffWithoutCost: plan.writeOff && !plan.loss,
          // I-5a: the same shape as an action by unit (no units on a QUANTITY variant).
          units: [] as { id: string; status: string; loss: string | null; replacedBy: string | null }[], replacement: null as ReturnType<typeof unitView> | null, warnings: [] as ReturnType<typeof imeiWarnings>,
        } };
      }, bucketActionReceipt(ownerId));
    },

    // ---- I-5a: units with IMEI (contract 3.4, 8 and 9.5) ----
    /**
     * Receives phones into a UNIT variant: one unit per IMEI, each AVAILABLE with its event and its IN of 1 (stock = AVAILABLE units).
     * A 15-digit IMEI whose Luhn digit fails is accepted with a warning. An IMEI or serial already in the account is rejected with
     * the product it belongs to. Account money lock, identity lock (IMEI uniqueness), receipt, then the item FOR UPDATE.
     */
    receiveUnits(ownerId: string, itemId: string, input: z.infer<typeof receiveUnitsSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_UNIT_RECEIVE", itemId, input, "money", async tx => {
        const [locked] = await lockItems(tx, ownerId, [itemId]);
        if (!locked) fail("VARIANT_NOT_FOUND");
        activeOnly([locked!]);
        const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, select: { condition: true, product: { select: { kind: true, status: true } } } });
        if (item.product.kind !== "UNIT") fail("UNIT_KIND_REQUIRED");
        if (item.product.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (locked!.stock + input.units.length > 2147483647) fail("BUCKET_LIMIT");
        await identifiersFree(tx, ownerId, input.units);
        const reason = input.reason ?? "Ingreso de equipos";
        let stock = locked!.stock;
        const created: LockedUnit[] = [], movements: MovementRow[] = [];
        for (const entry of input.units) {
          const unit = await insertUnit(tx, ownerId, itemId, { ...entry, condition: entry.condition ?? item.condition }, { action: "RECEIVED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
          movements.push(await tx.inventoryMovement.create({ data: unitMovement(itemId, unit.id, `${input.operationId}:${unit.id}`, { type: "IN", previousStock: stock, resultingStock: stock + 1, reason, actorUserId: authorIn(ownerId), origin: "MANUAL" }) }));
          stock += 1; created.push(unit);
        }
        await tx.inventoryItem.update({ where: { id: itemId }, data: { stock } });
        const rows = await tx.inventoryUnit.findMany({ where: { ownerId, id: { in: created.map(unit => unit.id) } } });
        const byId = new Map(rows.map(row => [row.id, row]));
        return { result: { variant: await viewVariant(tx, ownerId, itemId), units: created.map(unit => unitView(byId.get(unit.id)!)), movements: movements.map(movementView), warnings: imeiWarnings(input.units) } };
      }, unitReceiveReceipt(ownerId));
    },
    /**
     * Converts a QUANTITY reference to UNIT (contract 8): every variant listed with its stockVersion and as many IMEIs as its available
     * stock, its damaged and at-supplier buckets at 0, and no confirmed sale waiting for delivery. Per variant with stock, an OUT of the
     * whole stock («Conversión a equipos con IMEI») and then one IN of 1 per new unit, so each unit enters with its movement and the
     * stock ends equal to the AVAILABLE units. A variant whose warranty is 0 gets the UNIT default (new 180, else 30).
     */
    convertProduct(ownerId: string, productId: string, input: z.infer<typeof convertProductSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_PRODUCT_CONVERT", productId, input, "money", async tx => {
        const [product] = await lockProducts(tx, ownerId, [productId]);
        if (!product) fail("PRODUCT_NOT_FOUND");
        if (product!.status === "ARCHIVED") fail("PRODUCT_ARCHIVED");
        if (product!.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (product!.kind === "UNIT") fail("PRODUCT_ALREADY_UNIT");
        if (product!.internalUse) fail("PART_KIND");
        if (product!.kind !== "QUANTITY") fail("KIND_NOT_SUPPORTED");
        // I-12: the archived variants change kind with their reference; with stock in any bucket they would need their units first.
        const archivedMembers = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId, archivedAt: { not: null } }, select: { id: true, stock: true, damagedStock: true, atSupplierStock: true }, orderBy: { id: "asc" } });
        const stocked = archivedMembers.filter(item => item.stock + item.damagedStock + item.atSupplierStock > 0).map(item => item.id);
        if (stocked.length) fail("CONVERSION_ARCHIVED_WITH_STOCK", { itemIds: stocked });
        const members = await tx.inventoryItem.findMany({ where: { userId: ownerId, productId, archivedAt: null }, select: { id: true }, orderBy: { id: "asc" } });
        const listed = input.variants.map(variant => variant.itemId).sort();
        if (members.length !== listed.length || members.some((member, index) => member.id !== listed[index])) fail("CONVERSION_VARIANTS_MISMATCH", { itemIds: members.map(member => member.id) });
        const locked = await lockItems(tx, ownerId, listed);
        const lockedById = new Map(locked.map(item => [item.id, item]));
        const versions = await tx.inventoryItem.findMany({ where: { id: { in: listed } }, select: { id: true, stockVersion: true, condition: true, warrantyDays: true } });
        const stale = input.variants.filter(variant => versions.find(row => row.id === variant.itemId)!.stockVersion !== variant.expectedStockVersion).map(variant => variant.itemId).sort();
        if (stale.length) fail("VERSION_CONFLICT", { itemIds: stale });
        const buckets = locked.filter(item => item.damagedStock > 0 || item.atSupplierStock > 0).map(item => item.id).sort();
        if (buckets.length) fail("CONVERSION_HAS_DAMAGED", { itemIds: buckets });
        const counts = input.variants.filter(variant => variant.units.length !== lockedById.get(variant.itemId)!.stock)
          .map(variant => ({ itemId: variant.itemId, stock: lockedById.get(variant.itemId)!.stock, units: variant.units.length }));
        if (counts.length) fail("UNITS_COUNT_MISMATCH", { variants: counts });
        const open = await tx.saleLine.findMany({ where: { inventoryItemId: { in: listed }, sale: { userId: ownerId, status: "CONFIRMED" } }, select: { saleId: true }, distinct: ["saleId"] });
        if (open.length) fail("VARIANT_HAS_OPEN_SALES", { saleIds: open.map(line => line.saleId).sort() });
        await identifiersFree(tx, ownerId, input.variants.flatMap(variant => variant.units));
        const reason = "Conversión a equipos con IMEI";
        for (const variant of [...input.variants].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
          const stock = lockedById.get(variant.itemId)!.stock;
          if (stock > 0) await tx.inventoryMovement.create({ data: { itemId: variant.itemId, key: input.operationId, type: "OUT", quantity: stock, previousStock: stock, resultingStock: 0, delta: -stock,
            reason, actorUserId: authorIn(ownerId), origin: "MANUAL" } });
        }
        await tx.inventoryProduct.update({ where: { id: productId }, data: { kind: "UNIT", version: { increment: 1 } } });
        const warnings = [];
        for (const variant of [...input.variants].sort((a, b) => a.itemId.localeCompare(b.itemId))) {
          const row = versions.find(entry => entry.id === variant.itemId)!;
          let stock = 0;
          for (const entry of variant.units) {
            const unit = await insertUnit(tx, ownerId, variant.itemId, { ...entry, condition: entry.condition ?? row.condition }, { action: "CONVERTED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
            await tx.inventoryMovement.create({ data: unitMovement(variant.itemId, unit.id, `${input.operationId}:${unit.id}`, { type: "IN", previousStock: stock, resultingStock: stock + 1, reason, actorUserId: authorIn(ownerId), origin: "MANUAL" }) });
            stock += 1;
          }
          await tx.inventoryItem.update({ where: { id: variant.itemId }, data: { stock, ...(row.warrantyDays === 0 ? { warrantyDays: defaultWarrantyDays("UNIT", row.condition) } : {}) } });
          warnings.push(...imeiWarnings(variant.units));
        }
        return { result: { product: await productResult(tx, ownerId, productId), warnings } };
      }, productConvertReceipt(ownerId));
    },
    /** Units of a variant (GET, never writes), newest first, 50 a page, with an optional status filter and the counts per status. */
    listUnits(ownerId: string, itemId: string, query: z.infer<typeof unitListSchema>) {
      return read(async tx => {
        const item = await tx.inventoryItem.findFirst({ where: { id: itemId, userId: ownerId }, select: { id: true, name: true, sku: true, productId: true, product: { select: { kind: true } } } });
        if (!item) fail("VARIANT_NOT_FOUND");
        const rows = await tx.inventoryUnit.findMany({ where: { ownerId, itemId, ...(query.status ? { status: query.status } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (query.page - 1) * 50, take: 51, include: { saleLines: { where: { releasedAt: null }, select: { saleId: true } } } });
        const counts = (await unitCountsFor(tx, ownerId, [itemId])).get(itemId)!;
        return { variant: { id: item!.id, name: item!.name, sku: item!.sku, productId: item!.productId, kind: item!.product.kind }, counts,
          units: rows.slice(0, 50).map(row => ({ ...unitView(row), saleId: row.saleLines[0]?.saleId ?? null })), page: query.page, pageSize: 50, hasMore: rows.length > 50 };
      });
    },
    /** Exact IMEI (either slot) or serial among the owner's units (GET). Another account's units are never read. */
    lookupUnit(ownerId: string, q: string) {
      return read(async tx => {
        const imei = q.replace(/[\s-]/g, "");
        const same = { ownerId, OR: [{ imei1: imei }, { imei2: imei }, { serial: q }] };
        const row = await tx.inventoryUnit.findFirst({ where: same, orderBy: currentUnitFirst,
          include: { item: { select: { id: true, name: true, sku: true, product: { select: { id: true, name: true, kind: true } } } }, saleLines: { where: { releasedAt: null }, select: { saleId: true } } } });
        if (!row) return { unit: null };
        // I-6: a sold phone also brings its sale and its warranty (end and whether it is still in force, Bogotá day).
        const warranty = await unitWarranty(tx, ownerId, row.id);
        // F2c-5b: the voided purchases where a phone with this IMEI or serial was, also when it is the one of the answer.
        const voided = await tx.purchase.findMany({ where: { ownerId, status: "VOIDED", lines: { some: { units: { some: { unit: same } } } } }, orderBy: { number: "asc" }, select: { id: true, number: true } });
        // F2c-8: and the returns to a supplier in force that took one.
        const returned = await tx.supplierReturn.findMany({ where: { ownerId, status: "REGISTERED", lines: { some: { units: { some: { unit: same } } } } }, orderBy: { number: "asc" }, select: { id: true, number: true } });
        return { unit: { ...unitView(row), matchedBy: row.imei1 === imei || row.imei2 === imei ? "IMEI" : "SERIAL", saleId: row.saleLines[0]?.saleId ?? null, warranty, voidedPurchases: voided.map(purchase => ({ id: purchase.id, label: purchaseLabel(purchase.number) })),
          supplierReturns: returned.map(row => ({ id: row.id, label: returnLabel(row.number) })), variant: { id: row.item.id, name: row.item.name, sku: row.item.sku }, product: row.item.product } };
      });
    },
    /** One unit with its whole history (events in order) and the sales it was in (GET). */
    getUnit(ownerId: string, unitId: string) {
      return read(async tx => {
        const row = await tx.inventoryUnit.findFirst({ where: { id: unitId, ownerId }, include: {
          item: { select: { id: true, name: true, sku: true, product: { select: { id: true, name: true, kind: true } } } },
          events: { orderBy: { unitVersion: "asc" } },
          saleLines: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { saleId: true, saleLineId: true, releasedAt: true, releaseKind: true, returnId: true, createdAt: true } },
        } });
        if (!row) fail("UNIT_NOT_FOUND");
        const unit = row!;
        return { unit: { ...unitView(unit), variant: { id: unit.item.id, name: unit.item.name, sku: unit.item.sku }, product: unit.item.product,
          events: unit.events.map(event => ({ version: event.unitVersion, action: event.action, fromStatus: event.fromStatus, toStatus: event.toStatus, reason: event.reason,
            operationId: event.operationId, saleId: event.saleId, createdAt: event.createdAt.toISOString() })),
          sales: unit.saleLines.map(line => ({ saleId: line.saleId, saleLineId: line.saleLineId, releasedAt: line.releasedAt?.toISOString() ?? null, releaseKind: line.releaseKind, returnId: line.returnId, createdAt: line.createdAt.toISOString() })) } };
      });
    },

    // ---- Offers (C-3, docs/catalog-contract.md 4.2) ----
    /** Creates or changes the offer of a variant. Under the money lock, like every price that sales read; the terms version guards it. */
    setOffer(ownerId: string, itemId: string, input: z.infer<typeof setOfferSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_OFFER_SET", itemId, input, "money", async tx => {
        const terms = await offerTerms(tx, ownerId, itemId, input.expectedTermsVersion);
        if (!terms) fail("OFFER_LIST_PRICE_REQUIRED");
        if (input.endsOn < input.startsOn) fail("OFFER_DATES_INVALID");
        if (BigInt(input.price) >= terms!.unitSalePrice) fail("OFFER_NOT_BELOW_LIST_PRICE");
        return { result: offerView(await tx.itemCommercialTerms.update({ where: { itemId }, data: { offerPrice: BigInt(input.price), offerStartsOn: toDbDate(input.startsOn), offerEndsOn: toDbDate(input.endsOn) } })) };
      });
    },
    /** Removes the offer in any state. Without one, the answer is the same and nothing changes. */
    removeOffer(ownerId: string, itemId: string, input: z.infer<typeof removeOfferSchema>) {
      return write(ownerId, input.operationId, "INVENTORY_OFFER_REMOVE", itemId, input, "money", async tx => {
        const terms = await offerTerms(tx, ownerId, itemId, input.expectedTermsVersion);
        if (!terms) fail("OFFER_LIST_PRICE_REQUIRED");
        return { result: offerView(terms!.offerPrice === null ? terms! : await tx.itemCommercialTerms.update({ where: { itemId }, data: { offerPrice: null, offerStartsOn: null, offerEndsOn: null } })) };
      });
    },

    // ---- Bulk price; since I-8b also cost and minimum stock (contract 9.11) ----
    bulkPrice(ownerId: string, input: z.infer<typeof bulkPriceSchema>) {
      const ids = input.items.map(item => item.itemId).sort();
      return write(ownerId, input.operationId, "INVENTORY_PRICE_BULK", ownerId, input, "money", async tx => {
        // F2c-2: «Editar costo» without a price change keeps the drafts of those variants (draft-cost.ts): sales before the items.
        const drafts = input.cost !== undefined && !input.change ? await lockDraftSales(tx, ownerId, ids) : [];
        const locked = await lockItems(tx, ownerId, ids);
        if (locked.length !== ids.length) fail("VARIANT_NOT_FOUND");
        activeOnly(locked);
        const terms = new Map((await tx.itemCommercialTerms.findMany({ where: { userId: ownerId, itemId: { in: ids } } })).map(row => [row.itemId, row]));
        const stale = input.items.filter(item => (terms.get(item.itemId)?.version ?? null) !== item.expectedTermsVersion).map(item => item.itemId).sort();
        if (stale.length) fail("PRICE_VERSION_CONFLICT", { itemIds: stale });
        const byId = new Map(locked.map(item => [item.id, item]));
        if (input.minimumStock !== undefined) {
          const staleData = input.items.filter(item => byId.get(item.itemId)!.dataVersion !== item.expectedDataVersion).map(item => item.itemId).sort();
          if (staleData.length) fail("VERSION_CONFLICT", { itemIds: staleData });
          // A service has no stock, so no minimum either (contract 3.5).
          const services = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: ids }, product: { kind: "SERVICE" } }, select: { id: true }, orderBy: { id: "asc" } });
          if (services.length && input.minimumStock > 0) fail("STOCK_NOT_ALLOWED", { kind: "SERVICE", itemIds: services.map(row => row.id) });
        }
        const change: PriceChange | null = !input.change ? null : input.change.mode === "ADD" ? { mode: "ADD", amount: input.change.amount.replace(/^\+/, "") } : input.change;
        // F4-3: a spare part has no sale price, and its cost is kept with a price of 0.
        const parts = new Set(input.cost == null ? [] : (await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: ids }, product: { is: ONLY_PARTS } }, select: { id: true } })).map(row => row.id));
        const plan = ids.map(itemId => { const current = terms.get(itemId) ?? null, price = current?.unitSalePrice ?? (parts.has(itemId) ? 0n : null); return { itemId, current, next: change ? adjustPrice(price, change) : price }; });
        if (change) {
          const missing = plan.filter(row => row.next === "PRICE_REQUIRED").map(row => row.itemId);
          if (missing.length) fail("PRICE_REQUIRED", { itemIds: missing });
          const outOfRange = plan.filter(row => row.next === null).map(row => row.itemId);
          if (outOfRange.length) fail("PRICE_OUT_OF_RANGE", { itemIds: outOfRange });
        } else if (input.cost !== undefined && input.cost !== null) {
          // The cost lives in the terms, which need a price (the same rule as one variant).
          const missing = plan.filter(row => row.next === null).map(row => row.itemId);
          if (missing.length) fail("COST_NEEDS_PRICE", { itemIds: missing });
        }
        const results = [];
        for (const row of plan) {
          const price = row.next as bigint | null;
          const cost = input.cost === undefined ? row.current?.referenceUnitCost ?? null : input.cost === null ? null : BigInt(input.cost);
          const saved = price === null ? null : row.current
            ? await tx.itemCommercialTerms.update({ where: { itemId: row.itemId }, data: { unitSalePrice: price, ...(input.cost !== undefined ? { referenceUnitCost: cost } : {}) } })
            : await tx.itemCommercialTerms.create({ data: { itemId: row.itemId, userId: ownerId, unitSalePrice: price, referenceUnitCost: input.cost === undefined ? null : cost } });
          if (row.current && saved && onlyCostChanged(row.current, saved)) await keepDraftsOnCostChange(tx, drafts, row.itemId, row.current.version, saved.version, saved.referenceUnitCost);
          const before = byId.get(row.itemId)!;
          const item = input.minimumStock === undefined ? null : await tx.inventoryItem.update({ where: { id: row.itemId }, data: { minimumStock: input.minimumStock }, select: { minimumStock: true, dataVersion: true } });
          const current = await tx.inventoryItem.findUniqueOrThrow({ where: { id: row.itemId }, select: { minimumStock: true, dataVersion: true } });
          const priceChanged = change !== null && row.current?.unitSalePrice !== price;
          const costChanged = input.cost !== undefined && (row.current?.referenceUnitCost ?? null) !== (saved?.referenceUnitCost ?? null);
          const minimumChanged = item !== null && item.dataVersion !== before.dataVersion;
          results.push({ itemId: row.itemId, previousPrice: row.current?.unitSalePrice.toString() ?? null, price: saved?.unitSalePrice.toString() ?? null, termsVersion: saved?.version ?? null,
            ...currentPriceView(saved), previousCost: row.current?.referenceUnitCost?.toString() ?? null, cost: saved?.referenceUnitCost?.toString() ?? null,
            minimumStock: current.minimumStock, dataVersion: current.dataVersion, changed: priceChanged || costChanged || minimumChanged });
        }
        return { result: { items: results, changed: results.filter(row => row.changed).length } };
      });
    },
  };
}
export type InventoryV2Repository = ReturnType<typeof makeInventoryV2Repository>;
