import assert from "node:assert/strict";
import { claimBody, claimTargets, warrantyLabel, warrantyOf, CLAIM_STATUS } from "../lib/warranty-ui.mjs";
import { describeFailure } from "../lib/sales-ui.mjs";
import { filterSales, FILTER_LABELS, HISTORY_FILTERS, apiStatusOf } from "../lib/sale-detail-ui.mjs";

// Inventario v2, I-6: warranties and claims in the sale detail (docs/inventory-v2-contract.md 9.7).
const today = "2026-12-04";
assert.deepEqual(warrantyLabel({ endsOn: "2027-06-02T00:00:00.000Z" }, today), { tone: "ok", text: "En garantía hasta 02/06/2027", active: true });
assert.deepEqual(warrantyLabel({ endsOn: "2026-12-04" }, today).active, true, "the last day still covers");
assert.deepEqual(warrantyLabel({ endsOn: "2026-12-03" }, today), { tone: "out", text: "Garantía vencida (03/12/2026)", active: false });
assert.deepEqual(warrantyLabel(null, today), { tone: "muted", text: "Sin garantía", active: false });
const line = { id: "l1", inventoryItemId: "i1", itemName: "iPhone 13", quantity: 2, units: [{ unitId: "u1", imei1: "111", releasedAt: null }, { unitId: "u2", imei1: "222", releasedAt: "x" }, { unitId: "u3", imei1: "333", releasedAt: null }],
  warranties: [{ unitId: "u1", endsOn: "2027-06-02" }, { unitId: "u3", endsOn: "2026-01-01" }, { unitId: "u3", endsOn: "2027-06-02" }] };
assert.equal(warrantyOf(line, "u3").endsOn, "2027-06-02", "the latest row: a phone given in exchange inherits the end");
console.log("PASS warranty labels: in force until the last Bogotá day, expired, none; the latest row of a unit");

const quantity = { id: "l2", inventoryItemId: "i2", itemName: "Cargador", quantity: 1, units: [], warranties: [] };
const sale = { status: "DELIVERED", lines: [line, quantity], returns: [] };
const targets = claimTargets(sale, [{ status: "OPEN", saleLineId: "l1", unitId: "u1" }], today);
assert.deepEqual(targets.map(t => [t.key, t.label, t.warranty.active, t.busy]), [["l1:u1", "iPhone 13 · IMEI 111", true, true], ["l1:u3", "iPhone 13 · IMEI 333", true, false], ["l2:", "Cargador", false, false]]);
assert.deepEqual(claimTargets({ ...sale, status: "CONFIRMED" }), [], "only a delivered sale");
assert.deepEqual(claimTargets({ ...sale, returns: [{ lines: [{ saleLineId: "l2", receivedQuantity: 1 }] }] }, [], today).map(t => t.key), ["l1:u1", "l1:u3"], "a line returned in full has no claim");
assert.deepEqual(claimTargets({ ...sale, lines: [{ ...quantity, inventoryItemId: null }] }, [], today), [], "a repair line has no product to claim");
console.log("PASS claim targets: each open phone or line still out, with its warranty and whether a claim is in progress");

assert.deepEqual(claimBody(targets[1], "No carga", false, "").body, { saleLineId: "l1", unitId: "u3", customerReason: "No carga" });
assert.deepEqual(claimBody(targets[2], "No carga", false, "").errors, ["Confirma que abres el reclamo aunque la garantía no esté vigente.", "Escribe por qué lo aceptas fuera de plazo (3 a 300 caracteres)."]);
assert.deepEqual(claimBody(targets[2], "No carga", true, "Cliente frecuente").body, { saleLineId: "l2", customerReason: "No carga", confirmOutOfWarranty: true, outOfWarrantyReason: "Cliente frecuente" });
assert.deepEqual(claimBody(null, "x", false, "").errors.length, 2);
console.log("PASS the claim body: in warranty just the reason; out of warranty the explicit confirmation and its reason");

for (const code of ["CLAIM_ALREADY_OPEN", "OUT_OF_WARRANTY_CONFIRMATION_REQUIRED", "EXCHANGE_NO_STOCK", "REPLACEMENT_UNIT_NOT_AVAILABLE", "CLAIM_NOT_RESOLVED"]) {
  const failure = describeFailure({ status: 409, code }); assert.ok(!failure.title.includes(code) && failure.title !== "No se pudo completar la acción", code);
}
assert.deepEqual(Object.values(CLAIM_STATUS).map(s => s.label), ["Abierto", "Cambiado", "Rechazado", "Cerrado", "En servicio técnico"]);
assert.ok(HISTORY_FILTERS.includes("OPEN_CLAIM")); assert.equal(FILTER_LABELS.OPEN_CLAIM, "Con reclamo abierto");
assert.deepEqual([filterSales([{ status: "CONFIRMED", returns: [] }], "OPEN_CLAIM").length, apiStatusOf("OPEN_CLAIM")], [1, "all"]);
console.log("PASS warranty errors in Spanish, claim statuses and «Con reclamo abierto» in Historial");
