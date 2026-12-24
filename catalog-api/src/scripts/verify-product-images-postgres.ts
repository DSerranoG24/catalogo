import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * Inventario I-8a (docs/inventory-v2-contract.md, 9.12): general photos of a reference and photos of a variant, on real PostgreSQL
 * through the HTTP routes (Storage replaced by a list). Stages: upload (the first is the main one), idempotency, the limit of 8 (API and
 * database), order and main photo, the store with a general photo and without it, the impact before deleting, «Usar para todas» with
 * the same file, deleting a shared file, another owner, the views of Inventario and the store, and the files the cleanup counts.
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
async function main() {
  const { db, close } = await createMigratedSchema("product_images");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { findStoreReferences } = await import("../repositories/public-store.repository.js");
    const { readStorageReferences } = await import("../repositories/storage-orphans.repository.js");
    const { isStoredFileInUse } = await import("../repositories/product-image-cleanup.repository.js");
    const { eligibleVariants } = await import("../services/store-eligibility.js");
    const { productPage } = await import("../services/public-store.js");
    const { isStoredFilePath } = await import("../services/storage-path.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra");
    const storage: string[] = [];
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const app = express();
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, async paths => new Map(paths.map(path => [path, `https://signed.invalid/${path}`])),
      { upload: async (_buffer, path) => { storage.push(`upload ${path}`); }, remove: async path => { storage.push(`remove ${path}`); } }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/inventory`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`${base()}${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const upload = async (productId: string, operationId = randomUUID(), user = owner, file = PNG): Promise<{ status: number; body: any }> => {
      const form = new FormData(); form.append("operationId", operationId); form.append("image", new Blob([new Uint8Array(file)], { type: "image/png" }), "foto.png");
      const response = await fetch(`${base()}/products/${productId}/images`, { method: "POST", body: form, headers: { "x-test-user": user } });
      return { status: response.status, body: await response.json() };
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const quick = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro iPhone 15" }, variants: ["Rojo", "Azul", "Verde"].map((value, index) => ({ sku: `F15-${index}`, attributes: [{ name: "Color", value }], price: "30000" })) });
    assert.equal(quick.status, 200, JSON.stringify(quick.body));
    const productId: string = quick.body.result.result.product.id;
    const [rojo, azul, verde] = quick.body.result.result.variantIds as string[];
    const gallery = () => db.inventoryProductImage.findMany({ where: { productId }, orderBy: { position: "asc" } });
    const product = async () => (await call("GET", `/products/${productId}`)).body.result.product;
    const inStore = async () => { const row = (await findStoreReferences(owner, db)).find(reference => reference.id === productId); return row ? eligibleVariants(row).map(variant => variant.id) : []; };
    await db.inventoryProduct.update({ where: { id: productId }, data: { storeHidden: false } });

    // ---- Upload: the first photo is the main one; the file goes under the account and the reference ----
    assert.deepEqual(await inStore(), [], "no photo: not in the store");
    const first = await upload(productId);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const [row1] = await gallery();
    assert.ok(row1 && row1.isPrimary && row1.position === 0 && row1.ownerId === owner);
    assert.ok(row1.storagePath.startsWith(`${owner}/inventory/products/${productId}/`) && isStoredFilePath(row1.storagePath), row1.storagePath);
    assert.deepEqual(await inStore(), [rojo, azul, verde], "a general photo puts every variant with a price in the store");
    const view = await product();
    assert.deepEqual(view.images.map((image: { id: string; isPrimary: boolean; imageUrl: string }) => [image.id, image.isPrimary, image.imageUrl]), [[row1.id, true, `https://signed.invalid/${row1.storagePath}`]]);
    assert.deepEqual([view.cardImage.id, view.cardImage.source, view.variants.map((variant: { photoSource: string }) => variant.photoSource)], [row1.id, "GENERAL", ["GENERAL", "GENERAL", "GENERAL"]]);
    passed.push("Upload: the file goes to <account>/inventory/products/<reference>/, the first photo is the main one, and every variant with a price is in the store with it");

    // ---- Idempotency: the same operation answers the same; its second file leaves Storage ----
    const operationId = randomUUID(); storage.length = 0;
    const once1 = await upload(productId, operationId), twice = await upload(productId, operationId);
    assert.deepEqual([once1.status, twice.status, twice.body.result.idempotent, twice.body.result.result.imageId], [200, 200, true, once1.body.result.result.imageId]);
    assert.equal((await gallery()).length, 2);
    assert.deepEqual(storage.map(entry => entry.split(" ")[0]), ["upload", "upload", "remove"]);
    assert.equal(storage[2]!.split(" ")[1], storage[1]!.split(" ")[1], "the file of the replay is the one removed");
    const otherFile = await upload(productId, operationId, owner, Buffer.concat([PNG, Buffer.from([0])]));
    assert.deepEqual([otherFile.status, otherFile.body.error], [409, "IDEMPOTENCY_CONFLICT"]);
    passed.push("Idempotency: the same operation and file answer the stored photo and the extra file leaves Storage; another file with that operation is refused");

    // ---- The limit of 8, in the API and in the database ----
    for (let index = 2; index < 8; index++) assert.equal((await upload(productId)).status, 200);
    const ninth = await upload(productId);
    assert.deepEqual([ninth.status, ninth.body.error, ninth.body.message], [409, "IMAGE_LIMIT", "El producto ya tiene 8 fotos para todas las variantes. Quita una antes de agregar otra."]);
    await assert.rejects(db.inventoryProductImage.create({ data: { ownerId: owner, productId, storagePath: `${owner}/inventory/products/${productId}/${randomUUID()}.png`, position: 7 } }), /INVENTORY_PRODUCT_IMAGE_LIMIT/);
    await assert.rejects(db.inventoryProductImage.updateMany({ where: { productId, position: 3 }, data: { isPrimary: true } }), /one_primary|Unique constraint/);
    assert.equal((await gallery()).length, 8);
    passed.push("Limit: the ninth photo answers IMAGE_LIMIT in Spanish; the database refuses a ninth row and a second main photo");

    // ---- Order and main photo: the main one is always the first ----
    const ids = (await gallery()).map(image => image.id), reversed = [...ids].reverse();
    assert.equal((await call("PUT", `/products/${productId}/images/order`, { ...keys(), imageIds: reversed })).status, 200);
    assert.deepEqual((await gallery()).map(image => [image.id, image.isPrimary]), reversed.map((id, index) => [id, index === 0]));
    assert.equal((await call("PUT", `/products/${productId}/images/order`, { ...keys(), imageIds: reversed.slice(1) })).body.error, "IMAGE_LIST_CHANGED");
    const chosen = reversed[3]!;
    assert.equal((await call("POST", `/products/${productId}/images/${chosen}/primary`, keys())).status, 200);
    assert.deepEqual((await gallery()).map(image => image.id), [chosen, ...reversed.filter(id => id !== chosen)], "the main one moves first, the others keep their order");
    assert.equal((await product()).cardImage.id, chosen);
    passed.push("Order: the whole list in a new order (the first is the main one); a list that changed is refused; «principal» moves a photo first");

    // ---- Delete: the impact first; the files nobody uses go to the cleanup queue ----
    await db.inventoryItemImage.create({ data: { inventoryItemId: rojo!, storagePath: `${owner}/inventory/${rojo}/${randomUUID()}.png`, isPrimary: true } });
    for (const image of (await gallery()).slice(1)) assert.equal((await call("POST", `/products/${productId}/images/${image.id}/delete`, keys())).status, 200);
    const [last] = await gallery();
    const impact = await call("GET", `/products/${productId}/images/${last!.id}/impact`);
    assert.deepEqual(impact.body.result.impact, { variantsWithoutPhoto: 2, variantsLeavingStore: 2, referenceLeavesStore: false }, "Azul and Verde would leave; Rojo has its own");
    const removed = await call("POST", `/products/${productId}/images/${last!.id}/delete`, keys());
    assert.deepEqual(removed.body.result.result.impact, impact.body.result.impact);
    assert.deepEqual(await inStore(), [rojo], "only the variant with its own photo stays");
    assert.equal(await db.productImageCleanupTask.count({ where: { path: last!.storagePath } }), 1, "a file nobody uses goes to the queue");
    passed.push("Delete: GET …/impact says 2 variants would be left without a photo and leave the store; the deletion answers the same; the file nobody uses is queued");

    // ---- «Usar para todas»: the same file moves to the gallery, without a copy ----
    const own = await db.inventoryItemImage.findFirstOrThrow({ where: { inventoryItemId: rojo } });
    storage.length = 0;
    const promoted = await call("POST", `/variants/${rojo}/images/${own.id}/promote`, keys());
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.deepEqual(storage, [], "no file is uploaded nor removed");
    assert.deepEqual((await gallery()).map(image => [image.storagePath, image.isPrimary]), [[own.storagePath, true]]);
    assert.equal(await db.inventoryItemImage.count({ where: { inventoryItemId: rojo } }), 0);
    assert.deepEqual(await inStore(), [rojo, azul, verde]);
    passed.push("«Usar para todas»: the photo of Rojo becomes the main general photo with the same file; no upload, no copy; the three variants are back in the store");

    // ---- A file shared by a variant and the gallery leaves Storage only when nobody uses it ----
    const shared = (await gallery())[0]!;
    await db.inventoryItemImage.create({ data: { inventoryItemId: azul!, storagePath: shared.storagePath, isPrimary: true } });
    const variantImage = await db.inventoryItemImage.findFirstOrThrow({ where: { inventoryItemId: azul } });
    const variantImpact = await call("GET", `/variants/${azul}/images/${variantImage.id}/impact`);
    assert.deepEqual(variantImpact.body.result.impact, { variantsWithoutPhoto: 0, variantsLeavingStore: 0, referenceLeavesStore: false }, "Azul falls back to the general photo");
    assert.equal((await call("POST", `/products/${productId}/images/${shared.id}/delete`, keys())).status, 200);
    assert.equal(await db.productImageCleanupTask.count({ where: { path: shared.storagePath } }), 0, "Azul still uses the file");
    assert.ok(await isStoredFileInUse(db, shared.storagePath));
    const variantPhotos = await call("GET", `/variants/${azul}/images`);
    assert.deepEqual(variantPhotos.body.result.images.map((image: { id: string; imageUrl: string }) => [image.id, image.imageUrl]), [[variantImage.id, `https://signed.invalid/${shared.storagePath}`]]);
    const lastOwn = await call("POST", `/variants/${azul}/images/${variantImage.id}/delete`, keys());
    assert.deepEqual(lastOwn.body.result.result.impact, { variantsWithoutPhoto: 1, variantsLeavingStore: 1, referenceLeavesStore: true });
    assert.equal(await db.productImageCleanupTask.count({ where: { path: shared.storagePath } }), 1, "now nobody uses it");
    passed.push("Shared file: deleting the general photo keeps the file Azul uses; deleting Azul's photo then says the reference leaves the store and queues the file");

    // ---- Another owner: 404, nothing changes ----
    const before = await db.inventoryProductImage.count();
    const photoForOther = await upload(productId, randomUUID(), other);
    const variantForOther = await call("GET", `/variants/${rojo}/images`, undefined, other);
    const orderForOther = await call("PUT", `/products/${productId}/images/order`, { ...keys(), imageIds: [randomUUID()] }, other);
    assert.deepEqual([photoForOther.status, photoForOther.body.error, variantForOther.status, orderForOther.status], [404, "PRODUCT_NOT_FOUND", 404, 404]);
    assert.equal(await db.inventoryProductImage.count(), before);
    assert.ok((storage as string[]).at(-1)?.startsWith("remove "), "the file uploaded for another owner's reference leaves Storage");
    passed.push("Another owner: upload, order and the photos of a variant answer 404 and change nothing; the uploaded file is removed");

    // ---- The store: each variant shows its own photos or the general ones, never both ----
    assert.equal((await upload(productId)).status, 200);
    await db.inventoryItemImage.create({ data: { inventoryItemId: verde!, storagePath: `${owner}/inventory/${verde}/${randomUUID()}.png`, isPrimary: true } });
    const reference = (await findStoreReferences(owner, db)).find(row => row.id === productId)!;
    const page = productPage(reference, "2026-12-10", path => `https://signed.invalid/${path}`)!;
    const general = (await gallery())[0]!, verdePhoto = await db.inventoryItemImage.findFirstOrThrow({ where: { inventoryItemId: verde } });
    assert.deepEqual(page.variants.map(variant => [variant.label, variant.images.map(image => image.id)]), [["Rojo", [general.id]], ["Azul", [general.id]], ["Verde", [verdePhoto.id]]]);
    assert.deepEqual(page.images.map(image => image.id), [general.id], "the card: the main general photo");
    // I-8c: the text of each photo is generated, never typed: «product · variant» (the card, the product name).
    assert.deepEqual(page.variants.map(variant => variant.images.map(image => image.alt)), [["Forro iPhone 15 · Rojo"], ["Forro iPhone 15 · Azul"], ["Forro iPhone 15 · Verde"]]);
    assert.deepEqual(page.images.map(image => image.alt), ["Forro iPhone 15"]);
    passed.push("Store: Rojo and Azul show the general photo, Verde its own one; the card is the main general photo; the alt text is «product · variant»");

    // ---- The files of the cleanup: the general photos are in use ----
    const references = await readStorageReferences(db);
    assert.ok(references.used.includes(general.storagePath), "the orphan review counts the general photos as used");
    passed.push("Orphans: the review of Storage counts the general photos as files in use");

    // ---- I-8c: up to 8 photos of its own per variant ----
    const { makeInventoryPublicationService } = await import("../services/inventory-publication.service.js");
    const uploads: string[] = [];
    const photos = makeInventoryPublicationService(db, { uuid: randomUUID, upload: async (_buffer, path) => { uploads.push(path); return { id: path, path, fullPath: path }; }, remove: async path => { uploads.push(`remove ${path}`); return []; } });
    for (let index = 1; index < 8; index++) assert.ok(await photos.uploadImage(owner, verde!, { buffer: PNG, mimetype: "image/png" }));
    assert.equal(await db.inventoryItemImage.count({ where: { inventoryItemId: verde } }), 8);
    const uploadsBefore = uploads.length;
    await assert.rejects(() => photos.uploadImage(owner, verde!, { buffer: PNG, mimetype: "image/png" }), /IMAGE_LIMIT/);
    assert.deepEqual([uploads.length, await db.inventoryItemImage.count({ where: { inventoryItemId: verde } })], [uploadsBefore, 8], "refused before Storage; still 8");
    await photos.deleteImage(owner, verdePhoto.id);
    assert.ok(await photos.uploadImage(owner, verde!, { buffer: PNG, mimetype: "image/png" }), "after removing one there is room again");
    passed.push("I-8c: a variant takes 8 photos of its own; the 9th is refused before Storage (IMAGE_LIMIT) and fits again after removing one");

    console.log(JSON.stringify({ success: true, stages: passed.length, passed }, null, 2));
  } finally { await stop(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
