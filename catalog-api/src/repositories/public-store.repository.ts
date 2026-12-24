import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import { bogotaToday } from "../services/expense-dates";
import { resolveVariantCart, storeCatalogSelect, storeReferenceSelect, storeVariantSelect, type StoreReferenceWithVariants, type VariantCartItem } from "../services/public-store";
import { datosDelNegocio, withBusiness } from "./business-profile.repository";
import { visibleReferenceWhere } from "../services/store-eligibility";
import { compatibleModelsFor, modelsInUse } from "./item-compatibilities.repository";
import { bestSellerIds, phoneModels, resolveBrand, SALES_DAYS, type DesignData, type SoldUnits } from "../services/store-brand";
import { storeLabels, type CompatibleModel } from "../services/item-compatibilities";

type Reader = Pick<Prisma.TransactionClient, "$queryRaw" | "inventoryProduct" | "inventoryCategory" | "inventoryItem" | "itemCommercialTerms" | "inventoryItemImage" | "inventoryProductImage">;
// Reads of the public store from the inventory. They never write nor lock, and always filter by the owner of the catalog.
const open = (publicId: string) => ({ publicId, active: true, archivedAt: null });
const withVariants = { ...storeReferenceSelect, variants: { where: { archivedAt: null }, select: storeVariantSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } satisfies Prisma.InventoryProductSelect;

/** What the store gets of a compatible model: its names, never its id, brand nor status. */
// I-10: the store shows only VERIFIED models (a PENDING one waits for «Confirmar» in the panel), and searches them also with the brand.
const storeModels = (models: CompatibleModel[] | undefined) => (models ?? []).filter(model => !model.pending).map(model => ({ name: model.name, labels: storeLabels(model) }));

function groupBy<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) { const group = groups.get(key(row)); if (group) group.push(row); else groups.set(key(row), [row]); }
  return groups;
}

export async function findStoreCatalog(publicId: string, database = prisma) {
  // T-4: the first read of the public store: after a pause, the ones that follow already use the new connections.
  const catalog = await readRetryFor(database)("store.public", () => database.catalog.findFirst({ where: open(publicId), select: storeCatalogSelect }), 4000);
  return catalog && withBusiness(catalog, await datosDelNegocio(catalog.userId, database));
}

/**
 * The newest references first, as the store so far. Each table is read once by its owner and joined here: for a relation with two
 * columns (variant and owner) Prisma writes one OR per row, and PostgreSQL runs out of stack with thousands of variants.
 */
export async function findStoreReferences(ownerId: string, database: Reader = prisma, where: Prisma.InventoryProductWhereInput = visibleReferenceWhere): Promise<StoreReferenceWithVariants[]> {
  const { category: _category, images: generalPhotos, ...columns } = storeReferenceSelect, { commercialTerms, images: photos, ...variantColumns } = storeVariantSelect;
  const inVisible = { userId: ownerId, archivedAt: null, product: { is: where } };
  const [references, categories, variants, terms, images, general, models] = await Promise.all([
    database.inventoryProduct.findMany({ where: { ownerId, ...where }, select: { ...columns, categoryId: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    database.inventoryCategory.findMany({ where: { ownerId }, select: storeReferenceSelect.category.select }),
    database.inventoryItem.findMany({ where: inVisible, select: { ...variantColumns, productId: true }, orderBy: withVariants.variants.orderBy }),
    database.itemCommercialTerms.findMany({ where: { userId: ownerId }, select: { ...commercialTerms.select, itemId: true } }),
    database.inventoryItemImage.findMany({ where: { item: { is: inVisible } }, select: { ...photos.select, inventoryItemId: true }, orderBy: photos.orderBy }),
    // I-8a: the general photos, read once by owner too (same reason as the variants).
    database.inventoryProductImage.findMany({ where: { ownerId, product: { is: where } }, select: { ...generalPhotos.select, productId: true }, orderBy: generalPhotos.orderBy }),
    // I-10: the compatible models of every variant of the account, in one query.
    compatibleModelsFor(database, ownerId, null),
  ]);
  const categoryById = new Map(categories.map(category => [category.id, category])), termsByItem = new Map(terms.map(row => [row.itemId, row]));
  const imagesByItem = groupBy(images, image => image.inventoryItemId), variantsByReference = groupBy(variants, variant => variant.productId);
  const generalByReference = groupBy(general, image => image.productId);
  return references.flatMap(({ categoryId, ...reference }) => {
    const category = categoryId === null ? null : categoryById.get(categoryId);
    // Moved to a category created between two reads: it is in the next one.
    if (category === undefined) return [];
    return [{ ...reference, category, images: (generalByReference.get(reference.id) ?? []).map(({ productId: _productId, ...image }) => image), variants: (variantsByReference.get(reference.id) ?? []).map(variant => ({ ...variant, commercialTerms: termsByItem.get(variant.id) ?? null, images: imagesByItem.get(variant.id) ?? [], compatibleModels: storeModels(models.get(variant.id)) })) }];
  });
}

/** M-1: the units of each variant sold in the last days, less the returned ones. A cancelled or fully returned sale does not count. */
async function soldUnits(database: Pick<Prisma.TransactionClient, "$queryRaw">, ownerId: string, now: Date): Promise<SoldUnits> {
  const since = new Date(now.getTime() - SALES_DAYS * 86_400_000);
  const rows = await database.$queryRaw<{ itemId: string; units: bigint }[]>`SELECT l."inventoryItemId" AS "itemId", sum(l.quantity - coalesce((SELECT sum(r."receivedQuantity") FROM "SaleReturnLine" r WHERE r."saleLineId" = l.id), 0))::bigint AS units
      FROM "Sale" s JOIN "SaleLine" l ON l."saleId" = s.id
     WHERE s."userId" = ${ownerId} AND s.status IN ('CONFIRMED', 'DELIVERED') AND coalesce(s."confirmedAt", s."deliveredAt", s."createdAt") >= ${since} AND l."inventoryItemId" IS NOT NULL
     GROUP BY 1`;
  return new Map(rows.map(row => [row.itemId, Number(row.units)]));
}
/** The business repairs phones: it has a service in Inventario, or the workshop of Servicio técnico in use. */
async function repairsPhones(database: Pick<Prisma.TransactionClient, "$queryRaw">, ownerId: string) {
  const [row] = await database.$queryRaw<{ found: boolean }[]>`SELECT (EXISTS (SELECT 1 FROM inventory_products WHERE "ownerId" = ${ownerId} AND kind = 'SERVICE' AND status = 'ACTIVE')
    OR EXISTS (SELECT 1 FROM service_orders WHERE "ownerId" = ${ownerId}) OR EXISTS (SELECT 1 FROM service_settings WHERE "ownerId" = ${ownerId})) AS found`;
  return row?.found ?? false;
}
/** What the sections of the brand need. `all`: for its owner, who sees in the preview also what is switched off; the public store reads only what it shows. */
export async function findDesignData(ownerId: string, brand: unknown, references: StoreReferenceWithVariants[], database: Prisma.TransactionClient = prisma, { all = false, now = new Date() } = {}): Promise<DesignData> {
  const { bestSellers, phones, service } = resolveBrand(brand), fits = (all || phones.enabled) && references.some(reference => reference.variants.some(variant => variant.compatibleModels?.length));
  const [sold, hasService, known] = await Promise.all([all || bestSellers.enabled || fits ? soldUnits(database, ownerId, now) : new Map<string, number>(), all || service.enabled ? repairsPhones(database, ownerId) : false, fits ? modelsInUse(database, ownerId) : null]);
  return { bestSellerIds: all || bestSellers.enabled ? bestSellerIds(references, sold) : [], models: fits ? phoneModels(references, sold, known?.models ?? []) : [], hasService };
}

export async function findStoreReference(ownerId: string, id: string, database = prisma) {
  const reference = await database.inventoryProduct.findFirst({ where: { id, ownerId, ...visibleReferenceWhere }, select: withVariants });
  if (!reference) return null;
  const models = await compatibleModelsFor(database, ownerId, reference.variants.map(variant => variant.id));
  return { ...reference, variants: reference.variants.map(variant => ({ ...variant, compatibleModels: storeModels(models.get(variant.id)) })) };
}

export async function readVariantCart(tx: Prisma.TransactionClient, ownerId: string, items: VariantCartItem[], day: string) {
  const variants = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: items.map(item => item.inventoryItemId) } }, select: { ...storeVariantSelect, product: { select: storeReferenceSelect } } });
  return resolveVariantCart(items, variants, day);
}

/** Anonymous read: one consistent snapshot and no row locks. The order checks it again. */
export async function quoteVariantCart(publicId: string, items: VariantCartItem[], day = bogotaToday(), database = prisma) {
  return readRetryFor(database)("store.quote", () => database.$transaction(async tx => {
    const catalog = await tx.catalog.findFirst({ where: open(publicId), select: { userId: true } });
    if (!catalog) throw new Error("CATALOG_NOT_FOUND");
    return readVariantCart(tx, catalog.userId, items, day);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }));
}
