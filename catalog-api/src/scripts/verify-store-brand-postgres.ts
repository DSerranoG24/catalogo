import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * M-1 (docs/catalog-contract.md, 13) on real PostgreSQL through the HTTP routes: an owner saves the brand of the store, the public store
 * answers it with what the sales say and without a figure, and another account neither sees nor changes it.
 */
async function main() {
  const { db, close } = await createMigratedSchema("store_brand");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeOwnerStoreRouter } = await import("../routes/owner-store.routes.js");
    const { makeOwnerStoreRepository } = await import("../repositories/owner-store.repository.js");
    const { makePublicStoreController } = await import("../controllers/public-store.controller.js");
    const { findDesignData, findStoreCatalog, findStoreReference, findStoreReferences, quoteVariantCart } = await import("../repositories/public-store.repository.js");
    const { updateCatalog } = await import("../repositories/catalog.repository.js");
    const { DEFAULT_BRAND } = await import("../services/store-brand.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra"), DAY = "2026-12-23";
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const sign = async (paths: string[]) => new Map(paths.map(path => [path, `https://example.invalid/${path}`]));
    const store = makePublicStoreController({ catalog: id => findStoreCatalog(id, db), references: id => findStoreReferences(id, db), reference: (id, product) => findStoreReference(id, product, db), quote: (id, items, day) => quoteVariantCart(id, items, day, db),
      design: (id, brand, rows) => findDesignData(id, brand, rows, db), signAll: sign, signThumbnails: sign, today: () => DAY });
    const app = express().use(express.json());
    app.use("/store", makeOwnerStoreRouter(makeOwnerStoreRepository(db, () => DAY), auth, sign)); app.get("/public/:publicId", store.store);
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Reply = { status: number; body: any; text: string };
    const call = async (method: string, path: string, body?: object, user = owner): Promise<Reply> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text(); return { status: response.status, body: JSON.parse(text), text };
    };
    const op = () => ({ operationId: randomUUID() });
    const refused = (reply: Reply, status: number, code: string) => { assert.deepEqual([reply.status, reply.body.error], [status, code], reply.text); assert.match(reply.body.message, /^[A-ZÁÉÍÓÚ].*[a-z]/); };

    // ---- Two accounts with their stores; the sales of the first one ----
    refused(await call("GET", "/store/brand"), 404, "STORE_NOT_FOUND"); refused(await call("PUT", "/store/brand", { ...op(), expectedVersion: 0, brand: DEFAULT_BRAND }), 404, "STORE_NOT_FOUND");
    assert.equal((await call("POST", "/store", { ...op(), name: "Celulares", link: "celulares", template: "TECH", whatsappPhone: "+573001234567" })).status, 200);
    const created = await call("POST", "/store", { ...op(), name: "Otra", link: "otra", template: "TECNOLOGICA", whatsappPhone: "+573007654321" }, other); assert.equal(created.status, 200, "the wizard can start with the new template");
    for (const [user, published] of [[owner, true], [other, true]] as const) assert.equal((await call("PUT", "/store/publication", { ...op(), published }, user)).status, 200);
    const category = await db.inventoryCategory.create({ data: { ownerId: owner, name: "Forros", position: 0 } }), foreign = await db.inventoryCategory.create({ data: { ownerId: other, name: "Ajena", position: 0 } });
    const add = async (ownerId: string, name: string, categoryId: string | null = null, change = {}) => {
      const product = await db.inventoryProduct.create({ data: { ownerId, name, categoryId, storeHidden: false, ...change } }), item = randomUUID();
      await db.inventoryItem.create({ data: { id: item, userId: ownerId, productId: product.id, name, sku: `SKU-${item.slice(0, 8)}`, stock: 50 } }); await db.itemCommercialTerms.create({ data: { itemId: item, userId: ownerId, unitSalePrice: 20_000n } });
      await db.inventoryItemImage.create({ data: { inventoryItemId: item, storagePath: `${ownerId}/inventory/${item}/1.png`, isPrimary: true } }); return { id: product.id, item };
    };
    const [forro, vidrio, cargador, cable] = [await add(owner, "Forro", category.id), await add(owner, "Vidrio"), await add(owner, "Cargador"), await add(owner, "Cable")];
    const ajeno = await add(other, "Ajeno");
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    /** Written as they were (the triggers of the sales have their own suites): only what this reads matters. */
    const sell = (user: string, item: string, quantity: number, days: number, status = "DELIVERED", returned = 0) => db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`; const [sale, line, back] = [randomUUID(), randomUUID(), randomUUID()], at = daysAgo(days);
      await tx.$executeRaw`INSERT INTO "Sale" (id, "userId", status, "createdAt", "updatedAt", "confirmedAt") VALUES (${sale}, ${user}, ${status}::"SaleStatus", ${at}, ${at}, ${status === "DRAFT" ? null : at})`;
      await tx.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "lineTotal", "commercialTermsVersion") VALUES (${line}, ${sale}, ${item}, ${quantity}::int, 'x', 'x', 20000, ${quantity * 20000}::int, 1)`;
      if (returned) { await tx.$executeRaw`INSERT INTO "SaleReturn" (id, "saleId", "userId", "operationId", reason) VALUES (${back}, ${sale}, ${user}, ${randomUUID()}, 'Prueba')`;
        await tx.$executeRaw`INSERT INTO "SaleReturnLine" (id, "returnId", "saleLineId", "receivedQuantity", "resellableQuantity", "damagedQuantity") VALUES (${randomUUID()}, ${back}, ${line}, ${returned}::int, ${returned}::int, 0)`; }
    });
    await sell(owner, vidrio.item, 7313, 2); await sell(owner, forro.item, 9001, 5, "CONFIRMED", 8990); await sell(owner, cable.item, 9999, 31); await sell(owner, cargador.item, 9999, 1, "CANCELLED"); await sell(owner, cargador.item, 9999, 1, "DRAFT"); await sell(other, ajeno.item, 9999, 1);

    // ---- Before saving anything ----
    const before = await call("GET", "/public/celulares"); assert.ok(!("design" in before.body.catalog), "a store with another template answers as before");
    const first = await call("GET", "/store/brand"); assert.deepEqual(first.body.result, { active: false, saved: false, version: 0, brand: DEFAULT_BRAND });
    assert.equal(await db.catalog.count({ where: { brandVersion: { not: 0 } } }), 0, "reading writes nothing");
    passed.push("Before: the brand by default, unsaved; a store with another template answers exactly as before");

    // ---- Save and read ----
    const brand = { ...structuredClone(DEFAULT_BRAND), notice: { enabled: true, text: "Envíos en la ciudad el mismo día" }, identity: { name: "VOLTINIX", highlight: "X", slogan: "Tecnología que te conecta." },
      cover: { ...DEFAULT_BRAND.cover, title: "Protege tu celular", highlight: "con estilo.", buttons: [{ text: "Ver forros", target: "CATEGORY" as const, categoryId: category.id }, { text: "Ofertas", target: "OFFERS" as const, categoryId: null }] } };
    const input = { ...op(), expectedVersion: 0, brand }, saved = await call("PUT", "/store/brand", input);
    assert.deepEqual([saved.status, saved.body.result.result.version, saved.body.result.result.active, saved.body.result.result.brand], [200, 1, true, brand], saved.text);
    assert.deepEqual((await call("GET", "/store/brand")).body.result, { active: true, saved: true, version: 1, brand });
    assert.equal((await call("PUT", "/store/brand", input)).body.result.idempotent, true); assert.equal((await call("GET", "/store/brand")).body.result.version, 1, "a retry saves once");
    refused(await call("PUT", "/store/brand", { ...input, brand: DEFAULT_BRAND }), 409, "IDEMPOTENCY_CONFLICT"); refused(await call("PUT", "/store/brand", { ...input, ...op() }), 409, "BRAND_VERSION_CONFLICT");
    const receipt = await db.storeOperation.findFirstOrThrow({ where: { ownerId: owner, kind: "STORE_BRAND" } }); assert.deepEqual(receipt.result, { version: 1 }, "the receipt keeps no text");
    passed.push("Save: the whole brand comes back as it was written; a retry saves once; two editors do not save over each other; the receipt keeps only the version");

    // ---- The public store ----
    const page = await call("GET", "/public/celulares"), { catalog } = page.body, design = catalog.design;
    assert.deepEqual([catalog.template, catalog.themePreset, design.template, design.version, design.notice.text, design.identity.name], ["GRID", null, "TECNOLOGICA", 1, "Envíos en la ciudad el mismo día", "VOLTINIX"]);
    assert.deepEqual([design.colors.onBrand, design.colors.onAccent], ["#FFFFFF", "#070B18"], "the server says the text of each colour");
    assert.deepEqual(design.bestSellers.productIds, [vidrio.id, forro.id], "30 days, without returned, cancelled nor unfinished sales");
    assert.ok(!/7313|9001|8990|"units"|"sold"|"stock"/.test(page.text), "never how many were sold"); assert.deepEqual([design.phones, design.service], [null, null], "no compatibilities and no workshop: no section");
    const small = (await call("GET", "/public/celulares?view=store")).body.catalog.design; assert.deepEqual(Object.keys(small).sort(), ["colors", "identity", "template", "version"]);
    await add(owner, "Cambio de pantalla", null, { kind: "SERVICE" }); const repaired = (await call("GET", "/public/celulares")).body.catalog;
    assert.equal(repaired.design.service.items.length, 4); assert.ok(!repaired.products.some((product: { name: string }) => product.name === "Cambio de pantalla"), "a service is still not a product of the store");
    passed.push("Public store: colours with their text, best sellers of 30 days without a figure, and only the sections with something to show");

    // ---- Phones ----
    const model = await db.$transaction(async tx => {
      const device = await tx.deviceBrand.create({ data: { ownerId: owner, createdById: owner, updatedById: owner } });
      await tx.deviceBrandName.create({ data: { ownerId: owner, brandId: device.id, label: "Samsung", normalizedKey: "samsung", isCanonical: true } });
      const row = await tx.deviceModel.create({ data: { ownerId: owner, brandId: device.id, createdById: owner, updatedById: owner } });
      await tx.deviceModelName.create({ data: { ownerId: owner, brandId: device.id, modelId: row.id, label: "Galaxy A15", normalizedKey: "galaxya15", isCanonical: true } }); return row;
    });
    const set = await db.compatibilitySet.create({ data: { ownerId: owner, inventoryItemId: vidrio.item, createdById: owner, updatedById: owner } });
    await db.itemCompatibility.create({ data: { ownerId: owner, setId: set.id, modelId: model.id, createdById: owner, updatedById: owner, verifiedById: owner, status: "VERIFIED", evidenceType: "SELLER_TEST", evidenceReference: "Prueba", verifiedAt: new Date() } });
    assert.deepEqual((await call("GET", "/public/celulares")).body.catalog.design.phones, { title: DEFAULT_BRAND.phones.title, models: [{ name: "Galaxy A15", products: [page.body.catalog.products.findIndex((product: { id: string }) => product.id === vidrio.id)] }] });
    passed.push("«¿Para qué celular buscas?»: appears with the first verified compatibility");

    // ---- Invalid ----
    const attempt = (change: (value: any) => void, version = 1) => { const value = structuredClone(brand) as any; change(value); return call("PUT", "/store/brand", { ...op(), expectedVersion: version, brand: value }); }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const dark = await attempt(value => { value.colors.brand = "#0A0F1E"; }); refused(dark, 400, "BRAND_COLOR_CONTRAST"); assert.match(dark.body.fields["colors.brand"], /muy oscuro/); assert.match(dark.body.suggestions.brand, /^#[0-9A-F]{6}$/);
    assert.equal((await attempt(value => { value.colors.brand = dark.body.suggestions.brand; })).status, 200, "the suggestion is accepted");
    const bad = await attempt(value => { value.colors.accent = "volt"; value.cover.title = ""; }, 2); refused(bad, 400, "INVALID_BRAND"); assert.deepEqual(Object.keys(bad.body.fields).sort(), ["colors.accent", "cover.title"]);
    refused(await attempt(value => { value.cover.buttons[0].categoryId = foreign.id; }, 2), 400, "BRAND_TARGET_INVALID"); refused(await attempt(value => { value.html = "<script>"; }, 2), 400, "INVALID_BRAND");
    const otherStore = await db.catalog.findFirstOrThrow({ where: { userId: other } }), banner = await db.catalogBanner.create({ data: { catalogId: otherStore.id, imagePath: "ajeno.webp", title: "Ajeno", linkType: "CATEGORY", linkValue: foreign.id } });
    refused(await attempt(value => { value.cover.bannerId = banner.id; }, 2), 400, "BRAND_TARGET_INVALID"); assert.equal((await call("GET", "/store/brand")).body.result.version, 2, "nothing refused was saved");
    passed.push("Invalid: a colour that would not be seen is explained with one that is accepted; bad fields, a category and a banner of another account are refused");

    // ---- Isolation ----
    const theirs = await call("GET", "/store/brand", undefined, other); assert.deepEqual([theirs.body.result.version, theirs.body.result.brand, theirs.body.result.active], [0, DEFAULT_BRAND, true]);
    assert.equal((await call("PUT", "/store/brand", { ...op(), expectedVersion: 0, brand: { ...DEFAULT_BRAND, notice: { enabled: true, text: "De la otra" } } }, other)).status, 200);
    assert.equal((await call("GET", "/store/brand")).body.result.brand.notice.text, brand.notice.text); assert.ok(!(await call("GET", "/public/celulares")).text.includes("De la otra")); assert.deepEqual((await call("GET", "/public/otra")).body.catalog.design.bestSellers.productIds, [ajeno.id]);
    passed.push("Isolation: each account reads and writes only its own brand, and its best sellers are its own");

    // ---- Preview and the way back ----
    const off = structuredClone(brand); off.bestSellers.enabled = false; off.notice.enabled = false; assert.equal((await call("PUT", "/store/brand", { ...op(), expectedVersion: 2, brand: off })).status, 200);
    const hidden = await call("GET", "/public/celulares"); assert.deepEqual([hidden.body.catalog.design.bestSellers, hidden.body.catalog.design.notice, hidden.text.includes("Envíos en la ciudad")], [null, null, false]);
    const preview = (await call("GET", "/store/preview")).body.result; assert.deepEqual([preview.designData.bestSellerIds.length, preview.designData.models[0].name, preview.designData.hasService, preview.designData.images], [2, "Galaxy A15", true, []], "the owner's preview can switch them on again");
    const mine = await db.catalog.findFirstOrThrow({ where: { userId: owner } });
    await updateCatalog(mine.id, owner, { template: "FASHION" }, db); assert.ok(!("design" in (await call("GET", "/public/celulares")).body.catalog)); const back = (await call("GET", "/store/brand")).body.result; assert.deepEqual([back.active, back.saved, back.version, back.brand], [false, true, 3, off], "another template keeps the brand for later");
    await updateCatalog(mine.id, owner, { layoutPreset: null }, db); assert.equal((await call("PUT", "/store/brand", { ...op(), expectedVersion: 3, brand })).body.result.result.active, true);
    passed.push("Off: its text leaves the public answer and stays in the owner's preview; choosing another template keeps the brand");
    console.log(JSON.stringify({ passed }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
