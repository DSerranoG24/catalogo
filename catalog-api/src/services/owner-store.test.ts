import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express, { type NextFunction, type Response } from "express";
import { Prisma } from "@prisma/client";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import type { OwnerStoreRepository } from "../repositories/owner-store.repository";
import { makeOwnerStoreRouter } from "../routes/owner-store.routes";
import type { AuthenticatedRequest } from "../types/auth.types";
import { toDbDate } from "./expense-dates";
import { assertStoreUpdate, matchesFilter, ownerStoreCategories, ownerStoreRow, storeCounts, StoreIncompleteError, storeMissing } from "./owner-store";
import type { StoreReferenceWithVariants, StoreVariant } from "./public-store";

const DAY = "2026-12-08";
const image = (id: string) => ({ id, storagePath: `owner/inventory/${id}.webp`, alt: null });
const terms = (price: bigint, offerPrice: bigint | null = null) => ({ unitSalePrice: price, offerPrice, offerStartsOn: offerPrice === null ? null : toDbDate("2026-12-01"), offerEndsOn: offerPrice === null ? null : toDbDate("2026-12-15") });
const variant = (id: string, change: Partial<StoreVariant> = {}): StoreVariant => ({
  id, condition: "NEW", stock: 10, minimumStock: 0, archivedAt: null, attribute1Name: null, attribute1Value: null, attribute2Name: null, attribute2Value: null, attribute3Name: null, attribute3Value: null,
  commercialTerms: terms(50_000n), images: [image(id)], ...change,
});
const reference = (id: string, change: Partial<StoreReferenceWithVariants> = {}): StoreReferenceWithVariants => ({
  id, name: id, brand: null, description: null, kind: "QUANTITY", status: "ACTIVE", storeHidden: false, internalUse: false, featuredAt: null, category: null, images: [], variants: [variant(`${id}-v`)], ...change,
});
const category = (id: string, position: number, setting?: { hidden: boolean; position: number }) => ({ id, name: id, icon: null, position, storeSettings: setting ? [setting] : [] });
const row = (change: Partial<StoreReferenceWithVariants> = {}) => ownerStoreRow(reference("r", change), DAY);

test("each reference is in one group: what the owner hid first, then the photo and the price; the figures add up", () => {
  const rows = [
    row(), row({ featuredAt: new Date(), variants: [variant("a", { commercialTerms: terms(50_000n, 40_000n) }), variant("b")] }),
    row({ storeHidden: true, featuredAt: new Date(), variants: [variant("a", { images: [] })] }), row({ category: category("c", 0, { hidden: true, position: 1 }) }),
    row({ variants: [variant("a", { images: [], commercialTerms: null })] }), row({ variants: [variant("a", { commercialTerms: null })] }), row({ variants: [variant("a", { commercialTerms: terms(0n) })] }),
    // Hidden with an offer: it is not «En oferta» for the client.
    row({ storeHidden: true, variants: [variant("a", { commercialTerms: terms(50_000n, 40_000n) })] }),
  ];
  assert.deepEqual(rows.map(item => item.group), ["visible", "visible", "hidden", "hidden", "noPhoto", "noPrice", "noPrice", "hidden"]);
  const counts = storeCounts(rows);
  assert.deepEqual(counts, { all: 8, visible: 2, hidden: 3, noPhoto: 1, noPrice: 2, offer: 1, featured: 1 });
  assert.equal(counts.visible + counts.hidden + counts.noPhoto + counts.noPrice, counts.all);
  assert.deepEqual(rows.filter(item => matchesFilter(item, "offer")).map(item => item.offerVariants), [1]);
});

test("the row says the price and the state the client sees; out of the store, the ones it would have", () => {
  const shown = row({ variants: [variant("a", { commercialTerms: terms(50_000n, 25_000n), stock: 1 }), variant("b", { commercialTerms: terms(45_000n) }), variant("c", { commercialTerms: terms(9_000n), images: [] })] });
  assert.deepEqual([shown.price, shown.visibleVariants, shown.variantCount, shown.offerVariants], [{ min: "25000", max: "45000", listPrice: "50000", offerEndsOn: "2026-12-15" }, 2, 3, 1], "the variant without photo does not count");
  assert.deepEqual([shown.availability, shown.lowVariants, shown.outVariants], ["AVAILABLE", 1, 0]);
  const hidden = row({ storeHidden: true, variants: [variant("a", { stock: 0 }), variant("b", { commercialTerms: null })] });
  assert.deepEqual([hidden.price?.min, hidden.availability, hidden.visibleVariants], ["50000", "OUT", 0]);
  assert.deepEqual([row({ variants: [variant("a", { commercialTerms: null })] }).price, row({ variants: [variant("a", { commercialTerms: null })] }).availability], [null, "AVAILABLE"]);
  assert.ok(!/"(stock|minimumStock|sku|cost)"/.test(JSON.stringify(shown)));
});

test("categories go in the order of the store with what each one shows", () => {
  const cases = category("cases", 5, { hidden: true, position: 1 }), phones = category("phones", 9, { hidden: false, position: 2 }), fresh = category("fresh", 7);
  const list = ownerStoreCategories([phones, cases, fresh], [row({ category: cases }), row({ category: phones }), row({ category: phones, storeHidden: true }), row()]);
  assert.deepEqual(list.map(item => [item.id, item.hidden, item.productCount, item.visibleCount]), [["fresh", false, 0, 0], ["cases", true, 1, 0], ["phones", false, 2, 1]]);
});

test("a store is not published without name and WhatsApp, nor left public without them", () => {
  const draft = { name: "Tienda", whatsappPhone: null, active: false };
  assert.deepEqual([storeMissing(draft), storeMissing({ name: " ", whatsappPhone: "+573000000000" })], [["WHATSAPP"], ["NAME"]]);
  const missing = (work: () => void) => { try { work(); return []; } catch (error) { assert.ok(error instanceof StoreIncompleteError); return error.missing; } };
  assert.deepEqual(missing(() => assertStoreUpdate(draft, { active: true })), ["WHATSAPP"]);
  assert.deepEqual(missing(() => assertStoreUpdate(draft, { active: true, whatsappPhone: "+573000000000" })), []);
  assert.deepEqual(missing(() => assertStoreUpdate(draft, { whatsappPhone: null })), [], "a draft can be incomplete");
  assert.deepEqual(missing(() => assertStoreUpdate({ name: "Tienda", whatsappPhone: "+573000000000", active: true }, { whatsappPhone: null })), ["WHATSAPP"]);
  assert.deepEqual(missing(() => assertStoreUpdate({ ...draft, active: true }, { whatsappPhone: null })), [], "one already public without WhatsApp can still be edited");
});

// ---- HTTP ----

const store = { id: "s", publicId: "mi-tienda", name: "Mi tienda", slug: "mi-tienda", logoUrl: "s/logo.png", published: false, missing: ["WHATSAPP"] };
async function withApi(methods: Record<string, (...args: never[]) => unknown>, run: (call: (method: string, path: string, body?: object) => Promise<{ status: number; cache: string | null; body: Record<string, unknown> }>, calls: string[]) => Promise<void>, signedIn = true) {
  const calls: string[] = [];
  const repository = new Proxy({}, { get: (_target, key) => async (...args: never[]) => { calls.push(String(key)); if (!(String(key) in methods)) throw new Error("UNEXPECTED"); return methods[String(key)]!(...args); } }) as OwnerStoreRepository;
  const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { if (signedIn) req.user = { id: "owner" } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
  const app = express().use(express.json()).use("/store", makeOwnerStoreRouter(repository, auth, async paths => new Map(paths.map(path => [path, `https://example.invalid/${path}`]))));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    await run(async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/store${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json().catch(() => ({})) as Record<string, unknown> };
    }, calls);
  } finally { server.closeAllConnections(); server.close(); }
}
const op = () => ({ operationId: crypto.randomUUID() });

test("HTTP: the input is validated before any write, and a product's data cannot be sent", async () => {
  await withApi({}, async (call, calls) => {
    const id = crypto.randomUUID(), valid = { name: "Mi tienda", link: "mi-tienda", template: "TECH" };
    for (const [method, path, body] of [
      ["POST", "/", { ...op(), ...valid, link: "Mi Tienda" }], ["POST", "/", { ...op(), ...valid, link: "mi--tienda" }], ["POST", "/", { ...op(), ...valid, link: "ab" }], ["POST", "/", { ...op(), ...valid, name: "  " }],
      ["POST", "/", { ...op(), ...valid, whatsappPhone: "3001234567" }], ["POST", "/", { ...op(), ...valid, template: "OTRA" }], ["POST", "/", { ...op(), ...valid, active: true }], ["POST", "/", valid],
      ["PUT", "/publication", { ...op() }], ["PUT", "/featured", { ...op(), productId: id, featured: true, price: "1" }], ["PUT", "/featured", { ...op(), productId: "x", featured: true }],
      ["PUT", "/categories", { ...op(), categories: [] }], ["PUT", "/categories", { ...op(), categories: [{ id, hidden: true }, { id, hidden: false }] }], ["PUT", "/categories", { ...op(), categories: [{ id, hidden: true, name: "Otra" }] }],
      ["GET", "/products?filter=raro"], ["GET", "/products?userId=x"], ["GET", "/link?link=A"],
    ] as [string, string, object?][]) {
      const reply = await call(method, path, body);
      assert.deepEqual([reply.status, reply.body.error, reply.body.message], [400, "INVALID_STORE_INPUT", "Revisa los datos de la tienda."], `${method} ${path} ${JSON.stringify(body)}`);
    }
    assert.equal(calls.length, 0);
  });
  await withApi({}, async (call, calls) => { assert.equal((await call("GET", "/")).status, 401); assert.equal(calls.length, 0); }, false);
});

test("HTTP: the answers are never cached, the logo goes signed and every error has its message in Spanish", async () => {
  await withApi({ store: () => ({ store }) }, async call => {
    const reply = await call("GET", "/");
    assert.deepEqual([reply.status, reply.cache, reply.body], [200, "private, no-store", { result: { store: { ...store, logoUrl: "https://example.invalid/s/logo.png" } } }]);
  });
  const known = (code: string, details?: Record<string, unknown>) => () => { throw new InventoryV2Error(code, details); };
  const race = (target: string[]) => () => { throw new Prisma.PrismaClientKnownRequestError("secreto", { code: "P2002", clientVersion: "6", meta: { target } }); };
  const create = { ...op(), name: "Mi tienda", link: "mi-tienda", template: "TECH" };
  for (const [work, status, error, message] of [
    [known("STORE_EXISTS"), 409, "STORE_EXISTS", "Ya tienes una tienda. Cada cuenta tiene una sola."], [known("STORE_LINK_TAKEN"), 409, "STORE_LINK_TAKEN", "Ese enlace ya está en uso. Elige otro."],
    [race(["publicId"]), 409, "STORE_LINK_TAKEN", "Ese enlace ya está en uso. Elige otro."], [race(["userId"]), 409, "STORE_EXISTS", "Ya tienes una tienda. Cada cuenta tiene una sola."],
    [known("STORE_INCOMPLETE", { missing: ["NAME", "WHATSAPP"] }), 409, "STORE_INCOMPLETE", "Para publicar la tienda falta el nombre y el WhatsApp."],
    [() => { throw new Error("secreto"); }, 500, "STORE_UNAVAILABLE", "No se pudo completar la operación de la tienda. Puedes reintentar."],
  ] as [() => never, number, string, string][]) await withApi({ create: work }, async call => {
    const reply = await call("POST", "/", create);
    assert.deepEqual([reply.status, reply.body.error, reply.body.message], [status, error, message]);
  });
});
