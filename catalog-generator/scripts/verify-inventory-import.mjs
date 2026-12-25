import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import { readSheet } from "read-excel-file/browser";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): the reader of «Importar / Exportar Excel» with files made by the API, its defenses, the
// texts of the screen and the limit of the proxy. What each row does is tested in the API (inventory-import.test.ts).
const require = createRequire(import.meta.url), previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const pass = name => console.log("PASS " + name);
try {
  const { readImport, requireExcel, fileErrorText, FIELDS } = require("../lib/inventory-import/reader.ts"), ui = require("../lib/inventory-import/ui.ts");
  require("../../catalog-api/src/testing/local-database-guard.ts").blockEnvFiles(); // Prisma Client, loaded by a module of the API, looks for its .env.
  const { writeXlsx } = require("../../catalog-api/src/services/xlsx-writer.ts"), { templateXlsx, exportXlsx, pendingXlsx, IMPORT_COLUMNS, EXAMPLE_ROWS } = require("../../catalog-api/src/services/inventory-import-sheet.ts");
  const read = bytes => readImport(new Uint8Array(bytes), (data, sheet) => readSheet(data, sheet));
  const book = (rows, name = "Inventario") => new Uint8Array(writeXlsx([{ name, rows }]));
  const failsWith = async (bytes, pattern) => { const error = await read(bytes).then(() => assert.fail("it was read"), cause => cause), text = fileErrorText(error); assert.match(text, pattern); assert.ok(!/[A-Z]{2,}_/.test(text), text); };
  const sheetXml = "xl/worksheets/sheet1.xml", edited = (bytes, change, file = sheetXml) => { const files = unzipSync(new Uint8Array(bytes)); files[file] = strToU8(change(strFromU8(files[file]))); return zipSync(files); };

  assert.deepEqual(IMPORT_COLUMNS.map(column => [column.field, column.header]), Object.entries(FIELDS), "the same columns on both sides");
  await failsWith(templateXlsx(), /no tiene filas/);
  const filled = book([Object.values(FIELDS), ...EXAMPLE_ROWS.map(row => Object.keys(FIELDS).map(field => row[field] ?? null))]), example = await read(filled);
  assert.equal(example.rows.length, 7); assert.equal(example.rows[6].values.section, "Repuestos"); assert.deepEqual(example.rows[0], { row: 2, values: Object.fromEntries(Object.entries(EXAMPLE_ROWS[0]).map(([field, value]) => [field, String(value)])) }); assert.deepEqual([example.ignored, example.hidden], [[], false]);
  pass("the template and its example");

  const other = await read(book([["Notas", "PRECIO ", "producto", "stock actual", "Garantia en días", "Codigo", "Proveedor"], ["x", 25000, "Forro", 9, 30, "00123", "Juan"], [null, null, null, null, null, null, null], ["solo nota"], [null, 35.5, "Vidrio", null, null, 123, null]]));
  assert.deepEqual(other.rows, [{ row: 2, values: { price: "25000", product: "Forro", warrantyDays: "30", sku: "00123" } }, { row: 5, values: { price: "35.500000", product: "Vidrio", sku: "123" } }]); assert.deepEqual(other.ignored, ["Notas", "Proveedor"]);
  assert.equal((await read(book([["Lista de mi local"], [], ["Producto"], ["Forro"]]))).rows[0].row, 4, "a title above the columns"); assert.equal((await read(book([["Producto"], ["Forro"]], "Hoja1"))).rows.length, 1, "another name of the only sheet");
  pass("columns in another order, with other names or extra ones; blank rows and zeros at the start");

  const item = { id: "i", productId: "p", name: "n", sku: "00123", barcode: "0770", attributes: [{ name: "Color", value: "Negro" }, { name: "Capacidad", value: "128 GB" }], condition: "USED", warrantyDays: 30, minimumStock: 1, stock: 7, dataVersion: 1, price: "9223372036854775807", cost: "0", termsVersion: 1, offerPrice: null, models: [{ label: "Samsung A37" }, { label: "iPhone 13" }] };
  const exported = await read(exportXlsx([{ id: "p", name: "=SUM(A1) & «Ñandú» <b>", kind: "UNIT", archived: false, category: "Celulares", brand: null, description: "Dos\nlíneas", items: [item, { ...item, sku: "B", price: null, cost: null, models: [] }] }]));
  assert.deepEqual(exported.rows[0].values, { product: "=SUM(A1) & «Ñandú» <b>", section: "Inventario", kind: "Por unidad (IMEI)", category: "Celulares", description: "Dos\nlíneas", attribute: "Color / Capacidad", variant: "Negro / 128 GB", sku: "00123", barcode: "0770", price: "9223372036854775807", cost: "0", minimumStock: "1", warrantyDays: "30", condition: "Usado", models: "Samsung A37, iPhone 13" });
  assert.equal(exported.rows[1].values.description, undefined, "the description once per product"); assert.equal(exported.rows[0].values.entry, undefined); assert.deepEqual(exported.ignored, []);
  assert.deepEqual((await read(pendingXlsx([{ row: 9, values: { product: "Forro", price: "25000", entry: "abc" } }]))).rows, [{ row: 2, values: { product: "Forro", price: "25000", entry: "abc" } }]);
  pass("an export read back keeps every value, the zeros and the exact money, and leaves out «Stock actual»");

  const cells = await read(edited(book([["Producto", "Precio", "Costo", "Categoría", "Marca"], ["Forro", 1, 2, "c", "m"]]), xml => xml.replace(/<row r="2">.*<\/row>/s, '<row r="2"><c r="A2" t="inlineStr"><is><t>Forro</t></is></c><c r="B2"><f>1+1</f><v>2</v></c><c r="C2" t="e"><v>#N/A</v></c><c r="D2" t="b"><v>1</v></c></row>')));
  assert.deepEqual(cells.rows, [{ row: 2, values: { product: "Forro" }, issues: [{ field: "price", code: "FORMULA" }, { field: "cost", code: "CELL_ERROR" }, { field: "category", code: "BOOLEAN" }] }]);
  assert.equal((await read(edited(filled, xml => xml.replace('<row r="3"', '<row r="3" hidden="1"')))).hidden, true);
  pass("formulas, errors of Excel and TRUE/FALSE go to the API with their column; hidden rows are told");

  const many = count => book([["Producto", "Variante", "Código (SKU)", "Precio", "Costo", "Stock mínimo", "Stock inicial / Entrada", "También sirve para", "Categoría", "Marca", "Tipo", "Atributo", "Condición", "Garantía (días)", "Código de barras", "Stock actual", "Descripción"], ...Array.from({ length: count }, (_, i) => [`Producto ${i >> 4}`, `Modelo ${i}`, `SKU-${i}`, 25000, 9000, 2, 5, "Samsung A37, Samsung A56", "Forros", "Genérico", "Por cantidad", "Modelo", "Nuevo", 0, `77${i}`, 3, "Texto corto"])]);
  const start = performance.now(), big = await read(many(2000)); assert.equal(big.rows.length, 2000); console.log(`     2,000 rows by 17 columns read in ${Math.round(performance.now() - start)} ms`);
  await failsWith(many(2001), /2\.001 filas y el máximo es 2\.000/); assert.equal((await read(edited(book([["Producto"], ["Forro"]]), xml => xml.replace("</sheetData>", `${Array.from({ length: 3000 }, (_, i) => `<row r="${i + 3}"><c r="A${i + 3}"/></row>`).join("")}</sheetData>`)))).rows.length, 1, "formatted blank rows do not count");
  await failsWith(book([["Producto", "Descripción"], ...Array.from({ length: 1500 }, () => ["Forro", "x".repeat(2900)])]), /demasiado texto/); await failsWith(book([["Nombre", "SKU"], ["a", "b"]]), /columna «Producto»/); await failsWith(book([["Producto", "SKU", "Código"], ["a", "b", "c"]]), /«Código \(SKU\)» está dos veces/);
  pass("2,000 rows at most, the column «Producto», no column twice");

  await failsWith(zipSync({ "xl/workbook.xml": new Uint8Array(9 * 1024 * 1024) }), /8 MiB/); await failsWith(zipSync(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`${i}.xml`, new Uint8Array()]))), /64/);
  await failsWith(edited(filled, xml => xml.replace(/(<worksheet)/, '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>$1')), /dañado o tiene algo que no admitimos/); await failsWith(edited(filled, xml => xml.replace("Forro silicona mate", "&x;")), /dañado/);
  await failsWith(edited(filled, xml => xml.replace("</Relationships>", '<Relationship Id="r9" Type="x" Target="https://example.invalid/a" TargetMode="External"/></Relationships>'), "xl/_rels/workbook.xml.rels"), /sin macros/); await failsWith(edited(filled, xml => xml.replace("<sheetData>", "<sheetData>" + "<row/>".repeat(700_000))), /dañado|No pudimos leer/);
  const macro = unzipSync(new Uint8Array(filled)); macro["xl/vbaProject.bin"] = strToU8("x"); await failsWith(zipSync(macro), /sin macros/); await failsWith(strToU8("Producto;Precio\nForro;25000\n".repeat(10)), /no es un Excel/); await failsWith(zipSync({ "a.txt": strToU8("x") }), /no es un Excel/); await failsWith(zipSync({ "../x.xml": strToU8("x") }), /no es un Excel/);
  for (const [name, size, pattern] of [["a.csv", 10, /Guarda el archivo/], ["a.xls", 10, /Guarda el archivo/], ["a.xlsm", 10, /Guarda el archivo/], ["a.pdf", 10, /Elige un archivo de Excel/], ["a.xlsx", 5 * 1024 * 1024 + 1, /5 MB/]]) assert.throws(() => requireExcel({ name, size }), error => pattern.test(error.message)); requireExcel({ name: "A.XLSX", size: 100 });
  pass("ZIP bomb, external entities and links, macros, too many tags, paths and files that are not .xlsx");

  // ---- The screen ----
  const row = changes => ({ row: 14, product: "Forro", variant: "A36", sku: "F", actions: [], errors: [], warnings: [], repeat: false, part: 1, done: false, isNew: false, price: null, cost: null, minimumStock: null, entry: null, models: [], details: [], ...changes });
  assert.equal(ui.issueText(14, { field: "cost", code: "COST_REQUIRED", message: "falta el costo porque hay stock" }), "Fila 14, columna Costo: falta el costo porque hay stock."); assert.equal(ui.issueText(3, { field: null, code: "X", message: "algo" }), "Fila 3: algo.");
  const busy = row({ actions: ["UPDATE", "STOCK", "MODELS"], price: { before: "25000", after: "27000" }, cost: { before: null, after: "9000" }, minimumStock: { before: 2, after: 0 }, entry: { quantity: 1500, unitCost: "9000", stockBefore: 5 }, models: [{ label: "Samsung A37", isNew: false }, { label: "Samsung A57", isNew: true }] });
  const plain = list => list.map(text => text.replace(/\s/g, " "));
  assert.deepEqual(ui.rowActions(busy).map(action => action.text), ["Actualizar precio, costo y mínimo", "Entrada de stock", "Agregar modelos"]); assert.deepEqual(plain(ui.rowChanges(busy)), ["Precio $ 25.000 → $ 27.000", "Costo sin dato → $ 9.000", "Stock mínimo 2 → 0", "Entran 1.500 a $ 9.000 c/u: de 5 a 1.505", "También sirve para Samsung A37, Samsung A57 (modelo nuevo)"]);
  assert.deepEqual(ui.rowActions(row({})).map(action => action.text), ["Sin cambios"]); assert.deepEqual(ui.rowActions(row({ errors: [{}], actions: [] }))[0].tone, "out"); assert.deepEqual(plain(ui.rowChanges(row({ isNew: true, actions: ["CREATE_PRODUCT", "STOCK"], price: { before: null, after: "1000" }, entry: { quantity: 2, unitCost: "500", stockBefore: 0 } }))), ["Precio $ 1.000", "Entran 2 a $ 500 c/u"]);
  const ficha = row({ actions: ["DETAILS"], details: [{ field: "brand", before: null, after: "Acme" }, { field: "warrantyDays", before: "1", after: "30" }] }); assert.deepEqual(ui.rowActions(ficha).map(action => action.text), ["Actualizar ficha"]); assert.deepEqual(ui.rowDetails(ficha), [{ name: "Marca (todo el producto)", before: "sin dato", after: "Acme" }, { name: "Garantía", before: "1 día", after: "30 días" }]);
  // F2c-2b: the cost of a row with an entry, before and after, and why.
  const costs = (cost, average, more = {}) => { const shown = row({ actions: ["STOCK"], cost, entry: { quantity: 5, unitCost: "9500", stockBefore: 10, average }, ...more }), why = ui.rowCost(shown); return [why && plain([`${why.before} → ${why.after}: ${why.why}`])[0], plain(ui.rowChanges(shown)).filter(text => text.startsWith("Costo"))]; };
  assert.deepEqual(costs({ before: "9000", after: "9167" }, { stock: 10, costBefore: "9000", costAfter: "9167" }), ["$ 9.000 → $ 9.167: promedio de 10 unidades a $ 9.000 y 5 unidades que entran a $ 9.500", []]);
  assert.match(costs({ before: null, after: "9500" }, { stock: 10, costBefore: null, costAfter: "9500" })[0], /^sin costo → \$ 9\.500: no tenía costo/); assert.match(costs({ before: "9000", after: "9500" }, { stock: 0, costBefore: "9000", costAfter: "9500" })[0], /no quedaban unidades/); assert.match(costs(null, null)[0], /no cambia/);
  assert.deepEqual(costs({ before: null, after: "9500" }, { stock: 0, costBefore: null, costAfter: "9500" }, { isNew: true }), [null, ["Costo $ 9.500"]]); assert.deepEqual(costs({ before: "9000", after: "9500" }, undefined), [null, ["Costo $ 9.000 → $ 9.500"]], "an API before F2c-2b");
  assert.deepEqual(plain(ui.rowChanges(row({ actions: ["UPDATE"], cost: { before: "9000", after: "9500" } }))), ["Costo $ 9.000 → $ 9.500 (lo reemplaza)"]); assert.equal(ui.rowCost(row({ cost: { before: "9000", after: "9500" } })), null);
  const moved = row({ actions: ["MOVE"], section: { before: "Inventario", after: "Repuestos" } }); // F4-3
  assert.deepEqual([ui.rowActions(moved)[0].text, ui.rowChanges(moved)], ["Pasar a Repuestos", ["De Inventario a Repuestos (todo el producto)"]]);
  const counts = { products: 1, variants: 2, updates: 0, details: 0, entries: 1, units: 5, compatibilities: 1 }, summary = { rows: 3, withErrors: 0, withWarnings: 0, unchanged: 0, newProducts: 1, newVariants: 2, updates: 0, details: 0, entries: 1, units: 5, valueAtCost: "45000", compatibilities: 1, newModels: ["Samsung A57"], newCategories: [], repeatedEntries: 0 };
  const view = ui.parsePreview({ result: { importId: "x", status: "READY", rows: [row({ part: 1 }), row({ row: 15, part: 2 })], summary, updateDetails: false, repeatedFile: null, needsRepeatConfirmation: false, parts: [{ part: 1, rows: 200, planHash: "a", status: "PENDING", counts: null }, { part: 2, rows: 50, planHash: "b", status: "PENDING", counts: null }] } });
  const half = ui.withApplied(view, ui.parseApplied({ result: { part: 1, counts, finished: false } })); assert.equal(half.status, "PARTIAL"); assert.deepEqual(half.rows.map(entry => entry.done), [true, false]); assert.deepEqual(ui.progress(half), { done: 200, total: 250, part: 2, parts: 2 });
  const whole = ui.withApplied(half, { part: 2, counts, finished: true }); assert.equal(whole.status, "APPLIED"); assert.deepEqual(ui.resultLines(ui.totals(whole)), ["2 productos creados", "4 variantes creadas", "10 unidades entraron a tu inventario", "2 compatibilidades agregadas"]); assert.deepEqual(ui.resultLines({ ...counts, products: 0, variants: 0, units: 0, compatibilities: 0, moves: 1 }), ["1 producto cambió de sección"]);
  assert.deepEqual(ui.parseOverview({ result: { current: null, previousSheet: true, export: { products: 1, variants: 2, files: 1 } } }), { current: null, previousSheet: true, export: { products: 1, variants: 2, files: 1 } }); for (const bad of [null, {}, { result: {} }, { result: { status: "READY", rows: [{}], parts: [], summary: {} } }]) { assert.throws(() => ui.parsePreview(bad)); assert.throws(() => ui.parseOverview(bad)); assert.throws(() => ui.parseApplied(bad)); }
  assert.equal(ui.namesText(["A", "B", "C"], 2), "A, B y 1 más"); assert.equal(ui.rowsText(1), "1 fila");
  const { ApiError } = require("../lib/api.ts"), api = fs.readFileSync(new URL("../../catalog-api/src/routes/inventory-import.routes.ts", import.meta.url), "utf8");
  const codes = [...api.slice(api.indexOf("IMPORT_ERRORS"), api.indexOf("const XLSX")).matchAll(/^ {2}([A-Z_]+): \[(\d+)/gm)]; assert.ok(codes.length >= 11);
  for (const [, code, status] of codes) { const text = ui.importFailure(new ApiError("", Number(status), code)); assert.notEqual(text.title, ui.importFailure(new ApiError("", 418, "OTRO")).title, code); assert.ok(!/[A-Z]{2,}_/.test(JSON.stringify(text)), code); }
  assert.equal(ui.importFailure(new ApiError("", 404, "ROUTE_NOT_FOUND")).title, "Esta función se está actualizando"); assert.equal(ui.importFailure(new ApiError("", 413)).title, "El archivo tiene demasiado texto"); assert.ok(ui.importFailure(new Error("x")).title);
  pass("the texts of each row, the summary, the progress, the result and every error of the API in words");

  // ---- The real proxy: the Origin before the body, and the declared and streamed limits (before I-11, in verify-inventory-sheet) ----
  const { backendBodyLimit } = require("../lib/backend-proxy-limits.ts"), json = "application/json", large = 4 * 1024 * 1024, id = "11111111-1111-4111-8111-111111111111";
  assert.equal(backendBodyLimit("POST", ["inventory", "imports", "preview"], json), large);
  for (const [method, parts, type] of [["PUT", ["inventory", "imports", "preview"], json], ["POST", ["inventory", "imports"], json], ["POST", ["inventory", "imports", id, "review"], json], ["POST", ["inventory", "imports", "preview"], "text/plain"], ["PUT", ["inventory", "workbook"], json], ["PATCH", ["inventory", "batches", id, "rows"], json], ["POST", ["products", "catalog", id, "import", "preview"], json]]) assert.equal(backendBodyLimit(method, parts, type), 64 * 1024, parts.join("/"));
  // T-3: the same limit as the API in the writes that need it, only by POST and with JSON; the rest keeps 64 KB.
  const apiRoutes = name => fs.readFileSync(new URL(`../../catalog-api/src/routes/${name}.routes.ts`, import.meta.url), "utf8"), purchases = apiRoutes("purchase"), inventory = apiRoutes("inventory-v2");
  assert.match(purchases, /const body = express\.json\(\{ limit: "256kb" \}\)/); assert.match(inventory, /const quickBody = express\.json\(\{ limit: "1536kb" \}\)/); assert.match(inventory, /products\/:id\/convert", authentication, express\.json\(\{ limit: "256kb" \}\)/);
  for (const [parts, limit] of [[["purchases"], 256], [["purchases", id, "void"], 256], [["supplier-returns"], 256], [["supplier-returns", "preview"], 256], [["inventory", "products", id, "convert"], 256], [["inventory", "products", "quick"], 1536], [["inventory", "products", id, "variants", "bulk"], 1536]]) {
    assert.equal(backendBodyLimit("POST", parts, "application/json; charset=utf-8"), limit * 1024, parts.join("/"));
    for (const [method, type] of [["PUT", json], ["PATCH", json], ["POST", "text/plain"], ["POST", null]]) assert.equal(backendBodyLimit(method, parts, type), 64 * 1024, `${method} ${parts.join("/")}`);
  }
  for (const parts of [["purchases", id], ["purchases", id, "x", "void"], ["supplier-returns", id, "reverse"], ["suppliers"], ["sales"], ["inventory", "products"], ["inventory", "products", id, "variants"]]) assert.equal(backendBodyLimit("POST", parts, json), 64 * 1024, parts.join("/"));
  assert.equal(backendBodyLimit("POST", ["inventory", "products", id, "images"], "multipart/form-data; boundary=x"), 5 * 1024 * 1024 + 64 * 1024);
  process.env.CATALOG_API_URL = "http://127.0.0.1:1/api";
  const { NextRequest } = require("next/server"), route = require("../app/api/backend/[...path]/route.ts"), originalFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{"success":true}', { headers: { "content-type": json } }); };
  async function request({ size = 70_000, origin = "http://localhost:3001", contentLength, pathParts = ["inventory", "imports", "preview"] } = {}) {
    const headers = { "content-type": json, ...(origin ? { origin } : {}), ...(contentLength ? { "content-length": String(contentLength) } : {}) }, req = new NextRequest("http://localhost:3001/api/backend/" + pathParts.join("/"), { method: "POST", headers, body: "x".repeat(size) });
    let reads = 0; const getReader = req.body.getReader.bind(req.body); req.body.getReader = (...args) => { reads++; return getReader(...args); };
    return { response: await route.POST(req, { params: Promise.resolve({ path: pathParts }) }), reads };
  }
  try {
    for (const origin of [null, "http://other.invalid"]) { const result = await request({ origin }); assert.equal(result.response.status, 403); assert.equal(result.reads, 0); } assert.equal(calls, 0);
    const declared = await request({ contentLength: large + 1 }); assert.equal(declared.response.status, 413); assert.equal(declared.reads, 0); assert.equal((await request({ size: large + 1 })).response.status, 413); assert.equal((await request({ pathParts: ["inventory"] })).response.status, 413);
    assert.equal((await request()).response.status, 200); assert.equal(calls, 1);
    assert.equal((await request({ size: 200_000, pathParts: ["purchases"] })).response.status, 200); assert.equal((await request({ size: 256 * 1024 + 1, pathParts: ["purchases"] })).response.status, 413); assert.equal(calls, 2);
  } finally { globalThis.fetch = originalFetch; }
  pass("the larger body only for the preview of an import; the real proxy checks the Origin and both limits");
} finally { if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"]; }
