import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Catálogo C-6 (docs/catalog-contract.md, 4.6 and 4.7b) on real PostgreSQL through the HTTP routes: an owner creates the store, shows
 * references, highlights them, hides a category, publishes and the public store answers that and nothing else.
 */
async function main() {
  const { db, close } = await createMigratedSchema("owner_store");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeOwnerStoreRouter } = await import("../routes/owner-store.routes.js");
    const { makeOwnerStoreRepository } = await import("../repositories/owner-store.repository.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { makePublicStoreController } = await import("../controllers/public-store.controller.js");
    const { findDesignData, findStoreCatalog, findStoreReference, findStoreReferences, quoteVariantCart } = await import("../repositories/public-store.repository.js");
    const { updateCatalog } = await import("../repositories/catalog.repository.js");
    const banners = await import("../repositories/catalog-banner.repository.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra"), third = await account("Tercera");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const sign = async (paths: string[]) => new Map(paths.map(path => [path, `https://example.invalid/${path}`]));
    const DAY = "2026-12-08";
    const publicStore = makePublicStoreController({ catalog: id => findStoreCatalog(id, db), references: id => findStoreReferences(id, db), reference: (id, product) => findStoreReference(id, product, db), quote: (id, items, day) => quoteVariantCart(id, items, day, db), design: (id, brand, rows) => findDesignData(id, brand, rows, db), signAll: sign, signThumbnails: sign, today: () => DAY });
    const app = express().use(express.json());
    app.use("/store", makeOwnerStoreRouter(makeOwnerStoreRepository(db, () => DAY), auth, sign));
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, sign));
    app.get("/public/:publicId", publicStore.store);
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Reply = { status: number; body: any; text: string };
    const call = async (method: string, path: string, body?: object, user = owner): Promise<Reply> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text();
      return { status: response.status, body: JSON.parse(text), text };
    };
    const op = () => ({ operationId: randomUUID() });
    const refused = (reply: Reply, status: number, code: string) => { assert.deepEqual([reply.status, reply.body.error], [status, code]); assert.match(reply.body.message, /^[A-ZÁÉÍÓÚ].*[a-z]/); assert.ok(!reply.body.message.includes(code)); };

    // ---- The inventory of the owner, all hidden as the migration left it (D7) ----
    const cases = await db.inventoryCategory.create({ data: { ownerId: owner, name: "Forros", position: 0 } }), phones = await db.inventoryCategory.create({ data: { ownerId: owner, name: "Celulares", position: 1 } }), audio = await db.inventoryCategory.create({ data: { ownerId: owner, name: "Audio", position: 2 } });
    type VariantData = { label?: string; price?: bigint | null; photo?: boolean; stock?: number };
    const add = async (ownerId: string, name: string, categoryId: string | null, variants: VariantData[], data: { kind?: "SERVICE"; status?: "ARCHIVED"; archivedAt?: Date } = {}) => {
      const reference = await db.inventoryProduct.create({ data: { ownerId, name, categoryId, storeHidden: true, ...data } }), ids: string[] = [];
      for (const { label, price = 50_000n, photo = true, stock = 10 } of variants) {
        const id = randomUUID();
        await db.inventoryItem.create({ data: { id, userId: ownerId, productId: reference.id, name: label ? `${name} · ${label}` : name, sku: `SKUPRIVADO-${id.toUpperCase()}`, barcode: `770${ids.length}${id.replace(/\D/g, "").slice(0, 8)}`, ...(label ? { attribute1Name: "Diseño", attribute1Value: label } : {}), stock } });
        if (price !== null) await db.itemCommercialTerms.create({ data: { itemId: id, userId: ownerId, unitSalePrice: price } });
        if (photo) await db.inventoryItemImage.create({ data: { inventoryItemId: id, storagePath: `${ownerId}/inventory/${id}/1.png`, isPrimary: true } });
        ids.push(id);
      }
      return { id: reference.id, variants: ids };
    };
    const forro = await add(owner, "Forro iPhone 13", cases.id, [{ label: "Mármol negro", price: 25_000n, stock: 1 }, { label: "Rosa", price: 45_000n }, { label: "Carbono", photo: false }]);
    const vidrio = await add(owner, "Vidrio 9D", cases.id, [{ photo: false }]), samsung = await add(owner, "Samsung A54", phones.id, [{ stock: 0 }]), xiaomi = await add(owner, "Xiaomi Redmi", phones.id, [{ price: null }]);
    const audifonos = await add(owner, "Audífonos Pro", audio.id, [{}]), cable = await add(owner, "Cable USB-C", null, [{}]), cargador = await add(owner, "Cargador 20 W", null, [{}]);
    const servicio = await add(owner, "Instalación", null, [{}], { kind: "SERVICE" }), archivado = await add(owner, "Archivado", null, [{}], { status: "ARCHIVED", archivedAt: new Date() });
    const foreign = await add(other, "Ajeno", null, [{}]);
    await db.itemCommercialTerms.update({ where: { itemId: forro.variants[1]! }, data: { offerPrice: 40_000n, offerStartsOn: new Date("2026-12-01"), offerEndsOn: new Date("2026-12-15") } });

    // ---- Create ----
    assert.deepEqual((await call("GET", "/store")).body, { result: { store: null } });
    for (const path of ["/store/preview"]) refused(await call("GET", path), 404, "STORE_NOT_FOUND");
    refused(await call("PUT", "/store/publication", { ...op(), published: true }), 404, "STORE_NOT_FOUND");
    assert.deepEqual((await call("GET", "/store/link?link=celulares-dserrano")).body.result, { link: "celulares-dserrano", available: true });
    const first = { ...op(), name: " Celulares DSerrano ", link: "celulares-dserrano", template: "TECH" };
    const created = await call("POST", "/store", first), store = created.body.result.result.store;
    assert.deepEqual([created.status, store.name, store.publicId, store.template, store.published, store.missing], [200, "Celulares DSerrano", "celulares-dserrano", "GRID", false, ["WHATSAPP"]]);
    const retry = await call("POST", "/store", first);
    assert.deepEqual([retry.body.result.idempotent, retry.body.result.result.store.id, await db.catalog.count({ where: { userId: owner } })], [true, store.id, 1]);
    refused(await call("POST", "/store", { ...first, name: "Otra" }), 409, "IDEMPOTENCY_CONFLICT");
    refused(await call("POST", "/store", { ...first, ...op(), link: "otra-tienda" }), 409, "STORE_EXISTS");
    refused(await call("POST", "/store", { ...first, ...op() }, other), 409, "STORE_LINK_TAKEN");
    assert.equal((await call("GET", "/store/link?link=celulares-dserrano", undefined, other)).body.result.available, false);
    const same = await Promise.all([other, third].map(user => call("POST", "/store", { ...op(), name: "Tienda", link: "el-mismo", template: "FASHION" }, user)));
    assert.deepEqual(same.map(reply => reply.status).sort(), [200, 409]); refused(same.find(reply => reply.status === 409)!, 409, "STORE_LINK_TAKEN");
    const loser = same[0]!.status === 409 ? other : third, two = await Promise.all(["una", "dos"].map(link => call("POST", "/store", { ...op(), name: "Tienda", link: `tienda-${link}`, template: "FASHION" }, loser)));
    assert.deepEqual(two.map(reply => reply.status).sort(), [200, 409]); refused(two.find(reply => reply.status === 409)!, 409, "STORE_EXISTS");
    await assert.rejects(db.catalog.create({ data: { userId: owner, name: "Vieja", slug: "vieja", active: false } }), (error: { code?: string }) => error.code === "P2002", "the database refuses a second one too");
    passed.push("Create: a draft with the chosen link; a retry is the same store; second store, taken link and both races are a clear 409");

    // ---- Draft: not public, with its preview ----
    const isPublic = async () => (await call("GET", "/public/celulares-dserrano")).status;
    assert.equal(await isPublic(), 404);
    const show = (ids: string[], storeHidden = false) => call("POST", "/inventory/products/store-visibility", { ...op(), productIds: ids, storeHidden });
    assert.equal((await show([forro, vidrio, samsung, xiaomi, audifonos, cable].map(row => row.id))).status, 200);
    const products = async (query = "") => (await call("GET", `/store/products${query}`)).body.result;
    const listed = await products();
    assert.deepEqual(listed.counts, { all: 7, visible: 4, hidden: 1, noPhoto: 1, noPrice: 1, offer: 1, featured: 0 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = (id: string) => listed.products.find((product: any) => product.id === id);
    assert.deepEqual([row(forro.id).price, row(forro.id).visibleVariants, row(forro.id).offerVariants, row(forro.id).lowVariants, row(forro.id).availability], [{ min: "25000", max: "40000", listPrice: null, offerEndsOn: null }, 2, 1, 1, "AVAILABLE"]);
    assert.deepEqual([row(samsung.id).availability, row(xiaomi.id).group, row(xiaomi.id).price, row(vidrio.id).group, row(cargador.id).group], ["OUT", "noPrice", null, "noPhoto", "hidden"]);
    assert.ok(!row(servicio.id) && !row(archivado.id) && !/SKUPRIVADO|"stock"|"imagePath"/.test(JSON.stringify(listed)));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const names = async (query: string) => (await products(query)).products.map((product: any) => product.name);
    assert.deepEqual([await names("?filter=offer"), await names("?filter=hidden"), await names(`?categoryId=${phones.id}`), await names("?categoryId=none&filter=visible"), await names(`?q=${encodeURIComponent("mármol")}`)],
      [["Forro iPhone 13"], ["Cargador 20 W"], ["Samsung A54", "Xiaomi Redmi"], ["Cable USB-C"], ["Forro iPhone 13"]]);
    assert.equal((await products(`?q=${encodeURIComponent("Ajeno")}`)).total, 0, "never the products of another account");
    const draft = (await call("GET", "/store/preview")).body.result.catalog;
    assert.deepEqual([draft.source, draft.publicId, draft.products.length], ["INVENTORY", "celulares-dserrano", 4]);
    assert.equal(await isPublic(), 404, "the preview does not publish it");
    passed.push("Draft: it is not public, its owner sees the preview, and the list has the groups, prices and states of the store");

    // ---- Publish ----
    const publish = (published: boolean, operation = op()) => call("PUT", "/store/publication", { ...operation, published });
    const incomplete = await publish(true);
    refused(incomplete, 409, "STORE_INCOMPLETE"); assert.deepEqual([incomplete.body.missing, incomplete.body.message], [["WHATSAPP"], "Para publicar la tienda falta el WhatsApp."]);
    await assert.rejects(updateCatalog(store.id, owner, { active: true }, db), /STORE_INCOMPLETE/);
    assert.equal(await isPublic(), 404);
    await db.businessProfile.update({ where: { ownerId: owner }, data: { whatsappPhone: "+573001234567" } });
    const key = op(), published = await publish(true, key);
    assert.deepEqual([published.status, published.body.result.result.store.published, published.body.result.result.store.missing, await isPublic()], [200, true, [], 200]);
    await assert.rejects(updateCatalog(store.id, owner, { whatsappPhone: null }, db), /BUSINESS_ELSEWHERE/, "C-7: the WhatsApp is changed in «Mi negocio»");
    assert.deepEqual([(await publish(false)).body.result.result.store.published, await isPublic()], [false, 404]);
    assert.deepEqual([(await publish(true, key)).body.result.idempotent, await isPublic()], [true, 404], "a late retry does not publish it again");
    await db.catalog.update({ where: { id: store.id }, data: { archivedAt: new Date() } });
    assert.deepEqual([(await publish(true)).status, await isPublic()], [200, 200], "also one archived before C-6");
    passed.push("Publish: fails without WhatsApp on both routes; goes public and back to draft, with an idempotent receipt");

    // ---- Featured ----
    const feature = (productId: string, featured: boolean, user = owner, operation = op()) => call("PUT", "/store/featured", { ...operation, productId, featured }, user);
    const publicPage = async () => (await call("GET", "/public/celulares-dserrano")).body.catalog;
    const before = await db.inventoryProduct.findUniqueOrThrow({ where: { id: forro.id } });
    const again = op();
    for (const [product, operation] of [[forro, again], [samsung, op()]] as const) assert.equal((await feature(product.id, true, owner, operation)).status, 200);
    assert.deepEqual((await publicPage()).featuredProductIds, [], "none below three");
    await feature(cable.id, true);
    assert.deepEqual((await publicPage()).featuredProductIds, [cable.id, samsung.id, forro.id], "the last one first");
    const marked = await db.inventoryProduct.findUniqueOrThrow({ where: { id: forro.id } });
    assert.deepEqual({ ...marked, featuredAt: null, updatedAt: null }, { ...before, updatedAt: null }, "only featuredAt changes");
    assert.deepEqual([(await feature(forro.id, true, owner, again)).body.result.idempotent, (await feature(forro.id, true)).body.result.result.count], [true, 3]);
    assert.equal((await db.inventoryProduct.findUniqueOrThrow({ where: { id: forro.id } })).featuredAt?.getTime(), marked.featuredAt?.getTime(), "highlighting it again does not move it");
    refused(await feature(forro.id, false, owner, again), 409, "IDEMPOTENCY_CONFLICT");
    refused(await feature(foreign.id, true), 404, "PRODUCT_NOT_FOUND"); refused(await feature(forro.id, false, other), 404, "PRODUCT_NOT_FOUND");
    for (const product of [servicio, archivado]) refused(await feature(product.id, true), 409, "FEATURED_NOT_ALLOWED");
    await feature(vidrio.id, true);
    const race = await Promise.all([audifonos, cargador, xiaomi].map(product => feature(product.id, true)));
    assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409, 409], "the fifth place is for one"); refused(race.find(reply => reply.status === 409)!, 409, "FEATURED_LIMIT");
    const featured = (await call("GET", "/store/featured")).body.result;
    assert.deepEqual([featured.products.length, featured.limit, featured.minimum, featured.products.find((product: { id: string }) => product.id === vidrio.id).group], [5, 5, 3, "noPhoto"]);
    await feature(vidrio.id, false);
    for (const product of [audifonos, cargador, xiaomi]) await feature(product.id, false);
    passed.push("Featured: shown from three, the last one first; at most five also at once; idempotent; another account's product is a 404");

    // ---- Categories and banners ----
    const order = (list: { id: string; hidden: boolean }[], user = owner, operation = op()) => call("PUT", "/store/categories", { ...operation, categories: list }, user);
    const all = [{ id: audio.id, hidden: false }, { id: phones.id, hidden: false }, { id: cases.id, hidden: false }], ordering = op();
    const ordered = await order(all, owner, ordering);
    assert.deepEqual(ordered.body.result.result.categories.map((item: { name: string; visibleCount: number }) => [item.name, item.visibleCount]), [["Audio", 1], ["Celulares", 1], ["Forros", 1]]);
    assert.deepEqual((await publicPage()).categories.map((item: { name: string }) => item.name), ["Audio", "Celulares", "Forros", "Otros"]);
    const banner = (await banners.saveBanner(store.id, owner, undefined, { title: "Samsung", linkType: "PRODUCT", linkValue: samsung.id }, `${store.id}/banners/1.png`, db)).banner;
    await banners.saveBanner(store.id, owner, undefined, { title: "Celulares", linkType: "CATEGORY", linkValue: phones.id }, `${store.id}/banners/2.png`, db);
    await banners.saveBanner(store.id, owner, undefined, { title: "Enlace", linkType: "EXTERNAL", linkValue: "https://example.invalid/promo" }, `${store.id}/banners/3.png`, db);
    for (const linkValue of [foreign.id, servicio.id, archivado.id, randomUUID()]) await assert.rejects(banners.saveBanner(store.id, owner, banner.id, { linkType: "PRODUCT", linkValue }, undefined, db), /BANNER_TARGET_INVALID/);
    assert.equal((await publicPage()).banners.length, 3);
    const hiding = await order(all.map(item => ({ ...item, hidden: item.id === phones.id })));
    assert.deepEqual([hiding.status, hiding.body.result.result.categories[1]], [200, { id: phones.id, name: "Celulares", icon: null, hidden: true, productCount: 2, visibleCount: 0 }]);
    assert.deepEqual([(await order(all, owner, ordering)).body.result.idempotent, (await db.storeCategorySettings.findUniqueOrThrow({ where: { ownerId_categoryId: { ownerId: owner, categoryId: phones.id } } })).hidden], [true, true], "a late retry does not show it again");
    refused(await order(all.slice(1)), 409, "CATEGORY_LIST_CHANGED"); refused(await order(all, other), 409, "CATEGORY_LIST_CHANGED");
    const page = await publicPage();
    assert.deepEqual([page.categories.map((item: { name: string }) => item.name), page.products.some((product: { id: string }) => product.id === samsung.id), page.banners.map((item: { title: string }) => item.title), page.featuredProductIds], [["Audio", "Forros", "Otros"], false, ["Enlace"], []],
      "without the category: its products, its banner, the banner of its product and, with two left, the featured ones");
    assert.deepEqual((await banners.listBanners(store.id, owner, db)).map(item => item.target), [{ name: "Samsung A54", visible: false }, { name: "Celulares", visible: false }, null]);
    assert.deepEqual((await products()).counts, { all: 7, visible: 3, hidden: 3, noPhoto: 1, noPrice: 0, offer: 1, featured: 2 });
    passed.push("Categories: order and visibility at once, idempotent and only with the whole list; a banner with a target that is not shown is left out");

    // ---- What the public store says ----
    const answer = await call("GET", "/public/celulares-dserrano"), case13 = answer.body.catalog.products.find((product: { id: string }) => product.id === forro.id);
    assert.deepEqual(case13.variantLabels, ["Mármol negro", "Rosa"], "the labels of the variants it shows; not the one without photo");
    assert.ok(!/SKUPRIVADO|searchKey|"sku"|"barcode"|"stock"/i.test(answer.text));
    for (const { barcode } of await db.inventoryItem.findMany({ where: { userId: owner } })) assert.ok(!answer.text.includes(barcode!));
    assert.deepEqual((await call("GET", "/store/preview")).body.result.catalog, answer.body.catalog, "the preview is the public answer");
    const snapshot = async () => JSON.stringify([await db.inventoryProduct.findMany({ orderBy: { id: "asc" } }), await db.catalog.findMany({ orderBy: { id: "asc" } }), await db.storeCategorySettings.findMany({ orderBy: { categoryId: "asc" } }), await db.storeOperation.count()]);
    const reads = await snapshot();
    for (const path of ["/store", "/store/products", "/store/featured", "/store/categories", "/store/preview", "/store/link?link=otro", "/public/celulares-dserrano"]) assert.equal((await call("GET", path)).status, 200);
    assert.equal(await snapshot(), reads, "the reads do not write");
    await db.user.update({ where: { id: other }, data: { closedAt: new Date() } });
    assert.equal((await feature(foreign.id, true, other)).status, 401);
    passed.push("Public: labels of the visible variants, never SKU, barcode nor stock; the preview is the same answer; reads do not write; a closed account cannot write");

    for (const line of passed) console.log(`ok - ${line}`);
    console.log(`owner-store: ${passed.length} etapas correctas`);
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
