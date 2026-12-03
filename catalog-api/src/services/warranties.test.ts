import assert from "node:assert/strict";
import test from "node:test";
import { inWarranty, warrantyDates, WARRANTY_ERRORS } from "./warranties";
import { closeClaimSchema, exchangeClaimSchema, openClaimSchema, rejectClaimSchema, saleListQuerySchema } from "../schemas/sales.schema";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("warranty dates: the Bogotá day of delivery plus the days; 0 days writes none", () => {
  // 03/12/2026 23:30 in Bogotá is 04/12/2026 04:30 UTC: the warranty starts on the 3rd.
  assert.deepEqual(warrantyDates(new Date("2026-12-04T04:30:00.000Z"), 180), { startsOn: "2026-12-03", endsOn: "2027-06-01" });
  assert.deepEqual(warrantyDates(new Date("2026-12-04T15:00:00.000Z"), 30), { startsOn: "2026-12-04", endsOn: "2027-01-03" });
  assert.equal(warrantyDates(new Date(), 0), null);
  assert.deepEqual([inWarranty("2026-12-04", "2026-12-04"), inWarranty("2026-12-03", "2026-12-04")], [true, false], "the last day still covers");
});

test("claim bodies: the customer's reason, out of warranty only with its confirmation; a refusal needs its reason", () => {
  const base = { operationId: uuid(1), saleLineId: uuid(2), customerReason: "No carga" };
  assert.equal(openClaimSchema.safeParse(base).success, true);
  assert.equal(openClaimSchema.safeParse({ ...base, customerReason: "x" }).success, false);
  assert.equal(openClaimSchema.safeParse({ ...base, outOfWarrantyReason: "Cliente frecuente" }).success, false, "a reason without the confirmation");
  assert.equal(openClaimSchema.safeParse({ ...base, confirmOutOfWarranty: true, outOfWarrantyReason: "Cliente frecuente" }).success, true);
  assert.equal(rejectClaimSchema.safeParse({ operationId: uuid(1), expectedVersion: 1 }).success, false);
  assert.equal(exchangeClaimSchema.safeParse({ operationId: uuid(1), expectedVersion: 1, replacementUnitId: uuid(3) }).success, true);
  assert.equal(closeClaimSchema.safeParse({ operationId: uuid(1), expectedVersion: 0 }).success, false);
  assert.deepEqual([saleListQuerySchema.safeParse({ claim: "open" }).success, saleListQuerySchema.safeParse({ claim: "all" }).success], [true, false]);
});

test("warranty errors carry a Spanish message, never the code", () => {
  for (const [code, [status, message]] of Object.entries(WARRANTY_ERRORS)) { assert.ok(status >= 400 && status < 500, code); assert.ok(!message.includes(code) && message.length > 10, code); }
});
