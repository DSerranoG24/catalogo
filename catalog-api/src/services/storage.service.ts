import { supabase } from "../config/supabase";
import { prisma } from "../config/prisma";
import type { ClosureStorage } from "./account-closure-worker";
import type { StorageEntry } from "./storage-orphans.service";

export const BUCKET_NAME = "product-images";

export async function uploadInventoryImage(fileBuffer: Buffer, filePath: string, contentType: string) {
  const { data, error } = await supabase.storage.from(BUCKET_NAME).upload(filePath, fileBuffer, { contentType, upsert: false });
  if (error) throw error;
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
      const { data, error } = await supabase.storage.from(BUCKET_NAME).upload(filePath, fileBuffer, { contentType, upsert: false });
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

export async function createProductImageSignedUrl(
  filePath: string,
  expiresIn = 3600
) {
  const { data, error } = await supabase.storage
    .from(BUCKET_NAME)
    .createSignedUrl(filePath, expiresIn);

  if (error) {
    throw error;
  }

  return data.signedUrl;
}

export async function deleteProductImageFile(filePath: string) {
  const { data, error } = await supabase.storage
    .from(BUCKET_NAME)
    .remove([filePath]);

  if (error) {
    throw error;
  }

  return data;
}

const SIGN_BATCH = 500;

/** Signed URLs for several private images, up to 500 per call (inventory lists, public store). Paths not signed are left out of the map. */
export async function createProductImageSignedUrls(paths: string[], expiresIn = 3600) {
  const unique = [...new Set(paths)];
  const urls = new Map<string, string>();
  if (!unique.length) return urls;
  const batches = Array.from({ length: Math.ceil(unique.length / SIGN_BATCH) }, (_, index) => unique.slice(index * SIGN_BATCH, (index + 1) * SIGN_BATCH));
  await Promise.all(batches.map(async batch => {
    const { data, error } = await supabase.storage.from(BUCKET_NAME).createSignedUrls(batch, expiresIn);
    if (error) throw error;
    for (const entry of data ?? []) if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
  }));
  return urls;
}
