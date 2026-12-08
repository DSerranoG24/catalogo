import assert from "node:assert/strict";
import test from "node:test";
import { resolvePublicPrice, resolvePublicProductPrice } from "./public-product-price";

const noOffer = { offerPrice: null, offerStartsOn: null, offerEndsOn: null };

test("public price resolver preserves historical products and resolves owned inventory sources", () => {
  assert.equal(resolvePublicProductPrice({ price: 900, inventoryItem: null, publication: null }, "owner"), 900);
  assert.equal(resolvePublicProductPrice({ price: 1, inventoryItem: { userId: "owner", commercialTerms: { userId: "owner", unitSalePrice: 1200n, ...noOffer } }, publication: { userId: "owner", priceOverride: 1500 } }, "owner"), 1500);
  assert.equal(resolvePublicProductPrice({ price: 1, inventoryItem: { userId: "owner", commercialTerms: { userId: "owner", unitSalePrice: 1200n, ...noOffer } }, publication: { userId: "owner", priceOverride: null } }, "owner"), 1200);
  assert.equal(resolvePublicProductPrice({ price: 1, inventoryItem: { userId: "other", commercialTerms: { userId: "other", unitSalePrice: 1200n, ...noOffer } }, publication: null }, "owner"), null);
  assert.equal(resolvePublicProductPrice({ price: 1, inventoryItem: { userId: "owner", commercialTerms: null }, publication: null }, "owner"), null);
});

test("the store and the orders charge the offer of the variant, except with a price of the publication", () => {
  const day = new Date("2026-12-07T00:00:00.000Z");
  const product = (priceOverride: number | null, unitSalePrice = 1200n) => ({ price: 1, inventoryItem: { userId: "owner", commercialTerms: { userId: "owner", unitSalePrice, offerPrice: 1000n, offerStartsOn: day, offerEndsOn: day } }, publication: { userId: "owner", priceOverride } });
  assert.deepEqual(resolvePublicPrice(product(null), "owner", "2026-12-07"), { price: 1000, offerApplied: true });
  assert.deepEqual(resolvePublicPrice(product(null), "owner", "2026-12-08"), { price: 1200, offerApplied: false });
  assert.deepEqual(resolvePublicPrice(product(null, 900n), "owner", "2026-12-07"), { price: 900, offerApplied: false }, "a paused offer never raises the price");
  assert.deepEqual(resolvePublicPrice(product(1500), "owner", "2026-12-07"), { price: 1500, offerApplied: false });
});
