import { Prisma } from "@prisma/client";
import { prisma, readWithRetry } from "../config/prisma";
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

/** T-4: a call to Storage that the next transaction applies, if the job did not move in the meantime. */
type RemoteStep = { kind: "list"; jobId: string; attempts: number; prefix: string; offset: number; roots: string[] } | { kind: "remove"; jobId: string; attempts: number; batch: string[] };

/**
 * One step of the closure. T-4: listing and removing in Storage go between two transactions, never inside one (a slow provider held a
 * connection of the pool and the panel waited for it, P2028). The second one applies the result only if the job is the same one the
 * first read (`attempts`, which every step increments): another instance that went ahead wins, and this result is dropped. Listing again or removing again is safe.
 */
export async function runAccountClosureBatch(storage: ClosureStorage, database = prisma) {
  let jobId: string | undefined;
  try {
    const step = await database.$transaction<boolean | RemoteStep>(async tx => {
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
        return { kind: "list", jobId: job.id, attempts: job.attempts, prefix, offset: job.scanOffset, roots };
      }
      const batch = job.pendingPaths.slice(0, 100);
      if (batch.length) {
        batch.forEach(path => assertOwnedStoragePath(path, roots));
        return { kind: "remove", jobId: job.id, attempts: job.attempts, batch };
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
        // M-1: the texts of its brand.
        designTemplate: null, brand: Prisma.DbNull,
      } });
      await tx.user.update({ where: { id: job.userId }, data: {
        email: `${job.userId}@closed.invalid`, passwordHash: null, googleId: null, emailVerifiedAt: null, name: null, role: "USER",
      } });
      await tx.accountClosureJob.update({ where: { id: job.id }, data: { phase: "COMPLETE", attempts: { increment: 1 } } });
      return true;
    }, { timeout: 30000 });
    if (typeof step === "boolean") return step;
    if (step.kind === "list") {
      const entries = await storage.list(step.prefix, step.offset);
      const folders: string[] = [];
      const paths: string[] = [];
      for (const entry of entries) {
        if (!entry.name || entry.name.includes("/") || entry.name.includes("\\") || entry.name === "." || entry.name === "..") throw new Error("INVALID_STORAGE_ENTRY");
        const path = `${step.prefix}/${entry.name}`;
        assertOwnedStoragePath(path, step.roots);
        (entry.folder ? folders : paths).push(path);
      }
      return await applyIfUnchanged(database, step, job => ({
        // P-2: a folder that is in both providers is listed twice.
        scanQueue: [...new Set([...(entries.length < 100 ? job.scanQueue.slice(1) : job.scanQueue), ...folders])],
        scanOffset: entries.length < 100 ? 0 : job.scanOffset + 100,
        pendingPaths: [...new Set([...job.pendingPaths, ...paths])],
      }));
    }
    await storage.remove(step.batch);
    // If the DB commit fails after Storage succeeds, retrying removal is safe.
    return await applyIfUnchanged(database, step, job => ({ pendingPaths: job.pendingPaths.slice(step.batch.length) }));
  } catch {
    if (jobId) await database.accountClosureJob.updateMany({ where: { id: jobId, phase: { not: "COMPLETE" } }, data: { attempts: { increment: 1 } } });
    // No paths, identities or provider errors in logs. State remains durable for retry.
    return false;
  }
}

async function applyIfUnchanged(database: typeof prisma, step: RemoteStep, data: (job: { scanQueue: string[]; scanOffset: number; pendingPaths: string[] }) => { scanQueue?: string[]; scanOffset?: number; pendingPaths: string[] }) {
  return database.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM account_closure_jobs WHERE id = ${step.jobId} FOR UPDATE SKIP LOCKED`;
    if (!rows[0]) return false;
    const job = await tx.accountClosureJob.findUniqueOrThrow({ where: { id: step.jobId } });
    // Another instance went ahead: its result is the one that counts.
    if (job.attempts !== step.attempts) return true;
    await tx.accountClosureJob.update({ where: { id: job.id }, data: { ...data(job), attempts: { increment: 1 } } });
    return true;
  }, { timeout: 10000 });
}

/** T-4: overlapping is safe: the rows are locked, and the results of an old step are dropped. */
export const TICK_LIMIT_MS = 10 * 60_000;

export function startAccountClosureWorker() {
  // T-4: when the tick in course started, or null. One hung for longer than TICK_LIMIT_MS no longer stops the following ones.
  let running: number | null = null;
  const tick = async () => {
    if (running !== null && Date.now() - running < TICK_LIMIT_MS) return;
    const started = running = Date.now();
    try {
      // Every 30 s this also finds the lost connections before a person does.
      await readWithRetry("closure.worker", () => prisma.$queryRaw`SELECT 1`, 4000);
      const { closureStorage } = await import("./storage.service.js");
      await runAccountClosureBatch(closureStorage);
    } catch { /* Database unavailable: the next tick retries the persisted queue. */ }
    finally { if (running === started) running = null; }
  };
  const timer = setInterval(() => { void tick(); }, 30000);
  timer.unref();
  return timer;
}
