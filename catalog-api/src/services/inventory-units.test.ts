import assert from "node:assert/strict";
import test from "node:test";
import { bucketOf, imeiCheckDigitValid, imeiWarnings, repeatedIdentifier, UNIT_ACTIONS, unitCounts } from "./inventory-units";
import { BUCKET_ACTIONS, defaultWarrantyDays } from "./inventory-v2";
import { planUnitPicks, checkReturnUnits } from "./sale-units";
import { confirmSaleSchema, convertOrderToSaleSchema, returnSaleSchema } from "../schemas/sales.schema";
import { convertProductSchema, createProductSchema, receiveUnitsSchema } from "../schemas/inventory-v2.schema";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("IMEI: the Luhn digit is checked only on 15 digits and only warns", () => {
  assert.equal(imeiCheckDigitValid("356938035643809"), true);
  assert.equal(imeiCheckDigitValid("356938035643808"), false);
  assert.equal(imeiCheckDigitValid("35693803564380"), null, "14 digits: no check digit");
  assert.equal(imeiCheckDigitValid("3569380356438091"), null, "16 digits (IMEISV): not checked");
  assert.deepEqual(imeiWarnings([{ imei1: "356938035643809", imei2: "356938035643808" }]), [{ imei: "356938035643808", code: "IMEI_CHECK_DIGIT" }]);
  assert.equal(receiveUnitsSchema.safeParse({ operationId: uuid(1), units: [{ imei1: "356938035643808" }] }).success, true, "a failing digit is accepted");
});

test("identifiers: IMEI 1 and 2 share one namespace inside a request; serials apart", () => {
  assert.deepEqual(repeatedIdentifier([{ imei1: "35693803564380" }, { imei1: "35000000000000", imei2: "35693803564380" }]), { kind: "IMEI", value: "35693803564380" });
  assert.deepEqual(repeatedIdentifier([{ imei1: "35693803564380", serial: "A1" }, { imei1: "35000000000000", serial: "A1" }]), { kind: "SERIAL", value: "A1" });
  assert.equal(repeatedIdentifier([{ imei1: "35693803564380", serial: "A1" }, { imei1: "35000000000000", serial: "A2" }]), null);
});

test("the «Unidad» column of section 4 matches the buckets of I-4", () => {
  for (const [action, rule] of Object.entries(UNIT_ACTIONS)) {
    const bucket = BUCKET_ACTIONS[action as keyof typeof BUCKET_ACTIONS];
    assert.ok(rule.from.every(status => bucketOf(status) === bucket.from), `${action}: from`);
    assert.equal(bucketOf(rule.to), bucket.to, `${action}: to`);
  }
  assert.deepEqual(["RESERVED", "SOLD", "WRITTEN_OFF", "IN_SERVICE"].map(status => bucketOf(status as never)), [null, null, null, null], "reserved, sold and written off count in no bucket");
  assert.deepEqual(unitCounts([{ status: "IN_REPAIR", count: 2 }, { status: "AVAILABLE", count: 1 }]), { available: 1, reserved: 0, sold: 0, damaged: 0, inRepair: 2, atSupplier: 0, writtenOff: 0, inService: 0 });
});

test("UNIT warranty by condition: new 180, used or refurbished 30", () => {
  assert.deepEqual(["NEW", "USED", "REFURBISHED"].map(condition => defaultWarrantyDays("UNIT", condition as never)), [180, 30, 30]);
  assert.equal(createProductSchema.safeParse({ operationId: uuid(1), name: "iPhone", kind: "UNIT", variant: { sku: "IP" } }).success, true);
  assert.equal(createProductSchema.safeParse({ operationId: uuid(1), name: "Mano de obra", kind: "SERVICE", variant: { sku: "MO" } }).success, true, "SERVICE since I-7");
  assert.equal(createProductSchema.safeParse({ operationId: uuid(1), name: "Otro", kind: "BUNDLE", variant: { sku: "B" } }).success, false);
  assert.equal("kind" in createProductSchema.parse({ operationId: uuid(1), name: "Forro", variant: { sku: "F" } }), false, "omitted: earlier receipts keep their hash");
});

test("sale picks: one unit per item sold on each UNIT line, none elsewhere", () => {
  const lines = [{ inventoryItemId: uuid(10), quantity: 2, kind: "UNIT" }, { inventoryItemId: uuid(11), quantity: 1, kind: "QUANTITY" }];
  assert.throws(() => planUnitPicks(lines, undefined), (error: { code: string; details: { lines: unknown[] } }) => error.code === "UNITS_REQUIRED" && error.details.lines.length === 1);
  assert.throws(() => planUnitPicks(lines, [{ inventoryItemId: uuid(10), unitIds: [uuid(1)] }]), /UNITS_REQUIRED/);
  assert.throws(() => planUnitPicks(lines, [{ inventoryItemId: uuid(10), unitIds: [uuid(1), uuid(2)] }, { inventoryItemId: uuid(11), unitIds: [uuid(3)] }]), /UNITS_NOT_ALLOWED/);
  assert.throws(() => planUnitPicks(lines, [{ inventoryItemId: uuid(10), unitIds: [uuid(1), uuid(1)] }]), /UNIT_REPEATED/);
  assert.deepEqual([...planUnitPicks(lines, [{ inventoryItemId: uuid(10), unitIds: [uuid(1), uuid(2)] }])], [[uuid(10), [uuid(1), uuid(2)]]]);
  assert.equal(planUnitPicks([{ inventoryItemId: uuid(11), quantity: 1, kind: undefined }], undefined).size, 0, "a sale without UNIT lines needs nothing");
});

test("returns by unit: as many units as received, dispositions matching the quantities, only open units of the line", () => {
  const line = { saleLineId: uuid(20), receivedQuantity: 2, resellableQuantity: 1, damagedQuantity: 1 };
  assert.throws(() => checkReturnUnits(line, [uuid(1), uuid(2)]), /UNITS_REQUIRED/);
  assert.throws(() => checkReturnUnits({ ...line, units: [{ unitId: uuid(1), disposition: "RESELLABLE" }, { unitId: uuid(2), disposition: "RESELLABLE" }] }, [uuid(1), uuid(2)]), /RETURN_UNITS_MISMATCH/);
  assert.throws(() => checkReturnUnits({ ...line, units: [{ unitId: uuid(1), disposition: "RESELLABLE" }, { unitId: uuid(9), disposition: "DAMAGED" }] }, [uuid(1), uuid(2)]), /UNIT_NOT_FOUND/);
  assert.doesNotThrow(() => checkReturnUnits({ ...line, units: [{ unitId: uuid(1), disposition: "RESELLABLE" }, { unitId: uuid(2), disposition: "DAMAGED" }] }, [uuid(1), uuid(2)]));
});

test("sale bodies: units optional (older bodies unchanged), never on a draft conversion", () => {
  const base = { operationId: uuid(1), requestId: uuid(2), expectedVersion: 1, payments: [] };
  assert.equal("units" in confirmSaleSchema.parse(base), false);
  assert.equal(confirmSaleSchema.safeParse({ ...base, units: [{ inventoryItemId: uuid(3), unitIds: [uuid(4)] }, { inventoryItemId: uuid(3), unitIds: [uuid(5)] }] }).success, false, "one entry per item");
  assert.equal(convertOrderToSaleSchema.safeParse({ operationId: uuid(1), requestId: uuid(2), mode: "DRAFT", units: [{ inventoryItemId: uuid(3), unitIds: [uuid(4)] }] }).success, false);
  assert.equal(convertOrderToSaleSchema.safeParse({ operationId: uuid(1), requestId: uuid(2), mode: "CONFIRMED", units: [{ inventoryItemId: uuid(3), unitIds: [uuid(4)] }] }).success, true);
  assert.equal(returnSaleSchema.safeParse({ ...base, reason: "Devolución", lines: [{ saleLineId: uuid(3), receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0, units: [{ unitId: uuid(4), disposition: "LOST" }] }] }).success, false);
  assert.equal(convertProductSchema.safeParse({ operationId: uuid(1), expectedVersion: 1, kind: "UNIT", variants: [{ itemId: uuid(3), expectedStockVersion: 1, units: [] }] }).success, true, "a variant with 0 in stock converts without IMEIs");
});

test("returns of a line sold before the conversion: only new units with their IMEI (I-5b)", () => {
  const line = { saleLineId: uuid(20), receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 };
  assert.throws(() => checkReturnUnits({ ...line, units: [{ unitId: uuid(1), disposition: "RESELLABLE" }] }, [], true), /RETURN_UNITS_MISMATCH/);
  assert.doesNotThrow(() => checkReturnUnits({ ...line, units: [{ newUnit: { imei1: "356938035643809" }, disposition: "RESELLABLE" }] }, [], true));
  assert.throws(() => checkReturnUnits({ ...line, units: [{ newUnit: { imei1: "356938035643809" }, disposition: "RESELLABLE" }] }, [uuid(1)], false), /RETURN_UNITS_MISMATCH/, "a line with units takes only its own");
  assert.throws(() => checkReturnUnits({ ...line, receivedQuantity: 2, resellableQuantity: 2, units: [{ newUnit: { imei1: "356938035643809" }, disposition: "RESELLABLE" }, { newUnit: { imei1: "356938035643809" }, disposition: "RESELLABLE" }] }, [], true), /IMEI_REPEATED/);
  assert.equal(returnSaleSchema.safeParse({ operationId: uuid(1), requestId: uuid(2), expectedVersion: 1, reason: "Devolución", lines: [{ ...line, units: [{ newUnit: { imei1: "35693803564380A" }, disposition: "RESELLABLE" }] }] }).success, false, "an IMEI of digits");
});
