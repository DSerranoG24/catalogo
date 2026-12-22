import test from "node:test";
import assert from "node:assert/strict";
import { averageCost, purchaseLabel, roundHalfUp, shareFreight, supplierKey, supplierName, unitCosts } from "./purchases";

test("F2c-2 average cost (D1): the contract's examples, stock at 0, a variant without cost and rounding half up", () => {
  assert.equal(averageCost(10n, 9000n, 47500n, 5n), 9167n, "10 at 9.000 + 5 at 9.500 → 9.166,67 → 9.167");
  assert.equal(averageCost(0n, 9000n, 47500n, 5n), 9500n, "stock 0: the purchase's cost");
  assert.equal(averageCost(-2n, 9000n, 47500n, 5n), 9500n, "negative stock counts as 0 (D1)");
  assert.equal(averageCost(4n, null, 38000n, 4n), 9500n, "no cost: the purchase's, even with stock");
  assert.equal(averageCost(0n, null, 10000n, 3n), 3333n, "3 for 10.000 → 3.333");
  assert.equal(averageCost(1n, 1n, 2n, 1n), 2n, "(1 + 2) ÷ 2 = 1,5 → 2: half up");
  assert.equal(averageCost(2n, 0n, 0n, 1n), 0n, "a gift at $0 lowers the average to 0");
  assert.equal(averageCost(3n, 1000n, 0n, 1n), 750n, "a gift lowers it: 3.000 ÷ 4");
  assert.equal(roundHalfUp(5n, 2n), 3n); assert.equal(roundHalfUp(7n, 3n), 2n); assert.equal(roundHalfUp(0n, 7n), 0n);
  assert.throws(() => averageCost(1n, 1n, 1n, 0n), RangeError);
});

test("F2c-2 freight (D2): proportional, the rest on the last line, everything at $0, one line and no freight", () => {
  assert.deepEqual(shareFreight([{ value: 60000n, quantity: 1 }, { value: 40000n, quantity: 1 }], 10000n), [6000n, 4000n]);
  assert.deepEqual(shareFreight([{ value: 33333n, quantity: 1 }, { value: 33333n, quantity: 1 }, { value: 33334n, quantity: 1 }], 10000n), [3333n, 3333n, 3334n]);
  assert.deepEqual(shareFreight([{ value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }], 10n), [3n, 3n, 4n], "the rest goes to the last");
  assert.deepEqual(shareFreight([{ value: 0n, quantity: 1 }, { value: 0n, quantity: 3 }], 1000n), [250n, 750n], "everything at $0: by quantity");
  assert.deepEqual(shareFreight([{ value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 0n, quantity: 9 }], 10n), [3n, 3n, 3n, 1n], "a last line at $0 gets the rest anyway");
  assert.deepEqual(shareFreight([{ value: 5000n, quantity: 1 }, { value: 0n, quantity: 9 }], 1001n), [1001n, 0n], "an exact share leaves nothing to a gift");
  assert.deepEqual(shareFreight([{ value: 12345n, quantity: 2 }], 999n), [999n], "one line takes it all");
  assert.deepEqual(shareFreight([{ value: 100n, quantity: 1 }, { value: 200n, quantity: 1 }], 0n), [0n, 0n]);
  assert.deepEqual(shareFreight([], 100n), []);
  const many = Array.from({ length: 200 }, (_, i) => ({ value: BigInt((i % 7) * 1000 + 1), quantity: 1 }));
  assert.equal(shareFreight(many, 99999n).reduce((a, b) => a + b, 0n), 99999n, "200 lines add up exactly");
});

test("F2c-2 cost of each phone with IMEI: floor and the rest on the last one", () => {
  assert.deepEqual(unitCosts(1000000n, 3), [333333n, 333333n, 333334n]);
  assert.deepEqual(unitCosts(900n, 3), [300n, 300n, 300n]);
  assert.deepEqual(unitCosts(5n, 1), [5n]);
  assert.deepEqual(unitCosts(0n, 2), [0n, 0n]);
  assert.equal(unitCosts(1000001n, 7).reduce((a, b) => a + b, 0n), 1000001n);
});

test("F2c-2 number and supplier name", () => {
  assert.equal(purchaseLabel(1), "CP-0001"); assert.equal(purchaseLabel(12345), "CP-12345");
  assert.equal(supplierName("  Distribuidora   Sur "), "Distribuidora Sur"); assert.equal(supplierKey("Distribuidora  SUR"), "distribuidora sur");
});
