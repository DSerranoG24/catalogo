import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Catálogo C-8b, first deployment (docs/despliegue-c-8b.md): the code that no longer needs the tables of the catalog before C-4. On real
 * PostgreSQL with every migration, the flows that read or wrote them run twice: with the tables present, as production is before the
 * migration, and after dropping them as the migration of the second deployment will (InventoryPublication, product_reviews,
 * product_images, products, categories, order_items.productId and their enums). Every flow must answer the same in both.
 */
const DROP_OLD_CATALOG = [
  `ALTER TABLE order_items DROP CONSTRAINT "order_items_productId_fkey"`,
  `ALTER TABLE order_items DROP COLUMN "productId"`,
  `DROP TABLE "InventoryPublication"`,
  `DROP TABLE product_reviews`,
  `DROP TABLE product_images`,
  `DROP TABLE products`,
  `DROP TABLE categories`,
  `DROP TYPE "ReviewStatus"`,
  `DROP TYPE "InventoryPublicationStatus"`,
];

async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("c_eight_b_code").catch(error => { storage.server.close(); throw error; });
  // Before importing the API, which opens its clients at import.
  process.env.SUPABASE_URL = storage.url;
  let disconnect = async () => {};
  const passed: string[] = [], failures: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? (error.message.split("\n")[0] || "ERROR").replace(/\w+:\/\/\S+/g, "[url]").slice(0, 240) : "ERROR"}`); }
  };
  try {
    const { prisma } = await import("../config/prisma.js");
    disconnect = () => prisma.$disconnect();
    const { findStoreCatalog, findStoreReferences } = await import("../repositories/public-store.repository.js");
    const { createPublicOrder, findOrdersByCatalog, changeOrderStatus } = await import("../repositories/order.repository.js");
    const { issueQuotation } = await import("../repositories/quotation-issue.repository.js");
    const { findQuotation } = await import("../repositories/quotation.repository.js");
    const { makeOrderCustomerRepository } = await import("../repositories/order-customer.repository.js");
    const { anonymizeOrder, deletePendingOrder } = await import("../repositories/order-privacy.repository.js");
    const { makeSaleService } = await import("../services/sale.service.js");
    const { saveBanner, listBanners } = await import("../repositories/catalog-banner.repository.js");
    const { getCatalogsService } = await import("../services/catalog.service.js");
    const { updateCatalog } = await import("../repositories/catalog.repository.js");
    const { deleteCatalogPermanently, readCatalogDeletionPreview } = await import("../repositories/catalog-deletion.repository.js");
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { isStoredFileInUse } = await import("../repositories/product-image-cleanup.repository.js");
    const { readStorageReferences } = await import("../repositories/storage-orphans.repository.js");
    const { readAdminMetrics } = await import("../repositories/admin-metrics.repository.js");
    const { readDashboardSummary } = await import("../repositories/dashboard-summary.repository.js");
    const sales = makeSaleService(prisma), orderCustomers = makeOrderCustomerRepository(prisma);

    const file = (folder: string) => { const path = `${folder}/${randomUUID()}.png`; storage.objects.add(path); return path; };
    /** An owner with a published store and one variant that the store shows: price, photo, stock. */
    const shop = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: `tienda-${randomUUID().slice(0, 8)}`, whatsappPhone: "+573000000000", active: true } });
      const reference = await db.inventoryProduct.create({ data: { ownerId: user.id, name: "Forro", storeHidden: false } });
      const variant = await db.inventoryItem.create({ data: { userId: user.id, productId: reference.id, name: "Forro", sku: `SKU-${randomUUID().slice(0, 8)}`, stock: 10 } });
      await db.itemCommercialTerms.create({ data: { itemId: variant.id, userId: user.id, unitSalePrice: 50_000n } });
      const photo = file(`${user.id}/inventory/${variant.id}`);
      await db.inventoryItemImage.create({ data: { inventoryItemId: variant.id, storagePath: photo, isPrimary: true } });
      return { user, catalog, reference, variant, photo };
    };
    type Shop = Awaited<ReturnType<typeof shop>>;
    const buy = async ({ catalog, variant }: Shop, quantity = 1) => {
      const order = await createPublicOrder(catalog.publicId, { customerName: "Cliente sintético", customerPhone: "3000000000", customerAddress: "Calle 1 # 2-3", consent: true,
        idempotencyKey: randomUUID(), items: [{ inventoryItemId: variant.id, quantity, unitPrice: "50000" }] });
      assert.equal(order.total, 50_000n * BigInt(quantity));
      return order.id;
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });

    const flows = async (phase: string) => {
      const owner = await shop(`Dueña ${phase}`);
      await check(`${phase}: TIENDA_PUBLICA`, async () => {
        const store = await findStoreCatalog(owner.catalog.publicId);
        assert.ok(store);
        assert.deepEqual((await findStoreReferences(owner.user.id)).map(reference => reference.id), [owner.reference.id]);
      });
      let converted = "";
      await check(`${phase}: PEDIDO_COTIZACION_CLIENTE_Y_VENTA`, async () => {
        const orderId = await buy(owner, 2);
        // Idempotent receipt: the same key answers the same order.
        const listed = await findOrdersByCatalog(owner.catalog.id, owner.user.id);
        assert.ok(JSON.stringify(listed, (_key, value) => typeof value === "bigint" ? value.toString() : value).includes(orderId));
        const issued = await issueQuotation(owner.catalog.publicId, orderId);
        assert.ok(issued);
        const quotation = await findQuotation(owner.catalog.publicId, orderId, issued.quotationToken);
        assert.equal(quotation?.items.length, 1);
        assert.ok(await orderCustomers.preview(owner.user.id, orderId));
        await changeOrderStatus(orderId, owner.user.id, "PENDING", "CONFIRMED");
        const result = await sales.convertOrderToSale(owner.user.id, orderId, { ...keys(), mode: "CONFIRMED", acceptPriceDifference: false }) as { sale: { id: string; lines: { inventoryItemId: string; quantity: number }[] } };
        assert.deepEqual(result.sale.lines.map(line => [line.inventoryItemId, line.quantity]), [[owner.variant.id, 2]]);
        assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: owner.variant.id } })).stock, 8);
        converted = result.sale.id;
      });
      await check(`${phase}: ANONIMIZAR_Y_BORRAR_PEDIDOS`, async () => {
        const kept = await buy(owner), removed = await buy(owner);
        await changeOrderStatus(kept, owner.user.id, "PENDING", "CANCELLED");
        await anonymizeOrder(kept, owner.user.id, { confirmation: "ANONIMIZAR", clientDataReviewed: true, redactProductNames: true, redactSellerFields: [] });
        assert.equal((await db.orderItem.findFirstOrThrow({ where: { orderId: kept }, select: { productName: true } })).productName, "Producto (datos personales retirados)");
        await deletePendingOrder(removed, owner.user.id, "Cliente sintético");
        assert.equal(await db.order.count({ where: { id: removed } }), 0);
      });
      await check(`${phase}: CATALOGO_Y_BANNERS`, async () => {
        await saveBanner(owner.catalog.id, owner.user.id, undefined, { title: "Forros", linkType: "PRODUCT", linkValue: owner.reference.id }, file(`${owner.catalog.id}/banners`));
        assert.equal((await listBanners(owner.catalog.id, owner.user.id)).length, 1);
        assert.equal((await updateCatalog(owner.catalog.id, owner.user.id, { template: "GRID", themePreset: "night-mint" })).count, 1);
        assert.deepEqual((await getCatalogsService(owner.user.id)).map(catalog => catalog.id), [owner.catalog.id]);
        // A converted order keeps the store: the preview says it.
        assert.equal((await readCatalogDeletionPreview(owner.user.id, owner.catalog.id)).ordersWithSale, 1);
        assert.ok(converted);
      });
      await check(`${phase}: BORRADO_DEFINITIVO_DEL_CATALOGO`, async () => {
        const gone = await shop(`Borrada ${phase}`);
        const logo = file(`${gone.catalog.id}/branding`);
        await db.catalog.update({ where: { id: gone.catalog.id }, data: { logoUrl: logo } });
        await buy(gone);
        const preview = await readCatalogDeletionPreview(gone.user.id, gone.catalog.id);
        assert.deepEqual([preview.orders, preview.files, preview.ordersWithSale], [1, 1, 0]);
        const { deleted } = await deleteCatalogPermanently(gone.user.id, gone.catalog.id, { operationId: randomUUID(), name: `Borrada ${phase}` });
        assert.deepEqual(deleted, { banners: 0, orders: 1, files: 1 });
        assert.equal(await db.catalog.count({ where: { id: gone.catalog.id } }), 0);
        await db.$executeRaw`UPDATE product_image_cleanup_tasks SET "nextAttemptAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute'`;
        for (let batch = 0; batch < 20 && await runProductImageCleanupBatch(closureStorage); batch++);
        assert.equal(storage.objects.has(logo), false, "the queue removes the logo");
        assert.equal(storage.objects.has(gone.photo), true, "the inventory photo stays");
      });
      await check(`${phase}: ARCHIVOS_EN_USO_Y_HUERFANOS`, async () => {
        assert.equal(await prisma.$transaction(tx => isStoredFileInUse(tx, owner.photo)), true);
        assert.equal(await prisma.$transaction(tx => isStoredFileInUse(tx, `${owner.catalog.id}/${randomUUID()}/${randomUUID()}.png`)), false);
        const references = await readStorageReferences();
        assert.ok(references.used.includes(owner.photo));
      });
      await check(`${phase}: ADMIN_Y_RESUMEN`, async () => {
        const metrics = await readAdminMetrics();
        assert.ok(metrics.catalogs.published >= 1);
        const summary = await readDashboardSummary(owner.user.id, 7, { expenses: false, receivables: false });
        assert.equal(summary.setup.hasPublishedCatalog, true);
      });
      await check(`${phase}: CIERRE_DE_CUENTA`, async () => {
        const closing = await shop(`Cierre ${phase}`);
        await requestAccountClosure(closing.user.id, {}, undefined, async () => {});
        for (let batch = 0; batch < 60; batch++) {
          await runAccountClosureBatch(closureStorage);
          if ((await db.accountClosureJob.findUniqueOrThrow({ where: { userId: closing.user.id } })).phase === "COMPLETE") break;
        }
        assert.equal((await db.accountClosureJob.findUniqueOrThrow({ where: { userId: closing.user.id } })).phase, "COMPLETE");
        assert.equal(await db.catalog.count({ where: { userId: closing.user.id } }), 0, "a store without orders is deleted");
        assert.equal(storage.objects.has(closing.photo), false);
      });
    };

    await flows("CON_TABLAS");
    const exists = async () => (await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM unnest(ARRAY['products','categories','product_images','product_reviews','InventoryPublication']) AS t(name) WHERE to_regclass(format('%I', name)) IS NOT NULL`)[0]!.n;
    assert.equal(Number(await exists()), 5);
    // The tables of the catalog before C-4 must be empty, as in production (docs/despliegue-c-8b.md): the code above never wrote them.
    for (const table of ["products", "categories", "product_images", "product_reviews", '"InventoryPublication"']) {
      assert.equal(Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`))[0]!.n), 0, `${table} without rows`);
    }
    assert.equal(Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM order_items WHERE "productId" IS NOT NULL`)[0]!.n), 0);
    for (const statement of DROP_OLD_CATALOG) await db.$executeRawUnsafe(statement);
    assert.equal(Number(await exists()), 0);
    passed.push("SIN_LAS_TABLAS_ANTIGUAS: dropped as the migration of the second deployment will");
    await flows("SIN_TABLAS");
  } finally {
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
