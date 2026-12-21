import { prisma } from "../config/prisma";
import type { ClosureStorage } from "./account-closure-worker";
import { makeStableUrls } from "./photo-urls";
import { createStorage, StorageError, type StorageEntry } from "./storage";
import { isPrivateFilePath, isR2FilePath, thumbnailPath, withThumbnails } from "./storage-path";

/** The photos, logos and banners of the API. Which provider keeps each one is decided in ./storage (P-2, docs/product-photos.md). */
const storage = createStorage(process.env);
/** The name of a new file, without extension. */
export const newFileId = storage.newFileId;
const storeOf = (path: string) => { const store = storage.storeOf(path); if (!store) throw new StorageError("STORAGE_NOT_CONFIGURED"); return store; };

/**
 * A photo and its thumbnail (P-1). In R2 the URL is written without asking whether the file exists, so the thumbnail must always be there: without
 * one (a panel before P-1) the photo itself takes its place. In Supabase a missing thumbnail is seen when signing, and the lists show the photo.
 */
export async function uploadInventoryImage(fileBuffer: Buffer, filePath: string, contentType: string, thumbnail?: Buffer) {
  const store = storeOf(filePath), small = thumbnailPath(filePath);
  await store.put(filePath, fileBuffer, { contentType });
  if (!small) return;
  if (isR2FilePath(filePath)) {
    try { await store.put(small, thumbnail ?? fileBuffer, { contentType }); }
    catch (error) { try { await store.delete([filePath, small]); } catch { /* The orphan review finds it. */ } throw error; }
  } else if (thumbnail) {
    try { await store.put(small, thumbnail, { contentType }); } catch { console.error("PHOTO_THUMBNAIL_UPLOAD_FAILED"); }
    stableUrls.forget([small]);
  }
}

/** A banner: a file in the folder of a store. */
export async function uploadProductImage(
  fileBuffer: Buffer,
  filePath: string,
  contentType: string
) {
  // T-4: the upload goes between two checks, never inside a transaction (a slow provider held a connection of the pool, P2028).
  // A closure that starts during the upload is seen by the second check, and the file is removed. If that removal fails, the closure
  // finds the file anyway: it scans the folder again after it completes (account-closure-worker.ts).
  const catalogId = filePath.split("/")[0];
  const open = async () => prisma.$transaction(async tx => {
    const catalogs = await tx.$queryRaw<{ userId: string }[]>`SELECT "userId" FROM catalogs WHERE id = ${catalogId} FOR SHARE`;
    const catalog = catalogs[0];
    if (!catalog || await tx.accountClosureJob.findUnique({ where: { userId: catalog.userId }, select: { id: true } })) throw new Error("ACCOUNT_CLOSED");
  });
  let uploaded = false;
  try {
    await open();
    await uploadInventoryImage(fileBuffer, filePath, contentType);
    uploaded = true;
    await open();
  } catch (error) {
    if (uploaded) {
      // A failed lock/commit must not leak the object just uploaded by this attempt.
      try { await deleteProductImageFile(filePath); } catch { /* Closure reconciliation also scans orphan objects. */ }
    }
    throw error;
  }
}

/** One page of a folder with dates and sizes, through both providers. */
export const listStorageFolder = (prefix: string, offset: number): Promise<StorageEntry[]> => storage.list(prefix, offset, 100);

export const closureStorage: ClosureStorage = {
  list: async (prefix, offset) => (await listStorageFolder(prefix, offset)).map(({ name, folder }) => ({ name, folder })),
  remove: paths => storage.remove(paths),
};

export async function deleteProductImageFile(filePath: string) {
  const files = withThumbnails([filePath]);
  await storage.remove(files);
  stableUrls.forget(files);
}

/** The bytes of a file for the API itself (the logo of a PDF). Null: it is not there, it is too large or its provider does not answer. */
export async function readStoredFile(path: string, maxBytes: number) {
  try { return await storage.storeOf(path)?.get(path, maxBytes) ?? null; } catch { return null; }
}

// ---- URLs of what anybody can see: products, logos and banners ----

const LEGACY_TIMEOUT_MS = 5_000, LEGACY_PAUSE_MS = 60_000;
let legacyPausedUntil = 0;
/** P-1: the same signature for a whole day (photo-urls.ts). */
const stableUrls = makeStableUrls(async (paths, expiresIn) => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new StorageError("STORAGE_TIMEOUT")), LEGACY_TIMEOUT_MS); });
  try { return await Promise.race([storage.supabase!.signedUrls(paths, expiresIn), late]); }
  finally { clearTimeout(timer); }
});

/**
 * The files still in Supabase. P-2: if it does not answer (it may be restricted), their photos are missing for a minute and the page keeps
 * everything else, with the photos of R2. Before, a failed signature closed the whole page.
 */
async function legacyUrls(paths: string[]): Promise<Map<string, string>> {
  if (!paths.length || !storage.supabase || Date.now() < legacyPausedUntil) return new Map();
  try { return await stableUrls.sign(paths); }
  catch { legacyPausedUntil = Date.now() + LEGACY_PAUSE_MS; console.error("LEGACY_STORAGE_UNAVAILABLE"); return new Map(); }
}

/** Only the files anybody may see. A private one never gets a URL here, whoever asks. */
async function publicUrls(paths: string[], small: boolean) {
  const urls = new Map<string, string>(), legacy: string[] = [], thumbnails = new Map<string, string>();
  for (const path of new Set(paths)) {
    if (isPrivateFilePath(path)) continue;
    const thumbnail = small ? thumbnailPath(path) : null;
    if (isR2FilePath(path)) { const url = storage.r2?.publicUrl(thumbnail ?? path); if (url) urls.set(path, url); continue; }
    legacy.push(path);
    if (thumbnail) thumbnails.set(path, thumbnail);
  }
  const signed = await legacyUrls([...thumbnails.values()]), without: string[] = [];
  for (const path of legacy) { const url = signed.get(thumbnails.get(path) ?? ""); if (url) urls.set(path, url); else without.push(path); }
  for (const [path, url] of await legacyUrls(without)) urls.set(path, url);
  return urls;
}

/** Paths without a URL are left out of the map. The URL of a file in R2 never changes; the one of Supabase, every day. */
export const createProductImageSignedUrls = (paths: string[]) => publicUrls(paths, false);
/** P-1: for lists, cards and any small photo: the URL of the thumbnail or, while a photo has none, of the photo itself. */
export const createThumbnailSignedUrls = (paths: string[]) => publicUrls(paths, true);
export async function createProductImageSignedUrl(filePath: string) { return (await createProductImageSignedUrls([filePath])).get(filePath) ?? null; }

// ---- URLs of what only the owner can see: the photos of Servicio técnico (F4) ----

export const PRIVATE_URL_SECONDS = 600;
/**
 * A URL of ten minutes at most for each private photo, new every time: it is not remembered, logged nor stored. The route that calls it has
 * already checked that the photo belongs to the account of the session, and answers `no-store`.
 */
export async function createPrivatePhotoUrls(paths: string[], { small = false, ttl = PRIVATE_URL_SECONDS } = {}) {
  const seconds = Math.max(1, Math.min(PRIVATE_URL_SECONDS, Math.floor(ttl))), urls = new Map<string, string>();
  for (const path of new Set(paths)) {
    if (!isPrivateFilePath(path)) throw new StorageError("NOT_A_PRIVATE_PATH");
    const store = storeOf(path), thumbnail = small ? thumbnailPath(path) : null;
    const url = (thumbnail && await store.signedUrl(thumbnail, seconds)) || await store.signedUrl(path, seconds);
    if (url) urls.set(path, url);
  }
  return urls;
}
