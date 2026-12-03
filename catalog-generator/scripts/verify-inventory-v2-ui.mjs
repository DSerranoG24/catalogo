import assert from "node:assert/strict";
import * as ui from "../lib/inventory-v2-ui.mjs";
// Amounts use a no-break space after «$»; the checks compare with plain spaces.
const plain = value => typeof value === "string" ? value.replace(/\u00a0/g, " ") : value;
const priceRange = p => plain(ui.priceRange(p)), shortPesos = v => plain(ui.shortPesos(v));
import { inventoryFailure, marginOf, marginRange, parseCategories, parseInventorySummary, parseProductPage, parseSearch, previewPrice, priceChange, 
  productStatus, stockBar, stockTone, variantLabel, writeResult } from "../lib/inventory-v2-ui.mjs";

// Inventario v2, I-3: rules and validators of the Inventario page (docs/inventory-v2-contract.md section 9.3).
const variant = (overrides = {}) => ({ id: "v1", productId: "p1", name: "Forro iPhone 13 Pro · Transparente", sku: "FIP13P-TR", barcode: null, attributes: [{ name: "Diseño", value: "Transparente" }],
  condition: "NEW", warrantyDays: 0, stock: 12, minimumStock: 3, dataVersion: 1, stockVersion: 1, price: "25000", cost: "12000", termsVersion: 1, imageUrl: null, ...overrides });
const product = (variants, overrides = {}) => {
  const prices = variants.map(v => v.price).filter(Boolean).map(BigInt).sort((a, b) => (a < b ? -1 : 1));
  return { id: "p1", name: "Forro iPhone 13 Pro", kind: "QUANTITY", status: "ACTIVE", version: 1, brand: null, description: null, category: { id: "c1", name: "Accesorios" }, primaryImage: null,
    summary: { variantCount: variants.length, stock: variants.reduce((t, v) => t + v.stock, 0), minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, withoutPrice: variants.filter(v => !v.price).length },
    variants, ...overrides };
};
const forro = product([variant(), variant({ id: "v2", name: "Forro iPhone 13 Pro · Mármol negro", attributes: [{ name: "Diseño", value: "Mármol negro" }], price: "35000", cost: "17000", stock: 2 }),
  variant({ id: "v3", attributes: [{ name: "Diseño", value: "Silicona azul" }], price: "30000", cost: "14500", stock: 0 }), variant({ id: "v4", attributes: [{ name: "Diseño", value: "MagSafe" }], price: "45000", cost: "22000", stock: 6 })]);

assert.deepEqual([stockTone({ stock: 0, minimumStock: 0 }), stockTone({ stock: 2, minimumStock: 3 }), stockTone({ stock: 3, minimumStock: 3 }), stockTone({ stock: 4, minimumStock: 3 }), stockTone({ stock: 1, minimumStock: 0 })], ["out", "low", "low", "ok", "ok"]);
assert.deepEqual(productStatus(forro), { tone: "low", label: "Stock bajo" });
assert.deepEqual(productStatus(product([variant({ stock: 0 })])), { tone: "out", label: "Agotado" });
assert.deepEqual(productStatus(product([variant({ price: null, cost: null, minimumStock: 0 })])), { tone: "muted", label: "Sin precio" });
assert.deepEqual(productStatus(product([variant()], { status: "ARCHIVED" })), { tone: "muted", label: "Archivado" });
assert.deepEqual(productStatus(product([variant()])), { tone: "ok", label: "Disponible" });
assert.equal(priceRange(forro), "$ 25.000 – 45.000");
assert.equal(priceRange(product([variant({ price: "1150000" }), variant({ price: "1450000" })])), "$ 1,2 – 1,5 M");
assert.equal(priceRange(product([variant({ price: null })])), "Sin precio");
assert.equal(priceRange(product([variant({ price: "45000" })])), "$ 45.000");
assert.equal(shortPesos("18400000"), "$ 18,4 M"); assert.equal(shortPesos("980000"), "$ 980.000");
assert.equal(marginOf("25000", "12000"), 52); assert.equal(marginOf("35000", "17000"), 51); assert.equal(marginOf(null, "1"), null); assert.equal(marginOf("0", "1"), null);
assert.equal(marginRange(forro), "Margen 51 – 52 %");
assert.equal(marginRange(product([variant({ cost: null })])), null);
assert.deepEqual(stockBar(forro), { stock: 20, minimum: 12, width: 83, tone: "ok" });
assert.deepEqual(stockBar(product([variant({ stock: 2, minimumStock: 3 })])), { stock: 2, minimum: 3, width: 33, tone: "low" });
assert.deepEqual(stockBar(product([variant({ stock: 5, minimumStock: 0 })])).width, 100);
assert.equal(variantLabel(forro.variants[1], forro), "Mármol negro");
assert.equal(variantLabel(variant({ attributes: [], name: "Forro 13 Pro verde" }), forro), "Forro 13 Pro verde");
console.log("PASS tones, status, price range, margin and stock bar");

assert.deepEqual(priceChange("SET", "35.000"), { change: { mode: "SET", price: "35000" } });
assert.deepEqual(priceChange("ADD", "-2.000"), { change: { mode: "ADD", amount: "-2000" } });
assert.deepEqual(priceChange("PERCENT", "12,5"), { change: { mode: "PERCENT", percent: "12.5" } });
for (const [mode, value] of [["SET", ""], ["SET", "1,5"], ["ADD", "0"], ["PERCENT", "-101"], ["PERCENT", "1.234"], ["PERCENT", "0"]]) assert.ok(priceChange(mode, value).error, `${mode} ${value}`);
assert.equal(previewPrice("25000", { mode: "PERCENT", percent: "10" }), "27500");
assert.equal(previewPrice("999", { mode: "PERCENT", percent: "12.5" }), "1124");
assert.equal(previewPrice("10", { mode: "PERCENT", percent: "5" }), "11");
assert.equal(previewPrice("25000", { mode: "ADD", amount: "-30000" }), null);
assert.equal(previewPrice(null, { mode: "ADD", amount: "100" }), "PRICE_REQUIRED");
assert.equal(previewPrice(null, { mode: "SET", price: "35000" }), "35000");
console.log("PASS bulk price input and preview (the server's rounding)");

assert.deepEqual(parseProductPage({ result: { products: [forro], page: 1, pageSize: 24, hasMore: false } }).products[0].variants.length, 4);
assert.throws(() => parseProductPage({ result: { products: [{ ...forro, kind: "OTHER" }], page: 1, hasMore: false } }), /No se pudo validar/);
assert.throws(() => parseProductPage({ result: { products: [{ ...forro, variants: [{ ...variant(), price: 25000 }] }], page: 1, hasMore: false } }), /No se pudo validar/, "money is a string");
assert.deepEqual(parseInventorySummary({ result: { products: 2, variants: 5, valueAtCost: "1840000", valueAtPrice: "2790000", withoutCost: 1, withoutPrice: 0, lowStock: 1, outOfStock: 2 } }).valueAtCost, "1840000");
assert.throws(() => parseInventorySummary({ result: { products: 2 } }), /cifras/);
assert.equal(parseCategories({ result: { categories: [{ id: "c", name: "Accesorios", icon: null, position: 0, version: 1, productCount: 3 }] } })[0].productCount, 3);
assert.deepEqual(parseSearch({ result: { exact: { productId: "p", variantId: "v", matchedBy: "BARCODE" }, products: [{}] } }), { exact: { productId: "p", variantId: "v", matchedBy: "BARCODE", unitId: null }, count: 1 });
// I-5b: an exact IMEI names its unit.
assert.deepEqual(parseSearch({ result: { exact: { productId: "p", variantId: "v", matchedBy: "IMEI", unitId: "u" }, products: [{}] } }).exact, { productId: "p", variantId: "v", matchedBy: "IMEI", unitId: "u" });
assert.throws(() => parseSearch({ result: { exact: { productId: "p" }, products: [] } }));
assert.deepEqual(writeResult({ result: { result: { product: 1 }, idempotent: false } }), { product: 1 });
console.log("PASS reply validators");

const failure = (status, code) => inventoryFailure(Object.assign(new Error("x"), { status, code }));
for (const code of ["PRICE_VERSION_CONFLICT", "CATEGORY_IN_USE", "SKU_TAKEN", "PRODUCT_HAS_STOCK", "IDEMPOTENCY_CONFLICT", "INVENTORY_UNAVAILABLE"]) {
  const shown = failure(409, code);
  assert.ok(shown.title && !`${shown.title} ${shown.detail}`.includes(code), code);
}
assert.match(failure(409, undefined).title, /no cabe/);
assert.equal(failure(500, undefined).action, "retry");
assert.equal(inventoryFailure(new Error("offline")).action, "retry", "a lost reply asks to retry the same operation");
console.log("PASS failures in Spanish, never the raw code");

// I-4: buckets.
const { bucketAvailable, lossPreview, movementLines, parseMovements: movementsOf, parseProductPage: pageOf, parseInventorySummary: summaryOf } = ui;
const withBuckets = { ...variant(), damagedStock: 2, atSupplierStock: 1 };
assert.deepEqual([bucketAvailable(withBuckets, "DAMAGE"), bucketAvailable(withBuckets, "WRITE_OFF"), bucketAvailable(withBuckets, "RETURN_FROM_SUPPLIER")], [12, 2, 1]);
assert.equal(lossPreview("12000", 2), "24000"); assert.equal(lossPreview(null, 2), null); assert.equal(lossPreview("12000", 0), null);
const old = pageOf({ result: { products: [forro], page: 1, hasMore: false } }).products[0];
assert.deepEqual([old.variants[0].damagedStock, old.summary.damagedStock], [0, 0], "an API before I-4: buckets read as 0");
assert.equal(summaryOf({ result: { products: 1, variants: 1, valueAtCost: "0", valueAtPrice: "0", withoutCost: 0, withoutPrice: 0, lowStock: 0, outOfStock: 0 } }).buckets, null, "no figures: the card stays hidden");
assert.deepEqual(summaryOf({ result: { products: 1, variants: 1, valueAtCost: "0", valueAtPrice: "0", withoutCost: 0, withoutPrice: 0, lowStock: 0, outOfStock: 0,
  damagedUnits: 4, damagedValueAtCost: "96000", atSupplierUnits: 1, lossesThisMonth: "36000", writeOffsThisMonth: 3, writeOffsWithoutCostThisMonth: 1 } }).buckets.damagedUnits, 4);
const at = "2026-12-02T15:00:00.000Z";
const history = movementsOf({ result: { total: 5, movements: [
  { id: "a", type: "TRANSFER", bucket: "AVAILABLE", transferId: "t1", quantity: 3, previousStock: 10, resultingStock: 7, reason: "Golpe", createdAt: at },
  { id: "b", type: "TRANSFER", bucket: "DAMAGED", transferId: "t1", quantity: 3, previousStock: 0, resultingStock: 3, reason: "Golpe", createdAt: at },
  { id: "c", type: "OUT", bucket: "DAMAGED", transferId: null, lossTotal: "24000", quantity: 2, previousStock: 3, resultingStock: 1, reason: "Pantalla rota", createdAt: at },
  { id: "d", type: "OUT", bucket: "AT_SUPPLIER", lossTotal: null, quantity: 1, previousStock: 1, resultingStock: 0, reason: "No respondió", createdAt: at },
  { id: "e", type: "IN", bucket: "DAMAGED", saleMovementRole: "SALE_RETURN_DAMAGED", quantity: 1, previousStock: 1, resultingStock: 2, reason: "Devolución", createdAt: at },
] } }).movements;
assert.deepEqual(movementLines(history).map(line => [line.title, line.detail.replace(/ /g, " "), line.loss, Boolean(line.writeOffWithoutCost)]), [
  ["Marcado como averiado", "Disponible → Averiado", null, false], ["Dado de baja", "Averiado · 3 → 1", "24000", false], ["Baja (proveedor)", "En proveedor · 1 → 0", null, true], ["Devolución dañada", "Averiado · 1 → 2", null, false]]);
assert.throws(() => movementsOf({ result: { total: 1, movements: [{ id: "x", type: "TRANSFER", bucket: "BROKEN", quantity: 1, previousStock: 0, resultingStock: 1, reason: "x", createdAt: at }] } }));
console.log("PASS buckets: available per action, loss preview, older APIs, history with transfers and write-offs");
