import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { enqueueStoredFiles } from "./product-image-cleanup.repository";

/** Every column that names a file in Storage: `used` by the app, or `pending` in one of the two deletion queues. */
export async function readStorageReferences(database = prisma) {
  return database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const used = [
      ...(await tx.inventoryItemImage.findMany({ select: { storagePath: true } })).map(row => row.storagePath),
      ...(await tx.inventoryProductImage.findMany({ select: { storagePath: true } })).map(row => row.storagePath),
      ...(await tx.serviceOrderPhoto.findMany({ select: { storagePath: true } })).map(row => row.storagePath),
      ...(await tx.catalogBanner.findMany({ select: { imagePath: true } })).map(row => row.imagePath),
      ...(await tx.catalog.findMany({ where: { logoUrl: { not: null } }, select: { logoUrl: true } })).map(row => row.logoUrl!),
      ...(await tx.businessProfile.findMany({ where: { logoUrl: { not: null } }, select: { logoUrl: true } })).map(row => row.logoUrl!),
    ];
    const pending = [
      ...(await tx.productImageCleanupTask.findMany({ select: { path: true } })).map(row => row.path),
      ...(await tx.accountClosureJob.findMany({ select: { pendingPaths: true } })).flatMap(row => row.pendingPaths),
    ];
    return { used, pending };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}

export const queueOrphans = (paths: string[], database = prisma) => database.$transaction(tx => enqueueStoredFiles(tx, paths));
