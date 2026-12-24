import assert from "node:assert/strict";
import test from "node:test";
import { makeInventoryPublicationService } from "./inventory-publication.service";

function fakeDatabase(options: { failCreate?: boolean; missingItem?: boolean; photos?: number } = {}) {
  const calls: string[] = [];
  const tx = {
    $queryRaw: async () => [{ id: "owner" }],
    businessActivity: { createMany: async () => ({ count: 1 }) },
    inventoryItem: { findFirst: async () => options.missingItem ? null : ({ id: "item" }) },
    inventoryItemImage: {
      updateMany: async () => ({ count: 0 }),
      count: async () => options.photos ?? 0,
      create: async ({ data }: { data: unknown }) => { calls.push("create"); if (options.failCreate) throw new Error("DB_FAIL"); return data; },
    },
  } as any;
  return { calls, $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx) } as any;
}

test("inventory image upload authorizes before Storage", async () => {
  const events: string[] = [];
  const db = fakeDatabase();
  const service = makeInventoryPublicationService(db, { uuid: () => "fixed", upload: async () => { events.push("upload"); return { id: "x", path: "owner/inventory/item/fixed.png", fullPath: "x" }; }, remove: async () => { events.push("remove"); return []; } });
  await service.uploadImage("owner", "item", { buffer: Buffer.from("x"), mimetype: "image/png" }, { isPrimary: true });
  assert.deepEqual(events, ["upload"]);
  assert.equal(db.calls[0], "create");
});

test("I-8c: a variant with 8 photos of its own refuses a 9th before Storage; with 7 it takes one", async () => {
  let uploads = 0;
  const deps = { uuid: () => "fixed", upload: async () => { uploads++; return { id: "x", path: "x", fullPath: "x" }; }, remove: async () => [] };
  await assert.rejects(() => makeInventoryPublicationService(fakeDatabase({ photos: 8 }), deps).uploadImage("owner", "item", { buffer: Buffer.from("x"), mimetype: "image/png" }), /IMAGE_LIMIT/);
  assert.equal(uploads, 0);
  const db = fakeDatabase({ photos: 7 });
  await makeInventoryPublicationService(db, deps).uploadImage("owner", "item", { buffer: Buffer.from("x"), mimetype: "image/png" });
  assert.deepEqual([uploads, db.calls], [1, ["create"]]);
});

test("foreign inventory item is rejected before Storage upload", async () => {
  let uploads = 0;
  const service = makeInventoryPublicationService(fakeDatabase({ missingItem: true }), { uuid: () => "fixed", upload: async () => { uploads++; return { id: "x", path: "x", fullPath: "x" }; }, remove: async () => [] });
  await assert.rejects(() => service.uploadImage("owner", "foreign", { buffer: Buffer.from("x"), mimetype: "image/png" }), /NOT_FOUND/);
  assert.equal(uploads, 0);
});

for (const [name, row, shared, storageFails, expected] of [
  ["removes its file after the commit", "owner/inventory/item/a.png", 0, false, ["delete", "remove:owner/inventory/item/a.png"]],
  ["succeeds when Storage fails", "owner/inventory/item/a.png", 0, true, ["delete", "remove:owner/inventory/item/a.png"]],
  ["keeps a file another photo uses", "owner/inventory/item/a.png", 1, false, ["delete"]],
  ["never touches a file outside the owner's folder", "other/inventory/item/a.png", 0, false, ["delete"]],
] as const) test(`deleting an inventory image ${name}`, async () => {
  const events: string[] = [];
  const tx = { $queryRaw: async () => [{ id: "owner" }], businessActivity: { createMany: async () => ({ count: 1 }) }, inventoryItemImage: {
    findFirst: async () => ({ id: "image", inventoryItemId: "item" }), count: async () => shared,
    delete: async () => { events.push("delete"); return { id: "image", storagePath: row }; } },
    // I-8a: a general photo with the same file counts too (tested with a variant photo here: shared already counts both).
    inventoryProductImage: { count: async () => 0 } };
  const service = makeInventoryPublicationService({ $transaction: async (fn: any) => fn(tx) } as any, { uuid: () => "x", upload: async () => { throw new Error("unexpected"); },
    remove: async path => { events.push(`remove:${path}`); if (storageFails) throw new Error("STORAGE"); return []; } });
  assert.equal((await service.deleteImage("owner", "image")).id, "image");
  assert.deepEqual(events, expected);
});

test("inventory image upload compensates Storage when Prisma fails", async () => {
  const events: string[] = [];
  const db = fakeDatabase({ failCreate: true });
  const service = makeInventoryPublicationService(db, { uuid: () => "fixed", upload: async (_b, path) => { events.push(`upload:${path}`); return { id: "x", path, fullPath: path }; }, remove: async path => { events.push(`remove:${path}`); return []; } });
  await assert.rejects(() => service.uploadImage("owner", "item", { buffer: Buffer.from("x"), mimetype: "image/png" }));
  assert.deepEqual(events, ["upload:owner/inventory/item/fixed.png", "remove:owner/inventory/item/fixed.png"]);
});


test("I-8a: deleting a variant photo keeps its file when the general gallery uses it", async () => {
  const events: string[] = [];
  const tx = { $queryRaw: async () => [{ id: "owner" }], businessActivity: { createMany: async () => ({ count: 1 }) }, inventoryItemImage: {
    findFirst: async () => ({ id: "image", inventoryItemId: "item" }), count: async () => 0,
    delete: async () => { events.push("delete"); return { id: "image", storagePath: "owner/inventory/item/a.png" }; } },
    inventoryProductImage: { count: async () => 1 } };
  const service = makeInventoryPublicationService({ $transaction: async (fn: any) => fn(tx) } as any, { uuid: () => "x", upload: async () => { throw new Error("unexpected"); },
    remove: async path => { events.push(`remove:${path}`); return []; } });
  await service.deleteImage("owner", "image");
  assert.deepEqual(events, ["delete"]);
});
