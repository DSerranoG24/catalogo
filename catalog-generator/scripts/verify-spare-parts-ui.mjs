// Repuestos F4-3 (docs/service-contract.md, 19): the pure rules of the section, without a browser.
import assert from "node:assert/strict";
import { costRange, moveNotice, partEntryInput, sectionUnavailable } from "../lib/spare-parts-ui.mjs";
import { entryCostMove, entryInput } from "../lib/entry-cost-ui.mjs";
import { bulkEditRequest, createdMessage, listRequest, listRow, quickRequest } from "../lib/inventory-quick-ui.mjs";
import { inventoryFailure, parseProduct, productStatus, storeTag } from "../lib/inventory-v2-ui.mjs";
import { describeFailure } from "../lib/sales-ui.mjs";
import { parseAmountText } from "../lib/pos-ui.mjs";

const plain = text => text.replace(/\s/g, " ");

// An API before F4-3 refuses the section; any other failure is not that.
assert.equal(sectionUnavailable({ status: 400, code: "INVALID_INVENTORY_QUERY" }), true);
for (const error of [{ status: 500, code: "INVENTORY_UNAVAILABLE" }, { status: 400 }, null]) assert.equal(sectionUnavailable(error), false);

// The cost in the place of the price.
const part = (...costs) => ({ variants: costs.map(cost => ({ cost })) });
assert.equal(plain(costRange(part("95000", null, "95000"))), "$ 95.000"); assert.equal(plain(costRange(part("95000", "80000"))), "$ 80.000 – $ 95.000"); assert.equal(costRange(part(null)), "Sin costo");

// The quick form of a part: no price on screen; with a cost, a price of 0 that is never shown; marked.
const common = { price: "35.000", cost: "95.000", minimumStock: "1", initialStock: "0", warrantyDays: "0", condition: "NEW" };
const row = listRow(common, { name: "Samsung A36", sku: "PAN-A36", initialStock: "3" });
const made = listRequest({ kind: "QUANTITY", name: "Pantalla", attributeName: "Modelo", common, rows: [row], part: true });
assert.deepEqual(made.errors, []); assert.equal(made.body.product.internalUse, true); assert.deepEqual([made.body.variants[0].price, made.body.variants[0].cost, made.body.variants[0].initialStock], ["0", "95000", 3]);
const without = listRequest({ kind: "QUANTITY", name: "Pin", attributeName: "Modelo", common: { ...common, cost: "" }, rows: [{ ...row, cost: "", initialStock: "" }], part: true });
assert.ok(!("price" in without.body.variants[0]) && !("cost" in without.body.variants[0]), "without a cost there is nothing to keep");
assert.ok(listRequest({ kind: "QUANTITY", name: "Pin", attributeName: "Modelo", common, rows: [{ ...row, cost: "" }], part: true }).rowErrors[row.key].some(text => /costo/.test(text)), "the stock that enters needs its cost");
assert.ok(listRequest({ kind: "QUANTITY", name: "", attributeName: "Modelo", common, rows: [row], part: true }).errors.includes("Escribe el nombre del repuesto."));
const product = listRequest({ kind: "QUANTITY", name: "Forro", attributeName: "Modelo", common, rows: [row] }).body;
assert.ok(!("internalUse" in product.product), "a product sends the body of before"); assert.equal(product.variants[0].price, "35000");
const combined = quickRequest({ kind: "QUANTITY", name: "Pantalla", attributes: [], common, rows: [{ key: "", attributes: [], price: "", cost: "95.000", minimumStock: "0", initialStock: "0", sku: "PAN", barcode: "", touched: [], skuEdited: true, skuState: null }], part: true });
assert.deepEqual([combined.body.product.internalUse, combined.body.variants[0].price], [true, "0"]);
assert.match(createdMessage("QUANTITY", { variants: 1, stock: 3 }, "new", null, true), /^Repuesto creado/);

// «Editar costo o mínimo»: a cost without a price is fine for a part, not for a product.
const variant = { id: "v", price: null, termsVersion: null, dataVersion: 1 };
assert.equal(bulkEditRequest([variant], { cost: "8.000" }, "QUANTITY", true).body.cost, "8000"); assert.equal(bulkEditRequest([variant], { cost: "8.000" }).body, null);

// The entry: quantity, cost (0 is a cost) and reason.
assert.deepEqual(partEntryInput({ quantity: " 2 ", cost: "95.000", reason: " Compra " }, parseAmountText), { errors: [], body: { quantity: 2, unitCost: "95000", reason: "Compra" } });
assert.equal(partEntryInput({ quantity: "1", cost: "0", reason: "Regalo" }, parseAmountText).body.unitCost, "0"); assert.equal(partEntryInput({ quantity: "0", cost: "", reason: "x" }, parseAmountText).errors.length, 3);

// «Pasar a Repuestos»: what the server counted, in words; nothing counted, nothing said.
assert.deepEqual(moveNotice({ sales: 0, drafts: 0, pendingOrders: 0 }, true), []); assert.deepEqual(moveNotice(undefined, true), []);
const notice = moveNotice({ sales: 2, drafts: 1, pendingOrders: 1 }, true); assert.equal(notice.length, 3); assert.match(notice[0], /2 ventas: el historial se conserva/);
assert.match(moveNotice({ serviceOrders: 1, withoutPrice: 2 }, false).join(" "), /1 orden de servicio.*2 variantes no tienen precio/);

// The state of a row: without price it is not «Sin precio», nor has a label of the store.
const raw = { id: "p", name: "Pantalla", kind: "QUANTITY", status: "ACTIVE", version: 1, brand: null, description: null, category: null, primaryImage: null, internalUse: true, store: { visible: false, reasons: ["INTERNAL_USE"] },
  summary: { variantCount: 1, stock: 3, minPrice: null, maxPrice: null, withoutPrice: 1 }, variants: [{ id: "v", productId: "p", name: "Pantalla", sku: "PAN", barcode: null, attributes: [], condition: "NEW", warrantyDays: 0, stock: 3, minimumStock: 0, dataVersion: 1, stockVersion: 1, price: null, cost: null, termsVersion: null }] };
const parsed = parseProduct(raw); assert.deepEqual([parsed.internalUse, productStatus(parsed).label, storeTag(parsed), parsed.store.reasons], [true, "Disponible", null, ["INTERNAL_USE"]]);
assert.equal(parseProduct({ ...raw, internalUse: undefined }).internalUse, null, "an API before F4-3: «Pasar a Repuestos» does not show");

// F2c-2b: an entry with its cost in «Existencias», the same average as a purchase.
{
  const input = (data, needsPrice = false) => entryInput({ quantity: "5", cost: "", price: "", reason: "Llegaron", ...data }, needsPrice, parseAmountText), variant = { stock: 8, damagedStock: 1, atSupplierStock: 1, cost: "9000" };
  assert.deepEqual(input({}).body, { type: "IN", quantity: 5, reason: "Llegaron" }); assert.deepEqual(input({}, true).errors, [], "without a cost it does not ask for the price");
  assert.deepEqual(input({ cost: "9.500" }).body, { type: "IN", quantity: 5, reason: "Llegaron", unitCost: "9500" }); assert.deepEqual(input({ cost: "0" }).body.unitCost, "0");
  assert.match(input({ cost: "9.500" }, true).errors[0], /precio de venta/); assert.equal(input({ cost: "9.500", price: "20.000" }, true).body.newSalePrice, "20000"); assert.equal(input({ cost: "9.500", price: "20.000" }).body.newSalePrice, undefined);
  assert.equal(input({ quantity: "0", cost: "x", reason: "a" }).errors.length, 3);
  assert.deepEqual(entryCostMove(variant, "5", "9.500", parseAmountText), { before: "9000", after: "9167" }); assert.deepEqual(entryCostMove({ ...variant, cost: null }, "5", "9.500", parseAmountText), { before: null, after: "9500" });
  for (const [quantity, cost] of [["0", "9500"], ["5", ""], ["", "9500"], ["5", "x"]]) assert.equal(entryCostMove(variant, quantity, cost, parseAmountText), null);
}

// Never a raw code.
for (const code of ["ENTRY_PRICE_REQUIRED", "ENTRY_PRICE_ALREADY_SET", "ENTRY_AMOUNT_TOO_LARGE", "SECTION_MISMATCH", "SECTION_SAME", "PART_KIND", "PART_REQUIRED", "PRODUCT_MOVE_CONFIRM"]) { const failure = inventoryFailure({ status: 409, code }); assert.ok(/ /.test(failure.title) && !/_/.test(failure.title + failure.detail), code); }
assert.match(describeFailure({ status: 409, code: "PART_NOT_SELLABLE" }).title, /repuesto/);
console.log("Repuestos: alta sin precio, entrada con costo, aviso al cambiar de sección, estados y textos OK.");
