import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { makePublicStoreController } from "../controllers/public-store.controller";
import { createPublicOrder } from "../repositories/order.repository";
import { createPublicOrderSchema, storeQuoteSchema } from "../schemas/order.schema";
import { toDbDate } from "./expense-dates";
import { bestAvailability, publicAvailability } from "./public-availability";
import { ownerStoreRow } from "./owner-store";
import { productPage, productPaths, resolveVariantCart, StoreCartError, storePage, storePaths, variantLabel, variantOrder, type CartVariant, type StoreCatalog, type StoreReferenceWithVariants, type StoreVariant } from "./public-store";
import { eligibleVariants, storeState, variantExclusions } from "./store-eligibility";

const DAY = "2026-12-07";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const image = (id: string) => ({ id, storagePath: `owner/inventory/${id}.webp`, alt: null });
const terms = (price: bigint, offer?: [bigint, string, string]) => ({ unitSalePrice: price, offerPrice: offer?.[0] ?? null, offerStartsOn: offer ? toDbDate(offer[1]) : null, offerEndsOn: offer ? toDbDate(offer[2]) : null });
const variant = (id: string, change: Partial<StoreVariant> = {}): StoreVariant => ({
  id, condition: "NEW", stock: 10, minimumStock: 0, archivedAt: null, attribute1Name: null, attribute1Value: null, attribute2Name: null, attribute2Value: null, attribute3Name: null, attribute3Value: null,
  commercialTerms: terms(50_000n), images: [image(`photo-${id}`)], ...change,
});
const reference = (id: string, change: Partial<StoreReferenceWithVariants> = {}): StoreReferenceWithVariants => ({
  id, name: `Referencia ${id}`, brand: null, description: null, kind: "QUANTITY", status: "ACTIVE", storeHidden: false, internalUse: false, featuredAt: null, category: null, images: [],
  variants: [variant(`${id}-v`)], ...change,
});
const category = (id: string, position: number, setting?: { hidden: boolean; position: number }) => ({ id, name: `Categoría ${id}`, position, storeSettings: setting ? [setting] : [] });
const catalog = (change: Partial<StoreCatalog> = {}): StoreCatalog => ({
  id: "catalog", userId: "owner", publicId: "public", name: "Tienda", slug: "tienda", description: null, logoUrl: null, whatsappPhone: "+573000000000", whatsappMessage: null, phone: null, address: null,
  businessHours: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, email: null, mapUrl: null, template: "TECH", themePreset: null, layoutPreset: null, designTemplate: null, brand: null, brandVersion: 0, banners: [], ...change,
});
const url = (path: string) => `https://example.invalid/${path}`;

test("eligibility: each reason leaves the variant out, and all of them are told", () => {
  const ok = reference("ok");
  assert.deepEqual(variantExclusions(ok, ok.variants[0]!), []);
  const cases: [string, Partial<StoreReferenceWithVariants>, Partial<StoreVariant>][] = [
    ["ARCHIVED", { status: "ARCHIVED" }, {}],
    ["HIDDEN", { storeHidden: true }, {}],
    ["SERVICE", { kind: "SERVICE" }, {}],
    ["CATEGORY_HIDDEN", { category: category("c", 0, { hidden: true, position: 0 }) }, {}],
    ["NO_PRICE", {}, { commercialTerms: null }],
    ["NO_PRICE", {}, { commercialTerms: terms(0n) }],
    ["NO_PHOTO", {}, { images: [] }],
  ];
  for (const [reason, referenceChange, variantChange] of cases) {
    const row = reference("r", { ...referenceChange, variants: [variant("v", variantChange)] });
    assert.deepEqual(variantExclusions(row, row.variants[0]!), [reason]);
    assert.deepEqual(eligibleVariants(row), []);
    assert.equal(productPage(row, DAY, url), null);
  }
  const everything = reference("r", { status: "ARCHIVED", storeHidden: true, kind: "SERVICE", category: category("c", 0, { hidden: true, position: 0 }) });
  assert.deepEqual(variantExclusions(everything, variant("v", { commercialTerms: null, images: [] })), ["ARCHIVED", "HIDDEN", "SERVICE", "CATEGORY_HIDDEN", "NO_PRICE", "NO_PHOTO"]);
});

test("C-5, what the owner reads: one eligible variant is enough; without any, every reason once", () => {
  const good = variant("good"), noPrice = variant("no-price", { commercialTerms: null }), noPhoto = variant("no-photo", { images: [] });
  const mixed = storeState(reference("r", { variants: [good, noPrice] }));
  assert.deepEqual(mixed.store, { visible: true, reasons: [] });
  assert.deepEqual([mixed.variants.get("good"), mixed.variants.get("no-price")], [{ eligible: true, reasons: [] }, { eligible: false, reasons: ["NO_PRICE"] }]);
  assert.deepEqual(storeState(reference("r", { variants: [noPrice, noPhoto] })).store, { visible: false, reasons: ["NO_PRICE", "NO_PHOTO"] });
  assert.deepEqual(storeState({ ...reference("r", { variants: [good] }), internalUse: true }).store, { visible: false, reasons: ["INTERNAL_USE"] }); // F4-3: a spare part with price and photo
  assert.deepEqual(storeState(reference("r", { storeHidden: true, variants: [good, noPhoto] })).store, { visible: false, reasons: ["HIDDEN", "NO_PHOTO"] });
  assert.deepEqual(storeState(reference("r", { storeHidden: true, variants: [] })).store, { visible: false, reasons: ["HIDDEN"] });
});

test("eligibility: a general photo (I-8a) is enough, a variant without stock stays and a visible category does not hide", () => {
  const row = reference("r", { images: [image("main")], category: category("c", 0, { hidden: false, position: 3 }), variants: [variant("photo"), variant("no-photo", { images: [] }), variant("no-price", { commercialTerms: null }), variant("out", { stock: 0 })] });
  assert.deepEqual(eligibleVariants(row).map(item => item.id), ["photo", "no-photo", "out"]);
  const page = productPage(row, DAY, url)!;
  assert.deepEqual(page.variants.map(item => item.images.map(photo => photo.id)), [["photo-photo"], ["main"], ["photo-out"]]);
  assert.deepEqual(page.images.map(photo => photo.id), ["main"]);
});

test("public stock: 0 is OUT; up to the minimum, or 2 without one, is LOW", () => {
  for (const [stock, minimum, expected] of [
    [0, 0, "OUT"], [-1, 0, "OUT"], [1, 0, "LOW"], [2, 0, "LOW"], [3, 0, "AVAILABLE"],
    [0, 5, "OUT"], [4, 5, "LOW"], [5, 5, "LOW"], [6, 5, "AVAILABLE"],
    [1, 1, "LOW"], [2, 1, "AVAILABLE"],
  ] as const) assert.equal(publicAvailability(stock, minimum), expected, `stock ${stock}, mínimo ${minimum}`);
});

test("the card shows the best state of its variants", () => {
  assert.equal(bestAvailability(["OUT", "LOW", "AVAILABLE"]), "AVAILABLE");
  assert.equal(bestAvailability(["OUT", "LOW"]), "LOW");
  assert.equal(bestAvailability(["OUT", "OUT"]), "OUT");
  // A variant that is not in the store does not count.
  const row = reference("r", { variants: [variant("a", { stock: 0 }), variant("b", { stock: 1 }), variant("c", { stock: 99, commercialTerms: null })] });
  assert.equal(productPage(row, DAY, url)!.availability, "LOW");
});

test("the label has the values of the attributes and the condition, unless it is new", () => {
  assert.equal(variantLabel(variant("v")), null);
  assert.equal(variantLabel(variant("v", { attribute1Name: "Diseño", attribute1Value: "Mármol negro" })), "Mármol negro");
  assert.equal(variantLabel(variant("v", { attribute1Name: "Color", attribute1Value: "Negro", condition: "REFURBISHED" })), "Negro · Reacondicionado");
  assert.equal(variantLabel(variant("v", { condition: "USED" })), "Usado");
});

test("prices: the range, the list price only with an offer of today and its last day", () => {
  const row = reference("r", { variants: [variant("plain"), variant("offer", { commercialTerms: terms(45_000n, [40_000n, DAY, "2026-12-10"]) }), variant("paused", { commercialTerms: terms(42_000n, [42_000n, DAY, DAY]) })] });
  const page = productPage(row, DAY, url)!;
  assert.deepEqual(page.price, { min: "40000", max: "50000", listPrice: "45000", offerEndsOn: "2026-12-10" });
  assert.equal(page.hasOffer, true);
  assert.deepEqual(page.variants.map(({ price, listPrice, offerEndsOn }) => [price, listPrice, offerEndsOn]), [["50000", null, null], ["40000", "45000", "2026-12-10"], ["42000", null, null]]);
  const later = productPage(row, "2026-12-11", url)!;
  assert.deepEqual([later.price, later.hasOffer], [{ min: "42000", max: "50000", listPrice: null, offerEndsOn: null }, false]);
  // The offer is on another variant than the cheapest: the card has no price to strike.
  const dear = productPage(reference("d", { variants: [variant("cheap", { commercialTerms: terms(10_000n) }), variant("offer", { commercialTerms: terms(45_000n, [40_000n, DAY, DAY]) })] }), DAY, url)!;
  assert.deepEqual([dear.price.listPrice, dear.hasOffer, dear.variantCount, dear.variantId], [null, true, 2, null]);
});

test("store: categories in the order of the store with «Otros» last, highlights by date and broken banners left out", () => {
  const at = (day: number) => new Date(Date.UTC(2026, 11, day));
  const rows = [
    reference("1", { featuredAt: at(1) }), reference("2", { featuredAt: at(6), category: category("late", 0, { hidden: false, position: 9 }) }),
    reference("3", { featuredAt: at(3), category: category("second", 2) }), reference("4", { featuredAt: at(4), category: category("first", 1) }),
    reference("5", { featuredAt: at(5) }), reference("6", { featuredAt: at(2) }), reference("7", { featuredAt: at(7), variants: [variant("x", { images: [] })] }),
  ];
  const banner = (id: string, linkType: "PRODUCT" | "CATEGORY", linkValue: string, position: number) => ({ id, imagePath: `${id}.webp`, title: id, subtitle: null, linkType, linkValue, position });
  const page = storePage(catalog({ banners: [banner("good", "PRODUCT", "1", 0), banner("out-of-store", "PRODUCT", "7", 1), banner("category", "CATEGORY", "first", 2)] }), rows, DAY, url);
  assert.deepEqual(page.categories, [{ id: "first", name: "Categoría first" }, { id: "second", name: "Categoría second" }, { id: "late", name: "Categoría late" }, { id: "otros", name: "Otros" }]);
  assert.deepEqual(page.products.map(product => product.id), ["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(page.products[0]!.category, { id: "otros", name: "Otros" });
  assert.deepEqual(page.featuredProductIds, ["2", "5", "4", "3", "6"]);
  assert.deepEqual(page.banners.map(item => item.id), ["good", "category"]);
  assert.deepEqual(storePage(catalog(), rows.slice(0, 2), DAY, url).featuredProductIds, [], "fewer than 3 are not shown");
});

// ---- Whitelist ----

/** Columns that must never reach a buyer, with values that can be recognised in the text of the answer. */
const PRIVATE = { sku: "SKU-PRIVADO", barcode: "7701234567890", imei: "356938035643809", referenceUnitCost: 31_313n, supplier: "Proveedor privado", damagedStock: 424_242, atSupplierStock: 434_343, searchKey: "clave-privada", warrantyDays: 717, storagePath: undefined };
const STOCK = 987_654, MINIMUM = 13_579;
const ANSWER_KEYS = {
  store: ["source", "publicId", "name", "slug", "description", "logoUrl", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "template", "themePreset", "layoutPreset"],
  product: ["id", "name", "brand", "description", "category", "images", "featured", "price", "hasOffer", "availability", "variantCount", "variantLabels", "modelNames", "variantId"],
  variant: ["id", "label", "images", "price", "listPrice", "offerEndsOn", "availability", "compatibleModels", "modelLabels"],
  line: ["inventoryItemId", "quantity", "priceChanged", "subtotal", "variant"],
};
const sameKeys = (value: object, keys: string[]) => assert.deepEqual(Object.keys(value).sort(), [...keys].sort());

/** The rows carry every private column, as if a query selected too much. */
const dirty = () => {
  const item = { ...variant(uuid(1), { stock: STOCK, minimumStock: MINIMUM, commercialTerms: { ...terms(50_000n, [40_000n, DAY, DAY]), referenceUnitCost: PRIVATE.referenceUnitCost } as never }), ...PRIVATE, units: [{ imei: PRIVATE.imei }],
    // I-10: a compatible model as if the query brought its id, brand and status: only its names reach the store.
    compatibleModels: [{ name: "Galaxy A37", labels: ["Galaxy A37", "A37"], modelId: "modelo-privado", brand: "marca-privada", status: "PENDING" }] as never };
  const row = { ...reference(uuid(2), { featuredAt: new Date(), category: category("c", 0), variants: [item] }), ...PRIVATE, ownerId: "owner-privado" };
  return { item, row, catalog: { ...catalog({ logoUrl: "logo.webp", banners: [{ id: "b", imagePath: "banner.webp", title: "Banner", subtitle: null, linkType: "PRODUCT", linkValue: uuid(2), position: 0 }] }), quotationTerms: "privado" } as StoreCatalog };
};
async function withStore(work: (call: (path: string, body?: object) => Promise<{ status: number; text: string; body: any }>) => Promise<void>) {
  const rows = dirty();
  const controller = makePublicStoreController({
    catalog: (async (publicId: string) => publicId === "public" ? rows.catalog : null) as never,
    references: (async () => [rows.row]) as never,
    reference: (async (_owner: string, id: string) => id === rows.row.id ? rows.row : null) as never,
    design: (async () => { throw new Error("only a store with its own brand reads the sales"); }) as never,
    quote: (async (_publicId: string, items: never, day: string) => resolveVariantCart(items, [{ ...rows.item, product: rows.row }] as CartVariant[], day)) as never,
    signAll: async paths => new Map(paths.map((path, index) => [path, `https://example.invalid/signed-${index}`])),
    signThumbnails: async paths => new Map(paths.map((path, index) => [path, `https://example.invalid/small-${index}`])),
    today: () => DAY,
  });
  const app = express(); app.use(express.json());
  app.get("/:publicId", controller.store); app.get("/:publicId/products/:productId", controller.product); app.post("/:publicId/quote", controller.quote);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    await work(async (path, body) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
      const text = await response.text();
      return { status: response.status, text, body: JSON.parse(text) };
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test("whitelist: no public answer has a cost, SKU, barcode, IMEI, supplier, bucket or number of stock", async () => {
  await withStore(async call => {
    const line = { inventoryItemId: uuid(1), quantity: 3 };
    const answers = {
      store: await call("/public"), business: await call("/public?view=store"), product: await call(`/public/products/${uuid(2)}`),
      quote: await call("/public/quote", { items: [line] }), changed: await call("/public/quote", { items: [{ ...line, unitPrice: "50000" }] }),
    };
    assert.deepEqual(Object.values(answers).map(answer => answer.status), [200, 200, 200, 200, 409]);
    const secrets = [...Object.values(PRIVATE), STOCK, MINIMUM, "owner-privado", "privado", "modelo-privado", "marca-privada", "PENDING"].filter(value => value !== undefined).map(String);
    for (const [name, { text }] of Object.entries(answers)) {
      for (const secret of secrets) assert.ok(!text.includes(secret), `${name}: ${secret}`);
      // `available` and `availability` are states, not numbers.
      for (const key of ["stock", "minimumStock", "cost", "sku", "barcode", "imei", "supplier", "storagePath", "ownerId", "userId"]) assert.ok(!new RegExp(`"[^"]*${key}[^"]*":`, "i").test(text), `${name}: ${key}`);
    }
    const { categories, products, featuredProductIds, banners, ...business } = answers.store.body.catalog;
    sameKeys(business, ANSWER_KEYS.store); sameKeys(answers.business.body.catalog, ANSWER_KEYS.store); sameKeys(answers.product.body.catalog, ANSWER_KEYS.store);
    assert.deepEqual([categories, featuredProductIds, products.length], [[{ id: "c", name: "Categoría c" }], [], 1]);
    sameKeys(products[0], ANSWER_KEYS.product); sameKeys(banners[0], ["id", "title", "subtitle", "linkType", "linkValue", "position", "imageUrl"]);
    sameKeys(answers.product.body.product, [...ANSWER_KEYS.product, "variants"]); sameKeys(answers.product.body.product.variants[0], ANSWER_KEYS.variant);
    // I-10: the store searches by the names and aliases of the compatible models and shows the canonical ones.
    assert.deepEqual([products[0].modelNames, answers.product.body.product.variants[0].compatibleModels], [["Galaxy A37", "A37"], ["Galaxy A37"]]);
    assert.deepEqual(answers.product.body.product.variants[0].modelLabels, [{ name: "Galaxy A37", labels: ["Galaxy A37", "A37"] }], "C-9b: only the names, one model at a time");
    for (const { quote } of [answers.quote.body, answers.changed.body]) {
      sameKeys(quote, ["available", "priceChanged", "total", "lines"]); sameKeys(quote.lines[0], ANSWER_KEYS.line);
      sameKeys(quote.lines[0].variant, [...ANSWER_KEYS.variant, "productId", "name", "category"]);
    }
  });
});

test("P-1: only the photos of the product page are large; cards, cart and logo use the thumbnail", async () => {
  await withStore(async call => {
    const store = (await call("/public")).body.catalog, page = (await call(`/public/products/${uuid(2)}`)).body;
    const cart = (await call("/public/quote", { items: [{ inventoryItemId: uuid(1), quantity: 1 }] })).body.quote.lines[0].variant;
    const small = /\/small-\d+$/, large = /\/signed-\d+$/;
    assert.match(store.logoUrl, small);
    for (const image of [...store.products[0].images, ...cart.images]) { assert.match(image.url, small); assert.equal(image.thumbUrl, undefined); }
    const photos = page.product.variants[0].images;
    assert.ok(photos.length > 0);
    for (const image of photos) { assert.match(image.url, large); assert.match(image.thumbUrl, small); }
  });
});

test("HTTP: a product or store that is not there is a 404, and the quote tells the new price in Spanish", async () => {
  await withStore(async call => {
    assert.equal((await call("/other")).status, 404);
    assert.equal((await call(`/public/products/${uuid(9)}`)).status, 404);
    const line = { inventoryItemId: uuid(1), quantity: 2 };
    const same = await call("/public/quote", { items: [{ ...line, unitPrice: "40000" }] });
    assert.deepEqual([same.status, same.body.quote.total, same.body.quote.priceChanged], [200, "80000", false]);
    const changed = await call("/public/quote", { items: [{ ...line, unitPrice: "50000" }] });
    assert.deepEqual([changed.status, changed.body.code, changed.body.quote.lines[0].variant.price, changed.body.quote.lines[0].priceChanged], [409, "PRICE_CHANGED", "40000", true]);
    assert.match(changed.body.message, /^El precio de uno o más productos cambió/);
    const unknown = await call("/public/quote", { items: [line, { inventoryItemId: uuid(8), quantity: 1 }] });
    assert.deepEqual([unknown.status, unknown.body.code, unknown.body.inventoryItemIds], [404, "VARIANT_NOT_FOUND", [uuid(8)]]);
    const old = await call("/public/quote", { items: [{ productId: uuid(1), quantity: 1 }] });
    assert.deepEqual([old.status, old.body.code], [409, "STORE_UPDATED"]);
    assert.equal((await call("/public/quote", { items: [] })).status, 400);
  });
});

test("C-6: the list brings the labels of the variants it shows, each once, for the search of the store", () => {
  const colour = (id: string, value: string, change: Partial<StoreVariant> = {}) => variant(id, { attribute1Name: "Diseño", attribute1Value: value, ...change });
  const page = storePage(catalog(), [reference("r", { variants: [colour("a", "Mármol negro"), colour("b", "Mármol negro"), colour("c", "Rosa", { condition: "USED" }), colour("d", "Sin foto", { images: [] }), variant("e")] })], DAY, url);
  assert.deepEqual(page.products[0]!.variantLabels, ["Mármol negro", "Rosa · Usado"]);
});

// ---- Orders ----

const cartVariant = (id: string, change: Partial<StoreVariant> = {}, referenceChange: Partial<StoreReferenceWithVariants> = {}): CartVariant => ({ ...variant(id, change), product: reference(`ref-${id}`, { name: "Forro iPhone 13", ...referenceChange }) });
const rejects = (work: () => unknown, code: string, status: number) => assert.throws(work, (error: unknown) => error instanceof StoreCartError && error.code === code && error.status === status);

test("order lines: the variant, its name, the offer and the amounts in BigInt; without stock they can be ordered", () => {
  const rows = [cartVariant("a", { stock: 0, attribute1Name: "Diseño", attribute1Value: "Mármol", commercialTerms: terms(45_000n, [40_000n, DAY, DAY]) }), cartVariant("b", { commercialTerms: terms(3_000_000_000n) })];
  const order = variantOrder(resolveVariantCart([{ inventoryItemId: "a", quantity: 2, unitPrice: "40000" }, { inventoryItemId: "b", quantity: 1, unitPrice: "3000000000" }], rows, DAY), DAY);
  assert.deepEqual(order, { total: 3_000_080_000n, items: [
    { inventoryItemId: "a", productRefId: "ref-a", variantLabel: "Mármol", productName: "Forro iPhone 13 · Mármol", quantity: 2, unitPrice: 40_000n, subtotal: 80_000n, offerApplied: true },
    { inventoryItemId: "b", productRefId: "ref-b", variantLabel: null, productName: "Forro iPhone 13", quantity: 1, unitPrice: 3_000_000_000n, subtotal: 3_000_000_000n, offerApplied: false },
  ] });
  assert.throws(() => variantOrder(resolveVariantCart([{ inventoryItemId: "c", quantity: 2, unitPrice: "9223372036854775807" }], [cartVariant("c", { commercialTerms: terms(9_223_372_036_854_775_807n) })], DAY), DAY), /ORDER_TOTAL_INVALID/);
});

test("order: an expired offer is PRICE_CHANGED with the new price; a variant out of the store is refused", () => {
  const row = cartVariant("a", { commercialTerms: terms(45_000n, [40_000n, DAY, DAY]) }), items = [{ inventoryItemId: "a", quantity: 1, unitPrice: "40000" }];
  assert.equal(variantOrder(resolveVariantCart(items, [row], DAY), DAY).total, 40_000n);
  assert.throws(() => variantOrder(resolveVariantCart(items, [row], "2026-12-08"), "2026-12-08"), (error: unknown) => error instanceof StoreCartError && error.code === "PRICE_CHANGED"
    && (error.detail.quote as { lines: { variant: { price: string } }[] }).lines[0]!.variant.price === "45000");
  for (const hidden of [cartVariant("a", {}, { storeHidden: true }), cartVariant("a", {}, { status: "ARCHIVED" }), cartVariant("a", {}, { kind: "SERVICE" }), cartVariant("a", { images: [] }), cartVariant("a", { commercialTerms: null })])
    rejects(() => variantOrder(resolveVariantCart(items, [hidden], DAY), DAY), "VARIANT_UNAVAILABLE", 409);
  rejects(() => resolveVariantCart(items, [], DAY), "VARIANT_NOT_FOUND", 404);
});

test("schemas: the order needs the price seen, as text, and no repeated variants; the quote can omit it", () => {
  const buyer = { customerName: "Ana", customerPhone: "3001234567", customerAddress: "Calle 10 # 20-30", consent: true };
  const line = { inventoryItemId: uuid(1), quantity: 1 };
  const order = (items: object[]) => createPublicOrderSchema.safeParse({ ...buyer, items }).success;
  assert.deepEqual([order([{ ...line, unitPrice: "100" }]), order([line]), order([{ ...line, unitPrice: 100 }]), order([{ ...line, unitPrice: "-1" }]), order([{ ...line, unitPrice: "1" }, { ...line, unitPrice: "1" }])], [true, false, false, false, false]);
  assert.deepEqual([storeQuoteSchema.safeParse({ items: [line] }).success, storeQuoteSchema.safeParse({ items: [line, line] }).success, storeQuoteSchema.safeParse({ items: [{ ...line, quantity: 100 }] }).success], [true, false, false]);
});

test("createPublicOrder reads only variants of the owner, saves the copy and answers the receipt before checking the source", async () => {
  const saved: Prisma.OrderCreateArgs[] = [], row = cartVariant(uuid(1));
  let receipt: object | null = null;
  const database = new Proxy(prisma, { get(_target, key) {
    if (key === "$transaction") return async (work: (tx: unknown) => unknown) => work(database);
    if (key === "$queryRaw") return async () => [];
    if (key === "catalog") return { findFirst: async () => ({ id: "catalog", userId: "owner" }) };
    if (key === "orderDeletionMarker") return { findUnique: async () => null };
    if (key === "inventoryItem") return { findMany: async (args: Prisma.InventoryItemFindManyArgs) => { assert.equal(args.where?.userId, "owner"); return [row]; } };
    if (key === "order") return { findUnique: async () => receipt, create: async (args: Prisma.OrderCreateArgs) => { saved.push(args); return { id: "order" }; } };
    throw new Error(`Unexpected ${String(key)}`);
  } });
  const buyer = { customerName: "Ana", customerPhone: "3001234567", customerAddress: "Calle 10 # 20-30", consent: true as const, idempotencyKey: "key", customerConsentVersion: "2026-10-27.v1" };
  await createPublicOrder("public", { ...buyer, items: [{ inventoryItemId: uuid(1), quantity: 2, unitPrice: "50000" }] }, database);
  assert.equal(saved[0]!.data.total, 100_000n);
  assert.equal(saved[0]!.data.customerConsentVersion, "2026-10-27.v1", "the order keeps the consent version shown");
  for (const key of ["quotationNumber", "quotationToken", "quotationIssuedAt", "quotationSellerSnapshot"])
    assert.ok(!(key in saved[0]!.data), "the quotation does not take part in the purchase transaction");
  assert.deepEqual(saved[0]!.data.items, { create: [{ inventoryItemId: uuid(1), productRefId: `ref-${uuid(1)}`, variantLabel: null, productName: "Forro iPhone 13", quantity: 2, unitPrice: 50_000n, subtotal: 100_000n, offerApplied: false }] });
  const old = { ...buyer, items: [{ productId: uuid(1), quantity: 2 }] };
  await assert.rejects(createPublicOrder("public", old, database), (error: unknown) => error instanceof StoreCartError && error.code === "STORE_UPDATED");
  receipt = { id: "before" };
  assert.deepEqual(await createPublicOrder("public", old, database), receipt, "an order created before the deployment is not asked again");
  assert.equal(saved.length, 1);
});

test("C-10: every photo a page shows is signed, also when every variant has its own", async () => {
  // The first one has no price: it is not in the store, so the card takes the photo of the next one.
  const variants = [variant("v1", { commercialTerms: null }), variant("v2", { images: [image("v2-a"), image("v2-b")] }), variant("v3")];
  for (const [images, expected] of [[[], "v2-a"], [[image("general")], "general"]] as const) {
    const row = reference("r", { images: [...images], variants }), signer = (paths: string[]) => { const known = new Set(paths); return (path: string) => known.has(path) ? `https://example.invalid/${path}` : null; };
    const url = `https://example.invalid/owner/inventory/${expected}.webp`;
    assert.deepEqual(storePage(catalog(), [row], DAY, signer(storePaths(catalog(), [row]))).products[0]!.images.map(photo => photo.url), [url], `card: ${expected}`);
    const page = productPage(row, DAY, signer(productPaths(catalog(), row)))!;
    assert.deepEqual(page.images.map(photo => photo.url), [url], `page, before choosing: ${expected}`);
    assert.deepEqual(page.variants.map(item => item.images.length), [2, 1]);
    assert.equal(ownerStoreRow(row, DAY).imagePath, `owner/inventory/${expected}.webp`, "the panel shows the same photo");
  }
});
