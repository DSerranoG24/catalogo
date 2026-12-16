// I-7: the pure helpers of the Vender grid (cards by reference, search with exact codes, categories and service prices).
import assert from "node:assert/strict";
import { applySoldGroups, chipText, groupPrice, groupServesFor, groupsFromItems, parseSellCategories, parseSellProducts, parseSellSearch, servicePrice, variantsOf } from "../lib/sell-catalog.mjs";

const product = (id, kind, variants, extra = {}) => ({ id, name: `Ref ${id}`, kind, category: { id: "cat-1", name: "Forros" }, primaryImage: { imageUrl: "https://x/p.png" }, variants, ...extra });
const v = (id, price, stock, values = [], extra = {}) => ({ id, sku: `SKU-${id}`, name: `Variante ${id}`, price, stock, minimumStock: 1, attributes: values.map(value => ({ name: "Diseño", value })), ...extra });

// Products: one card per reference, its photo, category and variants with stock and price.
const page = parseSellProducts({ result: { hasMore: true, products: [
  product("p1", "QUANTITY", [v("a", "25000", 3, ["Mármol"]), v("b", "45000", 0, ["Carbono"], { imageUrl: "https://x/b.png" })]),
  product("p2", "SERVICE", [v("s", "60000", 0)]),
  product("p3", "UNIT", [v("u", "1200000", 2, [], { condition: "USED" })]),
  product("empty", "QUANTITY", []), { id: 4 },
] } });
assert.equal(page.hasMore, true);
assert.deepEqual(page.groups.map(row => row.id), ["p1", "p2", "p3"]);
assert.equal(page.groups[0].imageUrl, "https://x/p.png");
assert.equal(page.groups[0].categoryId, "cat-1");
assert.equal(page.groups[0].variants[0].imageUrl, "https://x/p.png", "a variant without photo uses the reference's");
assert.equal(page.groups[0].variants[1].imageUrl, "https://x/b.png");
assert.equal(page.groups[0].variants[0].label, "Mármol");
assert.equal(page.groups[1].variants[0].kind, "SERVICE");
assert.throws(() => parseSellProducts({ result: {} }));

// Price range and chips (Intl uses a no-break space after «$»).
const plain = value => value?.replace(/\s/g, " ");
assert.equal(plain(groupPrice(page.groups[0])), "$ 25.000 – 45.000");
assert.equal(plain(groupPrice(page.groups[1])), "$ 60.000");
assert.equal(groupPrice({ variants: [{ price: null }] }), null);
assert.match(plain(groupPrice({ variants: [{ price: "1200000" }, { price: "1500000" }] })), /^\$ 1,2 – 1,5 M$/);
assert.equal(chipText(page.groups[0].variants[0]), "Mármol");
assert.equal(chipText(page.groups[2].variants[0]), "Variante u · Usado", "a used phone says so");

// Search: exact code (SKU, barcode or IMEI) and the matching references.
const found = parseSellSearch({ result: { exact: { productId: "p3", variantId: "u", matchedBy: "IMEI", unitId: "unit-1" }, products: [product("p3", "UNIT", [v("u", "1200000", 2)])] } });
assert.deepEqual(found.exact, { productId: "p3", variantId: "u", matchedBy: "IMEI", unitId: "unit-1" });
assert.equal(parseSellSearch({ result: { exact: null, products: [] } }).exact, null);
assert.equal(parseSellSearch({ result: { exact: { productId: "p1", variantId: "a", matchedBy: "SKU" }, products: [] } }).exact.unitId, null);
assert.throws(() => parseSellSearch({ result: null }));

// Legacy API (/inventory/items): one card per item, as before I-7.
const legacy = groupsFromItems([{ id: "i1", name: "Cable", sku: "C1", price: "5000", stock: 4 }]);
assert.equal(legacy.length, 1); assert.equal(legacy[0].variants[0].id, "i1"); assert.equal(legacy[0].kind, "QUANTITY");

// After a sale the stock drops at once; services keep none.
const sold = applySoldGroups(page.groups, [{ inventoryItemId: "a", quantity: 2 }, { inventoryItemId: "a", quantity: 5 }, { inventoryItemId: "s", quantity: 3 }]);
assert.equal(variantsOf(sold).find(row => row.id === "a").stock, 0);
assert.equal(variantsOf(sold).find(row => row.id === "s").stock, 0);
assert.equal(variantsOf(sold).length, 4);

// Categories.
assert.deepEqual(parseSellCategories({ result: { categories: [{ id: "c", name: "Forros", icon: null }, { id: 1 }] } }), [{ id: "c", name: "Forros", icon: null }]);
assert.throws(() => parseSellCategories({}));

// Service prices: whole pesos 0..1e12.
assert.deepEqual(servicePrice("80.000"), { price: "80000" });
assert.deepEqual(servicePrice("$ 0"), { price: "0" });
assert.deepEqual(servicePrice("1.000.000.000.000"), { price: "1000000000000" });
assert.ok(servicePrice("1.000.000.000.001").error);
assert.ok(servicePrice("12,5").error);
assert.ok(servicePrice("").error);
assert.ok(servicePrice("-5").error);

// C-5: the card charges the price of today; the list price stays to cross it out. An API before C-3 has no offer.
const priced = parseSellProducts({ result: { products: [product("p9", "QUANTITY", [{ ...v("o", "50000", 3), currentPrice: "40000", offerApplied: true, offer: { price: "40000" } }, v("n", "45000", 3)])], hasMore: false } }).groups[0];
assert.deepEqual(priced.variants.map(row => [row.price, row.listPrice, row.offerApplied]), [["40000", "50000", true], ["45000", "45000", false]]);
assert.match(groupPrice(priced), /40\.000 – 45\.000/);
console.log("sell catalog: ok");

// I-10: a card found by a model it also fits says «sirve para»; once per model.
{
  const found = parseSellSearch({ result: { exact: null, products: [product("p9", "QUANTITY", [v("n", "25000", 3, ["Negro"], { matchedModels: ["Galaxy A37"] }), v("z", "25000", 1, ["Azul"], { matchedModels: ["Galaxy A37", 5] }), v("r", "25000", 1, ["Rojo"])])] } });
  assert.deepEqual(found.groups[0].variants.map(variant => variant.servesFor), [["Galaxy A37"], ["Galaxy A37"], []]);
  assert.deepEqual(groupServesFor(found.groups[0]), ["Galaxy A37"]);
  assert.deepEqual(groupServesFor(parseSellProducts({ result: { products: [product("p1", "QUANTITY", [v("a", "1", 1)])] } }).groups[0]), [], "without a search, or an API before I-10");
}
console.log("I-10: «sirve para» in Vender: ok");
// C-10: the list of Vender uses the photo the server chose for the card, not the first variant that has one; a variant keeps its own.
{
  const row = change => ({ success: true, result: { hasMore: false, products: [{ id: "p", name: "Funda", kind: "QUANTITY", variants: [{ id: "a", sku: "A", imageUrl: "https://x.invalid/a" }, { id: "b", sku: "B", imageUrl: "https://x.invalid/b" }], ...change }] } });
  const photo = change => parseSellProducts(row(change)).groups[0].imageUrl;
  assert.equal(photo({ cardImage: { imageUrl: "https://x.invalid/b", source: "VARIANT" }, primaryImage: null }), "https://x.invalid/b");
  assert.equal(photo({ primaryImage: { imageUrl: "https://x.invalid/old" } }), "https://x.invalid/old"); assert.equal(photo({ cardImage: null }), null);
  assert.deepEqual(parseSellProducts(row({ cardImage: { imageUrl: "https://x.invalid/b" } })).groups[0].variants.map(variant => variant.imageUrl), ["https://x.invalid/a", "https://x.invalid/b"]);
  console.log("SELL_CARD_PHOTO_OK");
}
