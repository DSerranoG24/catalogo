import assert from "node:assert/strict";
import test from "node:test";
import { averageAfterReturn, exitCosts, returnLabel, returnValue, unitLineCost } from "./supplier-returns";

test("a return is worth its part of the line with freight, and several add up to the line", () => {
  const line = { quantity: 3, landedTotal: 1000n };
  const first = returnValue(line, { quantity: 0, cost: 0n }, 1), second = returnValue(line, { quantity: 1, cost: first }, 1), third = returnValue(line, { quantity: 2, cost: first + second }, 1);
  assert.deepEqual([first, second, third], [333n, 333n, 334n]);
  assert.equal(returnValue(line, { quantity: 0, cost: 0n }, 3), 1000n);
  // Rounded up twice: the third never goes below 0 nor over the line.
  const cheap = { quantity: 3, landedTotal: 2n }; assert.deepEqual([returnValue(cheap, { quantity: 0, cost: 0n }, 1), returnValue(cheap, { quantity: 1, cost: 1n }, 1), returnValue(cheap, { quantity: 2, cost: 2n }, 1)], [1n, 1n, 0n]);
  assert.throws(() => returnValue(line, { quantity: 2, cost: 666n }, 2), RangeError);
  assert.equal(returnLabel(7), "DP-0007");
});
test("the average after a return follows the rule of voiding", () => {
  const bought = { quantity: 10n, stockBefore: 10n, costBefore: 1000n, costAfter: 1100n };
  assert.deepEqual(averageAfterReturn(20n, 1100n, { quantity: 10n, landed: 12000n }, bought), { cost: 1000n, outcome: "RESTORED" });
  assert.deepEqual(averageAfterReturn(20n, 1100n, { quantity: 4n, landed: 4800n }, bought), { cost: 1075n, outcome: "AVERAGED" });
  assert.deepEqual(averageAfterReturn(5n, 200n, { quantity: 4n, landed: 4800n }, bought), { cost: 200n, outcome: "KEPT_NEGATIVE" });
  assert.deepEqual(averageAfterReturn(20n, null, { quantity: 4n, landed: 4800n }, bought), { cost: null, outcome: "KEPT_BLANK" });
  assert.deepEqual(averageAfterReturn(4n, 1100n, { quantity: 4n, landed: 4800n }, bought), { cost: 1100n, outcome: "KEPT_EMPTY" });
  assert.deepEqual(averageAfterReturn(4n, 1100n, { quantity: 1n, landed: 1100n }, null), { cost: 1100n, outcome: "AVERAGED" });
});
test("the exits of both sides add up to the value", () => {
  assert.deepEqual(exitCosts(1000n, 1, 2), { AVAILABLE: 333n, AT_SUPPLIER: 667n });
  assert.deepEqual(exitCosts(1000n, 0, 2), { AVAILABLE: 0n, AT_SUPPLIER: 1000n });
  assert.deepEqual(exitCosts(1000n, 2, 0), { AVAILABLE: 1000n, AT_SUPPLIER: 0n });
});
test("3A: the cost of a line of phones is their own, or none when one has no cost", () => {
  assert.equal(unitLineCost([500000n]), 500000n); assert.equal(unitLineCost([0n]), 0n);
  assert.equal(unitLineCost([500000n, 600001n]), 550001n);
  assert.equal(unitLineCost([500000n, null]), null); assert.equal(unitLineCost([]), null);
});
