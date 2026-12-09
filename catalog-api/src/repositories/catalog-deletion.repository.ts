import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { lockAccountForMoney } from "./account-lock";
import { datosDelNegocio } from "./business-profile.repository";
import { lockCatalogWrites } from "./catalog-write-lock";
import { enqueueStoredFiles } from "./product-image-cleanup.repository";
import { findStoreReceipt, saveStoreReceipt } from "./store-operations";
import { isStoredFilePath } from "../services/storage-path";

/** «Eliminar catálogo definitivamente» (docs/catalog-contract.md, 4.7c). Only counts: the receipt keeps no names nor personal data. */
/** C-8b: products, photos, categories and reviews of the catalog before C-4 left the count; a panel opened before shows only what is above 0. */
export type CatalogDeletionCounts = { banners: number; orders: number; files: number };
const KIND = "CATALOG_DELETE";
/** The name as it is read on screen: HTML collapses spaces, so the owner cannot see nor type them. */
const visibleName = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();

async function catalogFiles(tx: Prisma.TransactionClient, catalogId: string) {
  const [catalog, banners] = [
    await tx.catalog.findUniqueOrThrow({ where: { id: catalogId }, select: { logoUrl: true } }),
    await tx.catalogBanner.findMany({ where: { catalogId }, select: { imagePath: true } }),
  ];
  // The first save of «Mi negocio» kept the logo of the store: then it is of the ficha, which outlives the store.
  const logo = catalog.logoUrl && !await tx.businessProfile.findFirst({ where: { logoUrl: catalog.logoUrl }, select: { ownerId: true } }) ? catalog.logoUrl : null;
  const values = [logo, ...banners.map(row => row.imagePath)];
  // Only files of this catalog. A photo shared with the inventory, or an external URL, is not its own to delete.
  return [...new Set(values.filter((path): path is string => path !== null && path.startsWith(`${catalogId}/`) && isStoredFilePath(path)))];
}

async function countCatalog(tx: Prisma.TransactionClient, catalogId: string): Promise<CatalogDeletionCounts> {
  return {
    banners: await tx.catalogBanner.count({ where: { catalogId } }),
    orders: await tx.order.count({ where: { catalogId } }),
    files: (await catalogFiles(tx, catalogId)).length,
  };
}
const countSales = (tx: Prisma.TransactionClient, catalogId: string) => tx.sale.count({ where: { sourceOrder: { catalogId } } });

/** What the dialog shows before deleting. Read-only. */
export async function readCatalogDeletionPreview(ownerId: string, catalogId: string, database = prisma) {
  return database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const catalog = await tx.catalog.findFirst({ where: { id: catalogId, userId: ownerId }, select: { slug: true } });
    if (!catalog) throw new Error("CATALOG_NOT_FOUND");
    // The name the owner sees, which is the confirmation.
    return { name: (await datosDelNegocio(ownerId, tx)).name, ...catalog, ...await countCatalog(tx, catalogId), ordersWithSale: await countSales(tx, catalogId) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

/**
 * Deletes the catalog and everything under it, and queues its files. The caller holds the account lock. Children first, so no
 * foreign key rewrites rows about to disappear. Customers, sales and inventory stay. C-8b: nothing of the catalog before C-4.
 */
async function purgeCatalog(tx: Prisma.TransactionClient, catalogId: string) {
  const counts = await countCatalog(tx, catalogId);
  await enqueueStoredFiles(tx, await catalogFiles(tx, catalogId));
  await tx.orderCustomerOperation.deleteMany({ where: { order: { catalogId } } });
  await tx.orderItem.deleteMany({ where: { order: { catalogId } } });
  await tx.order.deleteMany({ where: { catalogId } });
  await tx.orderDeletionMarker.deleteMany({ where: { catalogId } });
  await tx.catalogBanner.deleteMany({ where: { catalogId } });
  await tx.catalog.delete({ where: { id: catalogId } });
  return counts;
}

/** Order of locks (Agents.md): account, receipt, orders by id, catalog. Orders before the catalog, like quotations and account closure. */
async function lockCatalogWithOrders(tx: Prisma.TransactionClient, ownerId: string, catalogId: string) {
  await tx.$queryRaw`SELECT o.id FROM orders o JOIN catalogs c ON c.id = o."catalogId" WHERE c.id = ${catalogId} AND c."userId" = ${ownerId} ORDER BY o.id FOR UPDATE OF o`;
  await lockCatalogWrites(tx, catalogId, ownerId);
}

export async function deleteCatalogPermanently(ownerId: string, catalogId: string, input: { operationId: string; name: string }, database = prisma) {
  const name = visibleName(input.name);
  const requestHash = createHash("sha256").update(JSON.stringify([KIND, catalogId, name])).digest("hex");
  return database.$transaction(async tx => {
    await lockAccountForMoney(tx, ownerId);
    // The receipts of the store (C-7b): no foreign key to the catalog, so it outlives it. The hash names the catalog.
    const prior = await findStoreReceipt(tx, ownerId, input.operationId);
    if (prior) {
      if (prior.kind !== KIND || prior.requestHash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT");
      return { deleted: prior.result as CatalogDeletionCounts, idempotent: true };
    }
    await lockCatalogWithOrders(tx, ownerId, catalogId);
    if (visibleName((await datosDelNegocio(ownerId, tx)).name) !== name) throw new Error("CATALOG_NAME_MISMATCH");
    if (await countSales(tx, catalogId)) throw new Error("CATALOG_HAS_SALES");
    const deleted = await purgeCatalog(tx, catalogId);
    await saveStoreReceipt(tx, ownerId, input.operationId, KIND, requestHash, deleted);
    return { deleted, idempotent: false };
  }, { maxWait: 10_000, timeout: 60_000 });
}

