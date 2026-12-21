import { prisma, readWithRetry } from "../config/prisma";
import { isStoredFileInUse } from "../repositories/product-image-cleanup.repository";
import { assertOwnedStoragePath, TICK_LIMIT_MS, type ClosureStorage } from "./account-closure-worker";
import { isWrittenFilePath, withThumbnails } from "./storage-path";

/** T-4: while one API instance removes a file, the others skip its task. Longer than the attempts of a provider (r2.ts, supabase.ts). */
export const CLEANUP_LEASE_MS = 5 * 60_000;
const backoff = (attempts: number) => new Date(Date.now() + Math.min(3600_000, 30_000 * 2 ** Math.min(attempts, 7)));

/**
 * One task of the queue. T-4: the call to Storage goes between two short transactions, never inside one: a slow provider held a
 * connection of the pool for up to its whole timeout, and the requests of the panel waited for it (P2028).
 */
export async function runProductImageCleanupBatch(storage: Pick<ClosureStorage, "remove">, database = prisma) {
  const claimed = await database.$transaction(async tx => {
    const jobs = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM product_image_cleanup_tasks
      WHERE state = 'PENDING' AND "nextAttemptAt" <= CURRENT_TIMESTAMP
      ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1
    `;
    if (!jobs[0]) return null;
    const task = await tx.productImageCleanupTask.findUniqueOrThrow({ where: { id: jobs[0].id } });
    try {
      if (task.bucket !== "product-images") throw new Error("INVALID_CLEANUP_BUCKET");
      assertOwnedStoragePath(task.path, [task.catalogId]);
      if (!isWrittenFilePath(task.path)) throw new Error("INVALID_CLEANUP_PATH");
      // Never remove an object still shared by a remaining image reference.
      if (await isStoredFileInUse(tx, task.path)) throw new Error("IMAGE_STILL_REFERENCED");
    } catch {
      await tx.productImageCleanupTask.update({ where: { id: task.id }, data: { attempts: { increment: 1 }, nextAttemptAt: backoff(task.attempts) } });
      return null;
    }
    // The lease: no other instance takes it while this one is at Storage. If this process dies, the task comes back after it.
    await tx.productImageCleanupTask.update({ where: { id: task.id }, data: { nextAttemptAt: new Date(Date.now() + CLEANUP_LEASE_MS) } });
    return task;
  }, { timeout: 10000 });
  if (!claimed) return false;
  try {
    // P-1: with its thumbnail. One that does not exist is not an error.
    await storage.remove(withThumbnails([claimed.path]));
  } catch {
    await database.productImageCleanupTask.updateMany({ where: { id: claimed.id }, data: { attempts: { increment: 1 }, nextAttemptAt: backoff(claimed.attempts) } });
    return false;
  }
  // A removal that succeeded followed by a failure here leaves the task for another removal, which is idempotent.
  await database.productImageCleanupTask.deleteMany({ where: { id: claimed.id } });
  return true;
}

export function startProductImageCleanupWorker() {
  // T-4: when the tick in course started, or null. One hung for longer than TICK_LIMIT_MS no longer stops the following ones.
  let running: number | null = null;
  const tick = async () => {
    if (running !== null && Date.now() - running < TICK_LIMIT_MS) return;
    const started = running = Date.now();
    try {
      // Every 30 s this also finds the lost connections before a person does.
      await readWithRetry("photos.worker", () => prisma.$queryRaw`SELECT 1`, 4000);
      const { closureStorage } = await import("./storage.service.js");
      // Bound work per tick; SKIP LOCKED coordinates other API instances.
      for (let count = 0; count < 10; count++) {
        if (!await runProductImageCleanupBatch(closureStorage)) break;
      }
    } catch { /* Persisted tasks remain available after outages and interrupted commits. */ }
    finally { if (running === started) running = null; }
  };
  const timer = setInterval(() => { void tick(); }, 30000);
  timer.unref();
  return timer;
}
