import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Inventario I-12 «Quitar variante» (docs/inventory-v2-contract.md, 9.21) on the real HTTP application and PostgreSQL with every migration and a
 * Storage double. The rule of the owner: never moved nor used, it is deleted; only its initial entry, «Corrección de alta» to 0 and archived (the
 * entry stays); with history, archived only with every bucket at 0; never the last active variant. One with compatibilities is archived (their
 * history is never deleted). An archived variant is in no list, search, figure, store, cart nor sale, does not move, and comes back with «Reactivar».
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-variant-removal-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("variant_removal").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: `tienda-${randomUUID().slice(0, 8)}`, whatsappPhone: "+573000000000" } });
      return { id: user.id, publicId: catalog.publicId, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, path: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, path: string, body?: object, who = owner) => { const answer = await call(method, path, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${path} ${answer.status} ${answer.text}`); const result = answer.body.result ?? answer.body; return result.result ? { ...result.result, idempotent: result.idempotent } : result; };
    const refused = async (method: string, path: string, body: object | undefined, status: number, code: string, who = owner) => {
      const answer = await call(method, path, body, who); assert.deepEqual([answer.status, answer.body?.error ?? answer.body?.code], [status, code], `${path} ${answer.text}`);
      assert.ok(/ /.test(answer.body.message) && !/_/.test(answer.body.message), `a sentence in Spanish: ${answer.text}`); return answer.body;
    };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const row = (value: string, data: object = {}) => ({ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [{ name: "Color", value }], price: "30000", cost: "10000", ...data });
    const photo = async (itemId: string) => { const path = `${owner.id}/inventory/${itemId}/${randomUUID()}.png`; storage.objects.add(path); await db.inventoryItemImage.create({ data: { inventoryItemId: itemId, storagePath: path, isPrimary: true } }); return path; };
    const ledger = async () => { const [wrong] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`; assert.equal(wrong!.n, 0, "every stock is the sum of its movements"); };
    const preview = (itemId: string, who = owner) => ok("GET", `/inventory/variants/${itemId}/removal`, undefined, who);
    const remove = async (itemId: string, operationId = randomUUID()) => { const plan = await preview(itemId); return ok("POST", `/inventory/variants/${itemId}/remove`, { operationId, expectedAction: plan.action, expectedStockVersion: plan.stockVersion }); };

    const created = await ok("POST", "/inventory/products/quick", { ...op(), product: { name: "Forro silicona" }, variants: [
      row("Negro"), row("Rojo", { initialStock: 5 }), row("Azul", { initialStock: 3 }), row("Verde", { initialStock: 2 }), row("Lila", { compatibleModels: [{ brandName: "Samsung", modelName: "A36" }] }),
    ] });
    const product = created.product.id as string, [negro, rojo, azul, verde, lila] = created.variantIds as [string, string, string, string, string];
    await db.inventoryProductImage.create({ data: { ownerId: owner.id, productId: product, storagePath: `${owner.id}/inventory/products/${product}/general.png`, position: 0, isPrimary: true } });
    storage.objects.add(`${owner.id}/inventory/products/${product}/general.png`);
    const negroPhoto = await photo(negro);

    await check("Never moved nor used: «Quitar variante» says it is deleted, and deletes it with its photo and its price; a stale confirmation does nothing", async () => {
      const plan = await preview(negro);
      assert.deepEqual([plan.action, plan.blocked, plan.history.movements, plan.history.sales, plan.history.compatibilities], ["DELETE", null, 0, 0, false]);
      assert.equal((await refused("GET", `/inventory/variants/${negro}/removal`, undefined, 404, "VARIANT_NOT_FOUND", other)).error, "VARIANT_NOT_FOUND");
      const changed = await refused("POST", `/inventory/variants/${negro}/remove`, { ...op(), expectedAction: "ARCHIVE", expectedStockVersion: plan.stockVersion }, 409, "REMOVAL_CHANGED");
      assert.equal(changed.removal.action, "DELETE");
      assert.ok(await db.inventoryItem.findUnique({ where: { id: negro } }), "nothing changed");
      const done = await remove(negro);
      assert.deepEqual([done.action, done.product.variants.some((variant: Json) => variant.id === negro), done.product.archivedVariants.length], ["DELETE", false, 0]);
      assert.deepEqual([await db.inventoryItem.count({ where: { id: negro } }), await db.inventoryItemImage.count({ where: { inventoryItemId: negro } }), await db.itemCommercialTerms.count({ where: { itemId: negro } })], [0, 0, 0]);
      assert.equal(await db.productImageCleanupTask.count({ where: { path: negroPhoto } }), 1, "its own photo is queued for Storage");
    });

    await check("Only the initial entry: «Corrección de alta» to 0 and archived in one operation; the entry stays, the ledger balances and a retry repeats the answer", async () => {
      const plan = await preview(rojo);
      assert.deepEqual([plan.action, plan.blocked, plan.stock, plan.history.movements], ["CORRECT_AND_ARCHIVE", null, 5, 1]);
      const operationId = randomUUID(), done = await remove(rojo, operationId);
      assert.deepEqual([done.action, done.product.variants.some((variant: Json) => variant.id === rojo), done.product.archivedVariants.map((variant: Json) => [variant.id, variant.stock])], ["CORRECT_AND_ARCHIVE", false, [[rojo, 0]]]);
      const movements = await db.inventoryMovement.findMany({ where: { itemId: rojo }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(movements.map(movement => [movement.type, movement.reason, movement.previousStock, movement.resultingStock, movement.delta]), [["IN", "Alta inicial", 0, 5, 5], ["ADJUSTMENT", "Corrección de alta", 5, 0, -5]]);
      const item = await db.inventoryItem.findUniqueOrThrow({ where: { id: rojo } });
      assert.deepEqual([item.stock, item.archivedById, item.archivedAt !== null], [0, owner.id, true]);
      const again = await ok("POST", `/inventory/variants/${rojo}/remove`, { operationId, expectedAction: "CORRECT_AND_ARCHIVE", expectedStockVersion: plan.stockVersion });
      assert.deepEqual([again.idempotent, again.action, await db.inventoryMovement.count({ where: { itemId: rojo } })], [true, "CORRECT_AND_ARCHIVE", 2]);
      await refused("GET", `/inventory/variants/${rojo}/removal`, undefined, 409, "VARIANT_ARCHIVED");
      await ledger();
    });

    let draft: Json;
    await check("With history: archived only with every bucket at 0 (VARIANT_HAS_STOCK says how many), then archived; its saved ticket is refused", async () => {
      const opened = await ok("POST", "/sales", op()), sale = opened.sale ?? opened;
      const saved = await ok("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: azul, quantity: 1, unitDiscount: "0" }] }); draft = saved.sale ?? saved;
      const plan = await preview(azul);
      assert.deepEqual([plan.action, plan.blocked, plan.stock, plan.history.sales], ["ARCHIVE", "HAS_STOCK", 3, 1]);
      const answer = await refused("POST", `/inventory/variants/${azul}/remove`, { ...op(), expectedAction: "ARCHIVE", expectedStockVersion: plan.stockVersion }, 409, "VARIANT_HAS_STOCK");
      assert.deepEqual([answer.stock, answer.damagedStock, answer.atSupplierStock], [3, 0, 0]);
      await ok("POST", `/inventory/items/${azul}/movements`, { key: randomUUID(), type: "ADJUSTMENT", quantity: 0, reason: "Conteo" });
      const done = await remove(azul);
      assert.deepEqual([done.action, await db.inventoryMovement.count({ where: { itemId: azul } })], ["ARCHIVE", 2]);
      await refused("POST", `/sales/${draft.id}/confirm`, { ...op(), payments: [], expectedVersion: draft.version }, 409, "VARIANT_ARCHIVED");
      await refused("PATCH", `/sales/${draft.id}`, { operationId: randomUUID(), expectedVersion: draft.version, lines: [{ inventoryItemId: azul, quantity: 1, unitDiscount: "0" }] }, 409, "VARIANT_ARCHIVED");
      await ledger();
    });

    await check("With compatibilities and no movement: archived, not deleted (their history is never deleted)", async () => {
      const plan = await preview(lila);
      assert.deepEqual([plan.action, plan.blocked, plan.history.movements, plan.history.compatibilities], ["ARCHIVE", null, 0, true]);
      assert.equal((await remove(lila)).action, "ARCHIVE");
      assert.equal(await db.compatibilitySet.count({ where: { inventoryItemId: lila } }), 1);
    });

    await check("Never the last active variant (LAST_VARIANT), also in the preview", async () => {
      const plan = await preview(verde);
      assert.deepEqual([plan.action, plan.blocked], ["CORRECT_AND_ARCHIVE", "LAST_VARIANT"]);
      await refused("POST", `/inventory/variants/${verde}/remove`, { ...op(), expectedAction: plan.action, expectedStockVersion: plan.stockVersion }, 409, "LAST_VARIANT");
      assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: verde } })).stock, 2);
    });

    await check("An archived variant is in no list, search, figure, store nor cart; it does not move nor change; the database keeps date and author together", async () => {
      const places = [`/inventory/products?q=azul`, `/inventory/search?q=azul`, `/inventory/search?q=forro`, "/inventory/products", "/inventory/items?q=forro", "/inventory/export?format=csv", "/store/products", `/public/catalogs/${owner.publicId}`];
      for (const path of places) { const answer = await call("GET", path); assert.equal(answer.status, 200, `${path} ${answer.text.slice(0, 200)}`); assert.ok(!/Azul|Rojo|Lila/.test(answer.text), `${path} shows an archived variant`); if (path.startsWith("/inventory/") && !path.includes("azul")) assert.ok(/Verde/.test(answer.text), `${path} shows the active one`); }
      const summary = await ok("GET", "/inventory/summary"); assert.deepEqual([summary.products, summary.variants], [1, 1]);
      const ficha = await ok("GET", `/inventory/products/${product}`);
      assert.deepEqual([ficha.product.summary.variantCount, ficha.product.archivedVariants.map((variant: Json) => variant.id).sort()], [1, [azul, rojo, lila].sort()]);
      const quote = await ok("POST", `/public/catalogs/${owner.publicId}/quote`, { items: [{ inventoryItemId: azul, quantity: 1, unitPrice: "30000" }] });
      assert.ok(!JSON.stringify(quote).includes("Azul"), JSON.stringify(quote));
      assert.notEqual((await call("POST", `/public/catalogs/${owner.publicId}/orders`, { customerName: "Cliente de prueba", customerPhone: "3001234567", consent: true, operationId: randomUUID(), items: [{ inventoryItemId: azul, quantity: 1 }] })).status, 201);
      await refused("POST", `/inventory/items/${azul}/movements`, { key: randomUUID(), type: "IN", quantity: 1, reason: "Compra" }, 409, "VARIANT_ARCHIVED");
      await refused("POST", `/inventory/variants/${azul}/buckets`, { ...op(), action: "DAMAGE", quantity: 1, reason: "Golpe" }, 409, "VARIANT_ARCHIVED");
      const item = await db.inventoryItem.findUniqueOrThrow({ where: { id: azul } });
      await refused("PATCH", `/inventory/variants/${azul}`, { ...op(), expectedDataVersion: item.dataVersion, minimumStock: 1 }, 409, "VARIANT_ARCHIVED");
      await assert.rejects(db.$executeRaw`UPDATE inventory_items SET "archivedById" = NULL WHERE id = ${azul}`, /inventory_items_archived_check/);
    });

    await check("«Reactivar»: active again as it was, in the search and Vender; a second time says it is already active; a variant of another account is not found", async () => {
      await refused("POST", `/inventory/variants/${azul}/reactivate`, op(), 404, "VARIANT_NOT_FOUND", other);
      const back = await ok("POST", `/inventory/variants/${azul}/reactivate`, op());
      assert.deepEqual([back.product.variants.some((variant: Json) => variant.id === azul), back.product.archivedVariants.some((variant: Json) => variant.id === azul)], [true, false]);
      const item = await db.inventoryItem.findUniqueOrThrow({ where: { id: azul } }); assert.deepEqual([item.archivedAt, item.archivedById], [null, null]);
      assert.ok(/Azul/.test((await call("GET", "/inventory/search?q=azul")).text));
      await refused("POST", `/inventory/variants/${azul}/reactivate`, op(), 409, "VARIANT_NOT_ARCHIVED");
      // Now there are two active ones: the last one can go.
      assert.equal((await preview(verde)).blocked, null);
    });

    await check("Excel: a row with the SKU or the name of an archived variant is an error that says to reactivate it", async () => {
      const rojoSku = (await db.inventoryItem.findUniqueOrThrow({ where: { id: rojo } })).sku;
      const view = await ok("POST", "/inventory/imports/preview", { importId: randomUUID(), rows: [{ row: 2, values: { product: "Forro silicona", variant: "Rojo", sku: rojoSku, entry: "1" } }, { row: 3, values: { product: "Forro silicona", variant: "Rojo", entry: "1" } }] });
      assert.deepEqual([view.status, view.rows.map((entry: Json) => entry.errors[0]?.code)], ["ERRORS", ["VARIANT_ARCHIVED", "VARIANT_ARCHIVED"]], JSON.stringify(view.rows));
    });
    console.log(passed.map(name => `✓ ${name}`).join("\n"));
  } finally { api?.closeAllConnections(); api?.close(); await disconnect(); await close(); storage.server.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
