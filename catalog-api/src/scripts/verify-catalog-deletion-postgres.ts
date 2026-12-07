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
    catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message.split("\n")[0]!.replace(/\w+:\/\/\S+/g, "[url]").slice(0, 200) : "ERROR"}`); }
  };
  try {
    const { prisma } = await import("../config/prisma.js");
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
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
      await requestAccountClosure(closing.user.id, {}, undefined, async () => {});
      await runClosure(closing.user.id);
      assert.equal(await db.inventoryPublication.count({ where: { userId: closing.user.id } }), 0);
      assert.equal(await db.product.count({ where: { catalogId: closing.catalog.id } }), 0);
      assert.equal(await db.catalog.count({ where: { id: closing.catalog.id } }), withOrder ? 1 : 0, "el catálogo solo queda si tiene pedidos");
      assert.equal(await db.inventoryItem.count({ where: { id: item.id } }), 1, "el artículo se conserva");
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: closing.user.id } })).email, `${closing.user.id}@closed.invalid`);
      assert.equal(await db.inventoryPublication.count({ where: { id: foreign.publication.id } }), 1, "las publicaciones de otra cuenta no se tocan");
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
