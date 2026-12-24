import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";
import { SIMPLE_EVIDENCE } from "../services/item-compatibilities";

/**
 * Inventario I-12 (docs/inventory-v2-contract.md, 9.21) on real PostgreSQL and through HTTP: a variant is not compatible with its own model. It is
 * refused in the ficha, in the quick creation (per row and for all), in «Agregar variantes», in the Excel and in «Compatibilidades por modelo»,
 * also by an alias («IP 14 Pro» = «iPhone 14 Pro»); the ones there today are counted (read only) and taken out in bulk.
 */
async function main() {
  const { db, close } = await createMigratedSchema("own_model");
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [];
  try {
    const { prisma } = await import("../config/prisma.js");
    const { makeInventoryV2Router } = await import("../routes/inventory-v2.routes.js");
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { makeInventoryImportRouter } = await import("../routes/inventory-import.routes.js");
    const { makeInventoryImportRepository } = await import("../repositories/inventory-import.repository.js");
    const { reportOwnModelCompatibilities } = await import("./report-own-model-compatibilities.js");
    disconnect = () => prisma.$disconnect();
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra");
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    const app = express();
    app.use("/inventory", makeInventoryV2Router(makeInventoryV2Repository(db), auth, async () => new Map()));
    app.use("/excel", makeInventoryImportRouter(makeInventoryImportRepository(db), auth, { writes: 1000, files: 1000 }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    stop = async () => { server.closeAllConnections(); server.close(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path.startsWith("/excel") ? "" : "/inventory"}${path}`, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const add = (itemIds: string[], model: object, rest: object = {}, user = owner) => call("POST", "/compatibilities", { ...keys(), itemIds, model, ...rest }, user);
    const counts = async () => ({ products: await db.inventoryProduct.count({ where: { ownerId: owner } }), items: await db.inventoryItem.count({ where: { userId: owner } }), rows: await db.itemCompatibility.count({ where: { ownerId: owner } }),
      events: await db.compatibilityEvent.count({ where: { ownerId: owner } }), receipts: await db.compatibilityOperation.count({ where: { ownerId: owner } }), models: await db.deviceModel.count({ where: { ownerId: owner } }) });
    const line = (sku: string, value: string, compatibleModels?: object[]) => ({ sku, attributes: [{ name: "Modelo", value }], price: "25000", ...(compatibleModels ? { compatibleModels } : {}) });
    const OWN = "Esta variante ya es de ese modelo; no hace falta agregarlo.";

    // The model «Apple iPhone 14 Pro» with its alias «IP 14 Pro», made from a glass that fits it.
    let reply = await call("POST", "/products/quick", { ...keys(), product: { name: "Vidrio templado" }, variants: [line("VID-1", "Universal", [{ brandName: "Apple", modelName: "iPhone 14 Pro" }])] });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const pro = reply.body.result.result.compatibilities.createdModels[0].modelId as string, glass = reply.body.result.result.variantIds[0] as string;
    const brandId = (await db.deviceModel.findUniqueOrThrow({ where: { id: pro } })).brandId;
    await db.deviceModelName.create({ data: { ownerId: owner, brandId, modelId: pro, label: "IP 14 Pro", normalizedKey: "ip 14 pro" } });

    // ---- The quick creation: per row and for all of them; nothing is created ----
    const before = await counts();
    for (const [variants, rest] of [
      [[line("F-1", "IP 14 Pro", [{ modelId: pro }])], {}],
      [[line("F-1", "IP 14 Pro", [{ brandName: "apple", modelName: "iphone 14 pro" }])], {}],
      [[line("F-1", "iPhone 13"), line("F-2", "IP 14 Pro")], { compatibleModelsForAll: [{ brandName: "Apple", modelName: "IP 14 Pro" }] }],
    ] as const) {
      reply = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro silicona" }, variants, ...rest });
      assert.deepEqual([reply.status, reply.body.error, reply.body.message, reply.body.count], [409, "COMPATIBILITY_OWN_MODEL", OWN, 1], JSON.stringify(reply.body));
      assert.deepEqual(reply.body.variants.map((variant: { name: string; model: string }) => [variant.name, variant.model]), [["Forro silicona · IP 14 Pro", "Apple iPhone 14 Pro"]]);
    }
    assert.deepEqual(await counts(), before, "nothing created: no product, variant nor compatibility");
    reply = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro silicona" }, variants: [line("F-1", "IP 14 Pro"), line("F-2", "iPhone 13", [{ modelId: pro }]), line("F-3", "IP 14 Pro Max", [{ modelId: pro }])] });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const forro = reply.body.result.result.product.id as string, [own14, own13, max] = reply.body.result.result.variantIds as [string, string, string];
    passed.push("Quick creation: the model of the row itself (by id, by name or by its alias), per row or in «Todas sirven también para», is refused in Spanish and creates nothing; another model («iPhone 13», «IP 14 Pro Max») is added");

    // ---- «Agregar variantes» ----
    const atBulk = await counts();
    reply = await call("POST", `/products/${forro}/variants/bulk`, { ...keys(), variants: [line("F-4", "iPhone 14 Pro", [{ brandName: "Apple", modelName: "IP 14 Pro" }])] });
    assert.deepEqual([reply.status, reply.body.error, reply.body.message], [409, "COMPATIBILITY_OWN_MODEL", OWN]);
    assert.deepEqual(await counts(), atBulk);
    passed.push("«Agregar variantes»: a new variant «iPhone 14 Pro» with «IP 14 Pro» (the same model by its alias) is refused; nothing written");

    // ---- The ficha («También sirve para») ----
    for (const model of [{ modelId: pro }, { brandName: "Apple", modelName: "IP 14 Pro" }, { brandName: "APPLE", modelName: "ip  14 PRO" }]) {
      reply = await add([own14], model);
      assert.deepEqual([reply.status, reply.body.error, reply.body.message], [409, "COMPATIBILITY_OWN_MODEL", OWN], JSON.stringify(model));
    }
    reply = await add([own14, glass], { modelId: pro });
    assert.deepEqual([reply.status, reply.body.error, reply.body.variants.map((variant: { id: string }) => variant.id)], [409, "COMPATIBILITY_OWN_MODEL", [own14]], "one of them refuses the whole operation");
    assert.deepEqual(await counts(), atBulk, "a refused operation leaves no receipt");
    reply = await add([own13], { brandName: "Apple", modelName: "IP 14 Pro" });
    assert.deepEqual([reply.status, reply.body.result.result.alreadyThere], [200, 1], "another model is fine");
    passed.push("The ficha: «IP 14 Pro» on «Forro silicona · IP 14 Pro» is refused by id, by name and by its alias in any capitals; with others, the whole operation; nothing written");

    // ---- «Compatibilidades por modelo»: the check before confirming, and the batch leaves them out ----
    reply = await call("POST", "/compatibilities/own-model-check", { itemIds: [own14, own13, max, glass], models: [{ modelId: pro }, { brandName: "Apple", modelName: "iPhone 13" }, { brandName: "Apple", modelName: "IP 14 Pro Max" }] });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(reply.body.result.models.map((entry: { itemIds: string[] }) => entry.itemIds), [[own14], [own13], [max]], "existing by id, and new ones by the name written");
    reply = await add([own14, max, glass], { modelId: pro }, { skipOverLimit: true });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual([reply.body.result.result.added, reply.body.result.result.alreadyThere, reply.body.result.result.ownModel, reply.body.result.result.overLimit], [0, 2, [own14], []]);
    reply = await call("GET", `/compatibilities/candidates?modelId=${pro}`);
    assert.deepEqual(reply.body.result.variants.map((variant: { id: string; reasons: string[] }) => [variant.id, variant.reasons]).sort(), [[own14, ["NAME"]], [glass, ["COMPATIBLE"]], [max, ["COMPATIBLE"]], [own13, ["COMPATIBLE"]]].sort());
    passed.push("«Compatibilidades por modelo»: the check says which variants are already of each model (by id or by the name written); a batch leaves them as they were and names them in ownModel");

    // ---- The Excel ----
    reply = await call("POST", "/excel/imports/preview", { importId: randomUUID(), rows: [{ row: 2, values: { product: "Forro silicona", variant: "IP 14 Pro", models: "Apple iPhone 14 Pro" } }, { row: 3, values: { product: "Forro silicona", variant: "iPhone 13", models: "Apple IP 14 Pro" } }, { row: 4, values: { product: "Forro cuero", variant: "IP 14 Pro", price: "30000", models: "Apple iPhone 14 Pro" } }] });
    assert.equal(reply.status, 200, JSON.stringify(reply.body).slice(0, 300));
    assert.deepEqual(reply.body.result.rows.map((row: { errors: { code: string }[] }) => row.errors.map(issue => issue.code)), [["OWN_MODEL"], [], ["OWN_MODEL"]]);
    assert.equal(reply.body.result.rows[0].errors[0].message, "«Apple iPhone 14 Pro»: esta variante ya es de ese modelo; no hace falta agregarlo");
    passed.push("The Excel: a row whose variant is of the model (existing or new, by name or alias) says so in the column «Sirve para»; the others go on");

    // ---- The ones there today: counted (read only) and taken out in bulk ----
    const set = await db.compatibilitySet.create({ data: { ownerId: owner, inventoryItemId: own14, createdById: owner, updatedById: owner } });
    await db.itemCompatibility.create({ data: { ownerId: owner, setId: set.id, modelId: pro, createdById: owner, updatedById: owner, status: "VERIFIED", ...SIMPLE_EVIDENCE, verifiedAt: new Date(), verifiedById: owner } });
    const a36 = await db.$transaction(async tx => {
      const brand = await tx.deviceBrand.create({ data: { ownerId: owner, createdById: owner, updatedById: owner } });
      await tx.deviceBrandName.create({ data: { ownerId: owner, brandId: brand.id, label: "Samsung", normalizedKey: "samsung", isCanonical: true } });
      const model = await tx.deviceModel.create({ data: { ownerId: owner, brandId: brand.id, createdById: owner, updatedById: owner } });
      await tx.deviceModelName.create({ data: { ownerId: owner, brandId: brand.id, modelId: model.id, label: "Galaxy A36", normalizedKey: "galaxy a36", isCanonical: true } });
      return model.id;
    });
    reply = await call("POST", "/products/quick", { ...keys(), product: { name: "Forro Samsung A36" }, variants: [{ sku: "A36-N", attributes: [{ name: "Color", value: "Negro" }], price: "1" }, { sku: "A36-5G", attributes: [{ name: "Modelo", value: "A36 5G" }], price: "1" }] });
    const [a36Black, a36Five] = reply.body.result.result.variantIds as [string, string];
    for (const [itemId, status] of [[a36Black, "PENDING"], [a36Five, "VERIFIED"]] as const) {
      const own = await db.compatibilitySet.create({ data: { ownerId: owner, inventoryItemId: itemId, createdById: owner, updatedById: owner } });
      await db.itemCompatibility.create({ data: { ownerId: owner, setId: own.id, modelId: a36, createdById: owner, updatedById: owner, status, ...(status === "VERIFIED" ? { ...SIMPLE_EVIDENCE, verifiedAt: new Date(), verifiedById: owner } : {}) } });
    }
    const atReport = await counts();
    const report = await reportOwnModelCompatibilities(db as never);
    assert.deepEqual(report, { accountsChecked: 1, total: 2, accounts: [{ ownerId: owner, compatibilities: 2, variants: 2, models: 2 }] }, "«A36 5G» is not counted: it may be another phone");
    assert.deepEqual(await counts(), atReport, "the report only reads");
    reply = await call("GET", "/compatibilities/own-model");
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.result.total, 2);
    assert.deepEqual(reply.body.result.models.map((entry: { modelId: string; label: string; variants: { id: string; product: { id: string } }[] }) => [entry.modelId, entry.label, entry.variants.map(variant => variant.id)]),
      [[pro, "Apple iPhone 14 Pro", [own14]], [a36, "Samsung Galaxy A36", [a36Black]]]);
    reply = await call("GET", "/compatibilities/own-model", undefined, other);
    assert.deepEqual(reply.body.result, { total: 0, models: [] }, "another account sees none");
    reply = await call("POST", "/compatibilities/own-model-check", { itemIds: [own14], models: [{ modelId: pro }] }, other);
    assert.deepEqual([reply.status, reply.body.error], [404, "VARIANT_NOT_FOUND"]);
    for (const entry of [[pro, [own14]], [a36, [a36Black]]] as const) {
      reply = await call("POST", "/compatibilities/remove", { ...keys(), modelId: entry[0], itemIds: entry[1] });
      assert.deepEqual([reply.status, reply.body.result.result.removed], [200, 1]);
    }
    assert.deepEqual((await call("GET", "/compatibilities/own-model")).body.result, { total: 0, models: [] });
    assert.equal((await reportOwnModelCompatibilities(db as never)).total, 0);
    assert.deepEqual((await db.itemCompatibility.findMany({ where: { ownerId: owner, modelId: { in: [pro, a36] }, set: { inventoryItemId: { in: [own14, a36Black] } } } })).map(row => row.status), ["WITHDRAWN", "WITHDRAWN"], "taken out as in «Quitar»: the history stays");
    assert.equal((await db.itemCompatibility.findFirstOrThrow({ where: { ownerId: owner, modelId: a36, set: { inventoryItemId: a36Five } } })).status, "VERIFIED", "«A36 5G» stays");
    passed.push("The ones there today: the report counts them per account in a read-only transaction (2: the forro IP 14 Pro and the A36 «sin confirmar»; not «A36 5G»), the list gives them by model, and «Quitar» in bulk leaves them WITHDRAWN; another account sees nothing");

    for (const line of passed) console.log(`ok - ${line}`);
    console.log(`own-model: ${passed.length} stages passed`);
  } finally {
    await stop(); await disconnect(); await close();
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
