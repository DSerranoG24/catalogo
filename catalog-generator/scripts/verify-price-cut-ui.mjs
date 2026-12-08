// V-1: the price cut helpers of Vender, Historial and the sale detail (lib/price-cut-ui.mjs).
import assert from "node:assert/strict";
import { belowCost, belowCostWarning, checkCut, cutFields, cutText, DISCOUNT_REASONS, hasCut, lineCut, parseFinalPrice, sameCut } from "../lib/price-cut-ui.mjs";

assert.deepEqual(DISCOUNT_REASONS.map(reason => reason.label), ["Negociación con el cliente", "Cliente frecuente", "Producto con detalle", "Otro"]);
assert.deepEqual(parseFinalPrice("$ 60.000", "65000"), { price: "60000" });
assert.deepEqual(parseFinalPrice("0", "65000"), { price: "0" }, "a gift is a valid final price");
assert.match(parseFinalPrice("65.001", "65000").error, /mayor que el de lista \(\$\s65\.000\)/);
for (const bad of ["", "60,5", "-1", "abc"]) assert.match(parseFinalPrice(bad, "65000").error, /sin decimales/);

assert.deepEqual(checkCut({ listPrice: "65000", finalText: "65.000", code: null, other: "" }), { errors: [], cut: null }, "the list price is no cut");
assert.deepEqual(checkCut({ listPrice: "65000", finalText: "60.000", code: null, other: "" }).errors, ["Elige el motivo de la rebaja."]);
assert.deepEqual(checkCut({ listPrice: "65000", finalText: "60.000", code: "NEGOTIATION", other: "ignored" }).cut, { finalPrice: "60000", reason: "Negociación con el cliente", reasonCode: "NEGOTIATION" });
assert.match(checkCut({ listPrice: "65000", finalText: "60.000", code: "OTHER", other: " ab " }).errors[0], /3 a 200/);
assert.match(checkCut({ listPrice: "65000", finalText: "60.000", code: "OTHER", other: "x".repeat(201) }).errors[0], /3 a 200/);
assert.deepEqual(checkCut({ listPrice: "65000", finalText: "60.000", code: "OTHER", other: "  Caja abierta " }).cut, { finalPrice: "60000", reason: "Caja abierta", reasonCode: "OTHER" });

assert.equal(cutText("65000", "60000").replace(/ /g, " "), "$ 65.000 → $ 60.000 · rebaja $ 5.000");
assert.deepEqual([belowCost("45000", "50000"), belowCost("50000", "50000"), belowCost("1", null)], [true, false, false]);

const product = { unitPrice: "65000", unitDiscount: "5000", listPrice: null, discountReason: "Cliente frecuente", discountReasonCode: "FREQUENT_CUSTOMER" };
assert.deepEqual(lineCut(product), { listPrice: "65000", finalPrice: "60000", discount: "5000", reason: "Cliente frecuente", reasonCode: "FREQUENT_CUSTOMER" });
assert.deepEqual(lineCut({ unitPrice: "18000", unitDiscount: "2000" }).reason, null, "a discount saved before V-1 has no reason");
assert.equal(lineCut({ unitPrice: "100000", unitDiscount: "0", listPrice: "120000" }), null, "a service changes its price (I-7)");
assert.deepEqual([hasCut({ lines: [product] }), hasCut({ lines: [{ ...product, unitDiscount: "0" }] }), hasCut({})], [true, false, false]);

const sale = { warnings: [{ code: "BELOW_COST", saleLineId: "a", inventoryItemId: "i", unitCost: "50000", finalUnitPrice: "45000" }, null] };
assert.deepEqual([belowCostWarning(sale, "a"), belowCostWarning(sale, "b"), belowCostWarning({}, "a"), belowCostWarning(null, "a")], [{ unitCost: "50000" }, null, null, null]);

const cut = { finalPrice: "60000", reason: "Cliente frecuente", reasonCode: "FREQUENT_CUSTOMER" };
assert.deepEqual(cutFields({ unitDiscount: "0", cut }), { finalUnitPrice: "60000", discountReason: "Cliente frecuente", discountReasonCode: "FREQUENT_CUSTOMER" });
assert.deepEqual(cutFields({ unitDiscount: "0" }), { unitDiscount: "0" });
assert.equal(sameCut(product, cutFields({ unitDiscount: "0", cut })), true);
assert.equal(sameCut(product, cutFields({ unitDiscount: "0", cut: { ...cut, reason: "Otro motivo", reasonCode: "OTHER" } })), false);
assert.equal(sameCut({ ...product, unitDiscount: "0", discountReason: null, discountReasonCode: null }, { unitDiscount: "0" }), true);
console.log("price-cut-ui: ok");

// C-5: with an offer, the reference of the cut is the offer, and the error says so.
assert.match(parseFinalPrice("60.000", "55000", true).error, /mayor que el de oferta \(\$\s55\.000\)/);
assert.deepEqual(checkCut({ listPrice: "55000", finalText: "55.000", code: null, other: "", offerApplied: true }), { errors: [], cut: null });
console.log("PASS cut measured against the offer");
