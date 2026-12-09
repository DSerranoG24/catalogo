import { Prisma } from "@prisma/client";
import { isStoredFilePath } from "../services/storage-path";

/**
 * Queues any file of the API: catalog photos, logo, categories and banners (C-1b), or an orphan. `catalogId` is the folder that owns
 * the file; for inventory photos it is the account. The worker refuses a path outside it.
 */
export async function enqueueStoredFiles(tx: Prisma.TransactionClient, paths: string[]) {
  if (!paths.every(isStoredFilePath)) throw new Error("INVALID_CLEANUP_PATH");
  if (!paths.length) return 0;
  const { count } = await tx.productImageCleanupTask.createMany({
    data: paths.map(path => ({ catalogId: path.split("/")[0]!, path, bucket: "product-images" })), skipDuplicates: true,
  });
  return count;
}

/** Whether a row still shows this file. The worker asks right before removing it. The rows of `product_images` and `categories` count until C-8b drops them. */
export async function isStoredFileInUse(tx: Prisma.TransactionClient, path: string) {
  return Boolean(await tx.productImage.findFirst({ where: { url: path }, select: { id: true } })
    ?? await tx.inventoryItemImage.findFirst({ where: { storagePath: path }, select: { id: true } })
    ?? await tx.catalogBanner.findFirst({ where: { imagePath: path }, select: { id: true } })
    ?? await tx.category.findFirst({ where: { imageUrl: path }, select: { id: true } })
    ?? await tx.catalog.findFirst({ where: { logoUrl: path }, select: { id: true } })
    ?? await tx.businessProfile.findFirst({ where: { logoUrl: path }, select: { ownerId: true } }));
}
