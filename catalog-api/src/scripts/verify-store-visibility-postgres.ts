import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Catálogo C-5 (docs/catalog-contract.md, 4.4): the owner shows and hides references, and Inventario says what is in the store and why
 * not, on real PostgreSQL through the HTTP routes. The filters of the list run in the database: every combination of the rules is
 * compared with what the eligibility module answers and with what the public store reads.
 */
async function main() {
  const { db, close } = await createMigratedSchema("store_visibility");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { findStoreReferences } = await import("../repositories/public-store.repository.js");
    const { eligibleVariants } = await import("../services/store-eligibility.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra"), matrix = await account("Combinaciones");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const app = express();
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, async () => new Map()));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/inventory${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    type Data = { kind?: "QUANTITY" | "SERVICE"; storeHidden?: boolean; categoryId?: string; archived?: boolean; mainPhoto?: boolean };
    type VariantData = { price?: bigint | null; photo?: "MAIN" | "OTHER" | null };
    // Letters only: the search looks for each word in every part of the key, the SKU too. A random SKU with «000» brought another
    // reference to «ref 000» once in a few runs (C-8, point 5).
    let skus = 0;
    const sku = () => { let n = skus++, text = ""; do { text = String.fromCharCode(65 + n % 26) + text; n = Math.floor(n / 26); } while (n > 0); return `SKU-${text}`; };
    const add = async (ownerId: string, name: string, { archived, mainPhoto, ...data }: Data, variants: VariantData[]) => {
      const reference = await db.inventoryProduct.create({ data: { ownerId, name, ...data } });
      const ids: string[] = [];
      let last = "";
      for (const { price = 50_000n, photo = null } of variants) {
        const item = await db.inventoryItem.create({ data: { userId: ownerId, productId: reference.id, name, sku: sku() } });
        if (price !== null) await db.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: price } });
        if (photo) last = (await db.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath: `${ownerId}/inventory/${item.id}/${randomUUID()}.png`, isPrimary: photo === "MAIN" } })).id;
        ids.push(item.id);
      }
      // The main photo of the reference can be of a variant that is no longer in it (grouping): here it is of another reference.
      if (mainPhoto && !last) { const donor = await db.inventoryItem.findFirstOrThrow({ where: { userId: ownerId, images: { some: {} } }, select: { images: { take: 1 } } }); last = donor.images[0]!.id; }
      // I-8a: the main photo of the reference is a general photo with that file.
      if (mainPhoto) { const source = await db.inventoryItemImage.findUniqueOrThrow({ where: { id: last } }); await db.inventoryProductImage.create({ data: { ownerId, productId: reference.id, storagePath: source.storagePath, isPrimary: true } }); }
      if (archived) await db.inventoryProduct.update({ where: { id: reference.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
      return { id: reference.id, variants: ids };
    };
    const post = (productIds: string[], storeHidden: boolean, user = owner, operation = keys()) => call("POST", "/products/store-visibility", { ...operation, productIds, storeHidden }, user);
    const detail = async (id: string) => (await call("GET", `/products/${id}`)).body.result.product;
    const hiddenOf = async (ids: string[]) => (await db.inventoryProduct.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).map(row => row.storeHidden);

    const ready = await add(owner, "Forro", { storeHidden: true }, [{ photo: "MAIN" }, { photo: "MAIN", price: null }, {}]);
    const cable = await add(owner, "Cable", { storeHidden: true }, [{ photo: "OTHER" }]);

    // ---- One reference ----
    assert.deepEqual((await detail(ready.id)).store, { visible: false, reasons: ["HIDDEN", "NO_PRICE", "NO_PHOTO"] });
    const before = await db.inventoryProduct.findUniqueOrThrow({ where: { id: ready.id } }), first = keys();
    const shown = await post([ready.id], false, owner, first);
    const state = { id: ready.id, store: { visible: true, reasons: [] }, variants: [
      { id: ready.variants[0], store: { eligible: true, reasons: [] } }, { id: ready.variants[1], store: { eligible: false, reasons: ["NO_PRICE"] } }, { id: ready.variants[2], store: { eligible: false, reasons: ["NO_PHOTO"] } }] };
    assert.deepEqual([shown.status, shown.body.result], [200, { result: { products: [state], changed: 1 }, idempotent: false }]);
    const after = await db.inventoryProduct.findUniqueOrThrow({ where: { id: ready.id } });
    assert.deepEqual({ ...after, updatedAt: null }, { ...before, updatedAt: null, storeHidden: false }, "only storeHidden changes, not the version");
    const read = await detail(ready.id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.deepEqual({ id: read.id, store: read.store, variants: read.variants.map((row: any) => ({ id: row.id, store: row.store })) }, state, "the detail reads the same state");
    assert.deepEqual((await call("GET", "/products?page=1")).body.result.products.find((row: { id: string }) => row.id === ready.id).store, state.store, "and the list");
    passed.push("One reference: shown with its state and the one of each variant; the version of the reference does not change");

    // ---- Idempotency ----
    assert.equal((await post([ready.id], true)).body.result.result.products[0].store.reasons[0], "HIDDEN");
    const replay = await post([ready.id], false, owner, { ...first, requestId: randomUUID() });
    assert.deepEqual([replay.body.result.idempotent, replay.body.result.result], [true, shown.body.result.result], "the stored answer");
    assert.deepEqual(await hiddenOf([ready.id]), [true], "a late retry does not show it again");
    const conflict = await post([ready.id], true, owner, first);
    assert.deepEqual([conflict.status, conflict.body.error], [409, "IDEMPOTENCY_CONFLICT"]); assert.match(conflict.body.message, /^Esta operación ya se registró/);
    const same = await post([ready.id], true);
    assert.deepEqual([same.status, same.body.result.result.changed], [200, 0], "already hidden: same answer, nothing to change");
    passed.push("Idempotent: a retry returns the stored answer and changes nothing; other data with the same key is a 409; setting the same value changes none");

    // ---- Several ----
    const noPhoto = await add(owner, "Sin foto", { storeHidden: true }, [{}]), noPrice = await add(owner, "Sin precio", { storeHidden: true }, [{ price: null, photo: "MAIN" }]), zero = await add(owner, "Precio cero", { storeHidden: true }, [{ price: 0n, photo: "MAIN" }]);
    const hiddenCategory = await db.inventoryCategory.create({ data: { ownerId: owner, name: "Oculta", position: 0 } });
    await db.storeCategorySettings.create({ data: { ownerId: owner, categoryId: hiddenCategory.id, hidden: true } });
    const inCategory = await add(owner, "En categoría oculta", { storeHidden: true, categoryId: hiddenCategory.id }, [{ photo: "MAIN" }]);
    const service = await add(owner, "Instalación", { storeHidden: true, kind: "SERVICE" }, [{ photo: "MAIN" }]), archived = await add(owner, "Archivado", { storeHidden: true, archived: true }, [{ photo: "MAIN" }]);
    const batch = [ready, cable, noPhoto, noPrice, zero, inCategory, service, archived].map(row => row.id);
    const several = await post(batch, false);
    assert.deepEqual([several.status, several.body.result.result.changed], [200, 8]);
    assert.deepEqual(several.body.result.result.products.map((row: { id: string; store: object }) => [row.id, row.store]), [
      [ready.id, { visible: true, reasons: [] }], [cable.id, { visible: true, reasons: [] }], [noPhoto.id, { visible: false, reasons: ["NO_PHOTO"] }], [noPrice.id, { visible: false, reasons: ["NO_PRICE"] }],
      [zero.id, { visible: false, reasons: ["NO_PRICE"] }], [inCategory.id, { visible: false, reasons: ["CATEGORY_HIDDEN"] }], [service.id, { visible: false, reasons: ["SERVICE"] }], [archived.id, { visible: false, reasons: ["ARCHIVED"] }]]);
    assert.deepEqual(await hiddenOf(batch), batch.map(() => false), "what is not eligible is marked too");
    assert.deepEqual((await findStoreReferences(owner, db)).filter(row => eligibleVariants(row).length).map(row => row.name).sort(), ["Cable", "Forro"], "the store shows them without another step");
    await db.inventoryItemImage.create({ data: { inventoryItemId: noPhoto.variants[0]!, storagePath: `${owner}/inventory/${randomUUID()}.png` } });
    assert.deepEqual((await detail(noPhoto.id)).store, { visible: true, reasons: [] }, "it goes to the store when it gets its photo");
    assert.equal((await post([ready.id, noPhoto.id], true)).body.result.result.changed, 2);
    passed.push("Several references: each reason (no photo, no price, price 0, hidden category, service, archived, hidden); marked although not eligible, and in the store once the photo arrives");

    // ---- Another owner, limits ----
    const foreign = await add(other, "Ajeno", { storeHidden: true }, [{ photo: "MAIN" }]);
    for (const ids of [[ready.id, foreign.id], [foreign.id], [ready.id, randomUUID()]]) {
      const reply = await post(ids, false);
      assert.deepEqual([reply.status, reply.body.error, reply.body.message], [404, "PRODUCT_NOT_FOUND", "No encontramos ese producto."]);
    }
    assert.deepEqual(await hiddenOf([ready.id, foreign.id]), [true, true], "nothing of the batch changed");
    const bulk = await db.inventoryProduct.createManyAndReturn({ data: Array.from({ length: 101 }, (_, index) => ({ ownerId: other, name: `Lote ${index}`, storeHidden: true })), select: { id: true } });
    const tooMany = await post(bulk.map(row => row.id), false, other);
    assert.deepEqual([tooMany.status, tooMany.body.error], [400, "INVALID_INVENTORY_INPUT"]);
    assert.equal(await db.inventoryProduct.count({ where: { ownerId: other, storeHidden: false } }), 0);
    assert.equal((await post(bulk.slice(0, 100).map(row => row.id), false, other)).body.result.result.changed, 100);
    passed.push("A reference of another account, or one that does not exist, is a 404 and nothing of the batch changes; 101 are refused and 100 are accepted");

    // ---- Filters: the database and the module, over every combination ----
    const shownCategory = await db.inventoryCategory.create({ data: { ownerId: matrix, name: "Visible", position: 0 } }), closed = await db.inventoryCategory.create({ data: { ownerId: matrix, name: "Oculta", position: 1 } });
    await db.storeCategorySettings.createMany({ data: [{ ownerId: matrix, categoryId: shownCategory.id, hidden: false }, { ownerId: matrix, categoryId: closed.id, hidden: true }] });
    const sets: VariantData[][] = [[{ photo: "MAIN" }], [{ photo: "OTHER" }], [{}], [{ price: null, photo: "MAIN" }], [{ price: 0n, photo: "MAIN" }], [{ price: null }], [{ price: null, photo: "MAIN" }, {}], [{ price: null }, { photo: "MAIN" }], []];
    let count = 0;
    for (const variants of sets) for (const storeHidden of [false, true]) for (const categoryId of [undefined, shownCategory.id, closed.id]) for (const kind of ["QUANTITY", "SERVICE"] as const) for (const mainPhoto of [false, true]) for (const archived of [false, true]) {
      await add(matrix, `Ref ${String(count++).padStart(3, "0")}`, { storeHidden, categoryId, kind, mainPhoto, archived }, variants);
    }
    const listed = async (filter: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows: any[] = [];
      for (let page = 1, more = true; more; page++) { const { result } = (await call("GET", `/products?status=all&page=${page}${filter}`, undefined, matrix)).body; rows.push(...result.products); more = result.hasMore; }
      return rows;
    };
    const all = await listed(""), names = (rows: { name: string }[]) => rows.map(row => row.name).sort();
    assert.equal(all.length, count);
    const products = all.filter(row => row.kind !== "SERVICE"), expected = {
      visible: products.filter(row => row.store.visible), hidden: products.filter(row => row.store.reasons.includes("HIDDEN")), missing: products.filter(row => !row.store.visible && !row.store.reasons.includes("HIDDEN")),
    };
    for (const [filter, rows] of Object.entries(expected)) { assert.ok(rows.length > 0, filter); assert.deepEqual(names(await listed(`&store=${filter}`)), names(rows), filter); }
    assert.equal(expected.visible.length + expected.hidden.length + expected.missing.length, products.length, "each product is in one filter; a service, in none");
    assert.ok(all.filter(row => row.kind === "SERVICE").every(row => !row.store.visible && row.store.reasons.includes("SERVICE")));
    assert.deepEqual(names((await findStoreReferences(matrix, db)).filter(row => eligibleVariants(row).length)), names(expected.visible), "the same ones the public store shows");
    for (let run = 1; run <= 25; run++) assert.deepEqual(names(await listed("&store=visible&q=ref%20000")), ["Ref 000"], `the filter adds to the search (run ${run})`);
    // The cause of the old intermittent failure, now on purpose: a SKU with «000» makes another reference match both words.
    const neighbour = expected.visible.find(row => row.name !== "Ref 000")!;
    const variant = await db.inventoryItem.findFirstOrThrow({ where: { productId: neighbour.id }, select: { id: true } });
    await db.inventoryItem.update({ where: { id: variant.id }, data: { sku: "SKU-A000" } });
    assert.deepEqual(names(await listed("&store=visible&q=ref%20000")), names([{ name: "Ref 000" }, neighbour]), "every word, in any part of the key");
    assert.equal((await call("GET", "/products?store=other")).status, 400);
    passed.push(`Filters «visible», «hidden» and «missing»: the database and the eligibility module agree on ${count} combinations, and with the public store`);

    console.log(JSON.stringify({ success: true, stages: passed.length, passed }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
