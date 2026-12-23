import assert from "node:assert/strict";
import { buildReturn, emptyReturnForm, looksLikeGoods, parseItemReturnOptions, parsePurchaseReturnOptions, parseReturnPreview, parseSupplierReturn, returnCostNote, settlementText } from "../lib/supplier-returns-ui.mjs";

// F2c-7 (docs/purchases-contract.md, 23): the rules of «Devolver al proveedor» in the panel.
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, today = "2026-12-23", passed = [];
const check = (name, work) => { work(); passed.push(name); }, norm = value => value.replace(/\s/g, " ");
const options = parsePurchaseReturnOptions({ result: { purchase: { id: id(5), label: "CP-0001", purchasedOn: "2026-12-20" }, supplier: { id: id(9), name: "Sur" }, lines: [
  { itemId: id(1), itemName: "Cargador", kind: "QUANTITY", left: 7, returned: 3, damaged: 1, available: 5, atSupplier: 4, landedUnitCost: "12500", units: [] },
  { itemId: id(2), itemName: "iPhone", kind: "UNIT", left: 2, returned: 0, damaged: 0, available: 1, atSupplier: 0, landedUnitCost: null, units: [{ unitId: id(21), imei1: "490154203237518", status: "AVAILABLE", cost: "300000", returnable: true }, { unitId: id(22), imei1: "356938035643809", status: "SOLD", cost: "300000", returnable: false }] }] } });
const form = extra => ({ ...emptyReturnForm(today), reason: "Defectuoso", ...extra }), build = extra => buildReturn({ purchaseId: id(5) }, options.rows, form(extra), { today, since: "2026-12-20" });

check("What goes back: by quantity and by phone, from where it is, never more than there is or than what is left of the purchase", () => {
  const some = build({ quantities: { [id(1)]: { available: "2", atSupplier: "1" } }, units: [id(21), id(22)] });
  assert.deepEqual(some.body, { purchaseId: id(5), lines: [{ itemId: id(1), available: 2, atSupplier: 1 }, { itemId: id(2), unitIds: [id(21)] }], settlement: "CREDIT", reason: "Defectuoso", returnedOn: today }, "a sold phone never goes");
  for (const [typed, reason] of [[{ available: "6" }, /solo hay 5 disponibles/], [{ atSupplier: "5" }, /solo hay 4 donde el proveedor/], [{ available: "4", atSupplier: "4" }, /quedan 7 por devolver/], [{ available: "1,5" }, /sin decimales/], [{ available: "-1" }, /sin decimales/], [{ available: "0" }, /Elige qué/], [{}, /Elige qué/]]) { const wrong = build({ quantities: { [id(1)]: typed } }); assert.deepEqual([wrong.ask, wrong.body], [null, null]); assert.match(wrong.errors[0], reason); }
});
check("The settlement: a refund takes its method; the amount recognised travels only if it is another; reason and date", () => {
  const quantities = { [id(1)]: { available: "1" } };
  assert.deepEqual(build({ quantities, settlement: "REFUND", method: "NEQUI", reference: " 88 " }).body.refund, { method: "NEQUI", reference: "88" });
  assert.match(build({ quantities, settlement: "REFUND", method: "OTHER" }).errors[0], /Otro/); assert.equal(build({ quantities, method: "OTHER" }).body.refund, undefined);
  assert.equal(build({ quantities, otherAmount: true, amount: "9.000" }).ask.amount, "9000"); assert.equal(build({ quantities, amount: "9.000" }).ask.amount, undefined); assert.equal(build({ quantities, otherAmount: true, amount: "0" }).ask.amount, "0"); assert.match(build({ quantities, otherAmount: true }).errors[0], /reconoció/);
  const noReason = build({ quantities, reason: " " }); assert.ok(noReason.ask, "the preview does not wait for the reason"); assert.equal(noReason.body, null);
  assert.match(build({ quantities, returnedOn: "2026-12-24" }).errors[0], /futura/); assert.match(build({ quantities, returnedOn: "2026-12-19" }).errors[0], /anterior a la compra/);
  assert.match(buildReturn({ supplierId: "" }, options.rows, form({ quantities }), { today }).errors[0], /proveedor/); assert.equal(buildReturn({ supplierId: id(9) }, options.rows, form({ quantities }), { today }).body.supplierId, id(9));
});
check("From what is at the supplier: each purchase it came in, and «No está en Compras»", () => {
  const phones = parseItemReturnOptions({ result: { item: { itemId: id(2), itemName: "iPhone", kind: "UNIT", atSupplier: 2, unitCost: null }, lastSupplier: { id: id(9), name: "Sur" }, purchases: [], units: [{ unitId: id(21), imei1: "1", cost: "5", purchase: { id: id(5), label: "CP-0001" } }, { unitId: id(22), imei1: "2", cost: null, purchase: null }] } });
  assert.deepEqual(phones.sources.map(source => [source.purchaseId, source.label, source.row.units.length]), [[id(5), "Compra CP-0001", 1], [null, "No está en Compras", 1]]);
  const pieces = parseItemReturnOptions({ result: { item: { itemId: id(1), itemName: "Cargador", kind: "QUANTITY", atSupplier: 4, unitCost: "9000" }, lastSupplier: null, units: [], purchases: [{ id: id(5), label: "CP-0001", left: 3, supplier: { id: id(9), name: "Sur" } }, { id: id(6), label: "CP-0002", left: 0, supplier: null }] } });
  assert.deepEqual(pieces.sources.map(source => [source.label, source.row.atSupplier, source.row.available]), [["Compra CP-0001 · Sur", 3, 0], ["No está en Compras", 4, 0]]); assert.throws(() => parseItemReturnOptions({ result: {} }));
});
check("The preview, the return and what it does with the money, in words", () => {
  const line = { itemId: id(1), itemName: "Cargador", quantity: 3, available: 3, value: "37500", stockBefore: 20, stockAfter: 17, costBefore: "10750", costAfter: "10441", outcome: "RECALCULATED" };
  const preview = parseReturnPreview({ result: { supplier: { id: id(9), name: "Sur" }, value: "37500", amount: "37500", revision: "r", debtBefore: "125000", debtAfter: "87500", toCredit: "0", applied: { total: "37500", documents: [{ type: "PURCHASE", id: id(5), label: "CP-0001", amount: "37500" }] }, lines: [line] } });
  assert.equal(norm(settlementText({ settlement: "CREDIT", ...preview }, "Sur")), "Paga $ 37.500 de CP-0001."); assert.throws(() => parseReturnPreview({ result: { value: 1 } }));
  const money = extra => norm(settlementText({ settlement: "CREDIT", amount: "30000", toCredit: "0", documents: [], ...extra }, "Sur"));
  assert.equal(money({ toCredit: "30000" }), "Te queda un saldo a favor de $ 30.000 con Sur."); assert.equal(money({ toCredit: "10000", documents: [{ key: "a", label: "Deuda inicial", amount: "20000" }] }), "Paga $ 20.000 de la deuda inicial. Te quedan $ 10.000 a favor con Sur.");
  assert.match(money({ settlement: "REFUND" }), /^Te devuelve \$ 30\.000\. No es una venta/); assert.match(money({ amount: "0" }), /no te reconoce nada/);
  assert.match(returnCostNote({ outcome: "KEPT_NEGATIVE" }), /se queda como está/); assert.equal(returnCostNote({ outcome: "RECALCULATED" }), null);
  const saved = parseSupplierReturn({ result: { supplierReturn: { id: id(7), label: "DP-0001", status: "REVERSED", version: 2, returnedOn: today, reason: "x", supplier: { id: id(9), name: "Sur" }, purchase: null, settlement: "REFUND", value: "1", amount: "1", lines: [line], reversedAt: "2026-12-24T03:00:00.000Z", reversalReason: "y" } } });
  assert.deepEqual([saved.status, saved.reversedOn, saved.purchase], ["REVERSED", today, null], "the day of Bogotá");
});
check("Gastos: goods are suggested to Compras; the usual expenses of a shop are not", () => {
  for (const words of ["Compra de mercancía", "Surtido de forros", "10 celulares Samsung", "Vidrios templados", "Pago al proveedor", "cargadores tipo C", "Repuestos para el taller"]) assert.ok(looksLikeGoods(words), words);
  assert.ok(looksLikeGoods("Pedido de diciembre", "Mercancía"));
  for (const words of ["Arriendo del local", "Servicios públicos", "Factura del celular", "Recarga celular", "Domicilio de mercancía", "Almuerzo", "Nómina", "Papelería", "Mantenimiento del computador", "Bolsas", ""]) assert.equal(looksLikeGoods(words, "Papelería e insumos"), false, words);
  assert.equal(looksLikeGoods("Pintura", "Mantenimiento y reparaciones"), false);
});
console.log(passed.map(name => `PASS ${name}`).join("\n"));
