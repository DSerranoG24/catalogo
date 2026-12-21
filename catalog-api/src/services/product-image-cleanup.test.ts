import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { runProductImageCleanupBatch } from "./product-image-cleanup-worker";

const catalogId = "11111111-1111-4111-8111-111111111111";
const folderId = "22222222-2222-4222-8222-222222222222";
const fileId = "33333333-3333-4333-8333-333333333333";
const path = `${catalogId}/banners/${fileId}.jpeg`;
const date = new Date("2026-10-28T12:00:00Z");
function fixture() {
  let tasks: { id: string; path: string; bucket: string; catalogId: string; attempts: number; nextAttemptAt: Date }[] = [];
  const used: Record<string, string> = {}, columns: Record<string, string> = { inventoryItemImage: "storagePath", inventoryProductImage: "storagePath", serviceOrderPhoto: "storagePath", catalogBanner: "imagePath", catalog: "logoUrl", businessProfile: "logoUrl" };
  let active = false, failEnqueue = false, failCommit = false;
  const database = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const before = structuredClone({ tasks }); active = true;
      try { return await work(database); }
      catch (error) { ({ tasks } = before); throw error; } finally { active = false; }
    };
    if (key === "$queryRaw") return async (sql: TemplateStringsArray | Prisma.Sql) => {
      assert.ok(active);
      if (Array.isArray(sql) && sql.join("").includes("product_image_cleanup_tasks")) return tasks.filter(task => task.nextAttemptAt <= new Date()).slice(0, 1);
      return [{ id: catalogId, archivedAt: null }];
    };
    if (key === "$executeRaw") return async () => { assert.ok(active); return 0; };
    if (key === "productImageCleanupTask") return {
      createMany: async (args: { data: { path: string; bucket: string; catalogId: string }[] }) => {
        assert.ok(active); if (failEnqueue) throw new Error("queue-failed");
        for (const data of args.data) tasks.push({ ...data, id: `task-${tasks.length}`, attempts: 0, nextAttemptAt: new Date(0) });
        return { count: args.data.length };
      },
      findUniqueOrThrow: async () => { assert.ok(active); assert.ok(tasks[0]); return tasks[0]; },
      update: async (args: { data: { nextAttemptAt: Date; attempts?: unknown } }) => { assert.ok(active); assert.ok(tasks[0]); if (args.data.attempts) tasks[0].attempts++; tasks[0].nextAttemptAt = args.data.nextAttemptAt; return tasks[0]; },
      // T-4: after Storage, outside a transaction.
      updateMany: async (args: { where: { id: string }; data: { nextAttemptAt: Date; attempts?: unknown } }) => { assert.ok(!active); const task = tasks.find(row => row.id === args.where.id); if (task) { if (args.data.attempts) task.attempts++; task.nextAttemptAt = args.data.nextAttemptAt; } return { count: task ? 1 : 0 }; },
      deleteMany: async (args: { where: { id: string } }) => { assert.ok(!active); if (failCommit) throw new Error("commit-failed"); const before = tasks.length; tasks = tasks.filter(row => row.id !== args.where.id); return { count: before - tasks.length }; },
    };
    // The tables that name files: the worker asks them all before removing. C-8b: not the photos nor the categories of the catalog before C-4.
    if (key === "inventoryItemImage" || key === "inventoryProductImage" || key === "serviceOrderPhoto" || key === "catalogBanner" || key === "catalog" || key === "businessProfile") return {
      findFirst: async (args: { where: Record<string, string> }) => { assert.ok(active); const [column, value] = Object.entries(args.where)[0]!; return used[key] === value && column === columns[key] ? { id: "row" } : null; },
    };
    throw new Error(`Unexpected delegate ${String(key)}`);
  } });
  /** C-8: the queue receives files of inventory, banners, logos and orphans; the worker treats them all the same. */
  const queue = () => { tasks.push({ id: `task-${tasks.length}`, path, bucket: "product-images", catalogId, attempts: 0, nextAttemptAt: new Date(0) }); };
  return { database, used, queue, get tasks() { return tasks; }, get active() { return active; },
    failQueue() { failEnqueue = true; }, failCommit(value: boolean) { failCommit = value; } };
}

test("worker confirms remote removal before deleting task; failure persists task with delayed retry", async () => {
  const f = fixture(); f.queue();
  assert.equal(await runProductImageCleanupBatch({ remove: async () => { throw new Error("offline"); } }, f.database), false);
  assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].attempts, 1); assert.ok(f.tasks[0].nextAttemptAt > new Date());
  let called = false;
  await runProductImageCleanupBatch({ remove: async () => { called = true; } }, f.database); assert.equal(called, false);
  f.tasks[0].nextAttemptAt = new Date(0);
  // T-4: Storage is called outside any transaction, with the task leased so that another instance skips it.
  assert.equal(await runProductImageCleanupBatch({ remove: async paths => { assert.deepEqual(paths, [path]); assert.equal(f.tasks.length, 1); assert.equal(f.active, false); assert.ok(f.tasks[0].nextAttemptAt > new Date(Date.now() + 60_000)); assert.equal(f.tasks[0].attempts, 1); } }, f.database), true);
  assert.equal(f.tasks.length, 0);
});

test("remote success followed by failed commit is safely retried without losing the task", async () => {
  const f = fixture(); f.queue(); let removes = 0;
  const storage = { remove: async () => { removes++; } }; f.failCommit(true);
  await assert.rejects(runProductImageCleanupBatch(storage, f.database), /commit-failed/);
  assert.equal(f.tasks.length, 1); f.failCommit(false);
  // T-4: the task comes back when its lease ends.
  assert.equal(await runProductImageCleanupBatch(storage, f.database), false); assert.equal(removes, 1);
  f.tasks[0].nextAttemptAt = new Date(0);
  await runProductImageCleanupBatch(storage, f.database); assert.equal(removes, 2); assert.equal(f.tasks.length, 0);
});

test("worker removes logos, banners, inventory photos and general photos (I-8a) once no row uses them", async () => {
  for (const [table, other] of [["catalog", `${catalogId}/branding/${fileId}.jpg`],
    ["catalogBanner", `${catalogId}/banners/${fileId}.jpg`], ["inventoryItemImage", `${catalogId}/inventory/${folderId}/${fileId}.jpg`],
    // I-8a: a general photo of a reference.
    ["inventoryProductImage", `${catalogId}/inventory/products/${folderId}/${fileId}.jpg`],
    // F4-1: a photo of a service order.
    ["serviceOrderPhoto", `${catalogId}/service/${folderId}/${fileId}.jpg`],
    ["businessProfile", `${catalogId}/business/${fileId}.jpg`]] as const) {
    const f = fixture(); f.queue(); f.tasks[0].path = other; f.used[table] = other;
    const removed: string[] = [], storage = { remove: async (paths: string[]) => { removed.push(...paths); } };
    assert.equal(await runProductImageCleanupBatch(storage, f.database), false, `${table} still uses it`);
    assert.deepEqual([removed, f.tasks.length], [[], 1]);
    delete f.used[table]; f.tasks[0].nextAttemptAt = new Date(0);
    assert.equal(await runProductImageCleanupBatch(storage, f.database), true); assert.deepEqual([removed, f.tasks.length], [table === "catalogBanner" ? [other] : [other, other.replace(".jpg", ".thumb.jpg")], 0], "P-1: with its thumbnail");
  }
});

test("P-1: an orphan thumbnail is removed by itself, and never while its photo is used", async () => {
  const photo = `${catalogId}/inventory/${folderId}/${fileId}.webp`, thumbnail = photo.replace(".webp", ".thumb.webp");
  const f = fixture(); f.queue(); f.tasks[0].path = thumbnail; f.used.inventoryItemImage = photo;
  const removed: string[] = [], storage = { remove: async (paths: string[]) => { removed.push(...paths); } };
  assert.equal(await runProductImageCleanupBatch(storage, f.database), false); assert.deepEqual(removed, []);
  delete f.used.inventoryItemImage; f.tasks[0].nextAttemptAt = new Date(0);
  assert.equal(await runProductImageCleanupBatch(storage, f.database), true); assert.deepEqual(removed, [thumbnail]);
});

test("worker retains invalid, foreign, wrong-bucket or still-referenced tasks without touching Storage", async () => {
  for (const kind of ["unknown", "folder", "foreign", "bucket", "reference"]) {
    const f = fixture(); f.queue(); const task = f.tasks[0];
    if (kind === "unknown") task.path = `${catalogId}/backup/${fileId}.jpg`;
    if (kind === "folder") task.path = `${catalogId}/branding`;
    if (kind === "foreign") task.catalogId = folderId;
    if (kind === "bucket") task.bucket = "other";
    if (kind === "reference") f.used.catalogBanner = path;
    let removals = 0;
    await runProductImageCleanupBatch({ remove: async () => { removals++; } }, f.database);
    assert.equal(removals, 0);
    assert.equal(f.tasks.length, 1); assert.equal(f.tasks[0].attempts, 1);
  }
});
