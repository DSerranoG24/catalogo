import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Catálogo C-1b (docs/catalog-contract.md, 4.7c): real PostgreSQL and a Storage double on loopback. Every check runs even if
 * another fails, so it can be executed on the code before a fix to see which ones break.
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("catalog_deletion").catch(error => { storage.server.close(); throw error; });
  // Before importing the API, which opens its clients at import.
  process.env.SUPABASE_URL = storage.url;
  let disconnect = async () => {};
  const failures: string[] = [], passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? (error.message.split("\n")[0] || error.message.trim().split("\n").at(-1)!).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 200) : "ERROR"}`); }
  };
  try {
    const { prisma } = await import("../config/prisma.js");
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { deleteCatalogPermanently, deleteCatalogWithoutOrders, readCatalogDeletionPreview } = await import("../repositories/catalog-deletion.repository.js");
    const { STORE_OPERATION_KINDS } = await import("../repositories/store-operations.js");
    const { makeStorageOrphansService } = await import("../services/storage-orphans.service.js");
    disconnect = () => prisma.$disconnect();

    const file = (folder: string) => { const path = `${folder}/${randomUUID()}.png`; storage.objects.add(path); return path; };
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: "tienda", whatsappPhone: "+573000000000" } });
      return { user, catalog };
    };
    type Account = Awaited<ReturnType<typeof account>>;
    /** An inventory item published in the catalog, as the publication service would leave it. */
    const published = async ({ user, catalog }: Account) => {
      const item = await db.inventoryItem.create({ data: { userId: user.id, name: "Publicado", sku: `SKU-${randomUUID().slice(0, 8)}`, stock: 1 } });
      const product = await db.product.create({ data: { catalogId: catalog.id, inventoryItemId: item.id, name: "Publicado", slug: `p-${item.id}`, price: 10_000 } });
      const publication = await db.inventoryPublication.create({ data: { userId: user.id, inventoryItemId: item.id, catalogId: catalog.id, productId: product.id, status: "PUBLISHED" } });
      return { item, product, publication };
    };
    const runClosure = async (userId: string) => {
      for (let batch = 0; batch < 60; batch++) {
        await runAccountClosureBatch(closureStorage);
        if ((await db.accountClosureJob.findUniqueOrThrow({ where: { userId } })).phase === "COMPLETE") return;
      }
      assert.fail("el cierre no terminó");
    };

    // 4.15: products and catalogs are RESTRICT for InventoryPublication.
    for (const withOrder of [false, true]) await check(`CIERRE_CON_PUBLICACION${withOrder ? "_Y_PEDIDO" : ""}`, async () => {
      const closing = await account("Se cierra"), neighbour = await account("Otra");
      const { item } = await published(closing), foreign = await published(neighbour);
      file(`${closing.catalog.id}/branding`);
      if (withOrder) await db.order.create({ data: { catalogId: closing.catalog.id, customerName: "Cliente anonimizado", customerPhone: "", status: "COMPLETED", anonymizedAt: new Date(), total: 1 } });
      // C-7b: receipts of the store of both accounts. Until it is closed, not even its owner's can be deleted.
      const receipt = (ownerId: string) => db.storeOperation.create({ data: { ownerId, operationId: randomUUID(), kind: "STORE_PUBLICATION", requestHash: "a".repeat(64), result: { published: true } } });
      await receipt(closing.user.id); await receipt(closing.user.id); await receipt(neighbour.user.id);
      await assert.rejects(db.storeOperation.deleteMany({ where: { ownerId: closing.user.id } }), /STORE_OPERATION_IMMUTABLE/);
      await requestAccountClosure(closing.user.id, {}, undefined, async () => {});
      await runClosure(closing.user.id);
      assert.equal(await db.storeOperation.count({ where: { ownerId: closing.user.id } }), 0, "no receipt of the store outlives the account");
      assert.equal(await db.storeOperation.count({ where: { ownerId: neighbour.user.id } }), 1, "the ones of another account stay");
      assert.equal(await db.compatibilityOperation.count({ where: { ownerId: closing.user.id, resourceKind: { in: [...STORE_OPERATION_KINDS] } } }), 0, "and none is left in the receipts of Inventario");
      assert.equal(await db.inventoryPublication.count({ where: { userId: closing.user.id } }), 0);
      assert.equal(await db.product.count({ where: { catalogId: closing.catalog.id } }), 0);
      assert.equal(await db.catalog.count({ where: { id: closing.catalog.id } }), withOrder ? 1 : 0, "el catálogo solo queda si tiene pedidos");
      assert.equal(await db.inventoryItem.count({ where: { id: item.id } }), 1, "el artículo se conserva");
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: closing.user.id } })).email, `${closing.user.id}@closed.invalid`);
      assert.equal(await db.inventoryPublication.count({ where: { id: foreign.publication.id } }), 1, "las publicaciones de otra cuenta no se tocan");
    });

    /** A catalog with everything the contract deletes, its files and a customer linked to one of its orders. */
    const full = async ({ user, catalog }: Account) => {
      const [categoryId, productId] = [randomUUID(), randomUUID()];
      const files = { logo: file(`${catalog.id}/branding`), category: file(`${catalog.id}/categories/${categoryId}`), first: file(`${catalog.id}/${productId}`), second: file(`${catalog.id}/${productId}`), banner: file(`${catalog.id}/banners`) };
      await db.catalog.update({ where: { id: catalog.id }, data: { logoUrl: files.logo } });
      await db.category.create({ data: { id: categoryId, catalogId: catalog.id, name: "Forros", slug: "forros", imageUrl: files.category } });
      await db.product.create({ data: { id: productId, catalogId: catalog.id, categoryId, name: "Forro", slug: "forro", price: 10_000, images: { create: [{ url: files.first }, { url: files.second }] }, reviews: { create: { rating: 5, comment: "Reseña sintética de prueba" } } } });
      await db.catalogBanner.create({ data: { catalogId: catalog.id, imagePath: files.banner, title: "Banner", linkType: "PRODUCT", linkValue: productId } });
      await db.orderDeletionMarker.create({ data: { catalogId: catalog.id, keyHash: "a".repeat(64) } });
      const customer = await db.customer.create({ data: { ownerId: user.id, fullName: "Cliente sintético", phone: "3000000000" } });
      const orders = [];
      for (const status of ["PENDING", "COMPLETED"] as const) orders.push(await db.order.create({ data: { catalogId: catalog.id, customerId: customer.id, customerName: "Cliente sintético", customerPhone: "3000000000", status, total: 10_000,
        items: { create: { productId, productName: "Forro", quantity: 1, unitPrice: 10_000, subtotal: 10_000 } },
        customerOperations: { create: { ownerId: user.id, operationId: randomUUID(), customerId: customer.id, requestHash: "b".repeat(64) } } } }));
      return { files: Object.values(files), productId, customer, orders };
    };
    /** Every row that hangs from a catalog. */
    const rows = async (catalogId: string) => ({
      catalogs: await db.catalog.count({ where: { id: catalogId } }), categories: await db.category.count({ where: { catalogId } }), banners: await db.catalogBanner.count({ where: { catalogId } }),
      products: await db.product.count({ where: { catalogId } }), orders: await db.order.count({ where: { catalogId } }), markers: await db.orderDeletionMarker.count({ where: { catalogId } }), publications: await db.inventoryPublication.count({ where: { catalogId } }),
      images: await db.productImage.count({ where: { product: { catalogId } } }), reviews: await db.productReview.count({ where: { product: { catalogId } } }),
      items: await db.orderItem.count({ where: { order: { catalogId } } }), operations: await db.orderCustomerOperation.count({ where: { order: { catalogId } } }),
    });
    const totals = async () => [await db.productImage.count(), await db.productReview.count(), await db.orderItem.count(), await db.orderCustomerOperation.count()];
    const complete = { catalogs: 1, categories: 1, banners: 1, products: 2, orders: 2, markers: 1, publications: 1, images: 2, reviews: 1, items: 2, operations: 2 };
    const empty = Object.fromEntries(Object.keys(complete).map(key => [key, 0]));
    // The column has no time zone: a local server outside UTC would see the tasks as scheduled for later.
    const due = () => db.$executeRaw`UPDATE product_image_cleanup_tasks SET "nextAttemptAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute'`;
    const drain = async () => { await due(); for (let batch = 0; batch < 300 && await runProductImageCleanupBatch(closureStorage); batch++); };
    const request = (name: string) => ({ operationId: randomUUID(), name });

    await check("BORRADO_COMPLETO_SIN_TOCAR_LO_AJENO", async () => {
      const owner = await account("1Hora"), neighbour = await account("1Hora");
      // One store per owner since C-2: the catalogs that must survive belong to other accounts with the same name.
      const twin = await account("1Hora");
      const before = await totals();
      const kept = await full(twin), foreign = await full(neighbour);
      const twinPublication = await published(twin); await published(neighbour);
      const others = await totals();
      const target = await full(owner), { item } = await published(owner);
      assert.deepEqual(await rows(owner.catalog.id), complete);
      assert.ok(before.every((value, index) => others[index]! > value));

      const preview = await readCatalogDeletionPreview(owner.user.id, owner.catalog.id);
      assert.deepEqual(preview, { name: "1Hora", slug: "tienda", products: 2, photos: 2, categories: 1, banners: 1, reviews: 1, orders: 2, files: 5, ordersWithSale: 0 });
      await assert.rejects(deleteCatalogPermanently(neighbour.user.id, owner.catalog.id, request("1Hora")), /CATALOG_NOT_FOUND/);
      await assert.rejects(deleteCatalogPermanently(owner.user.id, owner.catalog.id, request("1hora")), /CATALOG_NAME_MISMATCH/);
      await assert.rejects(deleteCatalogWithoutOrders(owner.user.id, owner.catalog.id), /CATALOG_HAS_ORDERS/);
      assert.deepEqual(await rows(owner.catalog.id), complete);

      const input = request("1Hora");
      // Two identical requests at once: one deletes and the other answers with its receipt.
      const answers = await Promise.all([deleteCatalogPermanently(owner.user.id, owner.catalog.id, input), deleteCatalogPermanently(owner.user.id, owner.catalog.id, input)]);
      assert.deepEqual(answers.map(answer => answer.idempotent).sort(), [false, true]);
      assert.deepEqual(answers[0]!.deleted, answers[1]!.deleted);
      assert.equal((await deleteCatalogPermanently(owner.user.id, owner.catalog.id, input)).idempotent, true);

      assert.deepEqual(await rows(owner.catalog.id), empty);
      // By table too: no row is left without its parent.
      assert.deepEqual(await totals(), others);
      assert.deepEqual([await rows(twin.catalog.id), await rows(neighbour.catalog.id)], [complete, complete], "los otros catálogos quedan intactos");
      assert.equal(await db.customer.count({ where: { id: { in: [target.customer.id, kept.customer.id, foreign.customer.id] } } }), 3, "los clientes se conservan");
      assert.equal(await db.inventoryItem.count({ where: { id: { in: [item.id, twinPublication.item.id] } } }), 2, "el inventario se conserva");

      const tasks = await db.productImageCleanupTask.findMany();
      assert.deepEqual(tasks.map(task => task.path).sort(), [...target.files].sort(), "un archivo en cola por cada imagen");
      assert.ok(target.files.every(path => storage.objects.has(path)), "el borrado no toca Storage dentro de la transacción");
      await drain();
      assert.equal(await db.productImageCleanupTask.count(), 0);
      assert.ok(target.files.every(path => !storage.objects.has(path)) && [...kept.files, ...foreign.files].every(path => storage.objects.has(path)));
    });

    await check("UNA_VENTA_BLOQUEA_EL_BORRADO", async () => {
      const owner = await account("Con venta"), { orders } = await full(owner); await published(owner);
      const sale = await db.sale.create({ data: { userId: owner.user.id, sourceOrderId: orders[1]!.id } });
      assert.equal((await readCatalogDeletionPreview(owner.user.id, owner.catalog.id)).ordersWithSale, 1);
      await assert.rejects(deleteCatalogPermanently(owner.user.id, owner.catalog.id, request("Con venta")), /CATALOG_HAS_SALES/);
      assert.deepEqual(await rows(owner.catalog.id), complete);
      assert.equal(await db.sale.count({ where: { id: sale.id } }), 1);
      assert.equal(await db.productImageCleanupTask.count(), 0);
    });

    await check("UN_FALLO_A_MITAD_NO_BORRA_NADA", async () => {
      const owner = await account("Falla"); await full(owner); await published(owner);
      await db.$executeRawUnsafe(`CREATE FUNCTION test_block_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST_BLOCK'; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER test_block BEFORE DELETE ON catalog_banners FOR EACH ROW EXECUTE FUNCTION test_block_delete()`);
      try { await assert.rejects(deleteCatalogPermanently(owner.user.id, owner.catalog.id, request("Falla"))); }
      finally { await db.$executeRawUnsafe(`DROP TRIGGER test_block ON catalog_banners`); }
      assert.deepEqual(await rows(owner.catalog.id), complete);
      assert.deepEqual([await db.productImageCleanupTask.count(), await db.storeOperation.count({ where: { ownerId: owner.user.id } })], [0, 0]);
    });

    await check("RUTA_ANTERIOR_SIN_PEDIDOS_ENCOLA_SUS_ARCHIVOS", async () => {
      const owner = await account("Vacío"), logo = file(`${owner.catalog.id}/branding`);
      await db.catalog.update({ where: { id: owner.catalog.id }, data: { logoUrl: logo } });
      await deleteCatalogWithoutOrders(owner.user.id, owner.catalog.id);
      assert.deepEqual(await rows(owner.catalog.id), empty);
      await drain(); assert.equal(storage.objects.has(logo), false);
    });

    await check("HUERFANOS_CON_POSTGRESQL_Y_STORAGE", async () => {
      const owner = await account("Huérfanos"), { files } = await full(owner), { item } = await published(owner);
      const service = makeStorageOrphansService();
      const photo = file(`${owner.user.id}/inventory/${item.id}`);
      await db.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath: photo } });
      const business = file(`${owner.user.id}/business`);
      await db.businessProfile.create({ data: { ownerId: owner.user.id, businessName: "Huérfanos", logoUrl: business } });
      // Files left without a row by other checks are removed first, so this list is exact.
      await service.remove(await service.list()); await drain();
      assert.equal((await service.list()).total, 0, "ningún archivo en uso aparece");
      const orphans = [file(`${owner.catalog.id}/branding`), file(`${randomUUID()}/${randomUUID()}`), file(`${owner.user.id}/inventory/${item.id}`)];
      const recent = file(`${owner.catalog.id}/banners`); storage.uploadedAt.set(recent, new Date(Date.now() - 3_600_000));
      const review = await service.list();
      assert.deepEqual([review.files.map(entry => entry.path).sort(), review.recent, review.totalBytes], [[...orphans].sort(), 1, 3000]);
      assert.equal(await db.productImageCleanupTask.count(), 0, "listar no escribe");
      const late = file(`${owner.catalog.id}/branding`);
      await assert.rejects(service.remove(review), /ORPHAN_LIST_CHANGED/); storage.objects.delete(late);
      assert.deepEqual(await service.remove(review), { queued: 3, remaining: 0 });
      // One of them gets a row before the worker arrives: it is kept.
      await db.catalog.update({ where: { id: owner.catalog.id }, data: { logoUrl: orphans[0]! } });
      await due();
      for (let batch = 0; batch < 5; batch++) await runProductImageCleanupBatch(closureStorage);
      assert.deepEqual(orphans.map(path => storage.objects.has(path)), [true, false, false]);
      assert.ok([...files, photo, recent, business].every(path => storage.objects.has(path)));
    });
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
