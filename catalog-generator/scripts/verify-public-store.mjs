import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import { VARIANT_CART, parsePublicCart, reconcilePublicCart, serializePublicCart, setPublicCartQuantity } from "../lib/public-cart.mjs";
import { isConfirmedCartQuote } from "../lib/public-cart-quote.mjs";

// C-4: the store read from the inventory becomes the catalog that the templates already know.
const require = createRequire(import.meta.url), previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
try {
  const { normalizePublicCatalog } = require("../lib/public-catalog-data.ts");
  const { asksNewQuote, initialVariant, isStoreProductId, normalizeStoreBusiness, normalizeStoreProduct, requestStoreQuote, variantText } = require("../lib/public-store.ts");
  const { matchesStoreSearch, searchVariants } = require("../lib/public-search.ts");
  const { publicWhatsAppHref } = require("../lib/public-whatsapp.ts");
  const image = { id: "i", url: "https://example.invalid/i.png", alt: null }, category = { id: "otros", name: "Otros" };
  const product = (n, change = {}) => ({ id: id(n), name: `Referencia ${n}`, brand: null, description: null, category, images: [image], featured: false, price: { min: "40000", max: "60000", listPrice: "50000", offerEndsOn: "2026-12-10" }, hasOffer: true, availability: "LOW", variantCount: 2, variantId: null, ...change });
  const business = { source: "INVENTORY", publicId: "demo", name: "Demo", slug: "demo", template: "TECH", themePreset: null, layoutPreset: null };
  for (const key of ["description", "logoUrl", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl"]) business[key] = null;
  const banner = (linkValue, position) => ({ id: `b${position}`, title: "Anuncio", subtitle: null, imageUrl: image.url, linkType: "PRODUCT", linkValue, position });
  const raw = { ...business, categories: [category], products: [1, 2, 3, 4].map(n => product(n)), featuredProductIds: [id(3), id(1), id(2), id(99)], banners: [banner(id(1), 0), banner(id(99), 1)] };

  const store = normalizePublicCatalog(raw);
  assert.deepEqual(store.categories, [{ ...category, slug: "otros", imageUrl: null, position: 0 }]);
  const card = store.products[0];
  assert.deepEqual([card.slug, card.price, card.regularPrice, card.discountPercent, card.priceFrom, card.hasOffer, card.offerEndsOn, card.availability, card.variantId], [id(1), 40000, 50000, 20, true, true, "2026-12-10", "LOW", null]);
  assert.deepEqual(store.featuredProducts.map(item => item.id), [id(3), id(1), id(2)]); assert.deepEqual(store.banners.map(item => item.id), ["b0"]);
  const single = normalizePublicCatalog({ ...raw, products: [product(1, { price: { min: "1000", max: "1000", listPrice: null, offerEndsOn: null }, hasOffer: false, variantId: id(7) })] }).products[0];
  assert.deepEqual([single.priceFrom, single.regularPrice, single.discountPercent, single.variantId], [false, null, null, id(7)]);
  // C-6: the search reads the labels of the variants shown; never what the API does not send (SKU, barcode) even if it came.
  const marble = normalizePublicCatalog({ ...raw, products: [product(1, { name: "Forro iPhone 13", brand: "Genérica", variantLabels: ["Mármol negro", "Rojo"], sku: "FORRO-MN", barcode: "7701234567890", searchKey: "clave" })] }).products[0];
  assert.deepEqual(["marmol", "MÁRMOL", "forro rojo", "generica", "", "azul", "FORRO-MN", "7701234567890", "clave", "forro azul"].map(query => matchesStoreSearch(marble, query)), [true, true, true, true, true, false, false, false, false, false]);
  // I-10: also by the names and aliases of the models its variants fit (and with their brand, as the API sends them); never by the SKU.
  const fits = normalizePublicCatalog({ ...raw, products: [product(1, { name: "Forro Samsung A36", brand: "Genérica", variantLabels: ["Negro"], modelNames: ["Galaxy A37", "A37"], sku: "FOR-A36-NEGRO" })] }).products[0];
  assert.deepEqual(["A37", "a37", "galaxy a37", "forro a37", "A36", "FOR-A36-NEGRO", "a38"].map(query => matchesStoreSearch(fits, query)), [true, true, true, true, true, false, false]);
  // The brand and the model («Samsung A37»): the API sends the names also with the brand before them (only verified models).
  const branded = normalizePublicCatalog({ ...raw, products: [product(1, { name: "Forro A36", brand: "Genérica", variantLabels: [], modelNames: ["Galaxy A37", "A37", "Samsung Galaxy A37", "Samsung A37"] })] }).products[0];
  assert.deepEqual(["Samsung A37", "samsung galaxy a37", "motorola a37"].map(query => matchesStoreSearch(branded, query)), [true, true, false]);
  assert.deepEqual([card.modelNames, matchesStoreSearch(card, "A37")], [[], false], "an API before I-10 sends no models");
  assert.deepEqual(card.variantLabels, [], "an API before C-6 sends no labels"); assert.equal(matchesStoreSearch(card, "referencia 1"), true);
  for (const bad of [{ ...raw, products: [product(1, { price: 1000 })] }, { ...raw, products: [product(1, { availability: "5" })] }, { ...raw, categories: null }, { ...raw, template: "X" }]) assert.equal(normalizePublicCatalog(bad), null);
  assert.deepEqual([normalizeStoreBusiness(business).products, normalizeStoreBusiness({ ...business, source: undefined })], [[], null]);

  const variant = (n, change = {}) => ({ id: id(n), label: `Color ${n}`, images: [image], price: "40000", listPrice: null, offerEndsOn: null, availability: "AVAILABLE", ...change });
  const detail = normalizeStoreProduct({ ...product(1), variants: [variant(10, { availability: "OUT" }), variant(11, { label: null, price: "45000", listPrice: "50000", offerEndsOn: "2026-12-10" })] });
  assert.equal(initialVariant(detail.variants).id, id(11)); assert.equal(initialVariant([detail.variants[0]]).id, id(10));
  assert.deepEqual([variantText(detail.variants, id(10)), variantText(detail.variants, id(11)), detail.variants[1].discountPercent], ["Color 10", "Opción 2", 10]);
  // I-10: «También sirve para» per variant; [] with an API before it.
  assert.deepEqual(detail.variants.map(item => item.compatibleModels), [[], []]);
  const withModels = normalizeStoreProduct({ ...product(1), variants: [variant(12, { compatibleModels: ["Galaxy A37", 7, "A57"] })] });
  assert.deepEqual(withModels.variants[0].compatibleModels, ["Galaxy A37", "A57"]);
  // C-9b: each model with its names, aliases and brand. An API before it sends only the names.
  assert.deepEqual(withModels.variants[0].modelLabels, [{ name: "Galaxy A37", labels: ["Galaxy A37"] }, { name: "A57", labels: ["A57"] }]);
  const labelled = normalizeStoreProduct({ ...product(1), variants: [variant(13, { label: "Galaxy A36", compatibleModels: ["Galaxy A37", "Redmi 12"], sku: "FOR-A36", modelLabels: [{ name: "Galaxy A37", labels: ["Galaxy A37", "A37", 7, "Samsung Galaxy A37", "Samsung A37"], sku: "FOR-A37" }, { name: "Redmi 12", labels: ["Redmi 12", "Xiaomi Redmi 12"] }, { labels: ["X"] }, "A58"] })] }).variants;
  assert.deepEqual(labelled[0].modelLabels, [{ name: "Galaxy A37", labels: ["Galaxy A37", "A37", "Samsung Galaxy A37", "Samsung A37"] }, { name: "Redmi 12", labels: ["Redmi 12", "Xiaomi Redmi 12"] }]);
  for (const [query, fits] of [["Samsung A37", ["Galaxy A37"]], ["samsung-a37", ["Galaxy A37"]], ["Galaxy A37", ["Galaxy A37"]], ["xiaomi 12", ["Redmi 12"]], ["galaxy a36", []]]) assert.deepEqual(searchVariants(labelled, query).found.map(row => row.fits), [fits], query);
  for (const query of ["Samsung 12", "Xiaomi A37", "FOR-A36", "FOR-A37"]) assert.deepEqual(searchVariants(labelled, query).found, [], query);
  assert.equal(normalizeStoreProduct({ ...product(1), variants: [] }), null);

  // C-9: the search of the selector, in the label shown, without accents, capitals, spaces nor hyphens; the sold-out ones last.
  const labels = ["Redmi Note 13", "Redmi Note 13 Pro", "Moto G-54", "Camón 20", "Galaxy S23+", null, "Galaxy A36"];
  const many = normalizeStoreProduct({ ...product(1), variants: labels.map((label, n) => variant(20 + n, { label, availability: n === 0 ? "OUT" : "AVAILABLE", compatibleModels: n === 6 ? ["Galaxy A37", "A57"] : n === 1 ? ["Galaxy A13"] : [] })) }).variants;
  const find = query => searchVariants(many, query).found.map(({ variant: { id: key }, fits }) => [variantText(many, key), ...fits].join(" > "));
  assert.deepEqual(find("note13"), ["Redmi Note 13 Pro", "Redmi Note 13"]);
  for (const query of ["NOTE 13 pro", "note-13-pro", "redmi pro"]) assert.deepEqual(find(query), ["Redmi Note 13 Pro"], query);
  assert.deepEqual([find("g54"), find("G 54"), find("camon"), find("CAMÓN20"), find("s23+"), find("opción 6"), find("s30")], [["Moto G-54"], ["Moto G-54"], ["Camón 20"], ["Camón 20"], ["Galaxy S23+"], ["Opción 6"], []]);
  for (const query of ["", "  ", "-"]) assert.deepEqual([searchVariants(many, query).searching, find(query).length, find(query).at(-1)], [false, 7, "Redmi Note 13"]);
  // I-10: also by the models it fits, and it says which; not when the label already matches, nor with words of two texts.
  assert.deepEqual([find("a37"), find("GALAXY-A37"), find("a36"), find("galaxy"), find("redmi a13")], [["Galaxy A36 > Galaxy A37"], ["Galaxy A36 > Galaxy A37"], ["Galaxy A36"], ["Galaxy S23+", "Galaxy A36", "Redmi Note 13 Pro > Galaxy A13"], []]);
  assert.equal(publicWhatsAppHref("+57 300 000 0000", "Hola «s30» & más"), `https://wa.me/573000000000?text=${encodeURIComponent("Hola «s30» & más")}`);
  assert.equal(publicWhatsAppHref(null, "Hola"), null);
  assert.deepEqual([isStoreProductId(id(1)), isStoreProductId("forro-iphone-13")], [true, false]);

  // Each store reads only its own cart.
  const legacy = JSON.stringify({ version: 2, items: { [id(1)]: { quantity: 2, unitPrice: 100 } } }), oldest = JSON.stringify({ [id(1)]: 2 });
  for (const other of [legacy, oldest]) assert.deepEqual(parsePublicCart(other, VARIANT_CART), { version: 3, items: {} });
  const cart = setPublicCartQuantity(parsePublicCart(null, VARIANT_CART), { id: id(10), price: 50000 }, 2);
  assert.deepEqual([parsePublicCart(serializePublicCart(cart), VARIANT_CART), parsePublicCart(serializePublicCart(cart)).items], [cart, {}]);

  // The quote: the variant as a line, the price that changed and what is not in the store.
  const items = [{ productId: id(10), quantity: 2 }, { productId: id(20), quantity: 1 }], asked = [];
  const line = (n, quantity) => ({ inventoryItemId: id(n), quantity, priceChanged: false, subtotal: "0", variant: { ...variant(n, { label: "Mármol" }), productId: id(1), name: "Forro · Mármol", category } });
  const { quote, products } = await requestStoreQuote(async body => {
    asked.push(body.items.map(item => item.inventoryItemId));
    if (body.items.length > 1) throw Object.assign(new Error("404"), { code: "VARIANT_NOT_FOUND", details: { inventoryItemIds: [id(20)] } });
    return { quote: { lines: [line(10, 2)] } };
  }, items);
  assert.deepEqual(asked, [[id(10), id(20)], [id(10)]]);
  assert.deepEqual([quote.available, quote.lines.map(row => row.product?.name ?? null), products.map(row => [row.id, row.slug, row.price])], [false, ["Forro · Mármol", null], [[id(10), id(1), 40000]]]);
  assert.equal(reconcilePublicCart(cart, products).hasPriceChanges, true);
  const ok = await requestStoreQuote(async () => ({ quote: { lines: [line(10, 2)] } }), items.slice(0, 1));
  assert.deepEqual([isConfirmedCartQuote(ok.quote, ok.quote.token, items.slice(0, 1)), isConfirmedCartQuote(ok.quote, quote.token, items.slice(0, 1))], [true, false]);
  for (const answer of [null, { lines: [] }, { lines: [{ ...line(10, 3) }] }, { lines: [line(11, 2)] }]) await assert.rejects(requestStoreQuote(async () => ({ quote: answer }), items.slice(0, 1)), /No se pudo validar/);
  await assert.rejects(requestStoreQuote(async () => { throw new Error("red"); }, items), /red/);
  assert.deepEqual(["PRICE_CHANGED", "VARIANT_UNAVAILABLE", "QUOTE_CHANGED", "STORE_UPDATED", undefined].map(asksNewQuote), [true, true, true, false, false]);
  console.log("PASS store from the inventory: cards, variants, offers, separate carts and quotes by variant");
} finally { if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"]; }
