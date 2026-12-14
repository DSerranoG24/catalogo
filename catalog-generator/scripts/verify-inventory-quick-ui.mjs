import assert from "node:assert/strict";
import { inventoryFailure } from "../lib/inventory-v2-ui.mjs";
import { applyCommonToAll, applyListSuggestions, applySkuSuggestions, blankRow, buildRows, bulkEditRequest, combinationCount, combinations, commonFromVariant, createdMessage, defaultWarranty, editListRow, editRow,
  existingNames, listAttributeOf, listRequest, listRow, listSkuRows, listVariants, overflowText, ownValues, parsePaste, guessColumns, pasteIntoList, columnAs, applyColumns, pasteMakesRows, QUICK_MAX, quickRequest, quickSummary,
  renameRepeated, repeatedAttribute, setCommon, skuRows, splitValues, summaryText, valuesOfAttribute } from "../lib/inventory-quick-ui.mjs";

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
assert.equal(QUICK_MAX, 100, "I-9: 100 per operation");
assert.equal(buildRows([{ name: "A", values: Array.from({ length: 100 }, (_, i) => `v${i}`).join(",") }], [], common).rows.length, 100, "100 rows");
assert.deepEqual(buildRows([{ name: "A", values: Array.from({ length: 101 }, (_, i) => `v${i}`).join(",") }], [], common), { rows: [], total: 101, tooMany: true }, "more than 100: no rows");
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
assert.ok(quickRequest({ ...form, attributes: [{ name: "Diseño", values: "a" }, { name: "diseño", values: "b" }], rows: fixed }).errors.includes("Repetiste «Diseño». ¿Querías variantes separadas? Usa la lista."));
assert.ok(quickRequest({ ...form, attributes: [{ name: "A", values: Array.from({ length: 120 }, (_, i) => i).join(",") }], rows: [] }).errors[0].startsWith("Son 120 combinaciones"));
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
// ---- I-9: the list of variants ----
// Pasting: one line per row, tabs split name, code and stock; empty lines and spaces left out; Windows and old Mac line ends.
assert.deepEqual(parsePaste("IP 17 Pro Max\nRedmi Note 13\n\n  \nA15  "), [{ name: "IP 17 Pro Max", cells: [] }, { name: "Redmi Note 13", cells: [] }, { name: "A15", cells: [] }], "a list without tabs: names only");
assert.deepEqual(parsePaste("IP 17\t00228\t3\r\nRedmi  Note 13\t00229\t0\r\n\t\t\r\n"), [{ name: "IP 17", cells: ["00228", "3"] }, { name: "Redmi Note 13", cells: ["00229", "0"] }], "from Excel: name, code (zeros kept) and stock");
assert.deepEqual(parsePaste("A\t\t5\rB\tB-1"), [{ name: "A", cells: ["", "5"] }, { name: "B", cells: ["B-1"] }], "an empty code stays empty (automatic); two columns: name and code");
assert.deepEqual([pasteMakesRows("IP 17"), pasteMakesRows("IP 17\n"), pasteMakesRows("IP 17\nIP 16"), pasteMakesRows("IP 17\t3")], [false, false, true, true], "one line without tabs is typed as usual");
const listCommon = { ...common, initialStock: "0" };
const list = [listRow(listCommon), listRow(listCommon), listRow(listCommon)];
assert.ok(list.every(blankRow) && list.every(row => row.price === "35.000" && row.cost === "17.000" && row.minimumStock === "2" && row.initialStock === ""), "an empty row with the common values");
const twenty = Array.from({ length: 20 }, (_, i) => `Modelo ${i + 1}\t${String(228 + i).padStart(5, "0")}\t${i % 4}`).join("\n");
let pasted = pasteIntoList(list, 0, twenty, listCommon);
assert.deepEqual([pasted.rows.length, pasted.pasted, pasted.overflow], [20, 20, 0], "20 lines: 20 rows, the empty rows after them dropped");
assert.deepEqual(pasted.rows.slice(0, 2).map(row => [row.name, row.sku, row.initialStock, row.skuEdited]), [["Modelo 1", "00228", "0", true], ["Modelo 2", "00229", "1", true]]);
assert.equal(new Set(pasted.rows.map(row => row.key)).size, 20, "each row with its key");
// In the middle: the first line goes to that row, the others right after it; the rows with something typed stay.
const middle = pasteIntoList([listRow(listCommon, { name: "Arriba" }), listRow(listCommon), listRow(listCommon, { name: "Abajo" })], 1, "Uno\nDos", listCommon);
assert.deepEqual(middle.rows.map(row => row.name), ["Arriba", "Uno", "Dos", "Abajo"]);
// More than 100: the first that fit, and how many are left out.
const tooMuch = pasteIntoList([listRow(listCommon, { name: "Ya" }), listRow(listCommon)], 1, Array.from({ length: 105 }, (_, i) => `M${i}`).join("\n"), listCommon);
assert.deepEqual([tooMuch.rows.length, tooMuch.pasted, tooMuch.overflow, tooMuch.rows.at(-1).name], [100, 99, 6, "M98"]);
assert.equal(overflowText(99, 6), "Pegaste 105 filas y el máximo es 100 por operación: sobran 6. Guarda estas y agrega el resto después con «Agregar variantes».");
assert.deepEqual(pasteIntoList(list, 0, "\n \n", listCommon), { rows: list, pasted: 0, overflow: 0, columns: null }, "only empty lines: nothing");
// Two columns: code by default; the owner can say the second one is the stock (and back).
assert.deepEqual(["A\nB", "A\t1\nB", "A\t00228\t3\nB\t1"].map(text => guessColumns(parsePaste(text))), [[], ["sku"], ["sku", "initialStock"]]);
assert.equal(pasted.columns, null, "name, code and stock: no question");
assert.equal(pasteIntoList(list, 0, "A\t1\t4,0", listCommon).rows[0].initialStock, "4", "a stock Excel wrote as 4,0");
const two = pasteIntoList(list, 0, "IP 17\t3\nIP 16\t0\nA15", listCommon);
assert.deepEqual(two.rows.map(row => [row.name, row.sku, row.initialStock]), [["IP 17", "3", ""], ["IP 16", "0", ""], ["A15", "", ""]], "the code by default");
assert.deepEqual([two.columns.roles, Object.values(two.columns.cells)], [["sku"], [["3"], ["0"], []]]);
const asStock = applyColumns(two.rows, columnAs(two.columns, 0, "initialStock"));
assert.deepEqual(asStock.map(row => [row.sku, row.skuEdited, row.initialStock]), [["", false, "3"], ["", false, "0"], ["", false, ""]], "as stock: the code back to automatic");
assert.deepEqual(applyColumns(asStock, columnAs(two.columns, 0, "sku")).map(row => [row.sku, row.skuEdited, row.initialStock]), [["3", true, ""], ["0", true, ""], ["", false, ""]], "and back to code");
// I-10b: a column with the models, separated by comma.
const names = row => row.models.map(model => model.label);
const withModels = pasteIntoList(list, 0, "A36\tSamsung A37, Samsung A57\nA56\tSamsung A37\nA16", listCommon);
assert.deepEqual([withModels.columns.roles, withModels.rows.map(names), withModels.rows.map(row => row.sku)], [["models"], [["Samsung A37", "Samsung A57"], ["Samsung A37"], []], ["", "", ""]], "a second column with lists: the models");
assert.deepEqual(applyColumns(withModels.rows, columnAs(withModels.columns, 0, "sku")).map(row => [row.sku, names(row).length])[0], ["Samsung A37, Samsung A57", 0], "the owner may say it is the code");
const third = pasteIntoList(list, 0, "A36\t12\tSamsung A37\nA56\t3\t", listCommon);
assert.deepEqual([third.columns.roles, third.rows.map(row => [row.sku, row.initialStock, names(row)])], [["sku", "models"], [["12", "", ["Samsung A37"]], ["3", "", []]]]);
assert.deepEqual(applyColumns(third.rows, columnAs(third.columns, 0, "initialStock")).map(row => [row.sku, row.initialStock, names(row)]), [["", "12", ["Samsung A37"]], ["", "3", []]], "name, stock and models");
assert.deepEqual(columnAs(third.columns, 0, "models").roles, ["models", "sku"], "two columns are never the same thing: they swap");
const four = pasteIntoList(list, 0, "A36\tF-1\t4\tSamsung A37; Motorola G54", listCommon);
assert.deepEqual([four.columns.roles, four.rows[0].sku, four.rows[0].initialStock, names(four.rows[0])], [["sku", "initialStock", "models"], "F-1", "4", ["Samsung A37", "Motorola G54"]]);
// Own values («Más»): the field stops following the common value; name, code and stock are not common values.
let own = editListRow(pasted.rows, pasted.rows[1].key, "price", "39.000");
own = editListRow(own, own[2].key, "initialStock", "7");
assert.deepEqual([own[1].touched, ownValues(own[1]), own[2].touched, ownValues(own[2])], [["price"], true, [], false]);
const common2 = setCommon(own, "price", "36.000");
assert.deepEqual([common2.rows[0].price, common2.rows[1].price, common2.differing], ["36.000", "39.000", 1], "a common change skips the row with its own price, and asks");
assert.ok(ownValues(editListRow(own, own[3].key, "barcode", "7701")[3]), "a barcode counts as its own");
// The variants and the request.
const listForm = { kind: "QUANTITY", name: "Forros Silicona", attributeName: "Modelo", common: listCommon };
request = listRequest({ ...listForm, rows: own.map(row => ({ ...row, sku: "" })) });
assert.deepEqual([Object.keys(request.pending).length, Object.keys(request.rowErrors).length], [20, 0], "a code is needed, typed or the automatic one: marked only after trying to save");
const suggestedList = applyListSuggestions(own.map(row => ({ ...row, sku: "" })), listVariants(own, "Modelo"), { result: { rows: own.map((_, i) => ({ sku: `FORSI-MOD${i + 1}`, available: true, reason: null })) } });
assert.deepEqual([suggestedList[0].sku, suggestedList[0].suggested], ["", "FORSI-MOD1"], "the automatic code goes apart; the cell stays empty");
request = listRequest({ ...listForm, rows: suggestedList });
assert.deepEqual([request.errors, request.body.variants[0].sku], [[], "FORSI-MOD1"], "saved with the automatic code");
request = listRequest({ ...listForm, rows: own });
assert.deepEqual([request.errors, request.body.variants.length], [[], 20]);
assert.deepEqual(request.body.variants[1], { sku: "00229", attributes: [{ name: "Modelo", value: "Modelo 2" }], condition: "NEW", minimumStock: 2, warrantyDays: 0, price: "39000", cost: "17000", initialStock: 1 });
assert.deepEqual(request.body.variants[2].initialStock, 7);
const stock = own.reduce((total, row) => total + Number(row.initialStock || 0), 0);
assert.deepEqual(request.summary, { variants: 20, stock, valueAtCost: (BigInt(stock) * 17000n).toString(), withoutCost: 0 }, "the summary: variants, stock and its value at cost");
assert.deepEqual(listSkuRows(listVariants([listRow(listCommon, { name: "A", sku: " a-1 " }), listRow(listCommon, { name: "B" })], "Modelo")), [{ attributes: [{ name: "Modelo", value: "A" }], sku: "a-1" }, { attributes: [{ name: "Modelo", value: "B" }], sku: null }]);
// Repeated names and codes, in the exact row; names the reference already has; cost with stock; a row without name.
const marked = [listRow(listCommon, { name: "IP 17", sku: "X1" }), listRow(listCommon, { name: "ip  17", sku: "X2" }), listRow(listCommon, { name: "IP 16", sku: "x1" }),
  listRow(listCommon, { name: "Redmi Note 13", sku: "X3" }), listRow(listCommon, { name: "A15", sku: "TOMADO", skuState: { available: false, reason: "TAKEN" } }),
  listRow(listCommon, { name: "A25", sku: "X5", cost: "", initialStock: "2", touched: ["cost"] }), listRow(listCommon, { sku: "SOLO" }), listRow(listCommon)];
request = listRequest({ ...listForm, mode: "add", rows: marked, existing: ["Forros Silicona · Redmi Note 13"], referenceName: "Forros Silicona" });
assert.equal(request.body, null);
const errorsOf = index => request.rowErrors[marked[index].key] ?? [];
assert.deepEqual([0, 1, 2, 3, 4, 5].map(errorsOf), [["Nombre repetido en la lista.", "Código repetido en la lista."], ["Nombre repetido en la lista."], ["Código repetido en la lista."],
  ["Ese nombre ya existe en este producto."], ["Ese código ya existe en tu inventario."], ["Con stock inicial, escribe el costo (puede ser 0)."]]);
assert.deepEqual([request.pending[marked[6].key], request.pending[marked[7].key]], [["Escribe el nombre de la variante o quita la fila."], undefined], "a row with a code and no name; an empty row is left out");
assert.equal(request.errors.at(-1), "Revisa las 7 filas marcadas.");
assert.ok(listRequest({ ...listForm, rows: [listRow(listCommon, { name: "A", sku: "A", cost: "0", touched: ["cost"], initialStock: "3" })] }).body, "a cost of 0 counts");
assert.ok(listRequest({ ...listForm, kind: "UNIT", rows: [listRow(listCommon, { name: "A", sku: "A", cost: "", initialStock: "3" })] }).body.variants[0].initialStock === 0, "UNIT sends no stock");
assert.deepEqual(listRequest({ ...listForm, attributeName: " ", rows: [listRow(listCommon, { name: "A", sku: "A" })] }).errors, ["Escribe el nombre del atributo (por ejemplo, Modelo, Diseño o Color)."]);
assert.deepEqual(listRequest({ ...listForm, attributeName: "Diseño", rows: [listRow(listCommon, { name: "Mármol", sku: "A" })] }).body.variants[0].attributes, [{ name: "Diseño", value: "Mármol" }], "the attribute name is editable");
// No names: «Nuevo producto» is a product with one variant (the first row, without attributes); «Agregar variantes» needs one.
const single = listRequest({ ...listForm, rows: [listRow(listCommon, { sku: "UNO", initialStock: "4" }), listRow(listCommon)] });
assert.deepEqual([single.body.variants.length, single.body.variants[0].attributes, single.body.variants[0].initialStock], [1, [], 4]);
assert.ok(listRequest({ ...listForm, mode: "add", rows: [listRow(listCommon)] }).errors.includes("Escribe al menos una variante."));
assert.ok(listRequest({ ...listForm, rows: Array.from({ length: 101 }, (_, i) => listRow(listCommon, { name: `M${i}`, sku: `S${i}` })) }).errors.includes("Son 101 variantes y el máximo es 100 por operación. Quita 1 fila."));
assert.ok(listRequest({ ...listForm, rows: Array.from({ length: 100 }, (_, i) => listRow(listCommon, { name: `M${i}`, sku: `S${i}` })) }).body, "100 variants");
// The reference's attribute and names, to add to it.
assert.deepEqual([listAttributeOf({ variants: [{ attributes: [] }, { attributes: [{ name: "Diseño", value: "a" }] }] }), listAttributeOf({ variants: [] }), listAttributeOf(null)], ["Diseño", "Modelo", "Modelo"]);
assert.deepEqual(existingNames({ variants: [{ name: "F · A" }] }), ["F · A"]);
// A repeated attribute: not combined until the owner chooses («Usar la lista» or rename).
const twice = [{ name: "Diseño", values: "ip 17" }, { name: " diseño ", values: "ip 17 pro, ip 16" }, { name: "Color", values: "" }];
assert.equal(repeatedAttribute(twice), "Diseño");
assert.equal(repeatedAttribute([{ name: "Diseño", values: "a" }, { name: "Diseño", values: "" }]), null, "an attribute without values does not count");
assert.deepEqual(buildRows(twice, [], common), { rows: [], total: 2, tooMany: false, repeated: "Diseño" }, "no «ip 17 · ip 17 pro» rows");
assert.deepEqual(valuesOfAttribute(twice, "DISEÑO"), ["ip 17", "ip 17 pro", "ip 16"], "the values for the list");
assert.deepEqual(renameRepeated(twice).map(attribute => attribute.name), ["Diseño", "diseño 2", "Color"], "or combine them with another name");
assert.equal(buildRows(renameRepeated(twice), [], common).rows.length, 2);

// ---- No code reaches the screen raw ----
for (const code of ["VARIANT_LIMIT", "VARIANT_REPEATED", "SKU_REPEATED", "SKU_TAKEN", "BARCODE_REPEATED", "BARCODE_TAKEN", "STOCK_NOT_ALLOWED", "COST_NEEDS_PRICE", "COST_REQUIRED", "VERSION_CONFLICT"]) {
  const failure = inventoryFailure({ status: 409, code });
  assert.ok(failure.title && !JSON.stringify(failure).includes(code), `raw ${code}`);
}
assert.match(inventoryFailure({ status: 400, code: "VARIANT_LIMIT", details: { max: 50 } }).detail, /hasta 50 variantes/, "the limit the API answers (an API before I-9)");
assert.match(inventoryFailure({ status: 400, code: "VARIANT_LIMIT" }).detail, /hasta 100 variantes/);
console.log("inventory quick UI: ok");
