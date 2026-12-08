import { Prisma } from "@prisma/client";
import { assertOwnedStoragePath } from "../services/account-closure-worker";
import { isStoredFilePath } from "../services/storage-path";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const productPath = new RegExp(`^${uuid}/${uuid}/${uuid}\\.(?:jpeg|jpg|png|webp)$`, "i");

export function assertProductImagePath(path: string, catalogId: string) {
  assertOwnedStoragePath(path, [catalogId]);
  if (!productPath.test(path)) throw new Error("INVALID_PRODUCT_CLEANUP_PATH");
}

export async function enqueueProductImages(tx: Prisma.TransactionClient, catalogId: string, images: { url: string }[]) {
  for (const image of images) assertProductImagePath(image.url, catalogId);
  if (!images.length) return;
  await tx.productImageCleanupTask.createMany({
    data: images.map(image => ({ catalogId, path: image.url, bucket: "product-images" })),
    skipDuplicates: true,
  });
}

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

/** Whether a row still shows this file. The worker asks right before removing it. */
export async function isStoredFileInUse(tx: Prisma.TransactionClient, path: string) {
  return Boolean(await tx.productImage.findFirst({ where: { url: path }, select: { id: true } })
    ?? await tx.inventoryItemImage.findFirst({ where: { storagePath: path }, select: { id: true } })
    ?? await tx.catalogBanner.findFirst({ where: { imagePath: path }, select: { id: true } })
    ?? await tx.category.findFirst({ where: { imageUrl: path }, select: { id: true } })
    ?? await tx.catalog.findFirst({ where: { logoUrl: path }, select: { id: true } })
    ?? await tx.businessProfile.findFirst({ where: { logoUrl: path }, select: { ownerId: true } }));
}

export async function enqueueDeletedProductImages(tx: Prisma.TransactionClient, catalogId: string, productIds: string[]) {
  const images = await tx.productImage.findMany({
    where: { productId: { in: productIds }, product: { catalogId } }, select: { url: true },
  });
  await enqueueProductImages(tx, catalogId, images);
}
