import { Prisma } from "@prisma/client";
import { isWrittenFilePath, originalPath } from "../services/storage-path";

/**
 * Queues any file of the API: inventory photos, logos and banners, or an orphan. `catalogId` is the folder that owns
 * the file; for inventory photos it is the account. The worker refuses a path outside it. P-1: the thumbnail of a photo goes with it, so only
 * one without its photo is queued by itself.
 */
export async function enqueueStoredFiles(tx: Prisma.TransactionClient, paths: string[]) {
  if (!paths.every(isWrittenFilePath)) throw new Error("INVALID_CLEANUP_PATH");
  if (!paths.length) return 0;
  const { count } = await tx.productImageCleanupTask.createMany({
    data: paths.map(path => ({ catalogId: path.split("/")[0]!, path, bucket: "product-images" })), skipDuplicates: true,
  });
  return count;
}

/** Whether a row still shows this file. The worker asks right before removing it. Since C-8b the catalog before C-4 (product_images, categories) has no files. */
export async function isStoredFileInUse(tx: Prisma.TransactionClient, file: string) {
  // P-1: a thumbnail is used while its photo is.
  const path = originalPath(file);
  return Boolean(await tx.inventoryItemImage.findFirst({ where: { storagePath: path }, select: { id: true } })
    // I-8a: a general photo of a reference (it may share its file with a variant photo).
    ?? await tx.inventoryProductImage.findFirst({ where: { storagePath: path }, select: { id: true } })
    ?? await tx.serviceOrderPhoto.findFirst({ where: { storagePath: path }, select: { id: true } })
    ?? await tx.catalogBanner.findFirst({ where: { imagePath: path }, select: { id: true } })
    ?? await tx.catalog.findFirst({ where: { logoUrl: path }, select: { id: true } })
    ?? await tx.businessProfile.findFirst({ where: { logoUrl: path }, select: { ownerId: true } }));
}
