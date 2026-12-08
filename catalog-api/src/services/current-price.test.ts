import assert from "node:assert/strict";
import test from "node:test";
import { currentPriceView, precioVigente } from "./current-price";
import { bogotaToday, toDbDate } from "./expense-dates";

const terms = (unitSalePrice = 50_000n, offerPrice: bigint | null = 40_000n) => ({ unitSalePrice, offerPrice,
  offerStartsOn: offerPrice === null ? null : toDbDate("2026-12-05"), offerEndsOn: offerPrice === null ? null : toDbDate("2026-12-10") });
const status = (day: string, unitSalePrice?: bigint) => { const price = precioVigente(terms(unitSalePrice), day); return [price.offer?.status, price.currentPrice, price.offerApplied]; };

test("without an offer the current price is the list price", () => {
  assert.deepEqual(precioVigente(terms(50_000n, null), "2026-12-07"), { listPrice: 50_000n, currentPrice: 50_000n, offerApplied: false, offer: null });
});
test("an active offer is the current price and the list price stays apart", () => {
  assert.deepEqual(precioVigente(terms(), "2026-12-07"), { listPrice: 50_000n, currentPrice: 40_000n, offerApplied: true, offer: { price: 40_000n, startsOn: "2026-12-05", endsOn: "2026-12-10", status: "ACTIVE" } });
});
test("scheduled, expired and both ends of the range, which are included", () => {
  assert.deepEqual(status("2026-12-04"), ["SCHEDULED", 50_000n, false]);
  assert.deepEqual(status("2026-12-05"), ["ACTIVE", 40_000n, true]);
  assert.deepEqual(status("2026-12-10"), ["ACTIVE", 40_000n, true]);
  assert.deepEqual(status("2026-12-11"), ["EXPIRED", 50_000n, false]);
});
test("paused: in its days, but the list price equals it or is below; it applies again when the list price goes up", () => {
  assert.deepEqual(status("2026-12-07", 40_000n), ["PAUSED", 40_000n, false]);
  assert.deepEqual(status("2026-12-07", 35_000n), ["PAUSED", 35_000n, false]);
  assert.deepEqual(status("2026-12-07", 40_001n), ["ACTIVE", 40_000n, true]);
  assert.deepEqual(status("2026-12-04", 35_000n), ["SCHEDULED", 35_000n, false]);
  assert.deepEqual(status("2026-12-11", 35_000n), ["EXPIRED", 35_000n, false]);
});
test("the day changes at midnight in Bogotá, not in UTC", () => {
  assert.deepEqual(status(bogotaToday(new Date("2026-12-11T04:30:00.000Z"))), ["ACTIVE", 40_000n, true], "23:30 of the last day in Bogotá");
  assert.deepEqual(status(bogotaToday(new Date("2026-12-11T05:00:00.000Z"))), ["EXPIRED", 50_000n, false], "00:00 of the next day");
  assert.deepEqual(status(bogotaToday(new Date("2026-12-05T04:59:59.000Z"))), ["SCHEDULED", 50_000n, false], "23:59:59 of the day before, already the 5th in UTC");
  assert.deepEqual(status(bogotaToday(new Date("2026-12-05T05:00:00.000Z"))), ["ACTIVE", 40_000n, true]);
});
test("the view writes money as text, also above the safe integers", () => {
  assert.deepEqual(currentPriceView(terms(9_223_372_036_854_775_807n, 9_007_199_254_740_993n), "2026-12-07"), { currentPrice: "9007199254740993", offerApplied: true,
    offer: { price: "9007199254740993", startsOn: "2026-12-05", endsOn: "2026-12-10", status: "ACTIVE" } });
  assert.deepEqual(currentPriceView(null), { currentPrice: null, offerApplied: false, offer: null });
});
