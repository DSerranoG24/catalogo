import { supabase } from "../config/supabase";
import { prisma } from "../config/prisma";
import type { ClosureStorage } from "./account-closure-worker";
import type { StorageEntry } from "./storage-orphans.service";
import { makeStableUrls, PHOTO_CACHE_SECONDS } from "./photo-urls";
import { thumbnailPath, withThumbnails } from "./storage-path";

export const BUCKET_NAME = "product-images";

const options = (contentType: string) => ({ contentType, upsert: false, cacheControl: PHOTO_CACHE_SECONDS });

/**
 * P-1: the thumbnail the browser prepared, next to its photo. Without it the lists show the photo itself, so its failure does not undo
 * the upload: the script of docs/product-photos.md creates the ones that are missing.
 */
async function uploadThumbnail(filePath: string, contentType: string, thumbnail?: Buffer) {
  const path = thumbnail && thumbnailPath(filePath);
  if (!path) return;
  try {
    const { error } = await supabase.storage.from(BUCKET_NAME).upload(path, thumbnail, options(contentType));
    if (error) throw error;
  } catch { console.error("PHOTO_THUMBNAIL_UPLOAD_FAILED"); }
  stableUrls.forget([path]);
}

export async function uploadInventoryImage(fileBuffer: Buffer, filePath: string, contentType: string, thumbnail?: Buffer) {
  const { data, error } = await supabase.storage.from(BUCKET_NAME).upload(filePath, fileBuffer, options(contentType));
  if (error) throw error;
  await uploadThumbnail(filePath, contentType, thumbnail);
  return data;
}

export async function uploadProductImage(
  fileBuffer: Buffer,
  filePath: string,
  contentType: string
) {
  // Closure waits for uploads already in flight before persisting its scan frontier.
  const catalogId = filePath.split("/")[0];
  let uploadedPath: string | undefined;
  try {
    return await prisma.$transaction(async tx => {
      const catalogs = await tx.$queryRaw<{ userId: string }[]>`SELECT "userId" FROM catalogs WHERE id = ${catalogId} FOR SHARE`;
      const catalog = catalogs[0];
      if (!catalog || await tx.accountClosureJob.findUnique({ where: { userId: catalog.userId }, select: { id: true } })) throw new Error("ACCOUNT_CLOSED");
      const { data, error } = await supabase.storage.from(BUCKET_NAME).upload(filePath, fileBuffer, options(contentType));
      if (error) throw error;
      uploadedPath = data.path;
      return data;
    }, { timeout: 25000 });
  } catch (error) {
    if (uploadedPath) {
      // A failed lock/commit must not leak the object just uploaded by this attempt.
      try { await deleteProductImageFile(uploadedPath); } catch { /* Closure reconciliation also scans orphan objects. */ }
    }
    throw error;
  }
}

export const closureStorage: ClosureStorage = {
  async list(prefix, offset) {
    const { data, error } = await supabase.storage.from(BUCKET_NAME).list(prefix, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error("STORAGE_LIST_FAILED");
    return data.map(entry => ({ name: entry.name, folder: entry.id === null }));
  },
  async remove(paths) {
    const { error } = await supabase.storage.from(BUCKET_NAME).remove(paths);
    if (error) throw new Error("STORAGE_REMOVE_FAILED");
  },
};

/** One page of a folder with dates and sizes, for the orphan review. */
export async function listStorageFolder(prefix: string, offset: number): Promise<StorageEntry[]> {
  const { data, error } = await supabase.storage.from(BUCKET_NAME).list(prefix, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error("STORAGE_LIST_FAILED");
  return data.map(entry => {
    const size: unknown = entry.metadata?.size;
    return { name: entry.name, folder: entry.id === null, createdAt: entry.created_at ?? null, updatedAt: entry.updated_at ?? null, bytes: typeof size === "number" ? size : null };
  });
}

export async function createProductImageSignedUrl(filePath: string) {
  const url = (await createProductImageSignedUrls([filePath])).get(filePath);
  if (!url) throw new Error("STORAGE_SIGN_FAILED");
  return url;
}

export async function deleteProductImageFile(filePath: string) {
  const { data, error } = await supabase.storage
    .from(BUCKET_NAME)
    .remove(withThumbnails([filePath]));

  if (error) {
    throw error;
  }

  stableUrls.forget(withThumbnails([filePath]));
  return data;
}

const SIGN_BATCH = 500;

/** Signs several private images, up to 500 per call. A path without a file is left out of the map. */
async function signNow(unique: string[], expiresIn: number) {
  const urls = new Map<string, string>();
  const batches = Array.from({ length: Math.ceil(unique.length / SIGN_BATCH) }, (_, index) => unique.slice(index * SIGN_BATCH, (index + 1) * SIGN_BATCH));
  await Promise.all(batches.map(async batch => {
    const { data, error } = await supabase.storage.from(BUCKET_NAME).createSignedUrls(batch, expiresIn);
    if (error) throw error;
    for (const entry of data ?? []) if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
  }));
  return urls;
}

const stableUrls = makeStableUrls(signNow);

/** Signed URLs of private images, the same ones for a whole day (P-1, photo-urls.ts). Paths not signed are left out of the map. */
export const createProductImageSignedUrls = (paths: string[]) => stableUrls.sign(paths);

/** P-1: for lists, cards and any small photo: the URL of the thumbnail or, while a photo has none, of the photo itself. */
export async function createThumbnailSignedUrls(paths: string[]) {
  const thumbnails = new Map([...new Set(paths)].map(path => [path, thumbnailPath(path)] as const));
  const small = await stableUrls.sign([...thumbnails.values()].filter(path => path !== null));
  const urls = new Map<string, string>(), without: string[] = [];
  for (const [path, thumbnail] of thumbnails) { const url = thumbnail && small.get(thumbnail); if (url) urls.set(path, url); else without.push(path); }
  for (const [path, url] of await stableUrls.sign(without)) urls.set(path, url);
  return urls;
}
