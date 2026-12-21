import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import { bogotaToday } from "../services/expense-dates";
import { resolveVariantCart, storeCatalogSelect, storeReferenceSelect, storeVariantSelect, type StoreReferenceWithVariants, type VariantCartItem } from "../services/public-store";
import { datosDelNegocio, withBusiness } from "./business-profile.repository";
import { visibleReferenceWhere } from "../services/store-eligibility";
import { compatibleModelsFor } from "./item-compatibilities.repository";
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
