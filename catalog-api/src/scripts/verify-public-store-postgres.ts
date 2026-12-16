import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Catálogo C-1: the published store (docs/catalog-diagnosis.md, 4). C-8 retired the products of the catalog: the offers, the quote
 * and the orders of the store are in verify-store-inventory-postgres.ts and verify-offers-postgres.ts; here remain the photos and the closure. Real HTTP API and PostgreSQL, and a Storage double on
 * loopback that keeps its objects in memory. Every check runs even if another fails, so it can be executed on the code
 * before a fix to see which ones break.
 */

async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("public_store").catch(error => { storage.server.close(); throw error; });
  // Before importing the API, which opens its clients at import.
  process.env.SUPABASE_URL = storage.url;
  let api: Server | undefined, disconnect = async () => {};
  const failures: string[] = [], passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message.split("\n")[0]!.replace(/\w+:\/\/\S+/g, "[url]").slice(0, 200) : "ERROR"}`); }
  };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js");
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
    const { makeInventoryPublicationService } = await import("../services/inventory-publication.service.js");
    disconnect = () => prisma.$disconnect();
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/public/catalogs`;

    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: "tienda", whatsappPhone: "+573000000000" } });
      return { user, catalog };
    };
    type Account = Awaited<ReturnType<typeof account>>;
    const item = async ({ user }: Account, name: string, price: number, stock: number, minimumStock = 0) => {
      const row = await db.inventoryItem.create({ data: { userId: user.id, name, sku: `SKU-${randomUUID().slice(0, 8)}`, stock, minimumStock } });
      await db.itemCommercialTerms.create({ data: { itemId: row.id, userId: user.id, unitSalePrice: BigInt(price), referenceUnitCost: 777_777n } });
      const path = `${user.id}/inventory/${row.id}/${randomUUID()}.png`;
      storage.objects.add(path);
      const image = await db.inventoryItemImage.create({ data: { inventoryItemId: row.id, storagePath: path, isPrimary: true } });
      return { ...row, image, path };
    };
    const store = async (owner: Account) => {
      const response = await fetch(`${base}/${owner.catalog.publicId}`);
      const text = await response.text();
      return { status: response.status, text, products: (JSON.parse(text).catalog?.products ?? []) as Record<string, unknown>[] };
    };
    const shop = await account("Tienda de prueba");
    const offerItem = await item(shop, "Forro en oferta", 50_000, 10);
    const plainItem = await item(shop, "Cable", 20_000, 10);
    await check("FIRMAS_POR_LOTE_Y_FOTO_PERDIDA", async () => {
      // Each variant is born with its own reference (the default of inventory_items.productId); the store shows the references.
      const ofItem = (result: Awaited<ReturnType<typeof store>>, source: { productId: string }) => result.products.find(row => row.id === source.productId);
      storage.calls.sign = 0;
      storage.objects.delete(plainItem.path);
      const result = await store(shop);
      assert.equal(result.status, 200, "una foto que falta en Storage no cierra la tienda");
      assert.deepEqual(ofItem(result, plainItem)?.images, []);
      assert.equal((ofItem(result, offerItem)?.images as unknown[]).length, 1);
      assert.equal(result.products.length, 2);
      // P-1: the thumbnails in one call and, for the photos without one, another. Then the URLs are remembered.
      assert.equal(storage.calls.sign, 2, "dos llamadas de firma en la primera lectura de la tienda");
      assert.deepEqual(ofItem(await store(shop), offerItem)?.images, ofItem(result, offerItem)?.images, "la misma URL");
      assert.equal(storage.calls.sign, 2, "ninguna firma más en la segunda lectura");
      storage.objects.add(plainItem.path);
    });

    await check("BORRAR_UNA_FOTO_BORRA_SU_ARCHIVO", async () => {
      const extra = await item(shop, "Con foto", 10_000, 1);
      const service = makeInventoryPublicationService();
      await service.deleteImage(shop.user.id, extra.image.id);
      assert.equal(await db.inventoryItemImage.count({ where: { id: extra.image.id } }), 0);
      assert.equal(storage.objects.has(extra.path), false, "el archivo sigue en Storage");
    });

    const run = async (userId: string) => {
      for (let batch = 0; batch < 60; batch++) {
        await runAccountClosureBatch(closureStorage);
        if ((await db.accountClosureJob.findUniqueOrThrow({ where: { userId } })).phase === "COMPLETE") return;
      }
      assert.fail("el cierre no terminó");
    };
    const owned = (prefix: string) => [...storage.objects].filter(path => path.startsWith(`${prefix}/`));
    const reauthenticated = async () => {};
    const neighbour = await account("Otra tienda");
    const foreign = await item(neighbour, "Ajeno", 10_000, 1);

    await check("CIERRE_BORRA_LAS_FOTOS_DEL_INVENTARIO", async () => {
      const closing = await account("Se cierra");
      const first = await item(closing, "Uno", 10_000, 1), second = await item(closing, "Dos", 10_000, 1);
      // I-8a: a general photo with the same file as the variant's: account closure deletes both rows and the file once.
      await db.inventoryProductImage.create({ data: { ownerId: closing.user.id, productId: first.productId, storagePath: first.image.storagePath, isPrimary: true } });
      storage.objects.add(`${closing.catalog.id}/branding/${randomUUID()}.png`);
      storage.objects.add(`${closing.user.id}/inventory/${second.id}/${randomUUID()}.png`); // an object without a row
      await requestAccountClosure(closing.user.id, {}, undefined, reauthenticated);
      await run(closing.user.id);
      assert.deepEqual([owned(closing.catalog.id), owned(closing.user.id)], [[], []], "quedan archivos de la cuenta cerrada");
      assert.equal(await db.inventoryItemImage.count({ where: { item: { userId: closing.user.id } } }), 0, "quedan filas de fotos");
      assert.equal(await db.inventoryItem.count({ where: { userId: closing.user.id } }), 2, "los artículos y su historial se conservan");
      assert.ok(storage.objects.has(foreign.path) && storage.objects.has(offerItem.path), "las fotos de otras cuentas no se tocan");
    });
    await check("CIERRE_SIN_CATALOGOS", async () => {
      const closing = await account("Sin catálogo");
      await db.catalog.delete({ where: { id: closing.catalog.id } });
      await item(closing, "Uno", 10_000, 1);
      await requestAccountClosure(closing.user.id, {}, undefined, reauthenticated);
      await run(closing.user.id);
      assert.deepEqual(owned(closing.user.id), []);
    });
    await check("CIERRE_BORRA_MI_NEGOCIO_Y_SU_LOGO", async () => {
      const closing = await account("Con negocio"), kept = await account("Con negocio también");
      // The logo came from a store deleted before: its folder is not one of the closure. The other file was replaced and lost its row.
      const logo = `${randomUUID()}/branding/${randomUUID()}.png`, replaced = `${closing.user.id}/business/${randomUUID()}.png`, foreignLogo = `${kept.user.id}/business/${randomUUID()}.png`;
      for (const path of [logo, replaced, foreignLogo]) storage.objects.add(path);
      await db.businessProfile.create({ data: { ownerId: closing.user.id, businessName: "Con negocio", whatsappPhone: "+573000000000", logoUrl: logo } });
      await db.businessProfile.create({ data: { ownerId: kept.user.id, businessName: "Otro", logoUrl: foreignLogo } });
      await requestAccountClosure(closing.user.id, {}, undefined, reauthenticated);
      await run(closing.user.id);
      assert.equal(await db.businessProfile.count({ where: { ownerId: closing.user.id } }), 0, "queda la ficha de una cuenta cerrada");
      assert.equal(await db.productImageCleanupTask.count({ where: { path: logo } }), 1, "el cierre encola el logo");
      await db.productImageCleanupTask.updateMany({ data: { nextAttemptAt: new Date(0) } });
      while (await runProductImageCleanupBatch(closureStorage));
      assert.deepEqual([storage.objects.has(logo), storage.objects.has(replaced), storage.objects.has(foreignLogo)], [false, false, true]);
      assert.equal(await db.businessProfile.count({ where: { ownerId: kept.user.id } }), 1);
    });
    await check("CUENTA_CERRADA_ANTES_DE_C1", async () => {
      // The job as the previous version left it: complete, with only catalog folders. The periodic reconciliation cleans it.
      const closing = await account("Cerrada antes");
      await item(closing, "Uno", 10_000, 1);
      await db.user.update({ where: { id: closing.user.id }, data: { closedAt: new Date() } });
      await db.accountClosureJob.create({ data: { userId: closing.user.id, phase: "COMPLETE", catalogIds: [closing.catalog.id], scanQueue: [], pendingPaths: [] } });
      await db.$executeRaw`UPDATE account_closure_jobs SET "updatedAt" = CURRENT_TIMESTAMP - INTERVAL '6 minutes' WHERE "userId" = ${closing.user.id}`;
      assert.equal(await runAccountClosureBatch(closureStorage), true);
      await run(closing.user.id);
      assert.deepEqual(owned(closing.user.id), [], "quedan fotos de una cuenta cerrada con la versión anterior");
      assert.ok(storage.objects.has(foreign.path));
    });
  } finally {
    if (api) { api.closeAllConnections(); await new Promise<void>(resolve => api!.close(() => resolve())); }
    await disconnect();
    storage.server.closeAllConnections(); storage.server.close();
    await close();
  }
  console.log(JSON.stringify({ passed, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message.replace(/\w+:\/\/\S+/g, "[url]").slice(0, 400) : "ERROR");
  process.exitCode = 1;
});
