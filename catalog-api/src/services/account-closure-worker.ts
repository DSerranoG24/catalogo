import { prisma } from "../config/prisma";
import { enqueueStoredFiles } from "../repositories/product-image-cleanup.repository";
import { isStoredFilePath } from "./storage-path";
import { runAccountPrivacyBatch } from "./privacy-cleanup";

export type ClosureStorage = {
  list(prefix: string, offset: number): Promise<{ name: string; folder: boolean }[]>;
  remove(paths: string[]): Promise<void>;
};

/**
 * Storage folders of an account: its catalogs (listed before they are deleted) its inventory photos, the photos of its service orders (F4-1) and the logo of «Mi negocio». Derived on every batch, so
 * the periodic reconciliation also cleans the accounts closed before C-1, whose jobs only list catalogs.
 */
export const closureFolders = (job: { userId: string; catalogIds: string[] }) => [...job.catalogIds, `${job.userId}/inventory`, `${job.userId}/service`, `${job.userId}/business`];

export function assertOwnedStoragePath(path: string, folders: string[]) {
  if (!folders.some(id => path.startsWith(`${id}/`)) || path.split("/").some(part => !part || part === "." || part === "..") || path.includes("\\")) throw new Error("INVALID_CLEANUP_PATH");
}

export async function runAccountClosureBatch(storage: ClosureStorage, database = prisma) {
  let jobId: string | undefined;
  try {
    return await database.$transaction(async tx => {
      const jobs = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM account_closure_jobs
        WHERE phase <> 'COMPLETE' OR "updatedAt" < CURRENT_TIMESTAMP - INTERVAL '5 minutes'
        ORDER BY "updatedAt", id FOR UPDATE SKIP LOCKED LIMIT 1
      `;
      if (!jobs[0]) return false;
      jobId = jobs[0].id;
      const job = await tx.accountClosureJob.findUniqueOrThrow({ where: { id: jobId } });
      const roots = closureFolders(job);
      if (job.phase === "COMPLETE") {
        // Reconcile late remote completions after an upload timeout or process crash.
        await tx.accountClosureJob.update({ where: { id: job.id }, data: {
          phase: "PENDING", scanQueue: roots, scanOffset: 0, pendingPaths: [], attempts: { increment: 1 },
        } });
        return true;
      }
      if (job.phase === "PENDING") {
        const prefix = job.scanQueue[0];
        if (!prefix) {
          await tx.accountClosureJob.update({ where: { id: job.id }, data: { phase: "CLEANING", attempts: { increment: 1 } } });
          return true;
        }
        if (!roots.some(id => prefix === id || prefix.startsWith(`${id}/`))) throw new Error("INVALID_CLEANUP_PREFIX");
        const entries = await storage.list(prefix, job.scanOffset);
        const folders: string[] = [];
        const paths: string[] = [];
        for (const entry of entries) {
          if (!entry.name || entry.name.includes("/") || entry.name.includes("\\") || entry.name === "." || entry.name === "..") throw new Error("INVALID_STORAGE_ENTRY");
          const path = `${prefix}/${entry.name}`;
          assertOwnedStoragePath(path, roots);
          (entry.folder ? folders : paths).push(path);
        }
        await tx.accountClosureJob.update({ where: { id: job.id }, data: {
          // P-2: a folder that is in both providers is listed twice.
          scanQueue: [...new Set([...(entries.length < 100 ? job.scanQueue.slice(1) : job.scanQueue), ...folders])],
          scanOffset: entries.length < 100 ? 0 : job.scanOffset + 100,
          pendingPaths: [...new Set([...job.pendingPaths, ...paths])], attempts: { increment: 1 },
        } });
        return true;
      }
      const batch = job.pendingPaths.slice(0, 100);
      if (batch.length) {
        batch.forEach(path => assertOwnedStoragePath(path, roots));
        await storage.remove(batch);
        // If the DB commit fails after Storage succeeds, retrying removal is safe.
        await tx.accountClosureJob.update({ where: { id: job.id }, data: { pendingPaths: job.pendingPaths.slice(batch.length), attempts: { increment: 1 } } });
        return true;
      }
      // S-3: the privacy phase, in batches (each one commits; the next tick continues). Its steps only pick what is not anonymous yet,
      // so it is resumable and also runs on accounts closed before S-3, which reach this point through the reconciliation of COMPLETE.
      if (await runAccountPrivacyBatch(tx, job.userId) > 0) {
        await tx.accountClosureJob.update({ where: { id: job.id }, data: { attempts: { increment: 1 } } });
        return true;
      }
      await tx.$executeRaw`SET LOCAL app.account_closure_worker = 'on'`;
      // Their files are gone; the items stay, as the history of sales and movements.
      await tx.inventoryItemImage.deleteMany({ where: { item: { userId: job.userId } } });
      // I-8a: the general photos too (their files were in the same folder of the account).
      await tx.inventoryProductImage.deleteMany({ where: { ownerId: job.userId } });
      // «Mi negocio» is personal data. Its logo may be the one of a store already deleted, outside the folders above: the queue removes it.
      const business = await tx.businessProfile.findUnique({ where: { ownerId: job.userId }, select: { logoUrl: true } });
      if (business?.logoUrl && isStoredFilePath(business.logoUrl)) await enqueueStoredFiles(tx, [business.logoUrl]);
      await tx.businessProfile.deleteMany({ where: { ownerId: job.userId } });
      // The receipts of the store and «Mi negocio» (C-7b). Only ids and counts, but they are of the account: the trigger lets them go once it is closed.
      await tx.storeOperation.deleteMany({ where: { ownerId: job.userId } });
      // C-8b: the products, categories and publications of the catalog before C-4 are no longer read nor deleted (their tables leave the database).
      await tx.catalogBanner.deleteMany({ where: { catalog: { userId: job.userId } } });
      await tx.catalog.deleteMany({ where: { userId: job.userId, orders: { none: {} } } });
      await tx.catalog.updateMany({ where: { userId: job.userId }, data: {
        name: "Catálogo cerrado", description: null, logoUrl: null, nit: null, quotationTerms: null,
        whatsappPhone: null, whatsappMessage: null, phone: null, address: null, businessHours: null,
        email: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, mapUrl: null,
      } });
      await tx.user.update({ where: { id: job.userId }, data: {
        email: `${job.userId}@closed.invalid`, passwordHash: null, googleId: null, emailVerifiedAt: null, name: null, role: "USER",
      } });
      await tx.accountClosureJob.update({ where: { id: job.id }, data: { phase: "COMPLETE", attempts: { increment: 1 } } });
      return true;
    }, { timeout: 30000 });
  } catch {
    if (jobId) await database.accountClosureJob.updateMany({ where: { id: jobId, phase: { not: "COMPLETE" } }, data: { attempts: { increment: 1 } } });
    // No paths, identities or provider errors in logs. State remains durable for retry.
    return false;
  }
}

export function startAccountClosureWorker() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { closureStorage } = await import("./storage.service.js");
      await runAccountClosureBatch(closureStorage);
    } catch { /* Database unavailable: the next tick retries the persisted queue. */ }
    finally { running = false; }
  };
  const timer = setInterval(() => { void tick(); }, 30000);
  timer.unref();
  return timer;
}
