import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";

async function main() {
  const { close } = await createMigratedSchema("order_idempotency");
  try { await verify(); } finally { await close(); }
}

async function verify() {
  // Imported after DATABASE_URL points at the new schema. A namespace import of a CommonJS module wraps its default export.
  const { default: { default: app } } = await import("../app.js");
  const { prisma } = await import("../config/prisma.js");
  const catalogIds: string[] = [];
  const previousPublicApiUrl = process.env.PUBLIC_API_URL;
  let server: Server | undefined;

  try {
    const catalogs = await Promise.all(["uno", "dos"].map(async (suffix) =>
      prisma.catalog.create({
        data: {
          // One store per owner since C-2.
          userId: (await prisma.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` }, select: { id: true } })).id,
          name: `Idempotencia ${suffix}`,
          slug: `idempotencia-${suffix}-${randomUUID()}`,
        },
        select: { id: true, publicId: true, userId: true },
      })
    ));
    catalogIds.push(...catalogs.map(({ id }) => id));

    // C-8: the store sells the variants of the inventory: with a price and a photo they are in it.
    const products = await Promise.all(catalogs.map(async (catalog, index) => {
      const price = 1250 + index * 250;
      const item = await prisma.inventoryItem.create({ data: { userId: catalog.userId, name: `Producto de prueba ${index + 1}`, sku: `SKU-${randomUUID()}`, stock: 10 }, select: { id: true } });
      await prisma.itemCommercialTerms.create({ data: { itemId: item.id, userId: catalog.userId, unitSalePrice: BigInt(price) } });
      await prisma.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath: `${catalog.userId}/inventory/${item.id}/${randomUUID()}.png`, isPrimary: true } });
      return { id: item.id, price };
    }));

    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server?.once("listening", resolve);
      server?.once("error", reject);
    });

    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const apiBase = `http://127.0.0.1:${address.port}/api`;
    process.env.PUBLIC_API_URL = apiBase;

    async function submit(catalogIndex: number, key?: string) {
      const product = products[catalogIndex];
      const catalog = catalogs[catalogIndex];
      assert.ok(product && catalog);

      // As the cart does: each line brings the price the buyer saw; the server checks it against the price of today.
      const items = [{ inventoryItemId: product.id, quantity: 2, unitPrice: String(product.price) }];

      const response = await fetch(
        `${apiBase}/public/catalogs/${encodeURIComponent(catalog.publicId)}/orders`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(key ? { idempotencyKey: key } : {}),
            customerName: "Prueba local",
            customerPhone: "3001234567",
            customerAddress: "Calle 10 # 20-30",
            consent: true,
            total: 1,
            items,
          }),
        }
      );
      const body = await response.json() as {
        success: boolean;
        order?: { id: string; total: string; quotationNumber: string; quotationUrl: string };
        message?: string;
      };

      assert.equal(response.status, 201, body.message ?? "Expected HTTP 201 from local API");
      assert.equal(body.success, true);
      assert.ok(body.order);
      assert.equal(body.order.total, String(product.price * 2), "server must calculate the total from database prices");
      assert.match(body.order.quotationNumber, /^COT-[0-9]{6,}$/);
      assert.ok(body.order.quotationUrl.startsWith(`${apiBase}/public/catalogs/`));
      return body.order;
    }

    const concurrentKey = `concurrent-${randomUUID()}`;
    const [concurrentA, concurrentB] = await Promise.all([
      submit(0, concurrentKey),
      submit(0, concurrentKey),
    ]);
    assert.equal(concurrentA.id, concurrentB.id);
    assert.equal(concurrentA.quotationNumber, concurrentB.quotationNumber);
    assert.ok(concurrentA.quotationUrl === concurrentB.quotationUrl, "Idempotency must preserve the capability without logging it");
    const concurrentRows = await prisma.order.count({
      where: { catalogId: catalogs[0].id, idempotencyKey: concurrentKey },
    });
    assert.equal(concurrentRows, 1);

    const retry = await submit(0, concurrentKey);
    assert.equal(retry.id, concurrentA.id);
    assert.ok(retry.quotationUrl === concurrentA.quotationUrl, "Retry must preserve the quotation link");

    const distinctKeyA = `distinct-a-${randomUUID()}`;
    const distinctKeyB = `distinct-b-${randomUUID()}`;
    const [distinctA, distinctB] = await Promise.all([submit(0, distinctKeyA), submit(0, distinctKeyB)]);
    assert.notEqual(distinctA.id, distinctB.id);
    assert.notEqual(distinctA.quotationNumber, distinctB.quotationNumber);
    const distinctRows = await prisma.order.count({
      where: {
        catalogId: catalogs[0].id,
        idempotencyKey: { in: [distinctKeyA, distinctKeyB] },
      },
    });
    assert.equal(distinctRows, 2);

    const crossCatalogKey = `cross-catalog-${randomUUID()}`;
    const [catalogOneOrder, catalogTwoOrder] = await Promise.all([
      submit(0, crossCatalogKey),
      submit(1, crossCatalogKey),
    ]);
    assert.notEqual(catalogOneOrder.id, catalogTwoOrder.id);
    const crossCatalogRows = await prisma.order.count({
      where: { idempotencyKey: crossCatalogKey, catalogId: { in: catalogIds } },
    });
    assert.equal(crossCatalogRows, 2);

    const [withoutKeyA, withoutKeyB] = await Promise.all([submit(0), submit(0)]);
    assert.notEqual(withoutKeyA.id, withoutKeyB.id);
    assert.notEqual(withoutKeyA.quotationNumber, withoutKeyB.quotationNumber);

    const stale = await fetch(`${apiBase}/public/catalogs/${catalogs[0].publicId}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerName: "Prueba local", customerPhone: "3001234567", customerAddress: "Direccion de prueba", consent: true, items: [{ inventoryItemId: products[0].id, quantity: 1, unitPrice: String(products[0].price - 1) }] }),
    });
    assert.deepEqual([stale.status, ((await stale.json()) as { code?: string }).code], [409, "PRICE_CHANGED"], "a price that is not the one of today is refused");

    const beforeArchive = await prisma.catalog.findUniqueOrThrow({ where: { id: catalogs[0].id }, select: { quotationCounter: true } });
    await prisma.catalog.update({ where: { id: catalogs[0].id }, data: { archivedAt: new Date() } });
    const blocked = await fetch(`${apiBase}/public/catalogs/${catalogs[0].publicId}/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerName: "Prueba local", customerPhone: "3001234567", customerAddress: "Direccion de prueba", consent: true, items: [{ inventoryItemId: products[0].id, quantity: 1, unitPrice: String(products[0].price) }] }),
    });
    assert.equal(blocked.status, 404);
    const afterArchive = await prisma.catalog.findUniqueOrThrow({ where: { id: catalogs[0].id }, select: { quotationCounter: true } });
    assert.equal(afterArchive.quotationCounter, beforeArchive.quotationCounter);

    console.log(JSON.stringify({
      database: "catalogo_test@127.0.0.1",
      concurrentSameKey: { orderId: concurrentA.id, responsesShareId: true, rows: concurrentRows },
      repeatedRequest: { sameReceipt: retry.id === concurrentA.id },
      distinctKeys: { differentOrderIds: distinctA.id !== distinctB.id, rows: distinctRows },
      sameKeyAcrossCatalogs: { differentOrderIds: catalogOneOrder.id !== catalogTwoOrder.id, rows: crossCatalogRows },
      withoutKey: { differentOrderIds: withoutKeyA.id !== withoutKeyB.id },
      serverSideTotal: { expected: products[0].price * 2, returned: concurrentA.total, clientSent: 1 },
      quotations: { concurrentNumbersDiffer: true, idempotentLinkPreserved: true, archivedOrderRejected: true },
    }, null, 2));
  } finally {
    if (previousPublicApiUrl === undefined) delete process.env.PUBLIC_API_URL;
    else process.env.PUBLIC_API_URL = previousPublicApiUrl;
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error?: Error) => error ? reject(error) : resolve());
      });
    }
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Links carry the quotation token and the connection its user: never printed.
  console.error(error instanceof Error ? error.message.replace(/\w+:\/\/\S+/g, "[url]").slice(0, 400) : "ERROR");
  console.error("Local idempotency/quotation verification failed. No receipt or token is logged.");
  process.exitCode = 1;
});
