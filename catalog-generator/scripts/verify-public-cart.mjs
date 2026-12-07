import assert from "node:assert/strict";
import {
  acceptPublicCartPrices,
  canSubmitPublicCart,
  hydratePublicCartPrices,
  parsePublicCart,
  reconcilePublicCart,
  serializePublicCart,
  setPublicCartQuantity,
} from "../lib/public-cart.mjs";

const product = (id, price) => ({ id, price, name: `Producto ${id}`, slug: `producto-${id}` });
const historicalId = "00000000-0000-4000-8000-000000000001";
const linkedId = "00000000-0000-4000-8000-000000000002";
const foreignId = "00000000-0000-4000-8000-000000000003";

const initial = setPublicCartQuantity(parsePublicCart(null), product(historicalId, 100), 2);
assert.deepEqual(reconcilePublicCart(initial, [product(historicalId, 100)]), {
  rows: [{ productId: historicalId, item: { quantity: 2, unitPrice: 100 }, product: product(historicalId, 100), unavailable: false, priceChanged: false, subtotal: 200 }],
  total: 200,
  hasPriceChanges: false,
  hasUnavailable: false,
});

for (const nextPrice of [80, 120]) {
  const changed = reconcilePublicCart(initial, [product(historicalId, nextPrice)]);
  assert.equal(changed.hasPriceChanges, true);
  assert.equal(canSubmitPublicCart(changed), false);
  assert.equal(changed.total, nextPrice * 2);
  const accepted = acceptPublicCartPrices(initial, [product(historicalId, nextPrice)]);
  const acceptedResult = reconcilePublicCart(accepted, [product(historicalId, nextPrice)]);
  assert.equal(acceptedResult.hasPriceChanges, false);
  assert.equal(canSubmitPublicCart(acceptedResult), true);
  assert.equal(accepted.items[historicalId].unitPrice, nextPrice);
}

const unavailable = reconcilePublicCart(initial, []);
assert.equal(unavailable.hasUnavailable, true);
assert.equal(canSubmitPublicCart(unavailable), false);
assert.equal(unavailable.rows[0].item.quantity, 2);
assert.equal(unavailable.total, 0);

const foreignCatalog = reconcilePublicCart(initial, [product(foreignId, 100)]);
assert.equal(foreignCatalog.hasUnavailable, true);
assert.equal(foreignCatalog.rows[0].product, null);

const legacy = hydratePublicCartPrices(parsePublicCart(JSON.stringify({ [linkedId]: 1 })), [product(linkedId, 500)]);
assert.equal(legacy.items[linkedId].unitPrice, 500);
assert.equal(reconcilePublicCart(legacy, [product(linkedId, 500)]).hasPriceChanges, false);
assert.deepEqual(parsePublicCart(serializePublicCart(legacy)), legacy);

console.log("PASS public cart price refresh, totals, explicit acceptance, unavailable products and catalog isolation");

const { cartAvailabilityText, parsePublicCartQuote, isConfirmedCartQuote } = await import("../lib/public-cart-quote.mjs");
const quoteItems = [{ productId: historicalId, quantity: 2 }];
const quote = { token: "q1." + "a".repeat(64), available: true, lines: [{ ...quoteItems[0], product: { id: historicalId, name: "Historical", price: 100, stock: 5, regularPrice: null, discountPercent: null, saleEndsAt: null } }] };
assert.deepEqual(parsePublicCartQuote(quote, quoteItems), quote);
assert.equal(isConfirmedCartQuote(quote, null, quoteItems), false);
assert.equal(isConfirmedCartQuote(quote, quote.token, quoteItems), true);
assert.equal(isConfirmedCartQuote({ ...quote, token: "q1." + "b".repeat(64) }, quote.token, quoteItems), false);
assert.equal(isConfirmedCartQuote(null, quote.token, quoteItems), false);
assert.equal(isConfirmedCartQuote(quote, quote.token, [{ ...quoteItems[0], quantity: 3 }]), false);
for (const invalid of [null, {}, { ...quote, token: "bad" }, { ...quote, available: false }, { ...quote, lines: [] }, { ...quote, lines: [{ ...quote.lines[0], quantity: 3 }] }]) assert.throws(() => parsePublicCartQuote(invalid, quoteItems));
// The API before C-1 (only stock), C-1 (both) and C-2 (only availability) are all accepted.
const withoutStock = { ...quote.lines[0].product };
delete withoutStock.stock;
for (const product of [quote.lines[0].product, { ...withoutStock, stock: 5, availability: "LOW" }, { ...withoutStock, availability: "OUT" }]) {
  assert.doesNotThrow(() => parsePublicCartQuote({ ...quote, lines: [{ ...quote.lines[0], product }] }, quoteItems));
}
assert.deepEqual([{ stock: 5 }, { stock: 0 }, { stock: 5, availability: "LOW" }, { availability: "AVAILABLE" }, { availability: "OUT" }, { availability: "OTHER" }, {}, null].map(cartAvailabilityText),
  ["Disponible", "Agotado", "Últimas unidades", "Disponible", "Agotado", "Por consultar", "Por consultar", "Por consultar"]);
console.log("PASS quote validation, explicit confirmation, changed token, unavailable quote and quantity invalidation");
