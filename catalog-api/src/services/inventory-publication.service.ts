import { prisma } from "../config/prisma";
import { recordActivity } from "../repositories/business-activity";
import { lockInventoryOwner } from "../repositories/inventory.repository";
import { uploadInventoryImage, deleteProductImageFile, newFileId } from "./storage.service";
import { VARIANT_PHOTOS_MAX } from "./inventory-photos";
/** `thumbnail` (P-1): the small copy for the lists, if the panel sent it. */
type ImageFile = { buffer: Buffer; mimetype: string; thumbnail?: Buffer };
type ImageDeps = { upload: (...args: Parameters<typeof uploadInventoryImage>) => Promise<unknown>; remove: (path: string) => Promise<unknown>; uuid: () => string };
const defaultImageDeps: ImageDeps = { upload: uploadInventoryImage, remove: deleteProductImageFile, uuid: newFileId };
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
/** I-8c: a variant takes up to 8 photos of its own. Called with the owner lock held, so two uploads at once cannot both pass. */
async function checkRoom(tx: Tx, itemId: string) { if (await tx.inventoryItemImage.count({ where: { inventoryItemId: itemId } }) >= VARIANT_PHOTOS_MAX) throw new Error("IMAGE_LIMIT"); }
/** The photos of the variants. «Publicar en catálogo» was retired in C-8 (docs/catalog-contract.md, 9). */
export function makeInventoryPublicationService(database = prisma, imageDeps: ImageDeps = defaultImageDeps) { return {
  async images(userId: string, itemId: string) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); return tx.inventoryItemImage.findMany({ where: { inventoryItemId: itemId, item: { userId } }, orderBy: [{ isPrimary: "desc" }, { position: "asc" }] }); }); },
  async registerImage(userId: string, input: { inventoryItemId: string; storagePath: string; alt?: string | null; position?: number; isPrimary?: boolean }) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: input.inventoryItemId, userId } }); if (!item) throw new Error("NOT_FOUND"); await checkRoom(tx, item.id); if (input.isPrimary) await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: item.id }, data: { isPrimary: false } }); await recordActivity(tx, userId, "VARIANT_IMAGE_ADDED", "VARIANT", item.id); return tx.inventoryItemImage.create({ data: { ...input, inventoryItemId: item.id } }); }); },
  async uploadImage(userId: string, itemId: string, file: ImageFile, input: { alt?: string | null; position?: number; isPrimary?: boolean } = {}) {
    await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: itemId, userId }, select: { id: true } }); if (!item) throw new Error("NOT_FOUND"); await checkRoom(tx, item.id); });
    const extension = file.mimetype.split("/")[1];
    const storagePath = `${userId}/inventory/${itemId}/${imageDeps.uuid()}.${extension}`;
    let uploaded = false;
    try {
      await imageDeps.upload(file.buffer, storagePath, file.mimetype, file.thumbnail); uploaded = true;
      return await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: itemId, userId }, select: { id: true } }); if (!item) throw new Error("NOT_FOUND"); await checkRoom(tx, item.id); if (input.isPrimary) await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: item.id }, data: { isPrimary: false } }); await recordActivity(tx, userId, "VARIANT_IMAGE_ADDED", "VARIANT", item.id); return tx.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath, alt: input.alt ?? null, position: input.position ?? 0, isPrimary: input.isPrimary ?? false } }); });
    } catch (error) { if (uploaded) { try { await imageDeps.remove(storagePath); } catch { /* orphan reconciliation remains a fallback */ } } throw error; }
  },
  async deleteImage(userId: string, imageId: string) {
    const { deleted, shared } = await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, item: { userId } } }); if (!image) throw new Error("NOT_FOUND"); const deleted = await tx.inventoryItemImage.delete({ where: { id: imageId } }); await recordActivity(tx, userId, "VARIANT_IMAGE_DELETED", "VARIANT", deleted.inventoryItemId); return { deleted, shared: await tx.inventoryItemImage.count({ where: { storagePath: deleted.storagePath } }) + await tx.inventoryProductImage.count({ where: { storagePath: deleted.storagePath } }) }; });
    // After the commit and only its own file, if no variant nor general photo (I-8a) names it. If Storage fails the photo is already gone from the panel; the account closure sweeps the folder.
    if (!shared && deleted.storagePath.startsWith(`${userId}/inventory/`)) { try { await imageDeps.remove(deleted.storagePath); } catch { /* orphan file, without a row */ } }
    return deleted;
  },
  async setPrimaryImage(userId: string, imageId: string) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, item: { userId } }, select: { inventoryItemId: true } }); if (!image) throw new Error("NOT_FOUND"); await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: image.inventoryItemId }, data: { isPrimary: false } }); await recordActivity(tx, userId, "VARIANT_IMAGE_PRIMARY", "VARIANT", image.inventoryItemId); return tx.inventoryItemImage.update({ where: { id: imageId }, data: { isPrimary: true } }); }); },
}; }
