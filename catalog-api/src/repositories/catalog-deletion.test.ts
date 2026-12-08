import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { makeCatalogDeletionController } from "../controllers/catalog-deletion.controller";
import { deleteCatalogPermanently, deleteCatalogWithoutOrders, readCatalogDeletionPreview } from "./catalog-deletion.repository";

const id = (digit: string) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const catalogId = id("1"), productId = id("2"), categoryId = id("3"), itemId = id("4"), owner = id("5"), operationId = id("6");
const logo = `${catalogId}/branding/${id("7")}.png`, photo = `${catalogId}/${productId}/${id("8")}.jpg`, photo2 = `${catalogId}/${productId}/${id("9")}.webp`;
const category = `${catalogId}/categories/${categoryId}/${id("a")}.png`, banner = `${catalogId}/banners/${id("b")}.png`;
const shared = `${owner}/inventory/${itemId}/${id("c")}.png`;

/** Strict double: one catalog of `owner`, transactions with rollback, and every delegate or filter that is not expected fails. */
function store({ name = "1Hora", orders = 2, sales = 0 } = {}) {
  let state = { exists: true, orders, tasks: [] as { path: string; catalogId: string; bucket: string }[], receipts: [] as any[], deleted: [] as string[] };
  const locks: string[] = [];
  let active = false, failAt = "";
  const inCatalog = (where: any) => assert.ok([where.catalogId, where.id, where.product?.catalogId, where.order?.catalogId].includes(catalogId), "every write is limited to the catalog");
  const removes = (table: string, count = 1) => async ({ where }: any) => { assert.ok(active); inCatalog(where); if (failAt === table) throw new Error("database-failure"); state.deleted.push(table); if (table === "orders") state.orders = 0; return { count }; };
  const delegates: Record<string, object> = {
    catalog: {
      // Without a ficha, the data of the business are the ones of the owner's only store.
      findFirst: async ({ where }: any) => { assert.ok(where.userId); return state.exists && [undefined, catalogId].includes(where.id) && where.userId === owner ? { name, slug: "1hora" } : null; },
      findUniqueOrThrow: async () => ({ logoUrl: logo }),
      delete: async ({ where }: any) => { inCatalog(where); state.exists = false; state.deleted.push("catalogs"); },
    },
    businessProfile: { findUnique: async () => null, findFirst: async () => null },
    product: { count: async () => 1, deleteMany: removes("products") },
    productImage: { count: async () => 3, findMany: async () => [{ url: photo }, { url: photo2 }, { url: shared }], deleteMany: removes("product_images") },
    category: { count: async () => 1, findMany: async () => [{ imageUrl: category }, { imageUrl: "https://example.invalid/external.png" }], deleteMany: removes("categories") },
    catalogBanner: { count: async () => 1, findMany: async () => [{ imagePath: banner }], deleteMany: removes("catalog_banners") },
    productReview: { count: async () => 4, deleteMany: removes("product_reviews") },
    order: { count: async () => state.orders, deleteMany: removes("orders") },
    orderItem: { deleteMany: removes("order_items") },
    orderCustomerOperation: { deleteMany: removes("order_customer_operations") },
    orderDeletionMarker: { deleteMany: removes("order_deletion_markers") },
    inventoryPublication: { deleteMany: removes("publications") },
    sale: { count: async ({ where }: any) => { assert.deepEqual(where, { sourceOrder: { catalogId } }); return sales; } },
    productImageCleanupTask: { createMany: async ({ data }: any) => { assert.ok(active); state.tasks.push(...data); return { count: data.length }; } },
    compatibilityOperation: {
      findUnique: async ({ where }: any) => state.receipts.find(row => row.ownerId === where.ownerId_operationId.ownerId && row.operationId === where.ownerId_operationId.operationId) ?? null,
      create: async ({ data }: any) => { assert.ok(active); state.receipts.push(structuredClone(data)); },
    },
  };
  const database: typeof prisma = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const before = structuredClone(state); active = true;
      try { return await work(database); } catch (error) { state = before; throw error; } finally { active = false; }
    };
    if (key === "$executeRaw") return async (sql: TemplateStringsArray) => { if (sql.join("").includes("account-money-v1")) locks.push("account"); else assert.match(sql.join(""), /READ ONLY/); return 0; };
    if (key === "$queryRaw") return async (sql: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql.join("?");
      if (text.includes("FROM users")) { locks.push("users"); return [{ id: values[0] }]; }
      if (text.includes("FROM orders")) { locks.push("orders"); assert.ok(text.includes(`c."userId"`)); return []; }
      if (text.includes("FROM catalogs")) { locks.push("catalogs"); return state.exists && values[0] === catalogId && values[1] === owner ? [{ id: catalogId, archivedAt: null }] : []; }
      throw new Error("Unexpected query");
    };
    if (typeof key === "string" && delegates[key]) return delegates[key];
    throw new Error(`Unexpected delegate ${String(key)}`);
  } });
  return { database, locks, get state() { return state; }, fail(table: string) { failAt = table; } };
}
const untouched = (f: ReturnType<typeof store>) => assert.deepEqual([f.state.exists, f.state.tasks, f.state.receipts, f.state.deleted], [true, [], [], []]);

test("deletes children before parents, after locking account, orders and catalog, and queues every file of the catalog", async () => {
  const f = store();
  const result = await deleteCatalogPermanently(owner, catalogId, { operationId, name: "1Hora" }, f.database);
  assert.deepEqual(result, { idempotent: false, deleted: { products: 1, photos: 3, categories: 1, banners: 1, reviews: 4, orders: 2, files: 5 } });
  assert.deepEqual(f.locks, ["account", "users", "orders", "catalogs"]);
  assert.deepEqual(f.state.deleted, ["order_customer_operations", "order_items", "orders", "order_deletion_markers", "publications", "product_reviews", "product_images", "products", "categories", "catalog_banners", "catalogs"]);
  // Logo, photos, category and banner. Never the inventory photo a product shared, nor an external URL.
  assert.deepEqual(f.state.tasks.map(task => task.path).sort(), [logo, photo, photo2, category, banner].sort());
  assert.ok(f.state.tasks.every(task => task.catalogId === catalogId && task.bucket === "product-images"));
  assert.ok(!JSON.stringify(f.state.receipts).includes("1Hora"), "the receipt keeps counts, not names");
});

test("a wrong name deletes nothing; invisible spaces do not block", async () => {
  for (const name of ["1hora", "1Hor", "1Hora 2", " "]) {
    const f = store();
    await assert.rejects(deleteCatalogPermanently(owner, catalogId, { operationId, name }, f.database), /CATALOG_NAME_MISMATCH/);
    untouched(f);
  }
  const f = store({ name: " Mi  tienda " });
  await deleteCatalogPermanently(owner, catalogId, { operationId, name: "Mi tienda" }, f.database);
  assert.equal(f.state.exists, false);
});

test("an order converted into a sale blocks the deletion, and the preview says it", async () => {
  const f = store({ sales: 1 });
  assert.equal((await readCatalogDeletionPreview(owner, catalogId, f.database)).ordersWithSale, 1);
  await assert.rejects(deleteCatalogPermanently(owner, catalogId, { operationId, name: "1Hora" }, f.database), /CATALOG_HAS_SALES/);
  untouched(f);
});

test("the same key answers again without repeating; with other data it is a conflict", async () => {
  const f = store(), input = { operationId, name: "1Hora" };
  const first = await deleteCatalogPermanently(owner, catalogId, input, f.database);
  const tasks = f.state.tasks.length, deleted = f.state.deleted.length;
  assert.deepEqual(await deleteCatalogPermanently(owner, catalogId, input, f.database), { deleted: first.deleted, idempotent: true });
  assert.deepEqual([f.state.tasks.length, f.state.deleted.length, f.state.receipts.length], [tasks, deleted, 1]);
  await assert.rejects(deleteCatalogPermanently(owner, id("d"), input, f.database), /IDEMPOTENCY_CONFLICT/);
  await assert.rejects(deleteCatalogPermanently(owner, catalogId, { operationId: id("e"), name: "1Hora" }, f.database), /CATALOG_NOT_FOUND/);
});

test("another owner gets not found, and a failure in the middle rolls everything back", async () => {
  const f = store();
  await assert.rejects(deleteCatalogPermanently(id("f"), catalogId, { operationId, name: "1Hora" }, f.database), /CATALOG_NOT_FOUND/);
  await assert.rejects(readCatalogDeletionPreview(id("f"), catalogId, f.database), /CATALOG_NOT_FOUND/);
  untouched(f);
  f.fail("products");
  await assert.rejects(deleteCatalogPermanently(owner, catalogId, { operationId, name: "1Hora" }, f.database), /database-failure/);
  untouched(f);
});

test("the previous route still refuses a catalog with orders and now queues its files", async () => {
  const f = store();
  await assert.rejects(deleteCatalogWithoutOrders(owner, catalogId, f.database), /CATALOG_HAS_ORDERS/);
  untouched(f);
  const empty = store({ orders: 0 });
  assert.deepEqual(await deleteCatalogWithoutOrders(owner, catalogId, empty.database), { count: 1 });
  assert.equal(empty.state.tasks.length, 5);
});

test("HTTP: session, body and Spanish answers without internal details", async () => {
  const f = store();
  let user: { id: string; email: string } | undefined = { id: owner, email: "owner@example.invalid" }, broken = false;
  const controller = makeCatalogDeletionController({
    preview: (ownerId, id) => readCatalogDeletionPreview(ownerId, id, f.database),
    remove: (ownerId, id, input) => { if (broken) throw new Error("private-database-details"); return deleteCatalogPermanently(ownerId, id, input, f.database); },
  });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { user }); next(); });
  app.get("/:id/deletion-preview", controller.preview); app.post("/:id/delete-permanently", controller.remove);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    return [response.status, await response.json() as any] as const;
  };
  const error = console.error, logged: unknown[] = []; console.error = (...values) => { logged.push(...values); };
  try {
    const [status, { preview }] = await call(`${catalogId}/deletion-preview`);
    assert.equal(status, 200); assert.deepEqual([preview.name, preview.products, preview.orders, preview.banners, preview.photos], ["1Hora", 1, 2, 1, 3]);
    for (const body of [{}, { operationId }, { name: "1Hora" }, { operationId: "x", name: "1Hora" }, { operationId, name: "1Hora", force: true }]) assert.equal((await call(`${catalogId}/delete-permanently`, body))[0], 400);
    const wrong = await call(`${catalogId}/delete-permanently`, { operationId, name: "Otra" });
    assert.equal(wrong[0], 409); assert.match(wrong[1].message, /nombre no coincide/);
    broken = true;
    const failure = await call(`${catalogId}/delete-permanently`, { operationId, name: "1Hora" });
    assert.equal(failure[0], 500); assert.ok(!JSON.stringify([failure[1], logged]).includes("private")); broken = false;
    user = { id: id("f"), email: "other@example.invalid" };
    assert.equal((await call(`${catalogId}/delete-permanently`, { operationId, name: "1Hora" }))[0], 404);
    assert.equal((await call(`${catalogId}/deletion-preview`))[0], 404); assert.equal((await call("not-a-uuid/deletion-preview"))[0], 404);
    user = undefined; assert.equal((await call(`${catalogId}/deletion-preview`))[0], 401);
    untouched(f);
    user = { id: owner, email: "owner@example.invalid" };
    assert.equal((await call(`${catalogId}/delete-permanently`, { operationId, name: "1Hora" }))[0], 200);
    assert.equal((await call(`${catalogId}/delete-permanently`, { operationId, name: "1Hora" }))[1].idempotent, true);
  } finally { console.error = error; await new Promise(resolve => server.close(resolve)); }
});
