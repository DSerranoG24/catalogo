import assert from "node:assert/strict";
import { averageBase, averageCost, describePurchaseFailure, failedItems, lastWith, parsePesos, parsePurchaseDetail, parsePurchaseList, parseQuantity, parseSupplierList, parseSupplierReply,
  parseVariantSearch, parseVariantSuppliers, PAYMENT_MODES, periodRange, purchaseLabel, purchasePreview, roundHalfUp, serverTotal, shareFreight, unitCosts, validatePurchase, validateSupplier } from "../lib/purchases-ui.mjs";

// Compras F2c-3: the summary repeats the server's arithmetic (docs/purchases-contract.md, 6.1 to 6.3) with the examples of the contract.
const passed = [];
const check = (name, work) => { work(); passed.push(name); };
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const today = "2026-12-22";
const line = (extra = {}) => ({ key: "l1", itemId: id(1), productId: id(11), name: "Cargador", sku: "CAR-1", kind: "QUANTITY", part: false, price: "20000", cost: "9000", base: 10,
  quantity: "5", unitCost: "9.500", newSalePrice: "", units: [], suppliers: null, ...extra });
const form = (extra = {}) => ({ supplierId: id(9), purchasedOn: today, freight: "", invoiceReference: "", note: "", method: "CASH", methodNote: "", lines: [line()], ...extra });

check("Average (6.1): the examples of the contract, stock 0, no cost and the rounding half up", () => {
  assert.equal(averageCost(10n, 9000n, 47500n, 5n), 9167n, "10 at 9.000 and 5 at 9.500 → 9.166,67 → 9.167");
  assert.equal(averageCost(0n, 9000n, 47500n, 5n), 9500n, "stock 0: the cost of the purchase");
  assert.equal(averageCost(4n, null, 47500n, 5n), 9500n, "no cost: the cost of the purchase");
  assert.equal(averageCost(0n, null, 10000n, 3n), 3333n, "3 for 10.000 → 3.333");
  assert.equal(roundHalfUp(5n, 2n), 3n, "2,5 → 3"); assert.equal(roundHalfUp(7n, 2n), 4n); assert.equal(roundHalfUp(4n, 3n), 1n);
  assert.equal(averageCost(1n, 0n, 0n, 1n), 0n, "a gift on a free stock stays 0");
  assert.equal(averageCost(3n, 333333n, 500000n, 1n), 375000n, "(3 × 333.333 + 500.000) ÷ 4 = 374.999,75 → 375.000");
});

check("Freight (6.2): by value, the rest on the last line, everything at $0 by quantity, one line and no freight", () => {
  assert.deepEqual(shareFreight([{ value: 60000n, quantity: 1 }, { value: 40000n, quantity: 1 }], 10000n), [6000n, 4000n]);
  assert.deepEqual(shareFreight([{ value: 33333n, quantity: 1 }, { value: 33333n, quantity: 1 }, { value: 33334n, quantity: 1 }], 10000n), [3333n, 3333n, 3334n]);
  assert.deepEqual(shareFreight([{ value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }], 10n), [3n, 3n, 4n]);
  assert.deepEqual(shareFreight([{ value: 0n, quantity: 1 }, { value: 0n, quantity: 3 }], 1000n), [250n, 750n], "all at $0: by quantity");
  assert.deepEqual(shareFreight([{ value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 1n, quantity: 1 }, { value: 0n, quantity: 9 }], 10n), [3n, 3n, 3n, 1n], "a gift at the end takes the rest");
  assert.deepEqual(shareFreight([{ value: 12345n, quantity: 2 }], 999n), [999n], "one line takes it all");
  assert.deepEqual(shareFreight([{ value: 100n, quantity: 1 }, { value: 200n, quantity: 1 }], 0n), [0n, 0n]);
  const many = shareFreight(Array.from({ length: 200 }, (_, i) => ({ value: BigInt(1000 + i * 7), quantity: 1 })), 123457n);
  assert.equal(many.reduce((a, b) => a + b, 0n), 123457n, "200 lines always add up");
});

check("Phones (6.3): each with its cost and freight, the rest on the last one; the average counts the phones by status", () => {
  assert.deepEqual(unitCosts(1000000n, 3), [333333n, 333333n, 333334n]);
  assert.deepEqual(unitCosts(0n, 2), [0n, 0n]);
  const units = { available: 2, reserved: 1, sold: 7, damaged: 1, inRepair: 1, atSupplier: 1, writtenOff: 4 };
  assert.equal(averageBase({ stock: 2, damagedStock: 2, atSupplierStock: 1, units }, "UNIT"), 6, "reserved counts, sold and written off do not");
  assert.equal(averageBase({ stock: 10, damagedStock: 2, atSupplierStock: 1, units: null }, "QUANTITY"), 13);
  assert.equal(purchaseLabel(7), "CP-0007"); assert.equal(purchaseLabel(12345), "CP-12345");
});

check("Summary: the same figures as the server for the example of the contract (freight 3.000 over 45.000 and 15.000)", () => {
  const preview = purchasePreview([line({ quantity: "5", unitCost: "9.000" }), line({ key: "l2", itemId: id(2), price: null, cost: null, base: 0, quantity: "10", unitCost: "1.500" })], "3.000");
  assert.equal(preview.complete, true);
  assert.deepEqual([preview.subtotal, preview.freight, preview.total], [60000n, 3000n, 63000n]);
  assert.deepEqual(preview.lines.map(l => [l.value, l.share, l.landed, l.landedUnit, l.costBefore, l.costAfter]), [[45000n, 2250n, 47250n, 9450n, 9000n, 9150n], [15000n, 750n, 15750n, 1575n, null, 1575n]]);
  const phones = purchasePreview([line({ kind: "UNIT", base: 0, cost: null, units: [1, 2, 3].map(n => ({ key: `u${n}`, imei1: "", imei2: "", serial: "" })), unitCost: "330.000" })], "10.000");
  assert.deepEqual(phones.lines[0].units, [333333n, 333333n, 333334n], "3 phones for 1.000.000");
  assert.equal(purchasePreview([line({ unitCost: "" })], "").complete, false, "a line without cost: nothing to add up");
  assert.equal(purchasePreview([], "").complete, false);
});

check("Validations: quantity, cost, missing price, a spare part without price, IMEI, date, supplier and the body", () => {
  const ok = validatePurchase(form({ freight: "1.000" }), today);
  assert.deepEqual(ok.body, { supplierId: id(9), purchasedOn: today, freight: "1000", payment: { method: "CASH" }, expectedTotal: "48500", lines: [{ itemId: id(1), quantity: 5, unitCost: "9500" }] });
  const errorsOf = extra => { const r = validatePurchase(form({ lines: [line(extra)] }), today); return [r.body, (r.lineErrors.l1 ?? []).join(" ")]; };
  for (const quantity of ["0", "-1", "1,5", "", "100001", "abc"]) { const [body, text] = errorsOf({ quantity }); assert.equal(body, null, quantity); assert.match(text, /cantidad va de 1/, quantity); }
  for (const unitCost of ["", "1,5", "-3", "abc"]) { const [body, text] = errorsOf({ unitCost }); assert.equal(body, null, unitCost); assert.match(text, /costo/, unitCost); }
  assert.deepEqual(errorsOf({ unitCost: "0" })[1], "", "a gift: cost 0 is valid");
  assert.match(errorsOf({ price: null })[1], /No tiene precio de venta/);
  assert.match(errorsOf({ price: null, newSalePrice: "0" })[1], /precio de venta va de/);
  const priced = validatePurchase(form({ lines: [line({ price: null, newSalePrice: "25.000" })] }), today); assert.equal(priced.body.lines[0].newSalePrice, "25000");
  const part = validatePurchase(form({ lines: [line({ part: true, price: null })] }), today); assert.equal(part.body.lines[0].newSalePrice, undefined, "a spare part goes with no price");
  const phone = rows => validatePurchase(form({ lines: [line({ kind: "UNIT", units: rows.map((imei1, i) => ({ key: `u${i}`, imei1, imei2: "", serial: "" })) })] }), today);
  assert.match(phone([]).lineErrors.l1.join(" "), /IMEI de cada equipo/);
  assert.match(phone(["123"]).lineErrors.l1.join(" "), /14 a 16 dígitos/);
  assert.match(phone(["356938035643809", "356938035643809"]).lineErrors.l1.join(" "), /repetido/);
  const good = phone(["356938035643809", "35693803564380 1"]); assert.deepEqual(good.body.lines[0].units, [{ imei1: "356938035643809" }, { imei1: "356938035643801" }]); assert.equal(good.body.lines[0].quantity, 2, "the quantity is the number of IMEI");
  assert.ok(good.warnings.l1?.some(w => /no pasa la verificación/.test(w)), "Luhn warns without blocking");
  assert.match(validatePurchase(form({ supplierId: "" }), today).errors.join(" "), /proveedor/);
  assert.match(validatePurchase(form({ purchasedOn: "2026-12-23" }), today).errors.join(" "), /últimos cinco años/);
  assert.match(validatePurchase(form({ purchasedOn: "2021-12-21" }), today).errors.join(" "), /últimos cinco años/);
  assert.match(validatePurchase(form({ lines: [] }), today).errors.join(" "), /al menos un producto/);
  assert.match(validatePurchase(form({ freight: "3,5" }), today).errors.join(" "), /flete/);
  assert.match(validatePurchase(form({ method: "OTHER" }), today).errors.join(" "), /Otro/);
  assert.deepEqual(validatePurchase(form({ method: "OTHER", methodNote: "Bancolombia" }), today).body.payment, { method: "OTHER", methodNote: "Bancolombia" });
  assert.match(validatePurchase(form({ lines: [line({ quantity: "100000", unitCost: "99999999999999999" })] }), today).lineErrors.l1.join(" "), /costo va en pesos/);
  assert.match(validatePurchase(form({ lines: [line({ quantity: "100000", unitCost: "100.000.000.000.000" })] }), today).errors.join(" "), /supera el límite/);
  assert.deepEqual([parsePesos("1.500.000"), parsePesos(""), parsePesos("", { empty: 0n }), parsePesos("1,5"), parseQuantity("12"), parseQuantity("012")], [1500000n, null, 0n, null, 12, null]);
  assert.deepEqual(PAYMENT_MODES.map(mode => mode.id), ["CASH"], "only «De contado» in F2c-3; «Fiado» arrives in F2c-4");
});

check("Supplier: name, phone and note as the API takes them", () => {
  assert.deepEqual(validateSupplier({ name: "  Distribuidora   Sur ", phone: "300 123 4567", note: "" }).body, { name: "Distribuidora Sur", phone: "300 123 4567", note: null });
  assert.match(validateSupplier({ name: "A", phone: "", note: "" }).errors.join(" "), /2 a 120/);
  assert.match(validateSupplier({ name: "Sur", phone: "12", note: "" }).errors.join(" "), /7 a 15 dígitos/);
  assert.match(validateSupplier({ name: "Sur", phone: "abc1234567", note: "" }).errors.join(" "), /7 a 15 dígitos/);
  assert.match(validateSupplier({ name: "Sur", phone: "", note: "x".repeat(301) }).errors.join(" "), /300/);
});

check("Dates of the list: hoy, este mes and a range", () => {
  assert.deepEqual(periodRange("today", today), { from: today, to: today });
  assert.deepEqual(periodRange("month", today), { from: "2026-12-01", to: today });
  assert.deepEqual(periodRange("range", today, "2026-11-01", "2026-11-30"), { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(periodRange("range", today, "2026-12-01", "2026-11-30"), null, "reversed");
  assert.deepEqual(periodRange("all", today), {});
});

check("Answers of the API: suppliers, list (with or without units), detail, «A quién le compro esto» and the search", () => {
  const supplier = { id: id(9), name: "Distribuidora Sur", phone: "3001234567", note: null, active: true, version: 2, purchases: 3, lastPurchasedOn: today, createdAt: "x", updatedAt: "x" };
  assert.equal(parseSupplierList({ result: { items: [supplier], page: 1, hasMore: false } }).items[0].purchases, 3);
  assert.equal(parseSupplierReply({ result: { supplier, idempotent: false } }).version, 2);
  const row = { id: id(5), number: 1, label: "CP-0001", status: "REGISTERED", purchasedOn: today, supplier: { id: id(9), name: "Sur", active: true }, total: "63000", lines: 2 };
  assert.equal(parsePurchaseList({ result: { items: [{ ...row, units: 15 }], page: 1, hasMore: false } }).items[0].units, 15);
  assert.equal(parsePurchaseList({ result: { items: [row], page: 1, hasMore: false } }).items[0].units, null, "an API before F2c-3: no units");
  const detail = { ...row, subtotal: "60000", freight: "3000", paidAmount: "63000", paidMethod: "CASH", lines: [{ id: id(6), position: 0, itemId: id(1), itemName: "Cargador", sku: "C", quantity: 5, unitCost: "9000",
    lineValue: "45000", freightShare: "2250", landedTotal: "47250", landedUnitCost: "9450", stockBefore: 10, costBefore: "9000", costAfter: "9150", newSalePrice: null, units: [] }] };
  assert.equal(parsePurchaseDetail({ result: detail }).purchase.lines[0].costAfter, "9150");
  assert.equal(parsePurchaseDetail({ result: { purchase: detail, idempotent: true } }).idempotent, true);
  assert.throws(() => parsePurchaseDetail({ result: { id: id(5) } }));
  const suppliers = parseVariantSuppliers({ result: { itemId: id(1), suppliers: [{ supplierId: id(9), name: "Sur", active: true, purchases: 1, last: { purchaseId: id(5), label: "CP-0001", purchasedOn: today, unitCost: "9000", landedUnitCost: "9450" } },
    { supplierId: id(8), name: "Norte", active: false, purchases: 0, last: null }] } }).suppliers;
  assert.deepEqual([lastWith(suppliers, id(9))?.unitCost, lastWith(suppliers, id(8)), lastWith(null, id(9))], ["9000", null, null]);
  const search = parseVariantSearch({ result: { exact: { productId: id(11), variantId: id(1), matchedBy: "SKU" }, products: [
    { id: id(11), name: "Cargador", kind: "QUANTITY", variants: [{ id: id(1), name: "Cargador 20W", sku: "CAR-1", attributes: [{ name: "Color", value: "Negro" }], price: "20000", exact: true }] },
    { id: id(12), name: "Cambio de pantalla", kind: "SERVICE", variants: [{ id: id(2), name: "Cambio", sku: "SRV", attributes: [], price: "50000" }] }] } });
  assert.deepEqual([search.hits.length, search.exact?.variantId, search.hits[0].attributes], [1, id(1), "Negro"], "a service is not bought");
});

check("Errors: the server's sentence with a title and the way out; never a raw code", () => {
  const api = (status, code, extra = {}) => Object.assign(new Error("x"), { status, code, details: { error: code, message: "El proveedor está inactivo: no se le registran compras nuevas. Reactívalo o elige otro.", ...extra } });
  const inactive = describePurchaseFailure(api(409, "SUPPLIER_INACTIVE"));
  assert.deepEqual([inactive.title, inactive.action, inactive.detail], ["El proveedor está inactivo", "reactivate", "El proveedor está inactivo: no se le registran compras nuevas. Reactívalo o elige otro."]);
  const total = describePurchaseFailure(api(409, "TOTAL_CHANGED", { message: "El total cambió desde que lo revisaste. Revisa la compra antes de registrarla.", details: { total: "64000" } }));
  assert.deepEqual([total.action, serverTotal(total)], ["confirmTotal", "64000"]);
  const priced = describePurchaseFailure(api(409, "PRICE_REQUIRED", { message: "Una variante que vendes no tiene precio de venta.", details: { itemIds: [id(1)] } }));
  assert.deepEqual(failedItems(priced), [id(1)]);
  const raw = describePurchaseFailure(api(409, "SUPPLIER_INACTIVE", { message: "SUPPLIER_INACTIVE" }));
  assert.doesNotMatch(raw.detail, /SUPPLIER_INACTIVE/, "a raw code never reaches the screen");
  assert.equal(describePurchaseFailure(new Error("offline")).action, "retry");
  assert.equal(describePurchaseFailure(api(401, "AUTH_REQUIRED")).action, "login");
  assert.equal(describePurchaseFailure(api(500, "PURCHASES_UNAVAILABLE")).action, "retry");
  assert.equal(describePurchaseFailure(api(409, "IDEMPOTENCY_CONFLICT")).action, "list");
});

console.log(passed.map(name => `PASS ${name}`).join("\n"));
