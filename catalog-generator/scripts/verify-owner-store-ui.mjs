import assert from "node:assert/strict";
import { clientView, linkError, linkText, missingText, parseFeatured, parseOwnerStore, parseSavedStore, parseStoreCategories, parseStoreProducts, rowDetail, storeFailure, storePrice, whatsappInput } from "../lib/owner-store-ui.mjs";

// C-6 (docs/catalog-contract.md, 4.6, 4.7b and 5): what the screen of Catálogo says, without a browser.
const plain = value => value?.replace(/\s/g, " ") ?? value;
const row = change => ({ id: "p", name: "Forro", category: { id: "c", name: "Accesorios" }, imageUrl: null, featured: false, store: { visible: true, reasons: [] }, variantCount: 4, visibleVariants: 4, offerVariants: 0, lowVariants: 0, outVariants: 0, availability: "AVAILABLE", price: { min: "25000", max: "45000", listPrice: null, offerEndsOn: null }, ...change });
const none = Object.fromEntries(["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "themePreset", "layoutPreset", "archivedAt"].map(key => [key, null]));
const store = { id: "s", publicId: "mi-tienda", name: "Mi tienda", slug: "mi-tienda", template: "TECH", ...none, published: false, missing: ["WHATSAPP", "FUTURE"] };

assert.equal(parseOwnerStore({ result: { store: null } }), null);
assert.deepEqual(parseOwnerStore({ result: { store } }).missing, ["WHATSAPP"]);
assert.equal(parseSavedStore({ result: { result: { store }, idempotent: true } }).publicId, "mi-tienda");
for (const bad of [{}, { result: {} }, { result: { store: { ...store, published: "yes" } } }]) assert.throws(() => parseOwnerStore(bad), /No se pudo validar/);
const counts = { all: 1, visible: 1, hidden: 0, noPhoto: 0, noPrice: 0, offer: 0, featured: 0 };
const products = parseStoreProducts({ result: { counts, products: [{ ...row(), group: "visible", sku: "NO-VA" }], total: 1, page: 1, pageSize: 24, hasMore: false } });
assert.equal("sku" in products.products[0], false);
assert.throws(() => parseStoreProducts({ result: { counts: {}, products: [], total: 0, hasMore: false } }), /No se pudo validar/);
assert.equal(parseFeatured({ result: { products: [row()], limit: 5, minimum: 3 } }).products.length, 1);
const categories = { categories: [{ id: "c", name: "Accesorios", icon: null, hidden: false, productCount: 2, visibleCount: 1 }], withoutCategory: { productCount: 1, visibleCount: 0 } };
assert.deepEqual(parseStoreCategories({ result: categories }), parseStoreCategories({ result: { result: categories, idempotent: false } }));
console.log("PASS replies of the store: with and without it, its products, featured and categories; an unknown shape is refused");

assert.equal(plain(storePrice(row()).main), "$ 25.000 – 45.000");
const offer = storePrice(row({ price: { min: "72000", max: "72000", listPrice: "90000", offerEndsOn: "2026-12-10" } }), "2026-12-08");
assert.deepEqual([plain(offer.main), plain(offer.list), offer.detail.startsWith("hasta ")], ["$ 72.000", "$ 90.000", true]);
assert.equal(storePrice(row({ offerVariants: 2 })).detail, "2 variantes en oferta");
assert.equal(storePrice(row({ price: null })).main, null);
assert.deepEqual([row(), row({ visibleVariants: 3 }), row({ variantCount: 1, visibleVariants: 1, category: null }), row({ store: { visible: false, reasons: ["HIDDEN"] } })].map(rowDetail),
  ["Accesorios · 4 variantes en tienda", "Accesorios · 3 de 4 variantes en tienda", "Sin categoría", "Accesorios · 4 variantes"]);
assert.deepEqual([row(), row({ lowVariants: 1 }), row({ availability: "LOW", outVariants: 2 }), row({ availability: "OUT" })].map(value => { const view = clientView(value); return [view.label, view.detail]; }),
  [["Disponible", null], ["Disponible", "últimas unidades en 1 variante"], ["Últimas unidades", "2 variantes agotadas"], ["Agotado", "se puede pedir"]]);
console.log("PASS a row: price, offer, variants and the state the client reads, never a number of units");

assert.deepEqual([linkText("  Celulares D'Serrano Ñandú "), linkText("mi-", true), linkText("mi-"), linkText("a".repeat(80)).length], ["celulares-d-serrano-nandu", "mi-", "mi", 60]);
assert.deepEqual([linkError("mi-tienda"), Boolean(linkError("ab")), Boolean(linkError(""))], ["", true, true]);
assert.deepEqual([whatsappInput("+57 300 123 4567"), whatsappInput("+57 "), whatsappInput("")], [{ phone: "+573001234567", error: "" }, { phone: null, error: "" }, { phone: null, error: "" }]);
assert.ok(whatsappInput("3001234567").error);
assert.equal(missingText(["NAME", "WHATSAPP"]), "el nombre y el WhatsApp");
console.log("PASS wizard: link from the name, WhatsApp with its country and what is missing to publish");

const failure = (code, status = 409) => storeFailure(Object.assign(new Error("x"), { status, code }));
for (const code of ["STORE_EXISTS", "STORE_LINK_TAKEN", "STORE_NOT_FOUND", "STORE_INCOMPLETE", "FEATURED_LIMIT", "FEATURED_NOT_ALLOWED", "INVALID_STORE_INPUT", "STORE_UNAVAILABLE", "CATEGORY_LIST_CHANGED", "ROUTE_NOT_FOUND", "SOMETHING_NEW"]) {
  const { title, detail } = failure(code); assert.ok(title && detail && !/[A-Z]+_[A-Z]+/.test(title + detail), code);
}
assert.equal(failure("ROUTE_NOT_FOUND", 404).title, "Esta pantalla se está publicando");
assert.match(failure("CATEGORY_LIST_CHANGED").detail + failure("CATEGORY_LIST_CHANGED").title, /categor/i);
console.log("PASS errors in Spanish, never a raw code; before its API is published the screen says so");
