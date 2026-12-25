import assert from "node:assert/strict";
import { addScan, checkUnitRows, dropUnits, inBusiness, isImei, legacyReturnLine, linesNeedingUnits, luhnValid, normalizeImei, parseLookup, parseUnitList, saleUnitsBody,
  unitReturnLine, unitsBody, unitWarranty, UNIT_ACTION_FROM, UNIT_EVENTS, UNIT_STATUS, returnedText, voidedText } from "../lib/inventory-units-ui.mjs";
import { inventoryFailure, parseProductPage } from "../lib/inventory-v2-ui.mjs";
import { describeFailure } from "../lib/sales-ui.mjs";
import { conversionFailure, convertOrder, ConversionKeys } from "../lib/order-conversion.mjs";

// Inventario v2, I-5b: pure rules of the phones by IMEI (docs/inventory-v2-contract.md 9.6).
const cost = text => /^[0-9.]+$/.test(String(text).trim()) ? BigInt(String(text).replace(/\./g, "")) : null;
assert.equal(normalizeImei("35 693803-5643809"), "356938035643809");
assert.deepEqual(["356938035643809", "35693803564380", "3569380356438091", "1234", "35693803564380A"].map(isImei), [true, true, true, false, false]);
assert.deepEqual([luhnValid("356938035643809"), luhnValid("356938035643808"), luhnValid("35693803564380")], [true, false, null]);
assert.deepEqual([unitWarranty("NEW"), unitWarranty("USED"), unitWarranty("REFURBISHED")], [180, 30, 30]);
console.log("PASS IMEI format, Luhn (15 digits only) and the warranty by condition");

// Scanning: each Enter adds a row; repeated IMEIs (also across IMEI 1 and 2) mark both rows; Luhn only warns.
let rows = [];
for (const [index, scan] of ["356938035643809", "35 6938035643808", "", "356938035643809"].entries()) rows = addScan(rows, scan, `k${index}`);
assert.deepEqual(rows.map(row => row.imei1), ["356938035643809", "356938035643808", "356938035643809"]);
let checks = checkUnitRows(rows, cost);
assert.ok(checks[0].errors.some(e => e.includes("repetido")) && checks[2].errors.some(e => e.includes("repetido")), "both repeated rows are marked");
assert.deepEqual([checks[1].errors, checks[1].warnings.length], [[], 1], "a failing Luhn digit warns without blocking");
rows = [{ key: "a", imei1: "12345", imei2: "", serial: "con espacio", cost: "x" }, { key: "b", imei1: "356938035643809", imei2: "356938035643809", serial: "", cost: "" }];
checks = checkUnitRows(rows, cost);
assert.equal(checks[0].errors.length, 3); assert.ok(checks[1].errors.includes("El IMEI 2 repite el IMEI 1."));
assert.deepEqual(unitsBody([{ key: "c", imei1: "356938035643809", imei2: "", serial: " SN-1 ", cost: "1.200.000" }], cost), [{ imei1: "356938035643809", serial: "SN-1", purchaseCost: "1200000" }]);
console.log("PASS rows of «Registrar equipos»: scan per Enter, repeated and malformed marked before sending, Luhn warning, the API body");

const list = parseUnitList({ result: { variant: { id: "v", name: "iPhone 13", sku: "IP13", kind: "UNIT" }, counts: { available: 1, reserved: 0, sold: 0, damaged: 0, inRepair: 0, atSupplier: 0, writtenOff: 0 },
  units: [{ id: "u", imei1: "356938035643809", imei2: null, serial: null, condition: "NEW", purchaseCost: "1900000", note: null, status: "AVAILABLE", version: 1, createdAt: "2026-12-03T10:00:00Z", saleId: null }], page: 1, pageSize: 50, hasMore: false } });
assert.equal(list.units[0].purchaseCost, "1900000");
assert.throws(() => parseUnitList({ result: { variant: {}, counts: {}, units: [{ id: "u", status: "LOST" }], hasMore: false } }), /No se pudo validar/);
assert.equal(parseLookup({ result: { unit: null } }), null);
assert.equal(parseLookup({ result: { unit: { ...list.units[0], matchedBy: "IMEI", variant: { id: "v", name: "iPhone 13", sku: "IP13" }, product: { id: "p", name: "iPhone 13", kind: "UNIT" } } } }).variant.sku, "IP13");
// F2c-5b: the voided purchases of an IMEI (docs/purchases-contract.md, 21); an API before it sends none.
const found = extra => parseLookup({ result: { unit: { ...list.units[0], matchedBy: "IMEI", variant: { id: "v", name: "iPhone 13", sku: "IP13" }, product: { id: "p", name: "iPhone 13", kind: "UNIT" }, ...extra } } });
const cp = n => ({ id: `c${n}`, label: `CP-000${n}` });
assert.deepEqual(found({}).voidedPurchases, []); assert.equal(voidedText(found({})), null);
assert.deepEqual(found({ voidedPurchases: [cp(1), { id: 3 }, null] }).voidedPurchases, [cp(1)]);
assert.deepEqual(voidedText(found({ status: "AVAILABLE", voidedPurchases: [cp(1)] })), { before: "También estuvo en la compra anulada", after: "" });
assert.equal(voidedText(found({ status: "SOLD", voidedPurchases: [cp(1), cp(2)] })).before, "También estuvo en las compras anuladas");
assert.deepEqual(voidedText(found({ status: "WRITTEN_OFF", voidedPurchases: [cp(1)] })), { before: "Es de la compra anulada", after: "Puedes volver a registrar este IMEI." });
// F2c-8: the returns to a supplier in force where one was; an older API sends none.
const dp = n => ({ id: `d${n}`, label: `DP-000${n}` });
assert.deepEqual(found({}).supplierReturns, []); assert.equal(returnedText(found({})), null); assert.deepEqual(found({ supplierReturns: [dp(1), { label: "x" }, 7] }).supplierReturns, [dp(1)]);
assert.equal(returnedText(found({ status: "WRITTEN_OFF", supplierReturns: [dp(1)] })), "Se devolvió al proveedor en DP-0001. Puedes volver a registrar este IMEI.");
assert.equal(returnedText(found({ status: "AVAILABLE", supplierReturns: [dp(1)] })), "Antes se devolvió al proveedor en la devolución DP-0001.");
assert.equal(returnedText(found({ status: "SOLD", supplierReturns: [dp(1), dp(2)] })), "Antes se devolvió al proveedor en las devoluciones DP-0001, DP-0002.");
assert.equal(UNIT_EVENTS.PURCHASE_VOIDED, "Baja por anular su compra");
assert.deepEqual(Object.keys(UNIT_STATUS).map(status => UNIT_STATUS[status].label), ["Disponible", "Apartado", "Vendido", "Averiado", "En reparación", "En proveedor", "Dado de baja", "En servicio técnico"]);
assert.deepEqual(UNIT_ACTION_FROM.WRITE_OFF, ["DAMAGED", "IN_REPAIR"]);
assert.equal(inBusiness({ available: 4, reserved: 1, sold: 3, damaged: 1, inRepair: 0, atSupplier: 1, writtenOff: 2 }), 7);
const page = parseProductPage({ result: { page: 1, hasMore: false, products: [{ id: "p", name: "iPhone 13", kind: "UNIT", status: "ACTIVE", version: 1, brand: null, description: null, category: null, primaryImage: null,
  summary: { variantCount: 1, stock: 4, minPrice: "1", maxPrice: "1", withoutPrice: 0, reservedUnits: 1 }, variants: [{ id: "v", productId: "p", name: "iPhone 13", sku: "IP13", barcode: null, attributes: [], condition: "NEW", warrantyDays: 180,
    stock: 4, minimumStock: 0, dataVersion: 1, stockVersion: 1, price: "1", cost: null, termsVersion: 1, units: { available: 4, reserved: 1, sold: 3, damaged: 1, inRepair: 0, atSupplier: 1, writtenOff: 2 } }] }] } });
assert.deepEqual([page.products[0].summary.reservedUnits, page.products[0].variants[0].units.sold], [1, 3]);
console.log("PASS replies: units, lookup, statuses in Spanish and the counts per status of a product");

// Vender: which lines need phones, the body and a phone another sale took.
const ticket = [{ itemId: "a", kind: "UNIT", quantity: 2, units: [{ id: "u1", imei1: "1", condition: "NEW" }] }, { itemId: "b", kind: "QUANTITY", quantity: 3 }, { itemId: "c", kind: "UNIT", quantity: 1, units: [{ id: "u3", imei1: "3", condition: "USED" }] }];
assert.deepEqual(linesNeedingUnits(ticket).map(line => line.itemId), ["a"]);
assert.deepEqual(saleUnitsBody(ticket), { units: [{ inventoryItemId: "a", unitIds: ["u1"] }, { inventoryItemId: "c", unitIds: ["u3"] }] });
assert.deepEqual(saleUnitsBody([{ itemId: "b", kind: "QUANTITY", quantity: 1 }]), {}, "a ticket without phones sends no units (older bodies unchanged)");
assert.deepEqual(linesNeedingUnits(dropUnits(ticket, ["u3"])).map(line => line.itemId), ["a", "c"]);
console.log("PASS Vender: lines needing phones, the units body and dropping a phone another sale took");

// Returns by phone, and of a line sold before the conversion (the returned phone's IMEI).
assert.equal(unitReturnLine("l", { u1: "", u2: "" }), null);
assert.deepEqual(unitReturnLine("l", { u1: "RESELLABLE", u2: "DAMAGED", u3: "" }), { saleLineId: "l", receivedQuantity: 2, resellableQuantity: 1, damagedQuantity: 1, units: [{ unitId: "u1", disposition: "RESELLABLE" }, { unitId: "u2", disposition: "DAMAGED" }] });
assert.deepEqual(legacyReturnLine("l", [{ key: "x", imei1: "35693803564380 9", imei2: "", serial: "", cost: "", disposition: "DAMAGED" }], cost),
  { saleLineId: "l", receivedQuantity: 1, resellableQuantity: 0, damagedQuantity: 1, units: [{ newUnit: { imei1: "356938035643809" }, disposition: "DAMAGED" }] });
console.log("PASS returns phone by phone and of a line sold before the conversion");

// Errors in Spanish, never the raw code.
for (const code of ["IMEI_TAKEN", "UNIT_WRONG_STATE", "UNITS_COUNT_MISMATCH", "CONVERSION_HAS_DAMAGED", "VARIANT_HAS_OPEN_SALES", "UNIT_TRACKED"]) {
  const failure = inventoryFailure({ status: 409, code }); assert.ok(failure.title && !failure.title.includes(code) && !failure.detail.includes(code), code);
}
for (const code of ["UNITS_REQUIRED", "UNIT_NOT_AVAILABLE", "UNIT_NOT_FOUND", "RETURN_UNITS_MISMATCH", "IMEI_TAKEN"]) {
  const failure = describeFailure({ status: 409, code }); assert.ok(!failure.title.includes(code) && failure.title !== "No se pudo completar la acción", code);
}
assert.deepEqual(conversionFailure({ status: 409, code: "UNITS_REQUIRED", details: { lines: [{ inventoryItemId: "i", quantity: 2, chosen: 0 }] } }), { kind: "unitsRequired", lines: [{ inventoryItemId: "i", quantity: 2 }] });
assert.equal(conversionFailure({ status: 409, code: "UNIT_NOT_AVAILABLE", details: { unitIds: ["u"] } }).kind, "unitTaken");
const sent = [];
await convertOrder({ keys: new ConversionKeys(), orderId: "o", mode: "CONFIRMED", acceptPriceDifference: false, units: [{ inventoryItemId: "i", unitIds: ["u"] }], newId: () => "id", send: async (path, body) => { sent.push(body); return { sale: {} }; } });
await convertOrder({ keys: new ConversionKeys(), orderId: "o", mode: "DRAFT", acceptPriceDifference: false, units: [{ inventoryItemId: "i", unitIds: ["u"] }], newId: () => "id", send: async (path, body) => { sent.push(body); return { sale: {} }; } });
assert.deepEqual([sent[0].units, "units" in sent[1]], [[{ inventoryItemId: "i", unitIds: ["u"] }], false], "a draft conversion never sends units");
console.log("PASS errors of phones in Spanish; the order conversion asks for phones and sends them only when confirming");
