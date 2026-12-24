import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express, { type NextFunction, type Response } from "express";
import { Prisma } from "@prisma/client";
import { makeInventoryV2Router, withImageUrls } from "./inventory-v2.routes";
import { InventoryV2Error, makeInventoryV2Repository, type InventoryV2Repository } from "../repositories/inventory-v2.repository";
import type { AuthenticatedRequest } from "../types/auth.types";
import { prisma } from "../config/prisma";

const owner = "00000000-0000-4000-8000-000000000001";
const productId = "00000000-0000-4000-8000-0000000000a1";
const itemA = "00000000-0000-4000-8000-0000000000b1", itemB = "00000000-0000-4000-8000-0000000000b2";

/** A repository double that fails on any method the test did not provide. */
function strictRepository(methods: Partial<Record<keyof InventoryV2Repository, (...args: unknown[]) => unknown>>) {
  const calls: { method: string; args: unknown[] }[] = [];
  const repository = new Proxy({}, { get(_target, key) {
    // Fails on the call, not on the read: JavaScript reads the method before it evaluates (and validates) the arguments.
    if (typeof key !== "string") throw new Error("UNEXPECTED_REPOSITORY_ACCESS");
    return async (...args: unknown[]) => {
      calls.push({ method: key, args });
      if (!(key in methods)) throw new Error(`UNEXPECTED_REPOSITORY_CALL ${key}`);
      return methods[key as keyof InventoryV2Repository]!(...args);
    };
  } }) as InventoryV2Repository;
  return { repository, calls };
}
async function serve(repository: InventoryV2Repository, sign: (paths: string[]) => Promise<Map<string, string>> = async () => { throw new Error("UNEXPECTED_SIGN"); }, signedIn = true) {
  const app = express();
  const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { if (signedIn) req.user = { id: owner } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
  app.use("/api/inventory", makeInventoryV2Router(repository, auth, sign));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inventory`;
  const call = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, cacheControl: response.headers.get("cache-control"), body: await response.json().catch(() => null) as Record<string, unknown> | null };
  };
  return { call, close: () => new Promise(resolve => server.close(resolve)) };
}
const op = () => ({ operationId: crypto.randomUUID(), requestId: crypto.randomUUID() });

test("routes validate strictly before touching the repository and never cache", async () => {
  const { repository, calls } = strictRepository({});
  const api = await serve(repository);
  try {
    for (const [path, method, body] of [
      ["/categories", "POST", { ...op(), name: "" }],
      ["/categories/not-a-uuid", "PATCH", { ...op(), expectedVersion: 1, name: "X" }],
      // QUANTITY, UNIT (I-5a) and SERVICE (I-7); nothing else.
      ["/products", "POST", { ...op(), name: "Forro", kind: "BUNDLE", variant: { sku: "A" } }],
      ["/products", "POST", { ...op(), name: "Forro", variant: { sku: "A", price: "12.5" } }],
      ["/prices", "POST", { ...op(), items: [{ itemId: itemA, expectedTermsVersion: 1 }], change: { mode: "PERCENT", percent: "abc" } }],
      [`/products/${productId}/group`, "POST", { ...op(), expectedVersion: 1, variants: [{ itemId: itemA, expectedDataVersion: 1 }, { itemId: itemA, expectedDataVersion: 1 }] }],
      [`/variants/${itemA}`, "PATCH", { ...op(), expectedDataVersion: 1, stock: 9 }],
    ] as const) {
      const reply = await api.call(path, method, body);
      assert.equal(reply.status, 400, `${method} ${path}`);
      assert.equal(reply.body?.error, "INVALID_INVENTORY_INPUT");
      assert.equal(reply.cacheControl, "private, no-store");
    }
    for (const path of ["/search", "/search?q=", "/search?q=x&limit=99", "/products?page=0", "/products?lowStock=yes", "/products?extra=1"]) {
      const reply = await api.call(path);
      assert.equal(reply.status, 400, path); assert.equal(reply.body?.error, "INVALID_INVENTORY_QUERY");
    }
    assert.deepEqual(calls, [], "invalid input never reaches the repository");
  } finally { await api.close(); }
});

test("without a session: 401 and no repository call", async () => {
  const { repository, calls } = strictRepository({});
  const api = await serve(repository, undefined, false);
  try { assert.equal((await api.call("/categories")).status, 401); assert.deepEqual(calls, []); } finally { await api.close(); }
});

test("stable Spanish errors with their details; raw database errors never leak", async () => {
  const { repository } = strictRepository({
    deleteCategory: () => { throw new InventoryV2Error("CATEGORY_IN_USE", { productCount: 3 }); },
    bulkPrice: () => { throw new InventoryV2Error("PRICE_VERSION_CONFLICT", { itemIds: [itemB] }); },
    archiveProduct: () => { throw new InventoryV2Error("PRODUCT_HAS_STOCK", { stock: 7 }); },
    createProduct: () => { throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "x", meta: { target: ["userId", "barcode"] } }); },
    listCategories: () => { throw new Error("connection refused at 10.0.0.1"); },
    updateProduct: () => { throw new Error("ACCOUNT_CLOSED"); },
  });
  const api = await serve(repository);
  try {
    let reply = await api.call(`/categories/${productId}/delete`, "POST", { ...op(), expectedVersion: 1 });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.productCount], [409, "CATEGORY_IN_USE", 3]);
    assert.match(String(reply.body?.message), /tiene productos/);
    reply = await api.call("/prices", "POST", { ...op(), items: [{ itemId: itemB, expectedTermsVersion: 2 }], change: { mode: "SET", price: "35000" } });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.itemIds], [409, "PRICE_VERSION_CONFLICT", [itemB]]);
    assert.match(String(reply.body?.message), /ningún cambio/);
    reply = await api.call(`/products/${productId}/archive`, "POST", { ...op(), expectedVersion: 1 });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.stock], [409, "PRODUCT_HAS_STOCK", 7]);
    reply = await api.call("/products", "POST", { ...op(), name: "Forro", variant: { sku: "A", barcode: "7701" } });
    assert.deepEqual([reply.status, reply.body?.error], [409, "BARCODE_TAKEN"]);
    reply = await api.call("/categories");
    assert.deepEqual([reply.status, reply.body?.error], [500, "INVENTORY_UNAVAILABLE"]);
    assert.doesNotMatch(JSON.stringify(reply.body), /10\.0\.0\.1|connection/);
    reply = await api.call(`/products/${productId}`, "PATCH", { ...op(), expectedVersion: 1, name: "X" });
    assert.deepEqual([reply.status, reply.body?.error], [401, "AUTH_REQUIRED"]);
  } finally { await api.close(); }
});

test("photos: imagePath becomes a signed imageUrl in one call; a failed signature gives null, not an error", async () => {
  const result = { products: [{ id: productId, primaryImage: { id: "img", imagePath: "o/inventory/p.webp" }, variants: [{ id: itemA, imagePath: "o/inventory/a.webp" }, { id: itemB, imagePath: null }] }] };
  const signed: string[][] = [];
  const { repository, calls } = strictRepository({ listProducts: () => result, search: () => ({ exact: null, products: [{ id: productId, imagePath: "o/inventory/p.webp", variants: [] }] }) });
  let api = await serve(repository, async paths => { signed.push(paths); return new Map(paths.map(path => [path, `https://signed.invalid/${path}`])); });
  try {
    const reply = await api.call("/products?lowStock=true&compatibleModelId=" + productId);
    assert.equal(reply.status, 200);
    const products = (reply.body?.result as typeof result).products as unknown as { primaryImage: Record<string, unknown>; variants: Record<string, unknown>[] }[];
    assert.deepEqual(products[0]!.primaryImage, { id: "img", imageUrl: "https://signed.invalid/o/inventory/p.webp" });
    assert.deepEqual(products[0]!.variants.map(variant => variant.imageUrl), ["https://signed.invalid/o/inventory/a.webp", null]);
    assert.ok(!JSON.stringify(reply.body).includes("imagePath"), "storage paths never leave the API");
    assert.deepEqual(signed, [["o/inventory/p.webp", "o/inventory/a.webp"]], "one signing call per response");
    assert.deepEqual((calls[0]!.args[1] as Record<string, unknown>), { q: "", lowStock: true, compatibleModelId: productId, status: "active", section: "inventory", page: 1 });
  } finally { await api.close(); }
  api = await serve(repository, async () => { throw new Error("storage down"); });
  try {
    const reply = await api.call("/search?q=13pro");
    assert.equal(reply.status, 200);
    assert.equal(((reply.body?.result as { products: { imageUrl: unknown }[] }).products[0]!).imageUrl, null);
  } finally { await api.close(); }
  assert.deepEqual(await withImageUrls({ a: [{ imagePath: null }] }, async () => { throw new Error("UNEXPECTED_SIGN"); }), { a: [{ imageUrl: null }] }, "nothing to sign: no call");
});

test("bulk price rejects the whole operation on a stale version without writing (strict database double)", async () => {
  const writes: string[] = [];
  const tx = new Proxy({}, { get(_target, key) {
    if (key === "$executeRaw") return async (sql: TemplateStringsArray) => { assert.match(sql.join("?"), /pg_advisory_xact_lock/); return 1; };
    if (key === "$queryRaw") return async (sql: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const text = "sql" in sql ? sql.sql : sql.join("?");
      if (/FROM businesses/.test(text)) return [{ id: values[0] }];
      if (/FROM inventory_items/.test(text)) return [{ id: itemA, productId, stock: 1, dataVersion: 1 }, { id: itemB, productId, stock: 1, dataVersion: 1 }];
      throw new Error(`UNEXPECTED_QUERY ${text}`);
    };
    if (key === "compatibilityOperation") return { findUnique: async () => null, create: async () => { writes.push("receipt"); } };
    if (key === "itemCommercialTerms") return {
      findMany: async () => [{ itemId: itemA, unitSalePrice: 25000n, version: 3 }, { itemId: itemB, unitSalePrice: 30000n, version: 5 }],
      update: async () => { writes.push("update"); }, create: async () => { writes.push("create"); },
    };
    throw new Error(`UNEXPECTED_TX_CALL ${String(key)}`);
  } });
  const database = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (client: unknown) => Promise<unknown>) => work(tx);
    throw new Error(`UNEXPECTED_DATABASE_CALL ${String(key)}`);
  } });
  const repository = makeInventoryV2Repository(database);
  await assert.rejects(repository.bulkPrice(owner, { ...op(), items: [{ itemId: itemA, expectedTermsVersion: 3 }, { itemId: itemB, expectedTermsVersion: 4 }], change: { mode: "SET", price: "35000" } }),
    (error: unknown) => error instanceof InventoryV2Error && error.code === "PRICE_VERSION_CONFLICT" && JSON.stringify(error.details) === JSON.stringify({ itemIds: [itemB] }));
  assert.deepEqual(writes, [], "nothing applied, not even the receipt");
});

test("GET /inventory/summary: read-only figures from the server, no query accepted, owner-scoped", async () => {
  const figures = { products: 48, variants: 132, valueAtCost: "18400000", valueAtPrice: "27900000", withoutCost: 2, withoutPrice: 1, lowStock: 7, outOfStock: 3 };
  const { repository, calls } = strictRepository({ summary: () => figures });
  const api = await serve(repository);
  try {
    const reply = await api.call("/summary");
    assert.deepEqual([reply.status, reply.cacheControl, reply.body?.result], [200, "private, no-store", figures]);
    assert.deepEqual(calls, [{ method: "summary", args: [owner, false] }]);
    assert.equal((await api.call("/summary?ownerId=x")).status, 400, "only the section");
    assert.equal((await api.call("/summary?section=all")).status, 400, "never both sections together");
    assert.equal(calls.length, 1);
    await api.call("/summary?section=parts"); assert.deepEqual(calls[1], { method: "summary", args: [owner, true] });
  } finally { await api.close(); }
});

test("summary repository: one read-only query scoped to the owner's active references, sums as strings", async () => {
  const seen: string[] = [];
  const tx = new Proxy({}, { get(_target, key) {
    if (key === "$queryRaw") return async (sql: TemplateStringsArray, ...values: unknown[]) => {
      // F4-3: the fixed text of the section is joined in, as Prisma does.
      const text = sql.reduce((all, part, index) => `${all}${part}${index < values.length ? (values[index] as { sql?: string }).sql ?? "?" : ""}`, "");
      seen.push(text);
      assert.deepEqual(values.filter(value => typeof value === "string"), [owner]);
      if (/lossTotal/.test(text)) {
        assert.match(text, /i\."userId" = \? AND NOT p\."internalUse" AND m\.type = 'OUT' AND m\.bucket <> 'AVAILABLE'/);
        return [{ lossesThisMonth: "96000", writeOffsThisMonth: 3n, writeOffsWithoutCost: 1n }];
      }
      if (/FROM inventory_units/.test(text)) {
        // I-5a: units of active UNIT references, per status.
        assert.match(text, /u\."ownerId" = \? AND i\."archivedAt" IS NULL AND p\.status = 'ACTIVE' GROUP BY u\.status/);
        assert.doesNotMatch(text, /INSERT|UPDATE|DELETE|FOR UPDATE|FOR SHARE|advisory/i, "never writes or locks");
        return [{ status: "AVAILABLE", count: 3n }, { status: "RESERVED", count: 1n }, { status: "IN_REPAIR", count: 2n }];
      }
      assert.match(text, /p\."ownerId" = \? AND p\.status = 'ACTIVE' AND NOT p\."internalUse"/, "without the spare parts");
      assert.doesNotMatch(text, /INSERT|UPDATE|DELETE|FOR UPDATE|FOR SHARE|advisory/i, "never writes or locks");
      return [{ products: 2n, variants: 5n, valueAtCost: "1840000000000", valueAtPrice: "27900000", withoutCost: 1n, withoutPrice: 0n, lowStock: 1n, outOfStock: 2n,
        damagedUnits: 4n, damagedValueAtCost: "96000", atSupplierUnits: 1n }];
    };
    throw new Error(`UNEXPECTED_TX_CALL ${String(key)}`);
  } });
  const database = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (client: unknown) => Promise<unknown>, options: { isolationLevel?: string }) => { assert.equal(options?.isolationLevel, "RepeatableRead"); return work(tx); };
    throw new Error(`UNEXPECTED_DATABASE_CALL ${String(key)}`);
  } });
  assert.deepEqual(await makeInventoryV2Repository(database).summary(owner),
    { products: 2, variants: 5, valueAtCost: "1840000000000", valueAtPrice: "27900000", withoutCost: 1, withoutPrice: 0, lowStock: 1, outOfStock: 2,
      damagedUnits: 4, damagedValueAtCost: "96000", atSupplierUnits: 1, lossesThisMonth: "96000", writeOffsThisMonth: 3, writeOffsWithoutCostThisMonth: 1,
      units: { available: 3, reserved: 1, sold: 0, damaged: 0, inRepair: 2, atSupplier: 0, writtenOff: 0, inService: 0 } });
  assert.equal(seen.length, 3, "figures, the month's write-offs and the units per status: three reads, no writes");
});

test("POST /inventory/variants/:id/buckets: validated before the repository, insufficient stock in Spanish with the bucket", async () => {
  const { repository, calls } = strictRepository({ bucketAction: () => { throw new InventoryV2Error("INSUFFICIENT_BUCKET_STOCK", { bucket: "DAMAGED", available: 1 }); } });
  const api = await serve(repository);
  try {
    let reply = await api.call(`/variants/${itemA}/buckets`, "POST", { ...op(), action: "WRITE_OFF", quantity: 1, reason: "x" });
    assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"]);
    assert.deepEqual(calls, []);
    reply = await api.call(`/variants/${itemA}/buckets`, "POST", { ...op(), action: "WRITE_OFF", quantity: 2, reason: "Pantalla rota" });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.bucket, reply.body?.available], [409, "INSUFFICIENT_BUCKET_STOCK", "DAMAGED", 1]);
    assert.match(String(reply.body?.message), /No hay suficientes unidades/);
  } finally { await api.close(); }
});

// ---- I-5a: units with IMEI ----
const unitA = "00000000-0000-4000-8000-0000000000c1";
test("POST /variants/:id/units: IMEIs validated (digits, spaces and hyphens removed) before the repository; a taken IMEI names its product in Spanish", async () => {
  const { repository, calls } = strictRepository({ receiveUnits: () => { throw new InventoryV2Error("IMEI_TAKEN", { imei: "356938035643809", productName: "iPhone 13", variantId: itemB }); } });
  const api = await serve(repository);
  try {
    for (const units of [[], [{ imei1: "12345" }], [{ imei1: "35693803564380A" }], [{ imei1: "356938035643809", imei2: "356938035643809" }], [{ imei1: "356938035643809", price: "1" }]]) {
      const reply = await api.call(`/variants/${itemA}/units`, "POST", { ...op(), units });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(units));
    }
    assert.deepEqual(calls, []);
    const reply = await api.call(`/variants/${itemA}/units`, "POST", { ...op(), units: [{ imei1: "35 693803-5643809" }] });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.productName], [409, "IMEI_TAKEN", "iPhone 13"]);
    assert.match(String(reply.body?.message), /ya está registrado/);
    assert.equal(((calls as { args: unknown[] }[])[0]!.args[2] as { units: { imei1: string }[] }).units[0]!.imei1, "356938035643809", "spaces and hyphens removed");
  } finally { await api.close(); }
});

test("unit routes: lookup before :id, conversion only to UNIT, bucket actions with as many units as quantity and a replacement only from the supplier", async () => {
  const { repository, calls } = strictRepository({ lookupUnit: () => ({ unit: null }), getUnit: () => { throw new InventoryV2Error("UNIT_NOT_FOUND"); }, listUnits: () => ({ units: [] }) });
  const api = await serve(repository);
  try {
    let reply = await api.call("/units/lookup?q=356938035643809");
    assert.deepEqual([reply.status, reply.body?.result, calls.at(-1)?.method], [200, { unit: null }, "lookupUnit"]);
    reply = await api.call(`/units/${unitA}`);
    assert.deepEqual([reply.status, reply.body?.error], [404, "UNIT_NOT_FOUND"]);
    reply = await api.call(`/variants/${itemA}/units?status=SOLD&page=2`);
    assert.deepEqual([reply.status, (calls.at(-1)!.args[2] as { status: string; page: number })], [200, { status: "SOLD", page: 2 }]);
    for (const path of ["/units/lookup", "/units/lookup?q=", `/variants/${itemA}/units?status=LOST`]) assert.equal((await api.call(path)).status, 400, path);
    const before = calls.length;
    for (const [path, body] of [
      [`/products/${productId}/convert`, { ...op(), expectedVersion: 1, kind: "SERVICE", variants: [{ itemId: itemA, expectedStockVersion: 1, units: [] }] }],
      [`/variants/${itemA}/buckets`, { ...op(), action: "DAMAGE", quantity: 2, reason: "Caída", unitIds: [unitA] }],
      [`/variants/${itemA}/buckets`, { ...op(), action: "DAMAGE", quantity: 1, reason: "Caída", unitIds: [unitA], replacement: { imei1: "356938035643809" } }],
    ] as const) assert.deepEqual([(await api.call(path, "POST", body)).status], [400], path);
    assert.equal(calls.length, before, "invalid bodies never reach the repository");
  } finally { await api.close(); }
});

test("offers (C-3): strict bodies, the owner from the session, Spanish errors and the database rule translated", async () => {
  const body = () => ({ ...op(), expectedTermsVersion: 3, price: "40000", startsOn: "2026-12-07", endsOn: "2026-12-10" });
  const path = `/variants/${itemA}/offer`;
  const failures: unknown[] = [new InventoryV2Error("OFFER_NOT_BELOW_LIST_PRICE"), new InventoryV2Error("OFFER_DATES_INVALID"), new InventoryV2Error("TERMS_VERSION_CONFLICT"), new InventoryV2Error("VARIANT_NOT_FOUND"),
    new Prisma.PrismaClientUnknownRequestError('ERROR: ITEM_OFFER_NOT_BELOW_LIST_PRICE (SqlState 23514)', { clientVersion: "x" })];
  const { repository, calls } = strictRepository({ setOffer: () => { const failure = failures.shift(); if (failure) throw failure; return { result: { itemId: itemA }, idempotent: false }; }, removeOffer: () => ({ result: { itemId: itemA }, idempotent: true }) });
  const api = await serve(repository);
  try {
    for (const change of [{ price: "0" }, { price: 40000 }, { price: "40.000" }, { startsOn: "07/12/2026" }, { endsOn: "2026-02-30" }, { endsOn: undefined }, { expectedTermsVersion: null }, { ownerId: owner }]) {
      const reply = await api.call(path, "PUT", { ...body(), ...change });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(change));
    }
    assert.equal((await api.call(`${path}/remove`, "POST", op())).status, 400);
    assert.deepEqual(calls, []);
    const replies = [];
    for (let i = 0; i < 5; i++) { const reply = await api.call(path, "PUT", body()); replies.push([reply.status, reply.body?.message]); }
    assert.deepEqual(replies, [[409, "La oferta debe ser menor que el precio de lista."], [400, "La fecha final no puede ser anterior a la inicial."], [409, "El precio cambió. Recarga antes de guardar."],
      [404, "No encontramos una de las variantes."], [409, "La oferta debe ser menor que el precio de lista."]]);
    const sent = body();
    assert.deepEqual((await api.call(path, "PUT", sent)).body, { result: { result: { itemId: itemA }, idempotent: false } });
    assert.deepEqual(calls.at(-1), { method: "setOffer", args: [owner, itemA, sent] });
    assert.equal((await api.call(`${path}/remove`, "POST", { ...op(), expectedTermsVersion: 4 })).status, 200);
  } finally { await api.close(); }
});

test("C-5, store visibility: strict body, 1 to 100 references, the owner from the session and the filter of the list", async () => {
  const { repository, calls } = strictRepository({ setStoreVisibility: () => { throw new InventoryV2Error("PRODUCT_NOT_FOUND"); }, listProducts: () => ({ products: [] }) });
  const api = await serve(repository);
  const ids = (count: number) => Array.from({ length: count }, () => crypto.randomUUID());
  try {
    for (const change of [{ productIds: [] }, { productIds: ids(101) }, { productIds: [productId, productId] }, { productIds: ["x"] }, { storeHidden: "true" }, { storeHidden: undefined }, { ownerId: owner }]) {
      const reply = await api.call("/products/store-visibility", "POST", { ...op(), productIds: [productId], storeHidden: false, ...change });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(change).slice(0, 80));
    }
    assert.equal((await api.call("/products?store=other")).status, 400);
    assert.equal(calls.length, 0);
    const sent = { ...op(), productIds: ids(100), storeHidden: true }, reply = await api.call("/products/store-visibility", "POST", sent);
    assert.deepEqual([reply.status, reply.body?.message], [404, "No encontramos ese producto."]);
    assert.deepEqual(calls.at(-1), { method: "setStoreVisibility", args: [owner, sent] });
    assert.equal((await api.call("/products?store=hidden")).status, 200);
    assert.deepEqual(calls.map(call => call.method), ["setStoreVisibility", "listProducts"]);
    assert.equal((calls[1]?.args[1] as { store: string }).store, "hidden");
  } finally { await api.close(); }
});

test("I-8b quick creation: 1 to 100 rows since I-9 (101 with its own message), strict rows, the owner from the session and Spanish errors with the offenders", async () => {
  const { repository, calls } = strictRepository({
    quickCreateProduct: () => { throw new InventoryV2Error("SKU_TAKEN", { skus: ["FOR-NEGR"] }); },
    addVariants: () => { throw new InventoryV2Error("PRODUCT_NOT_FOUND"); },
    suggestSkus: () => ({ rows: [{ sku: "FOR-NEGR-2", generated: true, available: true, reason: null }] }),
    bulkPrice: () => { throw new InventoryV2Error("COST_NEEDS_PRICE", { itemIds: [itemA] }); },
  });
  const api = await serve(repository);
  const row = (index: number) => ({ sku: `FOR-${index}`, attributes: [{ name: "Diseño", value: `D${index}` }], price: "35000", cost: "17000", minimumStock: 2, initialStock: 3 });
  const rows = (count: number) => Array.from({ length: count }, (_, index) => row(index));
  try {
    let reply = await api.call("/products/quick", "POST", { ...op(), product: { name: "Forro" }, variants: rows(101) });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.max], [400, "VARIANT_LIMIT", 100]);
    assert.match(String(reply.body?.message), /hasta 100 variantes/);
    reply = await api.call(`/products/${productId}/variants/bulk`, "POST", { ...op(), variants: rows(101) });
    assert.deepEqual([reply.status, reply.body?.error], [400, "VARIANT_LIMIT"]);
    for (const change of [{ variants: [] }, { variants: [{ ...row(1), initialStock: -1 }] }, { variants: [{ ...row(1), price: "12.5" }] }, { variants: [{ ...row(1), price: undefined }] },
      { variants: [{ ...row(1), stock: 4 }] }, { product: { name: "Forro", kind: "BUNDLE" } }, { product: { name: "" } }, { ownerId: owner }]) {
      reply = await api.call("/products/quick", "POST", { ...op(), product: { name: "Forro" }, variants: rows(1), ...change });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(change).slice(0, 80));
    }
    for (const body of [{ items: [{ itemId: itemA, expectedTermsVersion: 1 }] }, { items: [{ itemId: itemA, expectedTermsVersion: 1 }], minimumStock: 3 }, { items: [{ itemId: itemA, expectedTermsVersion: 1 }], cost: "1.5" }]) {
      reply = await api.call("/prices", "POST", { ...op(), ...body });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(body));
    }
    assert.equal(calls.length, 0);
    const sent = { ...op(), product: { name: "Forro" }, variants: rows(100) };
    reply = await api.call("/products/quick", "POST", sent);
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.skus], [409, "SKU_TAKEN", ["FOR-NEGR"]]);
    assert.equal(calls.at(-1)?.args[0], owner);
    const parsed = calls.at(-1)?.args[1] as { product: { kind: string }; variants: { condition: string; initialStock: number }[] };
    assert.deepEqual([parsed.product.kind, parsed.variants.length, parsed.variants[0]?.condition, parsed.variants[0]?.initialStock], ["QUANTITY", 100, "NEW", 3]);
    reply = await api.call(`/products/${productId}/variants/bulk`, "POST", { ...op(), variants: rows(2) });
    assert.deepEqual([reply.status, reply.body?.message], [404, "No encontramos ese producto."]);
    reply = await api.call("/skus/suggest", "POST", { name: "Forro", rows: [{ attributes: [{ name: "Diseño", value: "Negro" }] }] });
    assert.deepEqual([reply.status, (reply.body?.result as { rows: { sku: string }[] }).rows[0]?.sku], [200, "FOR-NEGR-2"]);
    reply = await api.call("/prices", "POST", { ...op(), items: [{ itemId: itemA, expectedTermsVersion: null, expectedDataVersion: 1 }], cost: "17000", minimumStock: 4 });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.itemIds], [409, "COST_NEEDS_PRICE", [itemA]]);
    assert.match(String(reply.body?.message), /necesita un precio/);
    assert.deepEqual(calls.map(call => call.method), ["quickCreateProduct", "addVariants", "suggestSkus", "bulkPrice"]);
  } finally { await api.close(); }
});

test("I-10b: the quick creation takes models per row and for all of them; up to 30 (I-14) with its own message; omitted stays omitted", async () => {
  const { repository, calls } = strictRepository({
    quickCreateProduct: () => { throw new InventoryV2Error("MODEL_NOT_FOUND", { modelIds: [itemA] }); },
    addVariants: () => { throw new InventoryV2Error("DEVICE_RETIRED", { modelIds: [itemA] }); },
    resolveDeviceModels: () => ({ rows: [] }),
  });
  const api = await serve(repository);
  const row = { sku: "FOR-1", attributes: [{ name: "Modelo", value: "A36" }] }, named = { brandName: "  Samsung ", modelName: "Galaxy  A37" };
  try {
    // I-14: 30 models per variant (10 before); 30 go through to the repository, 31 are refused before it.
    const thirty = Array.from({ length: 30 }, (_, index) => ({ brandName: "Samsung", modelName: `A${index}` })), many = [...thirty, { brandName: "Samsung", modelName: "A30" }];
    for (const body of [{ variants: [{ ...row, compatibleModels: thirty }] }, { variants: [row], compatibleModelsForAll: thirty }]) {
      const reply = await api.call("/products/quick", "POST", { ...op(), product: { name: "Forro" }, ...body });
      assert.deepEqual([reply.status, reply.body?.error], [404, "MODEL_NOT_FOUND"], "30 reach the repository");
    }
    assert.equal(calls.length, 2); calls.length = 0;
    for (const body of [{ variants: [{ ...row, compatibleModels: many }] }, { variants: [row], compatibleModelsForAll: many }]) for (const path of ["/products/quick", `/products/${productId}/variants/bulk`]) {
      const reply = await api.call(path, "POST", { ...op(), ...(path.endsWith("quick") ? { product: { name: "Forro" } } : {}), ...body });
      assert.deepEqual([reply.status, reply.body?.error, reply.body?.max], [400, "MODEL_LIMIT", 30]);
      assert.match(String(reply.body?.message), /^Máximo 30 modelos por variante.*contando los que van para todas/);
    }
    for (const models of [[], [{ modelId: "x" }], [{ brandName: "", modelName: "A37" }], [{ modelName: "A37" }], [{ modelId: itemA, brandName: "Samsung" }], "A37"]) {
      const reply = await api.call("/products/quick", "POST", { ...op(), product: { name: "Forro" }, variants: [{ ...row, compatibleModels: models }] });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(models));
    }
    for (const names of [[], Array(201).fill("A37"), [""], undefined]) assert.equal((await api.call("/device-models/resolve", "POST", { names })).status, 400);
    assert.equal(calls.length, 0);
    let reply = await api.call("/products/quick", "POST", { ...op(), product: { name: "Forro" }, variants: [{ ...row, compatibleModels: [named, { modelId: itemA }] }, { ...row, sku: "FOR-2" }], compatibleModelsForAll: [{ modelId: itemA }] });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.modelIds], [404, "MODEL_NOT_FOUND", [itemA]]);
    const parsed = calls[0]?.args[1] as { variants: Record<string, unknown>[]; compatibleModelsForAll: unknown };
    assert.deepEqual(parsed.variants[0]?.compatibleModels, [{ brandName: "Samsung", modelName: "Galaxy A37" }, { modelId: itemA }]);
    assert.ok(!("compatibleModels" in parsed.variants[1]!), "a row without models keeps its earlier shape (and hash)");
    assert.deepEqual(parsed.compatibleModelsForAll, [{ modelId: itemA }]);
    reply = await api.call(`/products/${productId}/variants/bulk`, "POST", { ...op(), variants: [row] });
    assert.deepEqual([reply.status, reply.body?.error], [409, "DEVICE_RETIRED"]);
    assert.ok(!("compatibleModelsForAll" in (calls[1]!.args[2] as object)));
    reply = await api.call("/device-models/resolve", "POST", { names: [" Samsung   A37 "] });
    assert.equal(reply.status, 200);
    assert.deepEqual(calls[2], { method: "resolveDeviceModels", args: [owner, ["Samsung A37"]] });
  } finally { await api.close(); }
});

test("I-8a: a general photo goes to Storage under the account and the reference; a replay or a failure removes the new file", async () => {
  // A 1×1 PNG: the route checks the content, not only the declared type.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const files: string[] = [];
  let reply: { result: object; idempotent: boolean } | Error = { result: { product: { id: productId } }, idempotent: false };
  const { repository, calls } = strictRepository({ addGeneralPhoto: async () => { if (reply instanceof Error) throw reply; return reply; } });
  const app = express();
  app.use("/api/inventory", makeInventoryV2Router(repository, async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: owner } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); },
    async () => new Map(), { upload: async (_buffer, path) => { files.push(`upload:${path}`); }, remove: async path => { files.push(`remove:${path}`); } }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inventory/products/${productId}/images`;
  const send = async (file: Buffer, type: string, fields: Record<string, string>) => {
    const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.append(key, value);
    form.append("image", new Blob([new Uint8Array(file)], { type }), "foto.png");
    const response = await fetch(url, { method: "POST", body: form });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  try {
    const operationId = crypto.randomUUID();
    assert.equal((await send(png, "image/png", { operationId })).status, 200);
    const [uploaded] = files;
    assert.match(uploaded!, new RegExp(`^upload:${owner}/inventory/products/${productId}/[0-9a-f-]{36}\.png$`));
    const args = calls[0]!.args as [string, string, { operationId: string; alt: string | null; fileHash: string }, string];
    assert.deepEqual([args[0], args[1], args[2].operationId, args[2].alt, args[2].fileHash.length, `upload:${args[3]}`], [owner, productId, operationId, null, 64, uploaded]);
    // The same operation again: the stored answer, and the second file leaves Storage.
    reply = { result: { product: { id: productId } }, idempotent: true }; files.length = 0;
    assert.equal((await send(png, "image/png", { operationId })).status, 200);
    assert.equal(files[1], files[0]!.replace("upload:", "remove:"));
    // The limit of 8: the Spanish message, and the file leaves Storage.
    reply = new InventoryV2Error("IMAGE_LIMIT", { max: 8 }); files.length = 0;
    const full = await send(png, "image/png", { operationId: crypto.randomUUID() });
    assert.deepEqual([full.status, full.body.error, full.body.message], [409, "IMAGE_LIMIT", "El producto ya tiene 8 fotos para todas las variantes. Quita una antes de agregar otra."]);
    assert.equal(files[1], files[0]!.replace("upload:", "remove:"));
    // A file that is not an image (or a type that is not allowed) never reaches Storage nor the repository.
    files.length = 0; const before = calls.length;
    const fake = await send(Buffer.from("no es una imagen"), "image/png", { operationId: crypto.randomUUID() });
    const gif = await send(png, "image/gif", { operationId: crypto.randomUUID() });
    assert.deepEqual([fake.status, fake.body.error, gif.status, gif.body.error, gif.body.message], [400, "IMAGE_INVALID", 400, "IMAGE_INVALID", "La foto debe ser JPG, PNG o WebP."]);
    assert.deepEqual([files, calls.length], [[], before]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("I-10 «También sirve para»: 1 to 100 variants (101 with its own message), strict bodies, the owner from the session and Spanish errors", async () => {
  const modelId = "00000000-0000-4000-8000-0000000000c1";
  const { repository, calls } = strictRepository({
    suggestDeviceModels: () => ({ models: [{ modelId, name: "Galaxy A37", brand: "Samsung", alias: null }], proposal: { brand: "Samsung", model: "A37", brandExists: true } }),
    addCompatibility: () => ({ model: { modelId, name: "A37", brand: "Samsung" }, created: { brand: false, model: true }, added: 2, alreadyThere: 0, variants: [] }),
    removeCompatibility: () => { throw new InventoryV2Error("COMPATIBILITY_NOT_FOUND"); },
    compatibilityHistory: () => { throw new InventoryV2Error("VARIANT_NOT_FOUND"); },
  });
  const api = await serve(repository);
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  try {
    let reply = await api.call("/compatibilities", "POST", { ...op(), itemIds: ids(101), model: { modelId } });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.max], [400, "COMPATIBILITY_LIMIT", 100]);
    assert.match(String(reply.body?.message), /hasta 100 variantes/);
    for (const change of [{ itemIds: [] }, { itemIds: [itemA, itemA] }, { itemIds: ["x"] }, { model: { modelId, brandName: "Samsung" } }, { model: { brandName: "Samsung" } },
      { model: { brandName: "", modelName: "A37" } }, { model: { brandName: "Samsung", modelName: "A\u0000" } }, { ownerId: owner }, { status: "PENDING" }, { evidenceType: "SELLER_TEST" }]) {
      reply = await api.call("/compatibilities", "POST", { ...op(), itemIds: [itemA], model: { modelId }, ...change });
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"], JSON.stringify(change).slice(0, 80));
    }
    reply = await api.call(`/variants/${itemA}/compatibilities/remove`, "POST", { ...op() });
    assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_INPUT"]);
    reply = await api.call("/device-models/suggest?q=");
    assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_QUERY"]);
    assert.equal(calls.length, 0);
    reply = await api.call("/device-models/suggest?q=samsung%20a37");
    assert.deepEqual([reply.status, reply.cacheControl, (reply.body?.result as { proposal: { model: string } }).proposal.model], [200, "private, no-store", "A37"]);
    reply = await api.call("/compatibilities", "POST", { ...op(), itemIds: ids(100), model: { brandName: "  Samsung ", modelName: "A37" } });
    assert.equal(reply.status, 200);
    const sent = calls.at(-1)!.args as [string, { itemIds: string[]; model: { brandName: string } }];
    assert.deepEqual([sent[0], sent[1].itemIds.length, sent[1].model.brandName], [owner, 100, "Samsung"]);
    reply = await api.call(`/variants/${itemA}/compatibilities/remove`, "POST", { ...op(), modelId });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.message], [404, "COMPATIBILITY_NOT_FOUND", "Esta variante no tiene ese modelo. Recarga la ficha."]);
    reply = await api.call(`/variants/${itemA}/compatibilities/history?page=1`);
    assert.deepEqual([reply.status, reply.body?.message], [404, "No encontramos una de las variantes."]);
    assert.deepEqual(calls.map(call => call.method), ["suggestDeviceModels", "addCompatibility", "removeCompatibility", "compatibilityHistory"]);
    assert.deepEqual(calls.map(call => call.args[0]), [owner, owner, owner, owner]);
  } finally { await api.close(); }
});

test("I-10c «Compatibilidades por modelo»: the candidates by id or by name, a read of the session's account; the limit of 10 is opt-in", async () => {
  const modelId = "00000000-0000-4000-8000-0000000000c1";
  const { repository, calls } = strictRepository({
    compatibilityCandidates: () => ({ model: { modelId, name: "A36", brand: "Samsung" }, variants: [], total: 0, page: 1, pageSize: 200, hasMore: false }),
    addCompatibility: () => ({ added: 0, overLimit: [itemA] }),
  });
  const api = await serve(repository);
  try {
    for (const query of ["", "?modelId=x", "?brandName=Samsung", "?modelName=A36", `?modelId=${modelId}&modelName=A36`, `?modelId=${modelId}&page=0`, `?modelId=${modelId}&ownerId=${owner}`]) {
      const reply = await api.call(`/compatibilities/candidates${query}`);
      assert.deepEqual([reply.status, reply.body?.error], [400, "INVALID_INVENTORY_QUERY"], query);
    }
    assert.equal((await api.call("/compatibilities", "POST", { ...op(), itemIds: [itemA], model: { modelId }, skipOverLimit: false })).status, 400);
    assert.equal(calls.length, 0);
    assert.equal((await api.call(`/compatibilities/candidates?modelId=${modelId}&page=2`)).status, 200);
    assert.equal((await api.call("/compatibilities/candidates?brandName=%20Samsung&modelName=A36")).status, 200);
    assert.equal((await api.call("/compatibilities", "POST", { ...op(), itemIds: [itemA], model: { modelId }, skipOverLimit: true })).status, 200);
    assert.deepEqual(calls.map(call => call.args.slice(0, 2)).slice(0, 2), [[owner, { modelId, page: 2 }], [owner, { brandName: "Samsung", modelName: "A36", page: 1 }]]);
    assert.equal((calls[2]!.args[1] as { skipOverLimit: boolean }).skipOverLimit, true);
  } finally { await api.close(); }
});

test("I-10d «Quitar un modelo»: 1 to 100 variants of the session's account, strict body; the list of the ones that have it", async () => {
  const modelId = "00000000-0000-4000-8000-0000000000c1";
  const { repository, calls } = strictRepository({
    compatibilityCandidates: () => ({ model: { modelId, name: "A37", brand: "Samsung" }, variants: [], total: 0, page: 1, pageSize: 200, hasMore: false }),
    removeCompatibilities: () => ({ removed: 1, notThere: [] }),
  });
  const api = await serve(repository), ids = Array.from({ length: 101 }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
  try {
    let reply = await api.call("/compatibilities/remove", "POST", { ...op(), itemIds: ids, modelId });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.max], [400, "COMPATIBILITY_LIMIT", 100]);
    for (const bad of [{ itemIds: [], modelId }, { itemIds: [itemA, itemA], modelId }, { itemIds: [itemA] }, { itemIds: [itemA], modelId: "x" }, { itemIds: [itemA], modelId, ownerId: owner }, { itemIds: [itemA], modelId, skipOverLimit: true }])
      assert.equal((await api.call("/compatibilities/remove", "POST", { ...op(), ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await api.call(`/compatibilities/candidates?modelId=${modelId}&having=false`)).status, 400);
    assert.equal(calls.length, 0);
    reply = await api.call("/compatibilities/remove", "POST", { ...op(), itemIds: ids.slice(0, 100), modelId }); assert.equal(reply.status, 200);
    assert.equal((await api.call(`/compatibilities/candidates?modelId=${modelId}&having=true`)).status, 200);
    assert.deepEqual(calls.map(call => [call.method, call.args[0]]), [["removeCompatibilities", owner], ["compatibilityCandidates", owner]]);
    assert.deepEqual(calls[1]!.args[1], { modelId, page: 1, having: "true" });
  } finally { await api.close(); }
});

test("I-12: the variants that are already of a model, the compatibilities with the own model, and the answer that refuses one", async () => {
  const modelId = "00000000-0000-4000-8000-0000000000c1";
  const { repository, calls } = strictRepository({
    ownModelCheck: () => ({ models: [{ itemIds: [itemA] }] }),
    ownModelCompatibilities: () => ({ total: 0, models: [] }),
    addCompatibility: () => { throw new InventoryV2Error("COMPATIBILITY_OWN_MODEL", { count: 1, variants: [{ id: itemA, name: "Forro · IP 14 Pro", model: "Apple iPhone 14 Pro" }] }); },
  });
  const api = await serve(repository);
  try {
    for (const bad of [{ itemIds: [], models: [{ modelId }] }, { itemIds: [itemA], models: [] }, { itemIds: [itemA, itemA], models: [{ modelId }] }, { itemIds: [itemA], models: [{ modelId }], ownerId: owner }, { itemIds: [itemA], models: Array.from({ length: 31 }, () => ({ modelId })) }])
      assert.equal((await api.call("/compatibilities/own-model-check", "POST", bad)).status, 400, JSON.stringify(bad));
    assert.equal(calls.length, 0);
    let reply = await api.call("/compatibilities/own-model-check", "POST", { itemIds: [itemA, itemB], models: [{ modelId }, { brandName: "Apple", modelName: "IP 14 Pro" }] });
    assert.equal(reply.status, 200);
    assert.equal((await api.call("/compatibilities/own-model")).status, 200);
    reply = await api.call("/compatibilities", "POST", { ...op(), itemIds: [itemA], model: { modelId } });
    assert.deepEqual([reply.status, reply.body?.error, reply.body?.count], [409, "COMPATIBILITY_OWN_MODEL", 1]);
    assert.equal(reply.body?.message, "Esta variante ya es de ese modelo; no hace falta agregarlo.");
    assert.deepEqual(calls.map(call => [call.method, call.args[0]]), [["ownModelCheck", owner], ["ownModelCompatibilities", owner], ["addCompatibility", owner]]);
  } finally { await api.close(); }
});
