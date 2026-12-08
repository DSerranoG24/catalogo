import "./local-db-test-guard";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { performance } from "node:perf_hooks";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * Catálogo C-4 (docs/catalog-contract.md, 4.4 to 4.8): the public store read from the inventory, on the real HTTP API and PostgreSQL
 * with a Storage double on loopback. One store with the three kinds of reference, an order from the store to the sale, the switch,
 * and the time of the public list with 10 000 variants.
 */
const VARIANTS = 10_000, REFERENCES = 2_500;

async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("store_inventory").catch(error => { storage.server.close(); throw error; });
  // Before importing the API, which opens its clients at import.
  process.env.SUPABASE_URL = storage.url;
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [], performanceReport: Record<string, number | string> = {};
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js");
    const { makeSaleService } = await import("../services/sale.service.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { findStoreCatalog, findStoreReferences } = await import("../repositories/public-store.repository.js");
    const { storePage, storePaths } = await import("../services/public-store.js");
    const { findQuotation } = await import("../repositories/quotation.repository.js");
    const { bogotaToday, toDbDate, fromDbDate } = await import("../services/expense-dates.js");
    disconnect = () => prisma.$disconnect();
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/public/catalogs`;
    const today = bogotaToday(), plus = (days: number) => { const date = toDbDate(today); date.setUTCDate(date.getUTCDate() + days); return fromDbDate(date); };

    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      const catalog = await db.catalog.create({ data: { userId: user.id, name, slug: "tienda", whatsappPhone: "+573000000000" } });
      return { user, catalog };
    };
    type Account = Awaited<ReturnType<typeof account>>;
    const COST = 777_777n;
    type VariantInput = { color?: string; condition?: "NEW" | "USED" | "REFURBISHED"; price?: bigint | null; photo?: boolean; stock?: number; minimumStock?: number; offer?: { offerPrice: bigint; offerStartsOn: Date; offerEndsOn: Date } };
    const add = async ({ user }: Account, name: string, data: { kind?: "QUANTITY" | "UNIT" | "SERVICE"; categoryId?: string; storeHidden?: boolean; status?: "ACTIVE" | "ARCHIVED"; featuredAt?: Date; description?: string; brand?: string }, variants: VariantInput[]) => {
      const reference = await db.inventoryProduct.create({ data: { ownerId: user.id, name, ...data, status: "ACTIVE" } });
      const ids: string[] = [];
      for (const input of variants) {
        const sku = `SKU-${randomUUID().slice(0, 8)}`;
        const item = await db.inventoryItem.create({ data: { userId: user.id, productId: reference.id, name, sku, barcode: `770${randomUUID().slice(0, 8)}`, condition: input.condition ?? "NEW",
          ...(input.color ? { attribute1Name: "Color", attribute1Value: input.color } : {}), stock: data.kind === "SERVICE" ? 0 : input.stock ?? 10, minimumStock: input.minimumStock ?? 0 } });
        if (input.price !== null) {
          await db.itemCommercialTerms.create({ data: { itemId: item.id, userId: user.id, unitSalePrice: input.price ?? 50_000n, referenceUnitCost: COST, ...input.offer } });
        }
        if (input.photo !== false) {
          const path = `${user.id}/inventory/${item.id}/${randomUUID()}.png`; storage.objects.add(path);
          await db.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath: path, isPrimary: true } });
        }
        ids.push(item.id);
      }
      if (data.status === "ARCHIVED") await db.inventoryProduct.update({ where: { id: reference.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
      return { id: reference.id, variants: ids };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Answer = { status: number; text: string; body: any };
    const read = async (path: string): Promise<Answer> => { const response = await fetch(`${base}/${path}`), text = await response.text(); return { status: response.status, text, body: JSON.parse(text) }; };
    const post = async (path: string, body: object): Promise<Answer> => {
      const response = await fetch(`${base}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), text = await response.text();
      return { status: response.status, text, body: JSON.parse(text) };
    };
    const buyer = { customerName: "Cliente de prueba", customerPhone: "3001234567", customerAddress: "Calle 10 # 20-30", consent: true };
    const check = async (name: string, run: () => Promise<void>) => { await run(); passed.push(name); };

    const shop = await account("Tienda de prueba"), other = await account("Otra tienda"), id = shop.catalog.publicId;
    const category = (owner: Account, name: string, position: number) => db.inventoryCategory.create({ data: { ownerId: owner.user.id, name, position } });
    const cases = await category(shop, "Forros", 0), phones = await category(shop, "Celulares", 1), hidden = await category(shop, "Oculta", 2); await category(shop, "Vacía", 3);
    await db.storeCategorySettings.create({ data: { ownerId: shop.user.id, categoryId: hidden.id, hidden: true } });
    await db.storeCategorySettings.create({ data: { ownerId: shop.user.id, categoryId: cases.id, position: 5 } });
    const days = { offerStartsOn: toDbDate(today), offerEndsOn: toDbDate(plus(1)) };

    const cover = await add(shop, "Forro iPhone 13", { categoryId: cases.id, brand: "Genérica", description: "Silicona", featuredAt: new Date() }, [
      { color: "Mármol negro", price: 50_000n, offer: { offerPrice: 40_000n, ...days } }, { color: "Rojo", price: 45_000n, stock: 1 }, { color: "Sin foto", photo: false }, { color: "Sin precio", price: null }, { color: "Precio cero", price: 0n },
      { color: "Azul", price: 60_000n, stock: 0 },
    ]);
    const phone = await add(shop, "iPhone 13", { kind: "UNIT", categoryId: phones.id }, [{ color: "Negro", condition: "REFURBISHED", price: 2_400_000_000n, stock: 0 }]);
    await makeInventoryV2Repository(db).receiveUnits(shop.user.id, phone.variants[0]!, { operationId: randomUUID(), requestId: randomUUID(), units: [0, 1, 2].map(index => ({ imei1: `35693803564380${index}` })), acceptWarnings: true } as never);
    const cable = await add(shop, "Cable", {}, [{ price: 20_000n, stock: 5, minimumStock: 5 }]);
    const paused = await add(shop, "Cargador", {}, [{ price: 30_000n, offer: { offerPrice: 25_000n, ...days } }]);
    await db.itemCommercialTerms.update({ where: { itemId: paused.variants[0]! }, data: { unitSalePrice: 24_000n } });
    const mainPhoto = await add(shop, "Vidrio", {}, [{ color: "Con foto" }, { color: "Con la foto de la referencia", photo: false }]);
    const photo = await db.inventoryItemImage.findFirstOrThrow({ where: { inventoryItemId: mainPhoto.variants[0]! } });
    await db.inventoryProduct.update({ where: { id: mainPhoto.id }, data: { primaryImageId: photo.id } });
    const out = {
      service: await add(shop, "Instalación", { kind: "SERVICE" }, [{}]), archived: await add(shop, "Archivado", { status: "ARCHIVED" }, [{}]), hidden: await add(shop, "Escondido", { storeHidden: true }, [{}]),
      category: await add(shop, "En categoría oculta", { categoryId: hidden.id }, [{}]), noPhoto: await add(shop, "Nunca con foto", {}, [{ photo: false }]), noPrice: await add(shop, "Nunca con precio", {}, [{ price: null }]),
    };
    const foreign = await add(other, "Ajeno", {}, [{}]);
    const [marble, red, noPhoto, , , blue] = cover.variants as [string, string, string, string, string, string];

    const clean = (answer: Answer) => { for (const secret of [COST.toString(), "SKU-", "770", "35693803564", "minimumStock", '"stock"', "storagePath"]) assert.ok(!answer.text.replace(/"(url|imageUrl|logoUrl|id|productId|variantId|inventoryItemId)":"[^"]*"/g, "").includes(secret), `${secret} no es público`); };
    const snapshot = async () => JSON.stringify(await Promise.all([db.inventoryItem.findMany({ orderBy: { id: "asc" } }), db.inventoryMovement.count(), db.inventoryProduct.findMany({ orderBy: { id: "asc" } }), db.catalog.findMany({ orderBy: { id: "asc" } })]));

    await check("Store: the three kinds of reference; only eligible references and variants, with their categories, prices and states", async () => {
      const before = await snapshot(), answer = await read(id); assert.equal(answer.status, 200); clean(answer);
      const store = answer.body.catalog;
      assert.equal(store.source, "INVENTORY");
      assert.deepEqual(store.products.map((product: { name: string }) => product.name), ["Vidrio", "Cargador", "Cable", "iPhone 13", "Forro iPhone 13"]);
      assert.deepEqual(store.categories, [{ id: phones.id, name: "Celulares" }, { id: cases.id, name: "Forros" }, { id: "otros", name: "Otros" }]);
      const product = (productId: string) => store.products.find((row: { id: string }) => row.id === productId);
      const { images, ...card } = product(cover.id);
      assert.equal(images.length, 1);
      assert.deepEqual(card, { id: cover.id, name: "Forro iPhone 13", brand: "Genérica", description: "Silicona", category: { id: cases.id, name: "Forros" }, featured: true,
        price: { min: "40000", max: "60000", listPrice: "50000", offerEndsOn: plus(1) }, hasOffer: true, availability: "AVAILABLE", variantCount: 3, variantId: null, variantLabels: ["Mármol negro", "Rojo", "Azul"] });
      assert.deepEqual([product(phone.id).availability, product(phone.id).price.min, product(phone.id).variantId], ["AVAILABLE", "2400000000", phone.variants[0]]);
      assert.deepEqual([product(cable.id).availability, product(cable.id).category], ["LOW", { id: "otros", name: "Otros" }]);
      assert.deepEqual([product(paused.id).price, product(paused.id).hasOffer], [{ min: "24000", max: "24000", listPrice: null, offerEndsOn: null }, false], "a paused offer is not shown");
      assert.equal(product(mainPhoto.id).variantCount, 2);
      assert.equal(await snapshot(), before, "reading the store writes nothing");
      const business = await read(`${id}?view=store`);
      assert.deepEqual([business.body.catalog.name, business.body.catalog.source, "products" in business.body.catalog], ["Tienda de prueba", "INVENTORY", false]);
    });

    await check("Detail: by the id of the reference, with its eligible variants; nothing else is found", async () => {
      const answer = await read(`${id}/products/${cover.id}`); assert.equal(answer.status, 200); clean(answer);
      assert.deepEqual(answer.body.product.variants.map(({ images: _images, ...row }: { images: unknown }) => row), [
        { id: marble, label: "Mármol negro", price: "40000", listPrice: "50000", offerEndsOn: plus(1), availability: "AVAILABLE" },
        { id: red, label: "Rojo", price: "45000", listPrice: null, offerEndsOn: null, availability: "LOW" },
        { id: blue, label: "Azul", price: "60000", listPrice: null, offerEndsOn: null, availability: "OUT" },
      ]);
      const unit = await read(`${id}/products/${phone.id}`); clean(unit);
      assert.equal(unit.body.product.variants[0].label, "Negro · Reacondicionado");
      for (const [name, row] of Object.entries({ ...out, foreign })) assert.equal((await read(`${id}/products/${row.id}`)).status, 404, name);
      assert.equal((await read(`${id}/products/no-existe`)).status, 404);
      assert.equal((await read(`${id}/products/${cover.id}/reviews`)).status, 404, "no reviews (D15)");
    });

    const line = (inventoryItemId: string, quantity: number, unitPrice?: string) => ({ inventoryItemId, quantity, ...(unitPrice ? { unitPrice } : {}) });
    await check("Cart: the price of today, 404 for a variant of another owner and PRICE_CHANGED with the new price", async () => {
      const quote = await post(`${id}/quote`, { items: [line(marble, 2, "40000"), line(blue, 1)] }); assert.equal(quote.status, 200, quote.text); clean(quote);
      assert.deepEqual([quote.body.quote.available, quote.body.quote.total, quote.body.quote.lines[0].variant.name, quote.body.quote.lines[1].variant.availability], [true, "140000", "Forro iPhone 13 · Mármol negro", "OUT"]);
      for (const path of ["quote", "orders"]) {
        const rejected = await post(`${id}/${path}`, { ...buyer, items: [line(foreign.variants[0]!, 1, "50000")] });
        assert.deepEqual([rejected.status, rejected.body.code, rejected.body.inventoryItemIds], [404, "VARIANT_NOT_FOUND", [foreign.variants[0]]]);
        const changed = await post(`${id}/${path}`, { ...buyer, items: [line(marble, 1, "39000")] });
        assert.deepEqual([changed.status, changed.body.code, changed.body.quote.lines[0].variant.price], [409, "PRICE_CHANGED", "40000"]);
      }
      const gone = await post(`${id}/quote`, { items: [line(noPhoto, 1)] });
      assert.deepEqual([gone.status, gone.body.quote.available, gone.body.quote.lines[0].variant], [200, false, null]);
      for (const row of [noPhoto, ...Object.values(out).map(reference => reference.variants[0]!)]) {
        const refused = await post(`${id}/orders`, { ...buyer, items: [line(row, 1, "50000")] }).then(async answer => answer.status === 429 ? assert.fail("límite de pedidos") : answer);
        assert.deepEqual([refused.status, refused.body.code], [409, "VARIANT_UNAVAILABLE"]);
      }
      assert.equal(await db.order.count(), 0);
    });

    // The HTTP limit of orders per address is 12: the rest of the orders use the repository behind the same route.
    const { createPublicOrder } = await import("../repositories/order.repository.js");
    const { issueQuotation } = await import("../repositories/quotation-issue.repository.js");
    let orderId = "";
    await check("Order: saves the variant, its name, the offer and BigInt amounts; idempotent; an expired offer is refused; nothing moves the stock", async () => {
      const before = await db.inventoryItem.findMany({ orderBy: { id: "asc" } });
      const data = { ...buyer, consent: true as const, idempotencyKey: randomUUID(), items: [{ inventoryItemId: marble, quantity: 2, unitPrice: "40000" }, { inventoryItemId: blue, quantity: 1, unitPrice: "60000" }, { inventoryItemId: phone.variants[0]!, quantity: 2, unitPrice: "2400000000" }] };
      const created = await post(`${id}/orders`, data); assert.equal(created.status, 201, created.text); clean(created);
      orderId = created.body.order.id;
      assert.deepEqual([created.body.order.total, created.body.order.items.map((row: { productName: string }) => row.productName).sort()], ["4800140000", ["Forro iPhone 13 · Azul", "Forro iPhone 13 · Mármol negro", "iPhone 13 · Negro · Reacondicionado"]]);
      // The same key again, after the price changed: the order that already exists.
      await db.itemCommercialTerms.update({ where: { itemId: marble }, data: { offerStartsOn: toDbDate(plus(-3)), offerEndsOn: toDbDate(plus(-1)) } });
      const again = await createPublicOrder(id, data, db); assert.equal(again.id, orderId);
      await assert.rejects(createPublicOrder(id, { ...data, idempotencyKey: randomUUID() }, db), { code: "PRICE_CHANGED" }, "the offer expired");
      await assert.rejects(createPublicOrder(id, { ...data, idempotencyKey: randomUUID(), items: [{ productId: marble, quantity: 1 }] }, db), { code: "STORE_UPDATED" });
      assert.equal(await db.order.count(), 1);
      const saved = await db.orderItem.findMany({ where: { orderId }, orderBy: { unitPrice: "asc" }, omit: { id: true, orderId: true } });
      assert.deepEqual(saved, [
        { productId: null, productName: "Forro iPhone 13 · Mármol negro", quantity: 2, unitPrice: 40_000n, subtotal: 80_000n, inventoryItemId: marble, productRefId: cover.id, variantLabel: "Mármol negro", offerApplied: true },
        { productId: null, productName: "Forro iPhone 13 · Azul", quantity: 1, unitPrice: 60_000n, subtotal: 60_000n, inventoryItemId: blue, productRefId: cover.id, variantLabel: "Azul", offerApplied: false },
        { productId: null, productName: "iPhone 13 · Negro · Reacondicionado", quantity: 2, unitPrice: 2_400_000_000n, subtotal: 4_800_000_000n, inventoryItemId: phone.variants[0], productRefId: phone.id, variantLabel: "Negro · Reacondicionado", offerApplied: false },
      ]);
      assert.deepEqual(await db.inventoryItem.findMany({ orderBy: { id: "asc" } }), before, "the order neither reserves nor moves stock");
    });

    await check("Quotation: the name of the variant and the price saved in the order", async () => {
      await issueQuotation(id, orderId);
      const token = (await db.order.findUniqueOrThrow({ where: { id: orderId } })).quotationToken!;
      const quotation = await findQuotation(id, orderId, token);
      assert.ok(quotation?.items.some(row => row.productName === "Forro iPhone 13 · Mármol negro" && row.unitPrice === 40_000n));
      const pdf = await fetch(`${base}/${id}/orders/${orderId}/quotation.pdf?token=${token}`);
      assert.deepEqual([pdf.status, pdf.headers.get("content-type")?.includes("pdf")], [200, true]);
    });

    await check("Order to sale: the saved variant and the price of the order, with the reference already hidden", async () => {
      await db.inventoryProduct.update({ where: { id: cover.id }, data: { storeHidden: true } });
      const sales = makeSaleService(db), order = await createPublicOrder(id, { ...buyer, consent: true, items: [{ inventoryItemId: cable.variants[0]!, quantity: 2, unitPrice: "20000" }] }, db);
      await db.itemCommercialTerms.update({ where: { itemId: cable.variants[0]! }, data: { unitSalePrice: 22_000n } });
      const input = { operationId: randomUUID(), requestId: randomUUID(), mode: "CONFIRMED" as const, payments: [] };
      await assert.rejects(sales.convertOrderToSale(shop.user.id, order.id, { ...input, acceptPriceDifference: false }), /PRICE_DIFFERENCE_REQUIRES_CONFIRMATION/);
      await assert.rejects(sales.convertOrderToSale(other.user.id, order.id, { ...input, acceptPriceDifference: true }), /ORDER_NOT_FOUND/);
      await sales.convertOrderToSale(shop.user.id, order.id, { ...input, acceptPriceDifference: true });
      const sold = await db.sale.findFirstOrThrow({ where: { sourceOrderId: order.id }, include: { lines: true } });
      assert.deepEqual(sold.lines.map(row => [row.inventoryItemId, row.quantity, row.unitPrice, row.lineTotal]), [[cable.variants[0], 2, 20_000n, 40_000n]]);
      assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: cable.variants[0]! } })).stock, 3, "the stock moves with the sale");
      // The first order: a draft keeps the price of the offer, which is already over, of a reference hidden since.
      await sales.convertOrderToSale(shop.user.id, orderId, { operationId: randomUUID(), requestId: randomUUID(), mode: "DRAFT", acceptPriceDifference: true });
      const draft = await db.sale.findFirstOrThrow({ where: { sourceOrderId: orderId }, include: { lines: true } });
      assert.deepEqual(draft.lines.filter(row => row.inventoryItemId === marble).map(row => [row.unitPrice, row.offerApplied]), [[40_000n, true]]);
      await db.inventoryProduct.update({ where: { id: cover.id }, data: { storeHidden: false } });
    });

    await check("Switch: STORE_SOURCE=legacy goes back to the products of the catalog, without the number of stock", async () => {
      await db.product.create({ data: { catalogId: shop.catalog.id, name: "Producto antiguo", slug: "antiguo", price: 10_000, stock: 4_321 } });
      process.env.STORE_SOURCE = "legacy";
      try {
        const answer = await read(id);
        assert.deepEqual([answer.body.catalog.products.map((row: { name: string }) => row.name), "source" in answer.body.catalog], [["Producto antiguo"], false]);
        assert.deepEqual([answer.body.catalog.products[0].availability, answer.text.includes("4321"), answer.text.includes('"stock"')], ["AVAILABLE", false, false]);
        const productId = answer.body.catalog.products[0].id, quote = await post(`${id}/quote`, { items: [{ productId, quantity: 1 }] });
        assert.deepEqual([quote.status, quote.text.includes("4321"), quote.text.includes('"stock"')], [200, false, false]);
        assert.equal((await read(`${id}/products/${cover.id}`)).status, 404);
        assert.equal((await read(`${id}/products/antiguo/reviews`)).status, 200);
        const variant = await post(`${id}/quote`, { items: [line(marble, 1, "50000")] });
        assert.deepEqual([variant.status, variant.body.code], [409, "STORE_UPDATED"]);
      } finally { delete process.env.STORE_SOURCE; }
      assert.equal((await post(`${id}/quote`, { items: [{ productId: randomUUID(), quantity: 1 }] })).body.code, "STORE_UPDATED");
    });

    await check(`Performance: ${VARIANTS} variants in ${REFERENCES} references, with a fixed number of queries`, async () => {
      const big = await account("Tienda grande"), owner = big.user.id;
      await db.$executeRaw`INSERT INTO inventory_categories (id, "ownerId", name, position, "updatedAt") SELECT gen_random_uuid()::text, ${owner}, 'Categoría ' || n, n, now() FROM generate_series(1, 20) n`;
      await db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, brand, description, "categoryId", "updatedAt")
        SELECT gen_random_uuid()::text, ${owner}, 'Referencia ' || n, 'Marca', repeat('Descripción ', 8), (SELECT id FROM inventory_categories WHERE "ownerId" = ${owner} AND position = 1 + n % 20), now() FROM generate_series(1, ${REFERENCES}::int) n`;
      await db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, "attribute1Name", "attribute1Value", stock, "updatedAt")
        SELECT gen_random_uuid()::text, ${owner}, p.id, p.name || ' · Color ' || c, 'S-' || p.id || '-' || c, 'Color', 'Color ' || c, c, now() FROM inventory_products p CROSS JOIN generate_series(1, ${VARIANTS / REFERENCES}::int) c WHERE p."ownerId" = ${owner}`;
      await db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "updatedAt") SELECT id, ${owner}, 10000 + stock, now() FROM inventory_items WHERE "userId" = ${owner}`;
      await db.$executeRaw`INSERT INTO "InventoryItemImage" (id, "inventoryItemId", "storagePath", "isPrimary", "updatedAt") SELECT gen_random_uuid()::text, id, ${owner} || '/inventory/' || id || '/foto.webp', true, now() FROM inventory_items WHERE "userId" = ${owner}`;
      for (const { storagePath } of await db.inventoryItemImage.findMany({ where: { item: { userId: owner } }, select: { storagePath: true } })) storage.objects.add(storagePath);
      await db.$executeRaw`ANALYZE`;

      // Queries of the list, with the big store and with the small one.
      const { PrismaClient } = await import("@prisma/client");
      const counted = new PrismaClient({ log: [{ emit: "event", level: "query" }], datasources: { db: { url: process.env.DATABASE_URL! } } });
      let queries = 0; counted.$on("query", event => { if (/^SELECT/i.test(event.query) && !/^SELECT 1/i.test(event.query)) queries++; });
      const list = async (publicId: string) => {
        const start = performance.now(); queries = 0;
        const catalog = (await findStoreCatalog(publicId, counted as never))!, references = await findStoreReferences(catalog.userId, counted as never), readMs = performance.now() - start;
        storePaths(catalog, references); const page = storePage(catalog, references, today, path => path);
        await new Promise(resolve => setImmediate(resolve));
        return { queries, readMs, buildMs: performance.now() - start - readMs, page };
      };
      try {
        const small = await list(id); await list(big.catalog.publicId);
        const large = await list(big.catalog.publicId);
        assert.equal(large.page.products.length, REFERENCES); assert.equal(large.page.products.reduce((sum, row) => sum + row.variantCount, 0), VARIANTS);
        assert.ok(large.queries <= small.queries && large.queries <= 10, `queries: ${small.queries} → ${large.queries}`);
        Object.assign(performanceReport, { consultas: large.queries, lecturaMs: Math.round(large.readMs), construccionMs: Math.round(large.buildMs) });
      } finally { await counted.$disconnect(); }

      const timed = async (path: string, body?: object) => { const times: number[] = []; let answer!: Answer; for (let run = 0; run < 5; run++) { const start = performance.now(); answer = body ? await post(path, body) : await read(path); times.push(performance.now() - start); assert.equal(answer.status, 200, answer.text.slice(0, 200)); } times.sort((a, b) => a - b); return { ms: Math.round(times[2]!), answer }; };
      storage.calls.sign = 0;
      const whole = await timed(big.catalog.publicId);
      assert.equal(storage.calls.sign / 5, REFERENCES / 500, "one signature batch per 500 photos");
      const reference = whole.answer.body.catalog.products[0];
      const detail = await timed(`${big.catalog.publicId}/products/${reference.id}`);
      const variants = detail.answer.body.product.variants as { id: string; price: string }[];
      const quote = await timed(`${big.catalog.publicId}/quote`, { items: variants.map(row => ({ inventoryItemId: row.id, quantity: 1, unitPrice: row.price })) });
      // The size that travels, with photo links as long as the ones Storage signs (a token per photo hardly compresses). The server in front of the API compresses.
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const signedLink = (path: string) => {
        const token = `${part({ kid: "storage-url-signing-key_00000000-0000-4000-8000-000000000000", alg: "HS256" })}.${part({ url: `product-images/${path}`, iat: 1796688000, exp: 1796691600 })}`;
        return `https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/sign/product-images/${path}?token=${token}.${createHmac("sha256", "prueba").update(token).digest("base64url")}`;
      };
      const body = structuredClone(whole.answer.body);
      for (const product of body.catalog.products) for (const image of product.images) image.url = signedLink(`${owner}/inventory/${product.id}/${image.id}.webp`);
      const real = Buffer.from(JSON.stringify(body)), kb = (data: Buffer) => Math.round(data.length / 1024);
      Object.assign(performanceReport, { listaFirmadaKB: kb(real), listaFirmadaGzipKB: kb(gzipSync(real)), listaFirmadaBrotliKB: kb(brotliCompressSync(real, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })) });
      Object.assign(performanceReport, { listaHttpMs: whole.ms, listaKB: Math.round(whole.answer.text.length / 1024), detalleHttpMs: detail.ms, cotizacionHttpMs: quote.ms });
      assert.ok(whole.ms < 5_000, `la lista tardó ${whole.ms} ms`);
    });
  } finally {
    if (api) { api.closeAllConnections(); await new Promise<void>(resolve => api!.close(() => resolve())); }
    await disconnect();
    storage.server.closeAllConnections(); storage.server.close();
    await close();
  }
  console.log(JSON.stringify({ success: true, passed, performance: performanceReport }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 1500) : "ERROR");
  process.exitCode = 1;
});
