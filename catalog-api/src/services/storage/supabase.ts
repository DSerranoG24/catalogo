import { createClient } from "@supabase/supabase-js";
import { PHOTO_CACHE_SECONDS } from "../photo-urls";
import { StorageError, type FileStore } from "./types";

export const SUPABASE_BUCKET = "product-images";
const SIGN_BATCH = 500, TIMEOUT_MS = 20_000;

export type SupabaseConfig = { url: string; key: string };
const openBucket = ({ url, key }: SupabaseConfig, transport: typeof fetch) => createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: (input, init) => transport(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS) }) },
}).storage.from(SUPABASE_BUCKET);

/**
 * The files before P-2, and the new ones while STORAGE_PROVIDER is `supabase`. Its only bucket is private. `transport` replaces fetch (the orphan
 * report only lets listings through).
 */
export function makeSupabaseStore(config: SupabaseConfig, transport: typeof fetch = fetch): FileStore {
  const bucket = openBucket(config, transport);
  const signedUrls: FileStore["signedUrls"] = async (paths, ttl) => {
    const unique = [...new Set(paths)], urls = new Map<string, string>();
    const batches = Array.from({ length: Math.ceil(unique.length / SIGN_BATCH) }, (_, index) => unique.slice(index * SIGN_BATCH, (index + 1) * SIGN_BATCH));
    await Promise.all(batches.map(async batch => {
      const { data, error } = await bucket.createSignedUrls(batch, ttl);
      if (error) throw new StorageError("STORAGE_SIGN_FAILED");
      for (const entry of data ?? []) if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
    }));
    return urls;
  };
  const list: FileStore["list"] = async (prefix, offset, limit) => {
    const { data, error } = await bucket.list(prefix, { limit, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new StorageError("STORAGE_LIST_FAILED");
    return data.map(entry => {
      const size: unknown = entry.metadata?.size;
      return { name: entry.name, folder: entry.id === null, createdAt: entry.created_at ?? null, updatedAt: entry.updated_at ?? null, bytes: typeof size === "number" ? size : null };
    });
  };
  return {
    async put(path, bytes, { contentType, overwrite = false }) {
      const { error } = await bucket.upload(path, bytes, { contentType, upsert: overwrite, cacheControl: PHOTO_CACHE_SECONDS });
      if (error) throw new StorageError("STORAGE_UPLOAD_FAILED");
    },
    async get(path, maxBytes) {
      const { data, error } = await bucket.download(path);
      if (error || data.size > maxBytes) return null;
      return Buffer.from(await data.arrayBuffer());
    },
    async delete(paths) {
      if (!paths.length) return;
      const { error } = await bucket.remove(paths);
      if (error) throw new StorageError("STORAGE_REMOVE_FAILED");
    },
    async exists(path) {
      const folder = path.slice(0, path.lastIndexOf("/")), name = path.slice(folder.length + 1);
      for (let offset = 0; ; offset += 100) {
        const entries = await list(folder, offset, 100), found = entries.find(entry => !entry.folder && entry.name === name);
        if (found) return { bytes: found.bytes ?? 0 };
        if (entries.length < 100) return null;
      }
    },
    publicUrl: () => null,
    async signedUrl(path, ttl) { return (await signedUrls([path], ttl)).get(path) ?? null; },
    signedUrls, list,
  };
}
