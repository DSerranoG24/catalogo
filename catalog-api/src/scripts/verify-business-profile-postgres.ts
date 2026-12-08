import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Catálogo C-7 (docs/catalog-contract.md, 4.7) on real PostgreSQL: «Mi negocio» is proposed from the store, saved once, and from then on
 * the public store, the quotations, the orders, Cartera and the rule to publish read only from it.
 */
async function main() {
  const { db, close } = await createMigratedSchema("business_profile");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeBusinessProfileRouter } = await import("../routes/business-profile.routes.js");
    const { makeBusinessProfileRepository } = await import("../repositories/business-profile.repository.js");
    const { makeOwnerStoreRouter } = await import("../routes/owner-store.routes.js");
    const { makeOwnerStoreRepository } = await import("../repositories/owner-store.repository.js");
    const { makeReceivablesRouter } = await import("../routes/receivables.routes.js");
    const { makeReceivablesService } = await import("../services/receivables.service.js");
    const { findStoreCatalog } = await import("../repositories/public-store.repository.js");
    const { storeView } = await import("../services/public-store.js");
    const { findPublicCatalog, findCatalogById, findCatalogsByUser, updateCatalog } = await import("../repositories/catalog.repository.js");
    const { getCatalogService, getCatalogsService } = await import("../services/catalog.service.js");
    const { getCatalogOrdersController } = await import("../controllers/order.controller.js");
    const { issueQuotation } = await import("../repositories/quotation-issue.repository.js");
    const { findQuotation } = await import("../repositories/quotation.repository.js");
    const { readCatalogDeletionPreview } = await import("../repositories/catalog-deletion.repository.js");
    const { isStoredFileInUse } = await import("../repositories/product-image-cleanup.repository.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra"), fresh = await account("Nueva");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; next(); return undefined; };
    const sign = async (paths: string[]) => new Map(paths.map(path => [path, `https://example.invalid/${path}`]));
    const files = new Set<string>();
    const app = express().use(express.json());
    app.use("/business", makeBusinessProfileRouter(makeBusinessProfileRepository(db), auth, { sign, upload: async (_bytes, path) => { files.add(path); }, remove: async path => { files.delete(path); } }));
    app.use("/store", makeOwnerStoreRouter(makeOwnerStoreRepository(db, () => "2026-12-08"), auth, sign));
    app.get("/orders/:catalogId", auth, getCatalogOrdersController);
    app.use("/", makeReceivablesRouter(makeReceivablesService(db), auth));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Reply = { status: number; body: any };
    const call = async (method: string, path: string, body?: object, user = owner): Promise<Reply> => {
      const multipart = body instanceof FormData;
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "x-test-user": user, ...(multipart ? {} : { "content-type": "application/json" }) }, body: multipart ? body : body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const op = () => ({ operationId: randomUUID() });
    const refused = (reply: Reply, status: number, code: string) => { assert.deepEqual([reply.status, reply.body.error], [status, code]); assert.match(reply.body.message, /^[A-ZÁÉÍÓÚ].*[a-z]/); assert.ok(!reply.body.message.includes(code)); };

    // ---- A store from before C-7, with its data in the catalog ----
    const storeId = randomUUID(), storeLogo = `${storeId}/branding/${randomUUID()}.png`, link = "tienda-vieja";
    const old = { name: "Tienda vieja", description: "Vieja", whatsappPhone: "+573001112233", whatsappMessage: null, phone: null, email: "vieja@example.invalid", address: "Calle vieja", businessHours: null, mapUrl: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, nit: "900.111", quotationTerms: "Condiciones viejas" };
    await db.catalog.create({ data: { id: storeId, userId: owner, publicId: link, slug: link, active: true, logoUrl: storeLogo, ...old } });
    const shop = async () => storeView((await findStoreCatalog(link, db))!, path => `https://example.invalid/${path}`);
    const order = async () => (await db.order.create({ data: { catalogId: storeId, customerName: "Cliente", customerPhone: "3000000000", total: 1000n } })).id;
    const signer = async () => [(await call("GET", "/receivables/settings")).body, (await call("GET", `/orders/${storeId}`)).body].map(body => (body.result ?? body).business);
    /** What each reader says of the business. Each call issues a new quotation. */
    const readers = async () => {
      const store = await shop(), legacy = (await findPublicCatalog(link, db))!, panel = (await call("GET", "/store")).body.result.store, preview = (await call("GET", "/store/preview")).body.result.catalog;
      const id = await order(), issued = await issueQuotation(link, id, db); assert.ok(issued);
      const quotation = (await findQuotation(link, id, issued.quotationToken, db))!, seller = quotation.quotationSellerSnapshot as { name: string; whatsappPhone: string };
      const [listed] = await getCatalogsService(owner), one = (await getCatalogService(storeId, owner))!;
      return {
        id, token: issued.quotationToken, logo: quotation.logoUrl, store,
        names: [store, legacy, panel, preview, seller, ...await signer(), listed!, one, await readCatalogDeletionPreview(owner, storeId, db)].map(row => row.name),
        phones: [store, legacy, panel, preview, seller, listed!, one].map(row => row.whatsappPhone),
      };
    };
    const state = async () => JSON.stringify([
      await db.businessProfile.findMany({ orderBy: { ownerId: "asc" } }), await db.compatibilityOperation.count(),
      (await db.catalog.findMany({ orderBy: { id: "asc" } })).map(row => ({ ...row, quotationCounter: null, updatedAt: null })),
    ]);
    const before = await state(), proposal = (await call("GET", "/business")).body.result, { name: oldName, ...oldData } = old;
    assert.deepEqual(proposal, { saved: false, version: 0, profile: { businessName: oldName, country: "CO", ...oldData, logoUrl: `https://example.invalid/${storeLogo}` } });
    const nothing = (await call("GET", "/business", undefined, other)).body.result;
    assert.deepEqual([nothing.saved, nothing.version, nothing.profile.businessName, nothing.profile.whatsappPhone], [false, 0, "", null], "an account without store has an empty proposal");
    const unsaved = await readers();
    assert.deepEqual([new Set(unsaved.names), new Set(unsaved.phones), unsaved.logo], [new Set(["Tienda vieja"]), new Set(["+573001112233"]), storeLogo]);
    assert.equal(await state(), before, "neither the proposal nor the readers write a ficha");
    passed.push("Without a ficha: the read proposes the data of the store, marked as not saved; every reader uses the store and nothing is written");

    // ---- Save ----
    const form = { businessName: "Celulares DSerrano", country: "CO", description: null, whatsappPhone: "300 999 8877", whatsappMessage: "Hola", phone: "601 234 5678", email: "nuevo@example.invalid", address: "Calle nueva", businessHours: "Lunes a sábado", mapUrl: "https://maps.example/x", instagramUrl: "https://instagram.com/x", facebookUrl: null, tiktokUrl: null, nit: "900.222-1", quotationTerms: "Condiciones nuevas" };
    const save = (expectedVersion: number, change: object = {}, operation = op(), user = owner) => call("PUT", "/business", { ...operation, expectedVersion, ...form, ...change }, user);
    refused(await save(1), 409, "VERSION_CONFLICT");
    refused(await save(0, { whatsappPhone: null }), 409, "BUSINESS_NEEDED_BY_STORE");
    assert.equal(await db.businessProfile.count(), 0);
    const first = op(), both = await Promise.all([save(0, {}, first), save(0, {}, first)]);
    assert.deepEqual([both.map(reply => reply.status), both.map(reply => reply.body.result.idempotent).sort()], [[200, 200], [false, true]]);
    assert.deepEqual(both[0]!.body.result.result, { saved: true, version: 1, profile: { ...form, whatsappPhone: "+573009998877", logoUrl: `https://example.invalid/${storeLogo}` } }, "it keeps the logo of the proposal");
    refused(await save(0, { businessName: "Otro" }, first), 409, "IDEMPOTENCY_CONFLICT");
    refused(await save(0), 409, "VERSION_CONFLICT");
    const race = await Promise.all(["A", "B"].map(businessName => save(1, { businessName })));
    assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409]); refused(race.find(reply => reply.status === 409)!, 409, "VERSION_CONFLICT");
    assert.equal((await save(2)).body.result.result.version, 3);
    assert.equal((await save(0, {}, first)).body.result.result.version, 3, "a late retry answers the ficha of now and changes nothing");
    const stored = await db.catalog.findUniqueOrThrow({ where: { id: storeId } });
    assert.deepEqual([stored.name, stored.whatsappPhone, stored.logoUrl], ["Tienda vieja", "+573001112233", storeLogo], "the store is not touched");
    const receipts = async () => JSON.stringify(await db.compatibilityOperation.findMany());
    assert.ok(!/9998877|nuevo@example|Calle nueva|DSerrano/.test(await receipts()), "the permanent receipts keep no data of the business");
    passed.push("Save: the first one creates the ficha; two at once are one; old version and reused key are a 409; the receipts keep no personal data");

    // ---- Every reader uses the ficha; what was issued does not change ----
    const saved = await readers();
    assert.deepEqual([new Set(saved.names), new Set(saved.phones), saved.logo], [new Set(["Celulares DSerrano"]), new Set(["+573009998877"]), storeLogo]);
    assert.ok(!/900\.222|Condiciones/.test(JSON.stringify([saved.store, await findPublicCatalog(link, db)])), "the public answers gain no private field");
    const issued = async () => (await findQuotation(link, unsaved.id, unsaved.token, db))!;
    const copy = (await issued()).quotationSellerSnapshot as Record<string, string>;
    assert.deepEqual([copy.name, copy.nit, copy.address, copy.quotationTerms], ["Tienda vieja", "900.111", "Calle vieja", "Condiciones viejas"]);
    await issueQuotation(link, unsaved.id, db);
    assert.deepEqual((await issued()).quotationSellerSnapshot, copy, "nor when it is asked again");
    assert.equal((await save(3, { country: "MX", whatsappPhone: "+52 55 1234 5678" })).status, 200);
    assert.deepEqual(await signer(), [{ name: "Celulares DSerrano", country: "MX" }, { name: "Celulares DSerrano", country: "MX" }]);
    assert.deepEqual(Object.keys((await save(4, { country: "MX", whatsappPhone: "3009998877" })).body.fields), ["whatsappPhone"], "outside Colombia a number needs its code");
    assert.equal((await save(4)).status, 200);
    passed.push("Readers: public store, old public answer, preview, panel, quotation, orders, Cartera and deletion use the ficha; an issued quotation does not change");

    // ---- A page opened before C-7 ----
    const update = (data: Parameters<typeof updateCatalog>[2]) => updateCatalog(storeId, owner, data, db);
    assert.equal((await update({ name: "Celulares DSerrano", whatsappPhone: "+573009998877", address: "Calle nueva", description: "", template: "FASHION" })).count, 1, "the same data and another design");
    for (const data of [{ name: "Otro" }, { whatsappPhone: null }, { address: "Otra", template: "FASHION" }, { logoUrl: `${storeId}/branding/${randomUUID()}.png` }, { logoUrl: null }]) await assert.rejects(update(data), /BUSINESS_ELSEWHERE/);
    const after = await findCatalogById(storeId, owner);
    assert.deepEqual([after!.name, after!.address, after!.whatsappPhone, after!.template, (await findCatalogsByUser(owner)).length], ["Tienda vieja", "Calle vieja", "+573001112233", "FASHION", 1]);
    passed.push("Old page: the design is still saved; other data of the business are refused and not a change nobody reads");

    // ---- Logo ----
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ9kAAAAASUVORK5CYII=", "base64");
    const logo = (expectedVersion: number, operationId: string = randomUUID(), user = owner) => { const data = new FormData(); data.set("operationId", operationId); data.set("expectedVersion", String(expectedVersion)); data.set("image", new Blob([png], { type: "image/png" }), "logo.png"); return call("POST", "/business/logo", data, user); };
    for (const user of [owner, other]) refused(await logo(1, randomUUID(), user), 409, "VERSION_CONFLICT");
    assert.equal(files.size, 0, "a refused file is removed");
    const key = randomUUID(), uploaded = await logo(5, key), path = (await db.businessProfile.findUniqueOrThrow({ where: { ownerId: owner } })).logoUrl!;
    assert.deepEqual([uploaded.status, uploaded.body.result.result.version, [...files]], [200, 6, [path]]); assert.ok(path.startsWith(`${owner}/business/`));
    assert.deepEqual([(await logo(5, key)).body.result.idempotent, files.size], [true, 1]);
    assert.deepEqual([(await shop()).logoUrl, (await issued()).logoUrl], [`https://example.invalid/${path}`, path], "the logo of the PDF is always the current one");
    assert.equal(await db.$transaction(tx => isStoredFileInUse(tx, storeLogo)), true, "the store still names the previous file: the cleanup keeps it");
    const removed = await call("DELETE", "/business/logo", { ...op(), expectedVersion: 6 });
    assert.deepEqual([removed.status, removed.body.result.result.profile.logoUrl, (await shop()).logoUrl], [200, null, null], "without a logo it does not fall back to the one of the store");
    assert.equal(await db.productImageCleanupTask.count({ where: { path } }), 1);
    passed.push("Logo: uploaded to the folder of the account, idempotent, read by the store and the PDF; the previous file goes to the cleanup");

    // ---- Publication and wizard ----
    const create = (body: object, user: string) => call("POST", "/store", { ...op(), template: "TECH", ...body }, user), publish = (published: boolean, user = owner) => call("PUT", "/store/publication", { ...op(), published }, user);
    refused(await save(7, { whatsappPhone: null }), 409, "BUSINESS_NEEDED_BY_STORE");
    assert.equal((await publish(false)).status, 200);
    assert.equal((await save(7, { whatsappPhone: null })).status, 200, "a draft can stay without WhatsApp");
    const incomplete = await publish(true);
    refused(incomplete, 409, "STORE_INCOMPLETE"); assert.deepEqual(incomplete.body.missing, ["WHATSAPP"], "the number the store had before does not count");
    await assert.rejects(update({ active: true }), /STORE_INCOMPLETE/);
    await save(8); assert.equal((await publish(true)).status, 200);
    refused(await create({ link: "sin-nombre" }, other), 400, "INVALID_STORE_INPUT"); assert.equal(await db.businessProfile.count({ where: { ownerId: other } }), 0);
    const asked = await create({ link: "la-otra", name: "La otra", whatsappPhone: "+573005556677" }, other);
    assert.deepEqual([asked.status, asked.body.result.result.store.name, asked.body.result.result.store.missing], [200, "La otra", []]);
    const created = (await call("GET", "/business", undefined, other)).body.result;
    assert.deepEqual([created.saved, created.version, created.profile.businessName, created.profile.whatsappPhone], [true, 1, "La otra", "+573005556677"], "the wizard keeps them in the ficha");
    assert.equal((await save(0, { businessName: "Nueva", whatsappPhone: null }, op(), fresh)).status, 200);
    const completed = await create({ link: "la-nueva", name: "No se usa", whatsappPhone: "+573004443322" }, fresh), ficha = (await call("GET", "/business", undefined, fresh)).body.result;
    assert.deepEqual([completed.body.result.result.store.name, ficha.version, ficha.profile.businessName, ficha.profile.whatsappPhone, ficha.profile.address], ["Nueva", 2, "Nueva", "+573004443322", "Calle nueva"], "it completes only what was missing");
    assert.equal((await publish(true, fresh)).status, 200);
    assert.ok(!/5556677|4443322|La otra/.test(await receipts()), "nor the receipts of the store keep them");
    passed.push("Publish and create: the rule asks the ficha; the wizard uses what it has, saves there what was missing and asks for a name when there is none");

    // ---- Isolation, reads and closed account ----
    refused(await save(0, { businessName: "Ajena" }, op(), other), 409, "VERSION_CONFLICT");
    assert.equal((await save(1, { businessName: "La otra 2" }, op(), other)).status, 200);
    assert.equal((await call("GET", "/business")).body.result.profile.businessName, "Celulares DSerrano");
    const reads = await state();
    for (const user of [owner, other, fresh]) for (const route of ["/business", "/store", "/store/preview", "/receivables/settings"]) assert.equal((await call("GET", route, undefined, user)).status, 200, route);
    assert.equal(await state(), reads, "the reads do not write");
    await db.user.update({ where: { id: fresh }, data: { closedAt: new Date() } });
    assert.equal((await save(2, {}, op(), fresh)).status, 401);
    passed.push("Isolation: each account reads and writes only its ficha; reads do not write; a closed account cannot write");

    for (const line of passed) console.log(`ok - ${line}`);
    console.log(`business-profile: ${passed.length} etapas correctas`);
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
