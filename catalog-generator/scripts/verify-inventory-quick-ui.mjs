import assert from "node:assert/strict";
import { inventoryFailure } from "../lib/inventory-v2-ui.mjs";
import { applyCommonToAll, applySkuSuggestions, buildRows, bulkEditRequest, combinationCount, combinations, commonFromVariant, createdMessage, defaultWarranty, editRow,
  quickRequest, quickSummary, setCommon, skuRows, splitValues, summaryText } from "../lib/inventory-quick-ui.mjs";

// Inventario I-8b (docs/inventory-v2-contract.md, 9.11): the rules of «Nuevo producto» with quick variants.
const common = { price: "35.000", cost: "17.000", minimumStock: "2", initialStock: "3", warrantyDays: "0", condition: "NEW" };
const designs = { name: "Diseño", values: "Transparente, Mármol negro\nSilicona azul,, transparente , Carbono" };

// ---- Values and combinations ----
assert.deepEqual(splitValues(designs.values), ["Transparente", "Mármol negro", "Silicona azul", "Carbono"], "comma or line, trimmed, without repeats");
assert.deepEqual(splitValues("  \n ,"), []);
assert.deepEqual(combinations([]), [[]], "no attribute: one row without attributes");
assert.deepEqual(combinations([{ name: "Color", values: "Negro, Azul" }, { name: "Capacidad", values: "128 GB, 256 GB" }]).map(row => row.map(pair => pair.value).join(" / ")),
  ["Negro / 128 GB", "Negro / 256 GB", "Azul / 128 GB", "Azul / 256 GB"], "the first attribute changes slowest");
assert.equal(combinations([{ name: "A", values: "1,2" }, { name: "B", values: "x,y,z" }, { name: "C", values: "p,q" }]).length, 12, "three attributes");
assert.equal(combinationCount([{ name: "Color", values: "a,b,c,d,e" }, { name: "Capacidad", values: "1,2,3,4,5,6,7,8,9,10" }]), 50);
assert.equal(combinationCount([{ name: "", values: "a,b" }, { name: "Color", values: "" }]), 1, "an attribute without name or values does not count");

// ---- Rows and the common values ----
let built = buildRows([designs], [], common);
assert.deepEqual([built.rows.length, built.total, built.tooMany], [4, 4, false]);
assert.deepEqual(built.rows.map(row => [row.price, row.cost, row.minimumStock, row.initialStock, row.sku]), Array(4).fill(["35.000", "17.000", "2", "3", ""]), "each row takes the common values");
assert.deepEqual(buildRows([{ name: "A", values: Array.from({ length: 51 }, (_, i) => `v${i}`).join(",") }], [], common), { rows: [], total: 51, tooMany: true }, "more than 50: no rows");
let rows = editRow(built.rows, built.rows[1].key, "price", "39.000");
rows = editRow(rows, rows[2].key, "sku", "MIO-1");
assert.deepEqual([rows[1].price, rows[1].touched, rows[2].skuEdited], ["39.000", ["price"], true]);
let change = setCommon(rows, "price", "36.000");
assert.deepEqual(change.rows.map(row => row.price), ["36.000", "39.000", "36.000", "36.000"], "a common change goes only to the rows not touched");
assert.equal(change.differing, 1, "and says how many touched rows differ, to ask");
assert.deepEqual(applyCommonToAll(change.rows, "price", "36.000").map(row => [row.price, row.touched]), [["36.000", []], ["36.000", []], ["36.000", ["sku"]], ["36.000", []]], "«Aplicar a todas» also overwrites them; other touched fields stay");
assert.equal(setCommon(rows, "cost", "18.000").differing, 0, "no question when no row was touched in that field");
// Typing another value keeps what was typed in the rows that stay; a removed row stays out.
const kept = buildRows([{ name: "Diseño", values: `${designs.values}, Flores` }], change.rows, common, [rows[3].key]);
assert.deepEqual(kept.rows.map(row => [row.attributes[0].value, row.price, row.sku]), [["Transparente", "36.000", ""], ["Mármol negro", "39.000", ""], ["Silicona azul", "36.000", "MIO-1"], ["Flores", "35.000", ""]]);

// ---- SKU suggestions ----
assert.deepEqual(skuRows(kept.rows).map(row => row.sku), [null, null, "MIO-1", null], "a SKU typed by hand is checked, the others get one");
const suggested = applySkuSuggestions(kept.rows, { result: { rows: [{ sku: "FOR-TRAN", available: true, reason: null }, { sku: "FOR-MARN-2", available: true, reason: null },
  { sku: "MIO-1", available: false, reason: "TAKEN" }, { sku: "FOR-FLOR", available: true, reason: null }] } });
assert.deepEqual(suggested.map(row => [row.sku, row.skuState.reason]), [["FOR-TRAN", null], ["FOR-MARN-2", null], ["MIO-1", "TAKEN"], ["FOR-FLOR", null]]);
assert.equal(applySkuSuggestions(kept.rows, { result: { rows: [] } }), kept.rows, "an answer that does not match changes nothing");

// ---- Summary and request ----
assert.deepEqual(quickSummary(suggested, "QUANTITY"), { variants: 4, stock: 12, valueAtCost: (12n * 17000n).toString(), withoutCost: 0 });
assert.equal(summaryText(quickSummary(suggested, "QUANTITY"), "QUANTITY"), "Se crean 4 variantes. Entran 12 unidades.");
assert.deepEqual(quickSummary(suggested, "UNIT"), { variants: 4, stock: 0, valueAtCost: "0", withoutCost: 0 }, "UNIT: no stock in the rows");
assert.equal(summaryText({ variants: 1, stock: 0, valueAtCost: "0", withoutCost: 0 }, "UNIT"), "Se crea 1 variante, sin existencias: registra los IMEI después.");
const noCost = editRow(suggested, suggested[0].key, "cost", "");
assert.equal(quickSummary(noCost, "QUANTITY").withoutCost, 1);
assert.equal(summaryText(quickSummary(noCost, "QUANTITY"), "QUANTITY"), "Se crean 4 variantes. Entran 12 unidades (1 fila sin costo: escríbelo para guardar).");
const form = { kind: "QUANTITY", name: "Forro iPhone 13 Pro", attributes: [{ name: "Diseño", values: `${designs.values}, Flores` }], common };
let request = quickRequest({ ...form, rows: suggested });
assert.deepEqual([request.body, Object.keys(request.rowErrors)], [null, [suggested[2].key]], "a SKU taken in the account marks its row");
assert.deepEqual(request.errors, ["Revisa la fila marcada."]);
const fixed = editRow(suggested, suggested[2].key, "sku", "MIO-2");
request = quickRequest({ ...form, rows: fixed });
assert.deepEqual(request.errors, []);
assert.deepEqual(request.body.product, { name: "Forro iPhone 13 Pro", kind: "QUANTITY", categoryId: null, brand: null, description: null });
assert.deepEqual(request.body.variants[1], { sku: "FOR-MARN-2", attributes: [{ name: "Diseño", value: "Mármol negro" }], condition: "NEW", minimumStock: 2, warrantyDays: 0, price: "39000", cost: "17000", initialStock: 3 });
assert.equal(quickRequest({ ...form, kind: "UNIT", rows: fixed }).body.variants[0].initialStock, 0, "UNIT sends no initial stock");
assert.deepEqual(quickRequest({ ...form, kind: "SERVICE", rows: fixed }).body.variants[0].minimumStock, 0, "SERVICE sends no minimum");
assert.ok(!("product" in quickRequest({ ...form, mode: "add", rows: fixed }).body), "adding variants sends only the rows");
const repeated = editRow(fixed, fixed[0].key, "sku", "mio-2");
assert.deepEqual(Object.keys(quickRequest({ ...form, rows: repeated }).rowErrors).length, 2, "a SKU repeated in the list marks both rows");
assert.ok(quickRequest({ ...form, name: " ", rows: fixed }).errors.includes("Escribe el nombre del producto."));
assert.deepEqual(quickRequest({ ...form, attributes: [{ name: "Diseño", values: "" }], rows: buildRows([{ name: "Diseño", values: "" }], [], common).rows.map(row => ({ ...row, sku: "UNO" })) }).errors, [], "a name without values is left out: one variant without attributes");
assert.ok(quickRequest({ ...form, attributes: [{ name: "", values: "Negro" }], rows: fixed }).errors.includes("Escribe el nombre de cada atributo (por ejemplo, Diseño)."));
assert.ok(quickRequest({ ...form, attributes: [{ name: "Diseño", values: "a" }, { name: "diseño", values: "b" }], rows: fixed }).errors.includes("Dos atributos tienen el mismo nombre."));
assert.ok(quickRequest({ ...form, attributes: [{ name: "A", values: Array.from({ length: 60 }, (_, i) => i).join(",") }], rows: [] }).errors[0].startsWith("Son 60 combinaciones"));
assert.deepEqual(quickRequest({ ...form, rows: editRow(fixed, fixed[0].key, "price", "") }).rowErrors[fixed[0].key], ["El costo necesita un precio."]);
// I-8c: initial stock needs its cost (0 counts); without stock, or for UNIT and SERVICE, it does not.
const fixedNoCost = editRow(fixed, fixed[0].key, "cost", "");
assert.deepEqual([quickRequest({ ...form, rows: fixedNoCost }).body, quickRequest({ ...form, rows: fixedNoCost }).rowErrors[fixed[0].key]], [null, ["Con stock inicial, escribe el costo (puede ser 0)."]]);
assert.equal(quickRequest({ ...form, rows: editRow(fixedNoCost, fixed[0].key, "cost", "0") }).body.variants[0].cost, "0", "a cost of 0 is a cost");
assert.ok(quickRequest({ ...form, rows: editRow(fixedNoCost, fixed[0].key, "initialStock", "0") }).body, "no stock: no cost needed");
assert.ok(quickRequest({ ...form, kind: "UNIT", rows: fixedNoCost }).body && quickRequest({ ...form, kind: "SERVICE", rows: fixedNoCost }).body, "UNIT and SERVICE take no stock here");

// ---- Copy values, warranty and messages ----
assert.deepEqual(commonFromVariant({ price: "35000", cost: null, minimumStock: 4, warrantyDays: 30, condition: "USED" }), { price: "35.000", cost: "", minimumStock: "4", initialStock: "0", warrantyDays: "30", condition: "USED" });
assert.deepEqual([defaultWarranty("UNIT", "NEW"), defaultWarranty("UNIT", "USED"), defaultWarranty("QUANTITY", "NEW")], [180, 30, 0]);
assert.equal(createdMessage("QUANTITY", { variants: 12, stock: 38 }), "Producto creado con 12 variantes y 38 unidades en existencia.");
assert.equal(createdMessage("UNIT", { variants: 2, stock: 0 }), "Producto creado con 2 variantes. Registra los IMEI de cada equipo en la pestaña Equipos.");
assert.equal(createdMessage("QUANTITY", { variants: 1, stock: 0 }, "add"), "Variante agregada con 1 variante. Registra una entrada para cargar existencias.");

// ---- Bulk edit ----
const variant = (id, overrides = {}) => ({ id, price: "35000", termsVersion: 2, dataVersion: 5, ...overrides });
assert.deepEqual(bulkEditRequest([variant("a"), variant("b")], { cost: "18.000", minimumStock: "4" }).body,
  { items: [{ itemId: "a", expectedTermsVersion: 2, expectedDataVersion: 5 }, { itemId: "b", expectedTermsVersion: 2, expectedDataVersion: 5 }], cost: "18000", minimumStock: 4 });
assert.deepEqual(bulkEditRequest([variant("a")], { change: { mode: "SET", price: "36000" } }).body, { items: [{ itemId: "a", expectedTermsVersion: 2 }], change: { mode: "SET", price: "36000" } }, "price only: the body of before");
assert.deepEqual(bulkEditRequest([variant("a")], { cost: "0" }).body.cost, "0", "a cost of 0 is a value");
assert.deepEqual(bulkEditRequest([variant("a")], {}).errors, ["Escribe al menos un cambio: precio, costo o stock mínimo."]);
assert.match(bulkEditRequest([variant("a", { price: null, termsVersion: null })], { cost: "1.000" }).errors[0], /necesita un precio/);
assert.deepEqual(bulkEditRequest([variant("a")], { minimumStock: "2" }, "SERVICE").errors, ["Un servicio no lleva stock mínimo."]);
// ---- No code reaches the screen raw ----
for (const code of ["VARIANT_LIMIT", "VARIANT_REPEATED", "SKU_REPEATED", "SKU_TAKEN", "BARCODE_REPEATED", "BARCODE_TAKEN", "STOCK_NOT_ALLOWED", "COST_NEEDS_PRICE", "COST_REQUIRED", "VERSION_CONFLICT"]) {
  const failure = inventoryFailure({ status: 409, code });
  assert.ok(failure.title && !JSON.stringify(failure).includes(code), `raw ${code}`);
}
console.log("inventory quick UI: ok");
