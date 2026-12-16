import { listBanners, saveBanner, removeBanner, reorderBanners } from "../repositories/catalog-banner.repository";
import { findCatalogById } from "../repositories/catalog.repository";
import { uploadProductImage, deleteProductImageFile, createProductImageSignedUrl, newFileId } from "./storage.service";
import type { BannerInput } from "../schemas/catalog-banner.schema";

type BannerDependencies = {
  list: typeof listBanners; save: typeof saveBanner; remove: typeof removeBanner; reorder: typeof reorderBanners;
  owner: (catalogId: string, userId: string) => Promise<{ id: string; archivedAt?: Date | null } | null>;
  upload: (buffer: Buffer, path: string, mime: string) => Promise<unknown>;
  deleteImage: (path: string) => Promise<unknown>;
  /** Null: the image cannot be shown now (its provider does not answer). */
  sign: (path: string) => Promise<string | null>;
};
/** An empty image: the panel always draws one, and the banner can still be edited or replaced. */
const NO_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
export function makeBannerService(deps: BannerDependencies = {
  list: listBanners, save: saveBanner, remove: removeBanner, reorder: reorderBanners,
  owner: findCatalogById, upload: uploadProductImage, deleteImage: deleteProductImageFile, sign: createProductImageSignedUrl,
}) {
  // Storage cleanup failures cannot turn a committed write into an apparent failure.
  async function cleanup(path: string) {
    try { await deps.deleteImage(path); }
    catch { console.error(JSON.stringify({ event: "banner_cleanup_failed", reason: "STORAGE_REMOVE_FAILED" })); }
  }
  return {
    async list(catalogId: string, userId: string) {
      const banners = await deps.list(catalogId, userId);
      return Promise.all(banners.map(async banner => ({ ...banner, imageUrl: await deps.sign(banner.imagePath) ?? NO_IMAGE })));
    },
    async save(catalogId: string, userId: string, id: string | undefined, input: Partial<BannerInput>, file?: { buffer: Buffer; mimetype: string }) {
      const catalog = await deps.owner(catalogId, userId);
      if (!catalog) throw new Error("CATALOG_NOT_FOUND");
      if (catalog.archivedAt) throw new Error("CATALOG_ARCHIVED");
      let path: string | undefined;
      if (file) {
        const extension = file.mimetype === "image/jpeg" ? "jpg" : file.mimetype === "image/png" ? "png" : "webp";
        path = `${catalogId}/banners/${newFileId()}.${extension}`;
        await deps.upload(file.buffer, path, file.mimetype);
      }
      let result: Awaited<ReturnType<typeof saveBanner>>;
      try { result = await deps.save(catalogId, userId, id, input, path); }
      catch (error) { if (path) await cleanup(path); throw error; }
      if (path && result.previousPath && path !== result.previousPath) await cleanup(result.previousPath);
      return result.banner;
    },
    async remove(catalogId: string, userId: string, id: string) {
      await cleanup(await deps.remove(catalogId, userId, id));
    },
    reorder: deps.reorder,
  };
}
export type BannerService = ReturnType<typeof makeBannerService>;
