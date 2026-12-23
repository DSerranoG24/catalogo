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
// F2c-2b: an entry with its cost says how it moved the one of the variant; a purchase, or an API before it, only what it cost.
{
  const move = extra => movementLines(movementsOf({ result: { total: 1, movements: [{ id: "x", type: "IN", quantity: 5, previousStock: 10, resultingStock: 15, reason: "Llegó", createdAt: at, ...extra }] } }).movements)[0].cost?.replace(/\s/g, " ") ?? null;
  assert.equal(move({ unitCost: "9500", costTotal: "47500", costBefore: "9000", costAfter: "9167" }), "A $ 9.500 c/u · costo $ 9.000 → $ 9.167"); assert.equal(move({ unitCost: "9500", costBefore: null, costAfter: "9500" }), "A $ 9.500 c/u · sin costo → $ 9.500");
  assert.equal(move({ unitCost: "9500", costBefore: null, costAfter: null }), "A $ 9.500 c/u"); assert.equal(move({}), null); assert.equal(move({ type: "OUT", unitCost: "9500" }), null); assert.throws(() => move({ costAfter: 9167 }));
}
console.log("PASS buckets: available per action, loss preview, older APIs, history with transfers and write-offs");

// C-5: the store and the offers.
{
  const { offerInput, offerPausedBy, offerStatus, parseProduct, parseStoreVisibility, pauseWarning, storeDetail, storeTag, variantStoreText, visibilityMessage } = ui;
  const of = (reasons, overrides = {}, variants = [variant()]) => parseProduct(product(variants, { store: { visible: reasons.length === 0, reasons }, ...overrides }));
  const old = parseProduct(product([variant()]));
  assert.deepEqual([old.store, storeTag(old), storeDetail(old), old.variants[0].currentPrice, old.variants[0].offer, old.variants[0].store], [null, null, null, "25000", null, null], "an API before C-3 or C-5");
  assert.deepEqual([[], ["HIDDEN"], ["HIDDEN", "NO_PRICE", "NO_PHOTO"], ["NO_PRICE", "NO_PHOTO"], ["NO_PRICE"], ["CATEGORY_HIDDEN"]].map(reasons => storeTag(of(reasons)).label), ["En tienda", "Oculto", "Oculto", "Sin foto", "Sin precio", "Categoría oculta"]);
  assert.equal(storeTag(of(["SERVICE"], { kind: "SERVICE" })), null); assert.equal(storeTag(of(["ARCHIVED"], { status: "ARCHIVED" })), null);
  assert.equal(storeDetail(of(["HIDDEN"])), "Oculto: tus clientes no lo ven.");
  assert.equal(storeDetail(of(["NO_PRICE", "NO_PHOTO"])), "No sale en la tienda. Le falta foto y precio. Se mostrará cuando tenga foto y precio.");
  assert.equal(storeDetail(of(["CATEGORY_HIDDEN"])), "No sale en la tienda. Su categoría está oculta en la tienda.");
  const partial = of([], {}, [variant({ store: { eligible: true, reasons: [] } }), variant({ id: "v2", price: null, cost: null, store: { eligible: false, reasons: ["NO_PRICE"] } })]);
  assert.match(storeDetail(partial), /^Sale en la tienda\. 1 variante no sale/); assert.deepEqual(partial.variants.map(variantStoreText), [null, "Sin precio"]);
  const row = (...reasons) => ({ id: "p", store: { visible: reasons.length === 0, reasons } });
  assert.deepEqual(parseStoreVisibility({ result: { result: { products: [row("NO_PHOTO")], changed: 1 } } }), [row("NO_PHOTO")]);
  assert.throws(() => parseStoreVisibility({ result: {} }));
  assert.equal(visibilityMessage([row("NO_PHOTO")], false), "Se mostrará cuando tenga foto y precio.");
  assert.equal(visibilityMessage([row(), row(), row("NO_PRICE"), row("CATEGORY_HIDDEN")], false), "2 productos salen en la tienda. 1 producto se mostrará cuando tenga foto y precio. 1 producto no sale porque su categoría está oculta.");
  assert.equal(visibilityMessage([row("HIDDEN"), row("HIDDEN")], true), "2 productos ocultos de la tienda.");

  const offer = (status, extra = {}) => ({ price: "20000", startsOn: "2026-12-01", endsOn: "2026-12-31", status, ...extra }), today = "2026-12-08";
  assert.deepEqual(["ACTIVE", "SCHEDULED", "EXPIRED", "PAUSED"].map(status => offerStatus(offer(status), today).label), ["Activa (hasta 31/12)", "Programada (desde 01/12)", "Vencida", "En pausa: el precio de lista es igual o menor que la oferta"]);
  assert.equal(offerStatus(offer("ACTIVE", { endsOn: "2027-01-05" }), today).label, "Activa (hasta 05/01/2027)", "another year is said");
  assert.match(plain(offerStatus(offer("PAUSED"), today).detail), /volverá a aplicar si subes el precio de lista por encima de \$ 20\.000 y sigue en fecha \(hasta el 31\/12\)/);
  // The pause: equal or under the offer, only for an offer that would apply.
  assert.deepEqual(["20001", "20000", "19999", null, "PRICE_REQUIRED"].map(price => Boolean(offerPausedBy({ offer: offer("ACTIVE") }, price))), [false, true, true, false, false]);
  assert.deepEqual(["SCHEDULED", "EXPIRED", "PAUSED"].map(status => Boolean(offerPausedBy({ offer: offer(status) }, "1"))), [true, false, false]); assert.equal(offerPausedBy({ offer: null }, "1"), null);
  assert.match(pauseWarning(offer("ACTIVE")), /quedará en pausa/);
  const input = extra => offerInput({ price: "20.000", startsOn: "2026-12-08", endsOn: "2026-12-08", listPrice: "25000", ...extra }, today);
  assert.deepEqual(input({}).offer, { price: "20000", startsOn: "2026-12-08", endsOn: "2026-12-08" });
  for (const [extra, error] of [[{ price: "" }, /mayor que cero/], [{ price: "0" }, /mayor que cero/], [{ price: "25.000" }, /menor que el precio de lista/], [{ startsOn: "" }, /fecha de inicio/], [{ endsOn: "" }, /fecha de fin/],
    [{ endsOn: "2026-12-07" }, /no puede ser anterior/], [{ startsOn: "2026-11-01", endsOn: "2026-12-07" }, /ya pasó/]]) assert.match(input(extra).errors.join(), error);
  for (const code of ["OFFER_LIST_PRICE_REQUIRED", "OFFER_NOT_BELOW_LIST_PRICE", "OFFER_DATES_INVALID"]) assert.doesNotMatch(JSON.stringify(inventoryFailure({ status: 409, code })), /OFFER_/);
  const priced = parseProduct(product([variant({ currentPrice: "20000", offerApplied: true, offer: offer("ACTIVE") })])).variants[0];
  assert.deepEqual([priced.price, priced.currentPrice, priced.offerApplied, priced.offer], ["25000", "20000", true, offer("ACTIVE")]);
}
console.log("PASS store labels and messages, offer states, pause warning and offer form");

// I-8a: general photos, the card's photo and what deleting a photo does.
{
  const { parseProduct, cardPhoto, photoImpactText } = ui;
  const general = [{ id: "g1", imageUrl: "https://signed.invalid/g1", alt: null, position: 0, isPrimary: true }, { id: "g2", imageUrl: "https://signed.invalid/g2", alt: "Detrás", position: 1, isPrimary: false }];
  const next = parseProduct(product([variant({ imageUrl: "https://signed.invalid/g1", photoSource: "GENERAL" }), variant({ id: "v2", imageUrl: "https://signed.invalid/own", photoSource: "VARIANT" })],
    { images: general, cardImage: { id: "g1", imageUrl: "https://signed.invalid/g1", source: "GENERAL" }, primaryImage: { id: "g1", imageUrl: "https://signed.invalid/g1" } }));
  assert.deepEqual(next.images, [{ id: "g1", imageUrl: "https://signed.invalid/g1", alt: null }, { id: "g2", imageUrl: "https://signed.invalid/g2", alt: "Detrás" }]);
  assert.deepEqual(next.variants.map(v => v.photoSource), ["GENERAL", "VARIANT"]);
  assert.deepEqual(cardPhoto(next), { imageUrl: "https://signed.invalid/g1", source: "GENERAL" });
  // An API before I-8a: primaryImage is the general photo; without it, the first variant with a photo; no photo at all is null.
  const old = parseProduct(product([variant({ imageUrl: "https://signed.invalid/own" })], { primaryImage: { id: "i1", imageUrl: "https://signed.invalid/i1" } }));
  assert.deepEqual([old.images.map(image => image.id), old.cardImage, old.variants[0].photoSource], [["i1"], null, null]);
  assert.deepEqual(cardPhoto(old), { imageUrl: "https://signed.invalid/i1", source: "GENERAL" });
  assert.deepEqual(cardPhoto(parseProduct(product([variant(), variant({ id: "v2", imageUrl: "https://signed.invalid/own" })]))), { imageUrl: "https://signed.invalid/own", source: "VARIANT" });
  assert.equal(cardPhoto(parseProduct(product([variant()]))), null);
  assert.equal(photoImpactText({ variantsWithoutPhoto: 0, variantsLeavingStore: 0, referenceLeavesStore: false }), "Ninguna variante se queda sin foto.");
  assert.equal(photoImpactText({ variantsWithoutPhoto: 1, variantsLeavingStore: 0, referenceLeavesStore: false }), "1 variante se queda sin foto.");
  assert.equal(photoImpactText({ variantsWithoutPhoto: 3, variantsLeavingStore: 2, referenceLeavesStore: false }), "3 variantes se quedan sin foto; 2 salen de la tienda.");
  assert.equal(photoImpactText({ variantsWithoutPhoto: 2, variantsLeavingStore: 2, referenceLeavesStore: true }), "2 variantes se quedan sin foto y el producto sale de la tienda.");
  assert.equal(photoImpactText(null), "Ninguna variante se queda sin foto.");
  for (const code of ["IMAGE_LIMIT", "IMAGE_LIST_CHANGED", "IMAGE_REQUIRED", "IMAGE_INVALID", "IMAGE_TOO_LARGE", "IMAGE_UPLOAD_FAILED", "IMAGE_NOT_FOUND"]) {
    const failure = inventoryFailure({ status: 409, code });
    assert.ok(failure.title && !/IMAGE_/.test(JSON.stringify(failure)), code);
  }
}
console.log("PASS I-8a: general photos, the card's photo (also with an API before it), the impact of deleting a photo and its failures in Spanish");

// I-12: «Quitar variante»: the plan of the API, what the dialog says before confirming, and the ones removed in the ficha.
{
  const plan = (overrides = {}, history = {}) => ({ result: { variantId: "v1", name: "Forro · Rojo", action: "ARCHIVE", blocked: null, stock: 0, damagedStock: 0, atSupplierStock: 0, stockVersion: 3,
    history: { movements: 0, sales: 0, orders: 0, serviceOrders: 0, units: 0, compatibilities: false, ...history }, ...overrides } });
  const view = (overrides, history) => ui.removalView(ui.parseVariantRemoval(plan(overrides, history)));
  assert.throws(() => ui.parseVariantRemoval(plan({ action: "BORRAR" })), /No se pudo validar/);
  assert.throws(() => ui.parseVariantRemoval({ result: { variantId: "v1" } }), /No se pudo validar/);
  assert.deepEqual(ui.removalBody(ui.parseVariantRemoval(plan({ action: "CORRECT_AND_ARCHIVE", stock: 4 }))), { expectedAction: "CORRECT_AND_ARCHIVE", expectedStockVersion: 3 });
  const deleted = view({ action: "DELETE" });
  assert.deepEqual([deleted.title, deleted.confirm, deleted.done], ["Se borrará", "Borrar variante", "Variante borrada."]);
  const corrected = view({ action: "CORRECT_AND_ARCHIVE", stock: 4 }, { movements: 1 });
  assert.match(corrected.detail, /alta inicial de 4 unidades\. Se registra un ajuste a 0 con el motivo «Corrección de alta» \(el alta queda en el historial\)/);
  assert.equal(corrected.confirm, "Corregir y archivar");
  assert.equal(view({ action: "CORRECT_AND_ARCHIVE", stock: 1 }, { movements: 1 }).detail.includes("alta inicial de 1 unidad."), true);
  const archived = view({}, { movements: 3, sales: 1, compatibilities: true });
  assert.match(archived.detail, /Tiene historial \(3 movimientos, 1 venta y compatibilidades registradas\), que se conserva\./);
  assert.equal(archived.confirm, "Archivar variante");
  const stocked = view({ blocked: "HAS_STOCK", stock: 2, damagedStock: 1, atSupplierStock: 1 }, { movements: 2, orders: 2 });
  assert.equal(stocked.confirm, null);
  assert.match(stocked.detail, /Tiene historial \(2 movimientos y 2 pedidos\)[\s\S]*Tiene 2 disponibles, 1 averiada y 1 en el proveedor: ajústalas a 0 en Existencias/);
  const last = view({ action: "DELETE", blocked: "LAST_VARIANT" });
  assert.deepEqual([last.title, last.confirm], ["No se puede quitar", null]);
  assert.equal(ui.bucketsText({ stock: 0, damagedStock: 0, atSupplierStock: 3 }), "3 en el proveedor");
  assert.equal(ui.removalUnavailable({ status: 404 }), true, "an API before I-12");
  assert.equal(ui.removalUnavailable({ status: 404, code: "VARIANT_NOT_FOUND" }), false);
  for (const code of ["VARIANT_ARCHIVED", "VARIANT_NOT_ARCHIVED", "LAST_VARIANT", "VARIANT_HAS_STOCK", "REMOVAL_CHANGED", "CONVERSION_ARCHIVED_WITH_STOCK"]) {
    const failure = inventoryFailure({ status: 409, code }); assert.ok(failure.title && !/_/.test(failure.title + failure.detail), code);
  }
  // The ficha brings the removed ones apart; a list or an API before I-12 does not (null: no «Variantes quitadas» nor «Quitar variante»).
  const withRemoved = ui.parseProduct(product([variant()], { archivedVariants: [{ id: "v2", name: "Forro · Rojo", sku: "F-RO", attributes: [{ name: "Color", value: "Rojo" }], stock: 1, damagedStock: 0, atSupplierStock: 0, archivedAt: "2026-12-18T15:00:00.000Z" }, { id: 3 }] }));
  assert.deepEqual(withRemoved.archivedVariants.map(row => [row.id, row.stock, variantLabel(row, withRemoved)]), [["v2", 1, "Rojo"]]);
  assert.equal(ui.parseProduct(product([variant()])).archivedVariants, null);
}
console.log("PASS I-12: «Quitar variante» says what will happen (deleted, corrected and archived, archived) or why not, before confirming; the removed ones apart in the ficha");
