import { createHash } from "node:crypto";
import { queueOrphans, readStorageReferences } from "../repositories/storage-orphans.repository";
import type { StorageEntry } from "./storage";
import { isWrittenFilePath, originalPath, storedFilePathsIn } from "./storage-path";

/**
 * Files in Storage that no row uses (docs/catalog-contract.md, D16 and 4.7c). Listing only reads. Deleting repeats the review and
 * only accepts the list just seen; it queues the files, and the cleanup worker checks again that nobody uses each one.
 */
export type { StorageEntry };
type Deps = {
  list(prefix: string, offset: number): Promise<StorageEntry[]>;
  references(): Promise<{ used: string[]; pending: string[] }>;
  queue(paths: string[]): Promise<number>;
  now(): number;
};
const PAGE = 100, PARALLEL = 8, MAX_FILES = 20_000, MAX_DEPTH = 5, SCAN_MS = 50_000;
const MIN_AGE_MS = 24 * 3_600_000, LIST_TTL_MS = 15 * 60_000, UNKNOWN_SHOWN = 50;
/** Files deleted per execution: exactly the ones the list shows. */
export const ORPHAN_LIMIT = 200;

type StoredFile = { path: string; bytes: number | null; uploadedAt: string | null };

const defaultDeps: Deps = {
  // Deferred: the Storage client needs its configuration at import.
  list: async (prefix, offset) => (await import("./storage.service.js")).listStorageFolder(prefix, offset),
  references: () => readStorageReferences(), queue: paths => queueOrphans(paths), now: () => Date.now(),
};

export function makeStorageOrphansService(deps: Deps = defaultDeps) {
  /** Every bucket of both providers. Any failure rejects: a partial list is never shown. */
  async function scan() {
    const files: StoredFile[] = [], started = deps.now();
    let level = [""];
    for (let depth = 0; level.length; depth++) {
      if (depth > MAX_DEPTH) throw new Error("STORAGE_TOO_LARGE");
      const next: string[] = [];
      const queue = [...level];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let prefix = queue.shift(); prefix !== undefined; prefix = queue.shift()) for (let offset = 0; ; offset += PAGE) {
          if (deps.now() - started > SCAN_MS || files.length > MAX_FILES) throw new Error("STORAGE_TOO_LARGE");
          const entries = await deps.list(prefix, offset);
          for (const entry of entries) {
            const path = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.folder) { next.push(path); continue; }
            // The latest date counts: a file uploaded again is as recent as its last upload.
            const dates = [entry.createdAt, entry.updatedAt].map(value => value ? Date.parse(value) : NaN);
            files.push({ path, bytes: entry.bytes, uploadedAt: dates.some(Number.isNaN) ? null : new Date(Math.max(...dates)).toISOString() });
          }
          if (entries.length < PAGE) break;
        }
      }));
      // P-2: a folder that is in both providers is listed twice.
      level = [...new Set(next)];
    }
    return [...new Map(files.map(file => [file.path, file])).values()].sort((a, b) => a.path < b.path ? -1 : 1);
  }

  async function review(listId: string) {
    const cutoff = Date.parse(listId) - MIN_AGE_MS;
    const files = await scan();
    // After the scan, so a row written meanwhile protects its file.
    const { used, pending } = await deps.references();
    const usedPaths = new Set(used.flatMap(storedFilePathsIn)), pendingPaths = new Set(pending.flatMap(storedFilePathsIn));
    const orphans: StoredFile[] = [], unknown: StoredFile[] = [];
    let recent = 0, queued = 0;
    for (const file of files) {
      // P-1: a thumbnail follows its photo: used, queued or an orphan as it is.
      const key = originalPath(file.path).toLowerCase();
      if (usedPaths.has(key)) continue;
      if (pendingPaths.has(key)) { queued++; continue; }
      // Not older than 24 hours, or without a date: its row may not exist yet.
      if (!file.uploadedAt || Date.parse(file.uploadedAt) >= cutoff) { recent++; continue; }
      (isWrittenFilePath(file.path) ? orphans : unknown).push(file);
    }
    const listHash = createHash("sha256").update(JSON.stringify([listId, orphans.map(file => [file.path, file.uploadedAt])])).digest("hex");
    return { reviewed: files.length, orphans, unknown, recent, queued, listHash };
  }

  return {
    async list() {
      const listId = new Date(deps.now()).toISOString();
      const { reviewed, orphans, unknown, recent, queued, listHash } = await review(listId);
      return { listId, listHash, bucket: "product-images", reviewed, recent, queued, limit: ORPHAN_LIMIT,
        total: orphans.length, totalBytes: orphans.reduce((sum, file) => sum + (file.bytes ?? 0), 0), files: orphans.slice(0, ORPHAN_LIMIT),
        // Files the API never writes. They are shown but never deleted from here.
        unknown: { total: unknown.length, files: unknown.slice(0, UNKNOWN_SHOWN) } };
    },
    async remove(input: { listId: string; listHash: string }) {
      const age = deps.now() - Date.parse(input.listId);
      if (!(age >= 0 && age <= LIST_TTL_MS)) throw new Error("ORPHAN_LIST_EXPIRED");
      // Same identifier, same 24-hour cut: the hash only changes if the files or the rows did.
      const { orphans, listHash } = await review(input.listId);
      if (listHash !== input.listHash) throw new Error("ORPHAN_LIST_CHANGED");
      const paths = orphans.slice(0, ORPHAN_LIMIT).map(file => file.path);
      await deps.queue(paths);
      return { queued: paths.length, remaining: orphans.length - paths.length };
    },
  };
}
export type StorageOrphansService = ReturnType<typeof makeStorageOrphansService>;
