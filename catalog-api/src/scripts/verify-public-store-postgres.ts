import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Catálogo C-1: the published store (docs/catalog-diagnosis.md, 4). Real HTTP API and PostgreSQL, and a Storage double on
 * loopback that keeps its objects in memory. Every check runs even if another fails, so it can be executed on the code
 * before a fix to see which ones break.
 */

/** The Supabase Storage routes the API uses: sign (one and many), list, upload and remove. */
async function storageDouble() {
  const objects = new Set<string>();
  const calls = { sign: 0, remove: 0 };
  const bucket = "product-images";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      const reply = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
      const json = () => JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      const signed = (file: string) => `/object/sign/${bucket}/${file}?token=test`;
      if (req.method === "POST" && path === `/storage/v1/object/sign/${bucket}`) {
        calls.sign++;
        const paths = json().paths as string[];
        return reply(200, paths.map(file => objects.has(file) ? { path: file, signedURL: signed(file), error: null } : { path: file, signedURL: null, error: "Either the object does not exist or you do not have access to it" }));
      }
      if (req.method === "POST" && path.startsWith(`/storage/v1/object/sign/${bucket}/`)) {
        calls.sign++;
        const file = path.slice(`/storage/v1/object/sign/${bucket}/`.length);
        return objects.has(file) ? reply(200, { signedURL: signed(file) }) : reply(400, { statusCode: "404", error: "not_found", message: "Object not found" });
      }
      if (req.method === "POST" && path === `/storage/v1/object/list/${bucket}`) {
        const { prefix, limit, offset } = json() as { prefix: string; limit: number; offset: number };
        const root = prefix ? `${prefix}/` : "";
        const names = new Map<string, boolean>();
        for (const file of objects) if (file.startsWith(root)) { const [name, ...rest] = file.slice(root.length).split("/"); names.set(name!, rest.length > 0); }
        return reply(200, [...names].sort(([a], [b]) => a < b ? -1 : 1).slice(offset, offset + limit).map(([name, folder]) => ({ name, id: folder ? null : randomUUID() })));
      }
      if (req.method === "DELETE" && path === `/storage/v1/object/${bucket}`) {
        calls.remove++;
        const files = (json().prefixes as string[]).filter(file => objects.delete(file));
        return reply(200, files.map(name => ({ name })));
      }
      return reply(404, { message: "UNEXPECTED_STORAGE_CALL" });
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { objects, calls, server, url: `http://127.0.0.1:${address.port}` };
}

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
    // Linked as the store reads it today: a catalog product with inventoryItemId. Publishing from Inventario never worked (4.2).
    const linked = (owner: Account, source: { id: string; name: string }, price: number, offer: object = {}) => db.product.create({ data: {
      catalogId: owner.catalog.id, inventoryItemId: source.id, name: source.name, slug: `p-${source.id}`, price, stock: 1, ...offer } });
    const store = async (owner: Account) => {
      const response = await fetch(`${base}/${owner.catalog.publicId}`);
      const text = await response.text();
      return { status: response.status, text, products: (JSON.parse(text).catalog?.products ?? []) as Record<string, unknown>[] };
    };
    const post = async (owner: Account, path: string, body: object) => {
      const response = await fetch(`${base}/${owner.catalog.publicId}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      return { status: response.status, body: await response.json() as any };
    };
    const order = (owner: Account, items: object[], quoteToken: string) => post(owner, "orders", {
      customerName: "Prueba local", customerPhone: "3001234567", customerAddress: "Calle 10 # 20-30", consent: true, quoteToken, items });

    const shop = await account("Tienda de prueba");
    const offerItem = await item(shop, "Forro en oferta", 50_000, 10);
    const plainItem = await item(shop, "Cable", 20_000, 10);
    const now = Date.now();
    const current = { salePrice: 40_000, saleStartsAt: new Date(now - 3_600_000), saleEndsAt: new Date(now + 86_400_000) };
    const expired = { salePrice: 40_000, saleStartsAt: new Date(now - 172_800_000), saleEndsAt: new Date(now - 86_400_000) };
    const offer = await linked(shop, offerItem, 50_000, current);
    const plain = await linked(shop, plainItem, 20_000);
    const setPrice = (value: number) => db.itemCommercialTerms.update({ where: { itemId: offerItem.id }, data: { unitSalePrice: BigInt(value), version: { increment: 1 } } });
    const offerLine = [{ productId: offer.id, quantity: 1 }];
    const shown = async () => {
      const result = await store(shop);
      assert.equal(result.status, 200, "la tienda debe seguir abierta");
      assert.equal(result.products.length, 2);
      assert.equal(result.products.find(row => row.id === plain.id)?.price, 20_000);
      return result.products.find(row => row.id === offer.id)!;
    };

    await check("OFERTA_VIGENTE_VALIDA", async () => {
      const row = await shown();
      assert.deepEqual([row.price, row.regularPrice, row.discountPercent], [40_000, 50_000, 20]);
    });
    // 4.1: the inventory price falls to the offer (or below it) while products.salePrice stays.
    for (const price of [40_000, 35_000]) await check(`CAIDA_PRECIO_${price}_CON_OFERTA_VIGENTE`, async () => {
      await setPrice(price);
      const row = await shown();
      assert.deepEqual([row.price, row.regularPrice, row.discountPercent, row.saleEndsAt], [price, null, null, null], "sin rebaja real se muestra el precio del inventario");
      const { status, body } = await post(shop, "quote", { items: offerLine });
      assert.equal(status, 200);
      assert.equal(body.quote.available, true, "el carrito acepta lo que la tienda muestra");
      assert.equal(body.quote.lines[0].product.price, price);
      const created = await order(shop, offerLine, body.quote.token);
      assert.equal(created.status, 201);
      assert.equal(created.body.order.total, price, "el pedido cobra el precio mostrado");
    });
    await check("CAIDA_CON_OFERTA_VENCIDA", async () => {
      await db.product.update({ where: { id: offer.id }, data: expired });
      await setPrice(40_000);
      assert.deepEqual([(await shown()).price, (await shown()).regularPrice], [40_000, null]);
    });
    await check("LA_OFERTA_VUELVE_AL_SUBIR_EL_PRECIO", async () => {
      await db.product.update({ where: { id: offer.id }, data: current });
      await setPrice(50_000);
      assert.deepEqual([(await shown()).price, (await shown()).regularPrice], [40_000, 50_000]);
    });

    const setStock = (stock: number, minimumStock = 0) => db.inventoryItem.update({ where: { id: plainItem.id }, data: { stock, minimumStock } });
    const plainLine = [{ productId: plain.id, quantity: 1 }];
    // Same low-stock rule as Inventario and Inicio. A minimum of 0 never says LOW yet: C-4 applies the threshold of 2 (catalog-contract.md, 4.5).
    for (const [stock, minimum, expected] of [[10, 3, "AVAILABLE"], [3, 3, "LOW"], [0, 3, "OUT"], [1, 0, "AVAILABLE"], [0, 0, "OUT"]] as const) {
      await check(`DISPONIBILIDAD_${stock}_MINIMO_${minimum}`, async () => {
        await setStock(stock, minimum);
        const result = await store(shop);
        assert.equal(result.products.find(row => row.id === plain.id)?.availability, expected);
        for (const secret of ["minimumStock", "777777", "referenceUnitCost", "commercialTerms"]) assert.ok(!result.text.includes(secret), `${secret} no es público`);
        const { body } = await post(shop, "quote", { items: plainLine });
        assert.equal(body.quote.lines[0].product.availability, expected);
        assert.equal(body.quote.available, true, "un agotado se puede pedir");
        assert.ok(!JSON.stringify(body).includes("minimumStock"));
        // The cart published before C-1 requires it; C-4 removes it from both responses.
        assert.equal(body.quote.lines[0].product.stock, stock);
      });
    }
    await setStock(10);

    await check("UNA_VENTA_NO_INVALIDA_LA_COTIZACION", async () => {
      const { body } = await post(shop, "quote", { items: plainLine });
      await setStock(9);
      assert.equal((await order(shop, plainLine, body.quote.token)).status, 201);
    });
    await check("UN_CAMBIO_DE_PRECIO_SI_INVALIDA_LA_COTIZACION", async () => {
      const { body } = await post(shop, "quote", { items: plainLine });
      await db.itemCommercialTerms.update({ where: { itemId: plainItem.id }, data: { unitSalePrice: 21_000n } });
      const rejected = await order(shop, plainLine, body.quote.token);
      assert.deepEqual([rejected.status, rejected.body.code], [409, "QUOTE_CHANGED"]);
      await db.itemCommercialTerms.update({ where: { itemId: plainItem.id }, data: { unitSalePrice: 20_000n } });
    });
    await check("COTIZAR_NO_ESPERA_A_UNA_VENTA", async () => {
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${plainItem.id} FOR UPDATE`;
        const answer = await Promise.race([post(shop, "quote", { items: plainLine }), new Promise<null>(resolve => setTimeout(() => resolve(null), 2_000))]);
        assert.ok(answer, "la cotización quedó esperando el bloqueo del artículo");
        assert.equal(answer.status, 200);
      }, { timeout: 15_000 });
    });

    await check("FIRMAS_POR_LOTE_Y_FOTO_PERDIDA", async () => {
      storage.calls.sign = 0;
      const complete = await store(shop);
      assert.ok(complete.products.every(row => (row.images as unknown[]).length === 1));
      assert.equal(storage.calls.sign, 1, "una llamada de firma por lectura de la tienda");
      storage.objects.delete(plainItem.path);
      const result = await store(shop);
      assert.equal(result.status, 200, "una foto que falta en Storage no cierra la tienda");
      assert.deepEqual(result.products.find(row => row.id === plain.id)?.images, []);
      assert.equal((result.products.find(row => row.id === offer.id)?.images as unknown[]).length, 1);
      storage.objects.add(plainItem.path);
    });

    await check("RESENAS_DE_UN_CATALOGO_ARCHIVADO", async () => {
      const path = `products/${plain.slug}/reviews`, review = { rating: 5, comment: "Reseña sintética de prueba" };
      assert.equal((await fetch(`${base}/${shop.catalog.publicId}/${path}`)).status, 200);
      assert.equal((await post(shop, path, review)).status, 201);
      await db.catalog.update({ where: { id: shop.catalog.id }, data: { archivedAt: new Date() } });
      try {
        assert.equal((await fetch(`${base}/${shop.catalog.publicId}/${path}`)).status, 404);
        assert.equal((await post(shop, path, review)).status, 404);
      } finally { await db.catalog.update({ where: { id: shop.catalog.id }, data: { archivedAt: null } }); }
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
      await db.inventoryProduct.update({ where: { id: first.productId }, data: { primaryImageId: first.image.id } });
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
