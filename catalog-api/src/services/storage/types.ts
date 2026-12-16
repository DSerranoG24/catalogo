/**
 * P-2 (docs/product-photos.md): what the API needs from a place that keeps files. Only the files of this folder talk to a provider; everything
 * else goes through storage.service.ts. Adding a provider is writing another FileStore.
 */
export type StorageEntry = { name: string; folder: boolean; createdAt: string | null; updatedAt: string | null; bytes: number | null };
export type PutOptions = { contentType: string; /** Only the migration writes a name again: the same file after a cut. */ overwrite?: boolean };

export interface FileStore {
  put(path: string, bytes: Buffer, options: PutOptions): Promise<void>;
  /** The bytes of a file, or null if it is not there or is larger than `maxBytes`. */
  get(path: string, maxBytes: number): Promise<Buffer | null>;
  /** A file that does not exist is not an error. */
  delete(paths: string[]): Promise<void>;
  /** The size of a file, or null if it is not there. */
  exists(path: string): Promise<{ bytes: number } | null>;
  /** A stable URL for anybody. Null: this file has none (it is private, or the provider does not publish files). */
  publicUrl(path: string): string | null;
  /** `ttl` in seconds. Null: there is no such file (R2 does not check it: its URL answers 404). */
  signedUrl(path: string, ttl: number): Promise<string | null>;
  /** Several at once. The ones without a file are left out. */
  signedUrls(paths: string[], ttl: number): Promise<Map<string, string>>;
  /** One page of a folder, in order. Fewer than `limit` entries: it is the last one. */
  list(prefix: string, offset: number, limit: number): Promise<StorageEntry[]>;
}

/** Never carries what the provider answered: it may name a file, a bucket or a key. */
export class StorageError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) { super(code); this.name = "StorageError"; }
}
