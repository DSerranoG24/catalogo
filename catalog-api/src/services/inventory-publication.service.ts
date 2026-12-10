import { prisma } from "../config/prisma";
import { lockInventoryOwner } from "../repositories/inventory.repository";
import { uploadInventoryImage, deleteProductImageFile } from "./storage.service";
type ImageFile = { buffer: Buffer; mimetype: string };
type ImageDeps = { upload: typeof uploadInventoryImage; remove: typeof deleteProductImageFile; uuid: () => string };
const defaultImageDeps: ImageDeps = { upload: uploadInventoryImage, remove: deleteProductImageFile, uuid: () => crypto.randomUUID() };
/** The photos of the variants. «Publicar en catálogo» was retired in C-8 (docs/catalog-contract.md, 9). */
export function makeInventoryPublicationService(database = prisma, imageDeps: ImageDeps = defaultImageDeps) { return {
  async images(userId: string, itemId: string) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); return tx.inventoryItemImage.findMany({ where: { inventoryItemId: itemId, item: { userId } }, orderBy: [{ isPrimary: "desc" }, { position: "asc" }] }); }); },
  async registerImage(userId: string, input: { inventoryItemId: string; storagePath: string; alt?: string | null; position?: number; isPrimary?: boolean }) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: input.inventoryItemId, userId } }); if (!item) throw new Error("NOT_FOUND"); if (input.isPrimary) await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: item.id }, data: { isPrimary: false } }); return tx.inventoryItemImage.create({ data: { ...input, inventoryItemId: item.id } }); }); },
  async uploadImage(userId: string, itemId: string, file: ImageFile, input: { alt?: string | null; position?: number; isPrimary?: boolean } = {}) {
    await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: itemId, userId }, select: { id: true } }); if (!item) throw new Error("NOT_FOUND"); });
    const extension = file.mimetype.split("/")[1];
    const storagePath = `${userId}/inventory/${itemId}/${imageDeps.uuid()}.${extension}`;
    let uploaded = false;
    try {
      await imageDeps.upload(file.buffer, storagePath, file.mimetype); uploaded = true;
      return await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const item = await tx.inventoryItem.findFirst({ where: { id: itemId, userId }, select: { id: true } }); if (!item) throw new Error("NOT_FOUND"); if (input.isPrimary) await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: item.id }, data: { isPrimary: false } }); return tx.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath, alt: input.alt ?? null, position: input.position ?? 0, isPrimary: input.isPrimary ?? false } }); });
    } catch (error) { if (uploaded) { try { await imageDeps.remove(storagePath); } catch { /* orphan reconciliation remains a fallback */ } } throw error; }
  },
  async deleteImage(userId: string, imageId: string) {
    const { deleted, shared } = await database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, item: { userId } } }); if (!image) throw new Error("NOT_FOUND"); const deleted = await tx.inventoryItemImage.delete({ where: { id: imageId } }); return { deleted, shared: await tx.inventoryItemImage.count({ where: { storagePath: deleted.storagePath } }) + await tx.inventoryProductImage.count({ where: { storagePath: deleted.storagePath } }) }; });
    // After the commit and only its own file, if no variant nor general photo (I-8a) names it. If Storage fails the photo is already gone from the panel; the account closure sweeps the folder.
    if (!shared && deleted.storagePath.startsWith(`${userId}/inventory/`)) { try { await imageDeps.remove(deleted.storagePath); } catch { /* orphan file, without a row */ } }
    return deleted;
  },
  async setPrimaryImage(userId: string, imageId: string) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const image = await tx.inventoryItemImage.findFirst({ where: { id: imageId, item: { userId } }, select: { inventoryItemId: true } }); if (!image) throw new Error("NOT_FOUND"); await tx.inventoryItemImage.updateMany({ where: { inventoryItemId: image.inventoryItemId }, data: { isPrimary: false } }); return tx.inventoryItemImage.update({ where: { id: imageId }, data: { isPrimary: true } }); }); },
}; }
