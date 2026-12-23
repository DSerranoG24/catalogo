import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { importPreviewSchema, IMPORT_ROWS_MAX, type ImportField, type ImportRow } from "../schemas/inventory-import.schema";
import { conditionOf, importSummary, kindOf, planImport, wholeNumber, type ImportState, type StateItem } from "./inventory-import-plan";
import { EXAMPLE_ROWS, exportFiles, exportXlsx, IMPORT_COLUMNS, pendingXlsx, previousSheetXlsx, templateXlsx, type ExportProduct } from "./inventory-import-sheet";
import { columnName, writeXlsx } from "./xlsx-writer";

type Values = Partial<Record<ImportField, string>>;
const rows = (...values: Values[]): ImportRow[] => values.map((entry, index) => ({ row: index + 2, values: entry }));
const item = (changes: Partial<StateItem> & { id: string }): StateItem => ({ productId: "p1", name: "Forro · Samsung A36", sku: "FOR-A36", barcode: null, attributes: [{ name: "Modelo", value: "Samsung A36" }], condition: "NEW", warrantyDays: 0, minimumStock: 2, stock: 4, dataVersion: 3,
  price: "25000", cost: "9000", termsVersion: 2, offerPrice: null, models: [], ...changes });
const state = (changes: Partial<ImportState> = {}): ImportState => ({
  products: [{ id: "p1", name: "Forro", kind: "QUANTITY", archived: false, category: "Forros", brand: "Acme", description: null, internalUse: false }, { id: "p2", name: "Samsung Galaxy A36", kind: "UNIT", archived: false, category: null, brand: null, description: null, internalUse: false },
    { id: "p3", name: "Cambio de pantalla", kind: "SERVICE", archived: false, category: null, brand: null, description: null, internalUse: false }, { id: "p4", name: "Viejo", kind: "QUANTITY", archived: true, category: null, brand: null, description: null, internalUse: false }],
  items: [item({ id: "i1" }), item({ id: "i2", name: "Forro · iPhone 13", sku: "FOR-13", barcode: "770001", attributes: [{ name: "Modelo", value: "iPhone 13" }], price: null, cost: null, termsVersion: null }),
    item({ id: "i3", productId: "p2", name: "Samsung Galaxy A36 · Negro · 128 GB", sku: "GAL-N128", attributes: [{ name: "Color", value: "Negro" }, { name: "Capacidad", value: "128 GB" }] }),
    item({ id: "i4", productId: "p3", name: "Cambio de pantalla", sku: "SERV", attributes: [], cost: null }), item({ id: "i5", productId: "p4", name: "Viejo", sku: "VIEJO", attributes: [] })],
  categories: [{ id: "c1", name: "Forros" }], models: [{ modelId: "m37", brandId: "b1", names: ["A37"], brandNames: ["Samsung"] }], brands: [{ names: ["Samsung"] }], retired: new Set(["nokia", "samsung|s3"]), recentEntries: new Set(), ...changes });
const plan = (input: ImportRow[], current = state()) => { let next = 0; return planImport(input, current, () => `new-${++next}`); };
const one = (values: Values, current = state()) => plan(rows(values), current)[0]!;
const codes = (row: ReturnType<typeof one>) => row.errors.map(issue => `${issue.field}:${issue.code}`);
const notes = (row: ReturnType<typeof one>) => row.warnings.map(issue => `${issue.field}:${issue.code}`);

test("numbers as they are written in Colombia and by Excel", () => {
  for (const [text, value] of [["35000", "35000"], ["35.000", "35000"], ["$ 1.250.000", "1250000"], ["35,000", "35000"], ["0", "0"], ["007", "7"]]) assert.equal(wholeNumber(text!), value, text);
  for (const text of ["35.5", "35,50", "35.500000", "1.2500", "-5", "12abc", "1e5", "", "1.000,50"]) assert.equal(wholeNumber(text), null, text);
  assert.deepEqual(["Por cantidad", "por unidad (IMEI)", "Celular", "SERVICIO", "otro"].map(kindOf), ["QUANTITY", "UNIT", "UNIT", "SERVICE", null]);
  assert.deepEqual(["Nuevo", "usada", "Reacondicionado", "roto"].map(conditionOf), ["NEW", "USED", "REFURBISHED", null]);
});

test("rows that share «Producto» are one new reference with its variants, its data taken from the first row that has them", () => {
  const result = plan(rows({ product: "Vidrio 9H", variant: "Samsung A36", price: "15.000", cost: "4000", entry: "10", category: "Vidrios", minimumStock: "3" }, { product: "Otro" }, { product: " vidrio  9h ", variant: "iPhone 13", brand: "Acme", price: "15000" }));
  assert.deepEqual(result.map(row => row.actions), [["CREATE_PRODUCT", "STOCK"], ["CREATE_PRODUCT"], ["ADD_VARIANT"]]);
  assert.deepEqual(result[0]!.write!.product, { name: "Vidrio 9H", kind: "QUANTITY", category: "Vidrios", brand: "Acme", description: null, internalUse: false });
  assert.equal(result[0]!.write!.productId, result[2]!.write!.productId); assert.notEqual(result[0]!.write!.productId, result[1]!.write!.productId);
  assert.deepEqual(result[2]!.write!.variant, { name: "Vidrio 9H · iPhone 13", sku: "VID9H-IPH13", barcode: null, attributes: [{ name: "Modelo", value: "iPhone 13" }], condition: "NEW", warrantyDays: 0, minimumStock: 0 });
  assert.deepEqual(result[0]!.entry, { quantity: 10, unitCost: "4000", stockBefore: 0, average: { stock: 0, costBefore: null, costAfter: "4000" } }); assert.deepEqual(result[1]!.write!.variant!.attributes, []); assert.deepEqual(notes(result[1]!), ["price:WITHOUT_PRICE"]);
  assert.deepEqual(importSummary(result, ["Forros"]), { rows: 3, withErrors: 0, withWarnings: 1, unchanged: 0, newProducts: 2, newVariants: 3, updates: 0, details: 0, moves: 0, entries: 1, units: 10, valueAtCost: "40000", compatibilities: 0, newModels: [], newCategories: ["Vidrios"], repeatedEntries: 0 });
});

test("an existing variant: prices, cost, minimum, an entry that adds up, and nothing when nothing changes", () => {
  const same = one({ product: "Forro", kind: "Por cantidad", category: "forros", brand: "ACME", attribute: "Modelo", variant: "samsung a36", sku: "for-a36", price: "25.000", cost: "9000", minimumStock: "2", warrantyDays: "0", condition: "Nuevo" });
  assert.deepEqual([same.actions, same.write, same.errors, same.warnings], [[], null, [], []]);
  const byName = one({ product: "FORRO", variant: "Samsung A36", price: "27000", minimumStock: "0" });
  assert.deepEqual(byName.actions, ["UPDATE"]); assert.deepEqual(byName.write!.terms, { price: "27000", cost: "9000", expectedVersion: 2 }); assert.deepEqual(byName.write!.minimumStock, { value: 0, expectedDataVersion: 3 }); assert.equal(byName.sku, "FOR-A36");
  const entry = one({ product: "Forro", sku: "FOR-A36", entry: "6" }); assert.deepEqual(entry.actions, ["STOCK"]); assert.deepEqual(entry.entry, { quantity: 6, unitCost: "9000", stockBefore: 4, average: null }); assert.equal(entry.write!.terms, null);
  assert.deepEqual(one({ product: "Forro", variant: "iPhone 13", price: "30000" }).write!.terms, { price: "30000", cost: null, expectedVersion: null });
  assert.deepEqual(one({ product: "Forro", variant: "Samsung A37" }).actions, ["ADD_VARIANT"]);
  assert.deepEqual(one({ product: "Samsung Galaxy A36", variant: "Blanco / 256 GB", price: "1" }).write!.variant!.attributes, [{ name: "Color", value: "Blanco" }, { name: "Capacidad", value: "256 GB" }], "the attributes of its sisters");
  assert.equal(one({ product: "Samsung Galaxy A36", variant: "Blanco / 256 GB", price: "1" }).write!.variant!.warrantyDays, 180);
});

test("F2c-2b: «Costo» with an entry is averaged; without an entry it replaces; an entry without it leaves the cost", () => {
  const ten = (changes: Partial<StateItem> = {}) => state({ items: [item({ id: "i1", stock: 10, ...changes })] }), row = (values: Values, changes?: Partial<StateItem>) => one({ product: "Forro", sku: "FOR-A36", ...values }, ten(changes));
  const both = row({ cost: "9500", entry: "5" });
  assert.deepEqual(both.cost, { before: "9000", after: "9167" }); assert.deepEqual(both.entry, { quantity: 5, unitCost: "9500", stockBefore: 10, average: { stock: 10, costBefore: "9000", costAfter: "9167" } });
  assert.deepEqual(both.write!.terms, { price: "25000", cost: "9167", expectedVersion: 2 }); assert.deepEqual(both.actions, ["UPDATE", "STOCK"]);
  assert.deepEqual(row({ cost: "9500" }).cost, { before: "9000", after: "9500" }, "without an entry it replaces"); assert.equal(row({ cost: "9500" }).entry, null); assert.deepEqual(row({ cost: "9500", entry: "0" }).cost, { before: "9000", after: "9500" }, "an entry of 0 is no entry");
  const plain = row({ entry: "5" }); assert.deepEqual([plain.cost, plain.entry!.average, plain.write!.terms], [null, null, null]);
  assert.deepEqual(row({ cost: "9500", entry: "5" }, { otherStock: 5 }).entry!.average, { stock: 15, costBefore: "9000", costAfter: "9125" }, "damaged and at the supplier count too");
  assert.deepEqual(row({ cost: "9500", entry: "5" }, { cost: null }).cost, { before: null, after: "9500" }); assert.deepEqual(row({ cost: "9500", entry: "5" }, { stock: 0 }).cost, { before: "9000", after: "9500" });
  const equal = row({ cost: "9000", entry: "5" }); assert.deepEqual([equal.cost, equal.write!.terms, equal.entry!.average!.costAfter, equal.actions], [null, null, "9000", ["STOCK"]], "the same cost: nothing to write");
  assert.deepEqual(codes(row({ cost: "1000000000000000", entry: "5" })), ["cost:NUMBER_TOO_BIG"]);
  assert.match(row({ cost: "26000", entry: "5" }).warnings.find(issue => issue.code === "COST_ABOVE_PRICE")!.message, /26\.000/, "the cell to look at"); assert.deepEqual(notes(row({ cost: "24000", entry: "5" })), []);
  assert.equal(importSummary([both], []).valueAtCost, "47500", "what came in, at its own cost");
});

test("compatibilities: known by any name, new with brand and model, only what is missing, at most 30", () => {
  const result = one({ product: "Forro", sku: "FOR-A36", models: "a37, Samsung A56; SAMSUNG A37" });
  assert.deepEqual(result.actions, ["MODELS"]); assert.deepEqual(result.models.map(model => [model.label, "modelId" in model.input]), [["Samsung A37", true], ["Samsung A56", false]]);
  const withModel = state({ items: [item({ id: "i1", models: [{ modelId: "m37", pending: false }] })] });
  assert.deepEqual(one({ product: "Forro", sku: "FOR-A36", models: "Samsung A37" }, withModel).actions, []);
  assert.deepEqual(one({ product: "Forro", sku: "FOR-A36", models: "Samsung A37" }, state({ items: [item({ id: "i1", models: [{ modelId: "m37", pending: true }] })] })).actions, ["MODELS"], "a pending one is confirmed");
  // I-14: 30 per variant (10 before): 30 new ones fit; with the one it already has, 31 are refused with the message of the limit.
  const thirty = Array.from({ length: 30 }, (_, index) => `Samsung B${index}`).join(",");
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", models: thirty })), []); assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", models: thirty }, withModel)), ["models:MODEL_LIMIT"]);
  assert.match(one({ product: "Forro", sku: "FOR-A36", models: thirty }, withModel).errors.find(error => error.code === "MODEL_LIMIT")?.message ?? "", /quedaría con 31 modelos.*Máximo 30 modelos por variante/);
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", models: "Xyz" })), ["models:MODEL_NAME"]); assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", models: "Nokia 3310, Samsung S3" })), ["models:MODEL_RETIRED", "models:MODEL_RETIRED"]);
  // I-12: the model of the variant itself is not added to it, new or known, also by an alias.
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", models: "Samsung A36" })), ["models:OWN_MODEL"]);
  assert.match(one({ product: "Forro", sku: "FOR-A36", models: "Samsung A36" }).errors[0]!.message, /esta variante ya es de ese modelo; no hace falta agregarlo/);
  const aliases = state({ models: [{ modelId: "m14", brandId: "b2", names: ["iPhone 14 Pro", "IP 14 Pro"], brandNames: ["Apple"] }], brands: [{ names: ["Samsung"] }, { names: ["Apple"] }] });
  assert.deepEqual(codes(one({ product: "Forro", variant: "IP 14 Pro", price: "1", models: "iPhone 14 Pro" }, aliases)), ["models:OWN_MODEL"]);
  assert.deepEqual(codes(one({ product: "Forro", variant: "IP 14 Pro Max", price: "1", models: "iPhone 14 Pro" }, aliases)), []);
  assert.deepEqual(one({ product: "Forro", sku: "FOR-A36", models: "Samsung A36" }, state({ models: [{ modelId: "m36", brandId: "b1", names: ["A36"], brandNames: ["Samsung"] }], items: [item({ id: "i1", models: [{ modelId: "m36", pending: false }] })] })).errors, [], "one it already has is left as it is");
  assert.deepEqual(importSummary(plan(rows({ product: "Forro", sku: "FOR-A36", models: "Samsung A56" }, { product: "Forro", variant: "iPhone 13", models: "samsung a56,A37" })), []).newModels, ["Samsung A56"], "one new model for two rows");
});

test("I-12: an archived variant («Quitar variante») is not changed by a file, by its SKU nor by its name", () => {
  const archived = state({ items: [item({ id: "i1", archived: true })] });
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", minimumStock: "1" }, archived)), ["sku:VARIANT_ARCHIVED"]);
  assert.match(one({ product: "Forro", sku: "FOR-A36", entry: "2" }, archived).errors[0]!.message, /una variante que quitaste\. Reactívala en su ficha de Inventario/);
  assert.deepEqual(codes(one({ product: "Forro", variant: "Samsung A36", minimumStock: "1" }, archived)), ["variant:VARIANT_ARCHIVED"]);
  assert.deepEqual(codes(one({ product: "Forro", variant: "Samsung A37", price: "1" }, archived)), [], "another variant of the same product is created");
});

test("every error names its column and says what is missing", () => {
  const cases: [Values, string][] = [
    [{ variant: "X" }, "product:PRODUCT_REQUIRED"], [{ product: "Nuevo", entry: "3", price: "5" }, "cost:COST_REQUIRED"], [{ product: "Nuevo", cost: "3" }, "price:PRICE_REQUIRED"], [{ product: "Nuevo", price: "12,5" }, "price:NUMBER_INVALID"], [{ product: "Nuevo", cost: "abc", price: "1" }, "cost:NUMBER_INVALID"],
    [{ product: "Nuevo", price: "99999999999999999999" }, "price:NUMBER_TOO_BIG"], [{ product: "Nuevo", entry: "-2" }, "entry:ENTRY_NEGATIVE"], [{ product: "Nuevo", entry: "1.5" }, "entry:NUMBER_INVALID"], [{ product: "Nuevo", minimumStock: "2147483648" }, "minimumStock:NUMBER_TOO_BIG"], [{ product: "Nuevo", warrantyDays: "3651" }, "warrantyDays:NUMBER_TOO_BIG"],
    [{ product: "Nuevo", kind: "raro" }, "kind:KIND_INVALID"], [{ product: "Nuevo", condition: "roto" }, "condition:CONDITION_INVALID"], [{ product: "x".repeat(161) }, "product:TOO_LONG"], [{ product: "Nuevo", category: "x".repeat(81) }, "category:TOO_LONG"], [{ product: "Nuevo", brand: "x".repeat(81) }, "brand:TOO_LONG"], [{ product: "Nuevo", description: "x".repeat(2001) }, "description:TOO_LONG"],
    [{ product: "Nuevo", sku: "x".repeat(81) }, "sku:TOO_LONG"], [{ product: "Nuevo", barcode: "77 0" }, "barcode:BARCODE_INVALID"], [{ product: "Nuevo", barcode: "770001" }, "barcode:BARCODE_TAKEN"], [{ product: "Nuevo", variant: "x".repeat(81) }, "variant:TOO_LONG"], [{ product: "y".repeat(100), variant: "x".repeat(70) }, "variant:TOO_LONG"],
    [{ product: "Nuevo", attribute: "Color" }, "variant:VARIANT_REQUIRED"], [{ product: "Forro" }, "variant:VARIANT_REQUIRED"], [{ product: "Nuevo", attribute: "Color / Capacidad", variant: "Negro" }, "variant:VARIANT_PARTS"], [{ product: "Nuevo", attribute: "Color / color", variant: "A / B" }, "attribute:ATTRIBUTE_INVALID"],
    [{ product: "Otro", sku: "FOR-A36" }, "sku:SKU_OF_OTHER_PRODUCT"], [{ product: "Forro", variant: "Nokia", sku: "FOR-A36" }, "sku:SKU_OF_OTHER_VARIANT"], [{ product: "Viejo", sku: "VIEJO" }, "sku:SKU_ARCHIVED"], [{ product: "Forro", kind: "Servicio", sku: "FOR-A36" }, "kind:KIND_MISMATCH"],
    [{ product: "Cambio de pantalla", entry: "2", cost: "1" }, "entry:SERVICE_NO_STOCK"], [{ product: "Cambio de pantalla", minimumStock: "2" }, "minimumStock:SERVICE_NO_STOCK"], [{ product: "Forro", sku: "FOR-A36", entry: "2147483647" }, "entry:NUMBER_TOO_BIG"],
  ];
  for (const [values, code] of cases) { const row = one(values); assert.deepEqual(codes(row), [code], JSON.stringify(values).slice(0, 80)); assert.equal(row.write, null); assert.deepEqual(row.actions, []); for (const issue of row.errors) assert.ok(/^[«a-záéíóú]/.test(issue.message) && !/[A-Z]{2,}_/.test(issue.message), issue.message); }
  assert.equal(one({ product: "Nuevo", entry: "3", price: "5" }).errors[0]!.message, "falta el costo porque hay stock");
  for (const code of ["FORMULA", "DATE", "BOOLEAN", "CELL_ERROR"] as const) assert.deepEqual(codes(planImport([{ row: 2, values: { product: "Nuevo" }, issues: [{ field: "price", code }] }], state())[0]!), [`price:${code}`]);
  const ambiguous = state({ products: [...state().products, { id: "p9", name: "forro", kind: "QUANTITY", archived: false, category: null, brand: null, description: null, internalUse: false }] });
  assert.deepEqual(codes(one({ product: "Forro", variant: "Nuevo" }, ambiguous)), ["product:PRODUCT_AMBIGUOUS"]); assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", price: "1" }, ambiguous)), [], "its SKU says which one");
});

test("what is repeated inside the file names the other row", () => {
  const repeated = plan(rows({ product: "A", sku: "X1", barcode: "1" }, { product: "B", sku: "x1", barcode: "1" }, { product: "C", variant: "uno" }, { product: "C", variant: "UNO" }, { product: "Forro", sku: "FOR-A36" }, { product: "Forro", variant: "Samsung A36" }, { product: "D" }, { product: "D" }));
  assert.deepEqual(repeated.map(codes), [["sku:REPEATED_IN_FILE", "barcode:REPEATED_IN_FILE"], ["sku:REPEATED_IN_FILE", "barcode:REPEATED_IN_FILE"], [], ["variant:REPEATED_IN_FILE"], [], ["variant:REPEATED_IN_FILE"], ["variant:VARIANT_REQUIRED"], ["variant:VARIANT_REQUIRED"]]);
  assert.match(repeated[3]!.errors[0]!.message, /fila 4/); assert.match(repeated[5]!.errors[0]!.message, /fila 6/);
  assert.deepEqual(plan(rows({ product: "E", variant: "1", kind: "Por cantidad" }, { product: "E", variant: "2", kind: "Celular" })).map(codes), [[], ["kind:KIND_MISMATCH"]]);
  const service = plan(rows({ product: "Mano de obra", kind: "Servicio", price: "20000" }))[0]!; // F4-7: services live in Servicio técnico.
  assert.deepEqual(codes(service), ["kind:SERVICE_KIND_RETIRED"]); assert.match(service.errors[0]!.message, /Servicio técnico/);
});

test("warnings do not stop the row", () => {
  const offer = state({ items: [item({ id: "i1", offerPrice: "20000" })] }), paused = one({ product: "Forro", sku: "FOR-A36", price: "20000" }, offer);
  assert.deepEqual(notes(paused), ["price:OFFER_PAUSED"]); assert.equal(paused.warnings[0]!.message, "el precio baja a $ 20.000 y pausa la oferta de $ 20.000"); assert.deepEqual(paused.actions, ["UPDATE"]);
  assert.deepEqual(notes(one({ product: "Forro", sku: "FOR-A36", price: "21000" }, offer)), []);
  assert.deepEqual(notes(one({ product: "Forro", sku: "FOR-A36", cost: "26000" })), ["cost:COST_ABOVE_PRICE"]);
  const phone = one({ product: "Samsung Galaxy A36", variant: "Negro / 128 GB", entry: "3" }); assert.deepEqual([notes(phone), phone.entry, phone.actions, phone.errors], [["entry:UNITS_BY_IMEI"], null, [], []]);
  const kept = one({ product: "Forro", variant: "Samsung A36", sku: "OTRO", barcode: "9", category: "X", brand: "Y", description: "Z", warrantyDays: "30", condition: "Usado", price: "1" });
  assert.deepEqual([...notes(kept)].sort(), ["barcode:IGNORED", "brand:IGNORED", "category:IGNORED", "condition:IGNORED", "cost:COST_ABOVE_PRICE", "description:IGNORED", "sku:IGNORED", "warrantyDays:IGNORED"]); assert.deepEqual(kept.actions, ["UPDATE"]);
  assert.deepEqual(notes(one({ product: "Viejo", price: "1" })), ["product:ARCHIVED_NAMESAKE"]);
  const again = one({ product: "Forro", sku: "FOR-A36", entry: "6" }, state({ recentEntries: new Set(["i1|6"]) })); assert.ok(again.repeat); assert.deepEqual(notes(again), ["entry:ENTRY_REPEATED"]);
});

test("the body: up to 2,000 rows, each once, nothing else in it", () => {
  const importId = "3f0c1b7e-6f0a-4a53-9a55-0a5b1c1d2e3f", list = (count: number) => Array.from({ length: count }, (_, index) => ({ row: index + 2, values: { product: "A" } }));
  assert.ok(importPreviewSchema.safeParse({ importId, rows: list(IMPORT_ROWS_MAX) }).success);
  for (const body of [{ importId, rows: list(IMPORT_ROWS_MAX + 1) }, { importId, rows: [] }, { importId, rows: [list(1)[0], list(1)[0]] }, { importId, rows: list(1), userId: "x" }, { importId, rows: [{ row: 2, values: { product: "A", stock: "5" } }] }, { importId, rows: [{ row: 1, values: {} }] }]) assert.ok(!importPreviewSchema.safeParse(body).success);
});

/** Reads back the files of the writer: names and contents by the central directory. */
function unzip(bytes: Buffer) {
  const files = new Map<string, string>(); let at = bytes.readUInt32LE(bytes.length - 6);
  for (let left = bytes.readUInt16LE(bytes.length - 12); left > 0; left--) {
    const size = bytes.readUInt32LE(at + 20), name = bytes.readUInt16LE(at + 28), offset = bytes.readUInt32LE(at + 42), start = offset + 30 + bytes.readUInt16LE(offset + 26);
    files.set(bytes.toString("utf8", at + 46, at + 46 + name), inflateRawSync(bytes.subarray(start, start + size)).toString("utf8")); at += 46 + name;
  }
  return files;
}
test("the template: the 17 columns, the second sheet with the real example, and the example itself imports without errors", () => {
  const files = unzip(templateXlsx()), sheet = files.get("xl/worksheets/sheet1.xml")!, help = files.get("xl/worksheets/sheet2.xml")!;
  assert.deepEqual([...sheet.matchAll(/<t [^>]*>([^<]*)<\/t>/g)].map(match => match[1]), ["Producto", "Sección", "Tipo", "Categoría", "Marca", "Descripción", "Atributo", "Variante", "Código (SKU)", "Código de barras", "Precio", "Costo", "Stock mínimo", "Garantía (días)", "Condición", "Stock inicial / Entrada", "También sirve para"]);
  assert.match(files.get("xl/workbook.xml")!, /name="Inventario".*name="Instrucciones"/); for (const text of ["Forro silicona mate", "Xiaomi Redmi Note 13", "Samsung Galaxy A36", "Negro / 128 GB", "Si una fila trae costo y entrada, el costo se promedia"]) assert.ok(help.includes(text), text);
  assert.ok(![...files.values()].some(content => /<f>|TargetMode|<!DOCTYPE/.test(content)));
  const example = plan(EXAMPLE_ROWS.map((row, index) => ({ row: index + 2, values: Object.fromEntries(Object.entries(row).map(([field, value]) => [field, String(value)])) })), state({ products: [], items: [] }));
  assert.deepEqual(example.map(row => [row.errors, row.warnings]), EXAMPLE_ROWS.map(() => [[], []])); assert.equal(new Set(example.slice(0, 5).map(row => row.write!.productId)).size, 1); assert.deepEqual(example[5]!.actions, ["CREATE_PRODUCT"]);
});
test("the export keeps every value as it is, shows the stock apart and cuts files by whole products", () => {
  const product = { ...state().products[0]!, name: "=1+1 & <b>", items: [{ ...item({ id: "i1", sku: "00123", barcode: "0770" }), models: [{ label: "Samsung A37" }] }] } satisfies ExportProduct;
  const sheet = unzip(exportXlsx([product])).get("xl/worksheets/sheet1.xml")!;
  assert.ok(sheet.includes("=1+1 &amp; &lt;b&gt;") && sheet.includes(">00123<") && sheet.includes(">0770<") && !sheet.includes("<f>"));
  assert.match(sheet, /Stock actual.*Stock inicial \/ Entrada/); assert.match(sheet, /<c r="P2" s="2"><v>4<\/v>/); assert.ok(!sheet.includes('r="Q2"'), "the entry comes empty"); assert.match(sheet, /r="R2"[^>]*><is><t[^>]*>Samsung A37/);
  const sized = (count: number) => ({ ...product, items: Array.from({ length: count }, () => product.items[0]!) });
  assert.deepEqual(exportFiles([sized(1200), sized(700), sized(200), sized(4500)]).map(file => file.map(entry => entry.items.length)), [[1200, 700], [200], [2000], [2000], [500]]); assert.deepEqual(exportFiles([]).length, 1);
  assert.equal(IMPORT_COLUMNS.length, 17); assert.equal(columnName(25), "Z"); assert.equal(columnName(26), "AA"); assert.equal(columnName(199), "GR");
});
test("F4-3: the section of a row: the spare parts of the same sheet, and never a move without its box", () => {
  const products = [...state().products, { ...state().products[0]!, id: "p5", name: "Pantalla", internalUse: true }, { ...state().products[0]!, id: "p6", name: "Pantalla" }];
  const items = [...state().items, item({ id: "i6", productId: "p5", name: "Pantalla · A36", sku: "PAN-A36", price: "0", cost: "90000" }), item({ id: "i7", productId: "p6", name: "Pantalla · A36", sku: "PAN-V", attributes: [{ name: "Modelo", value: "A37" }] })];
  const both = state({ products, items }), moving = (values: Values, sold = false) => planImport(rows(values), { ...both, products: products.map(product => ({ ...product, sold })) }, () => "new", false, true)[0]!;
  // A new one: its section from the column, without price, its cost kept with a price of 0.
  const fresh = one({ product: "Batería", section: "repuestos", entry: "2", cost: "30000", price: "50000" });
  assert.deepEqual([fresh.errors, notes(fresh), fresh.write!.product!.internalUse, fresh.write!.terms], [[], ["price:IGNORED"], true, { price: "0", cost: "30000", expectedVersion: null }]);
  assert.equal(one({ product: "Batería", price: "1" }).write!.product!.internalUse, false, "without the column, Inventario");
  assert.deepEqual(codes(one({ product: "Equipo", section: "Repuestos", kind: "Por unidad (IMEI)" })), ["section:PART_KIND"]);
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", section: "taller" })), ["section:SECTION_INVALID"]);
  assert.deepEqual(codes(plan(rows({ product: "Flex", section: "Repuestos" }, { product: "Flex", variant: "A36", section: "Inventario", price: "1" }))[1]!), ["section:SECTION_MISMATCH"]);
  // The same name in both sections: the one written chooses.
  assert.deepEqual([one({ product: "Pantalla", variant: "Samsung A36", section: "Repuestos", entry: "1" }, both).sku, one({ product: "Pantalla", variant: "A37", section: "Inventario", entry: "1" }, both).sku], ["PAN-A36", "PAN-V"]);
  // Another section is an error without the box; with it, a move with its warning, and never of a phone with IMEI or a service.
  assert.deepEqual(codes(one({ product: "Forro", sku: "FOR-A36", section: "Repuestos" })), ["section:SECTION_MOVE"]);
  const moved = moving({ product: "Forro", sku: "FOR-A36", section: "Repuestos", cost: "9500" }, true);
  assert.deepEqual([moved.errors, moved.actions, moved.section, moved.write!.section, moved.write!.terms], [[], ["UPDATE", "MOVE"], { before: "Inventario", after: "Repuestos" }, { before: false, after: true }, { price: "25000", cost: "9500", expectedVersion: 2 }]);
  assert.match(moved.warnings[0]!.message, /tiene ventas/);
  assert.deepEqual(codes(moving({ product: "Cambio de pantalla", section: "Repuestos" })), ["section:PART_KIND"]);
  assert.deepEqual([moving({ product: "Pantalla", sku: "PAN-A36", section: "Inventario" }).section, notes(moving({ product: "Pantalla", sku: "PAN-A36", section: "Inventario" }))], [{ before: "Repuestos", after: "Inventario" }, ["section:SECTION_MOVED"]]);
  const sheet = unzip(exportXlsx([{ ...products[4]!, items: [{ ...items[5]!, models: [] }] }])).get("xl/worksheets/sheet1.xml")!;
  assert.match(sheet, /r="B2"[^>]*><is><t[^>]*>Repuestos/); assert.ok(!sheet.includes('r="K2"'), "a spare part is exported without price");
});
test("the rows still to import and the document of the old sheet", () => {
  const pending = unzip(pendingXlsx([{ row: 9, values: { product: "Forro", price: "25000", entry: "abc" } }])).get("xl/worksheets/sheet1.xml")!;
  assert.ok(pending.includes("<v>25000</v>") && pending.includes(">abc<"));
  const old = unzip(previousSheetXlsx(JSON.stringify({ sheetOrder: ["a", "b", "c"], sheets: { a: { name: "Mi bodega/1", cellData: { 0: { 0: { v: "Nota" }, 27: { v: 12.5 } }, 4: { 1: { p: { body: { dataStream: "Rico\r\n" } } } } } }, b: { name: "mi bodega 1", cellData: { 0: { 0: { v: "=2+2" } } } }, c: { name: "Vacía", cellData: {} } } }))!);
  assert.match(old.get("xl/workbook.xml")!, /name="Mi bodega 1".*name="mi bodega 1 2"/); assert.ok(old.get("xl/worksheets/sheet1.xml")!.includes('r="AB1" s="0"><v>12.5') && old.get("xl/worksheets/sheet1.xml")!.includes("Rico"));
  assert.equal(previousSheetXlsx("no es json"), null); assert.equal(previousSheetXlsx("{}"), null);
  assert.ok(unzip(writeXlsx([{ name: "X", rows: [["a\u0000b\ud800"]] }])).get("xl/worksheets/sheet1.xml")!.includes(">ab<"));
});

test("«Actualizar también los datos de la ficha»: off only notes; on, each change with its before and after", () => {
  const go = (list: Values[], on = true, at = state()) => planImport(rows(...list), at, () => "new", on);
  const all = { product: "Forro", category: "Fundas", brand: "ACME", description: "Suave", sku: "FOR-A36", variant: "Samsung A36", barcode: "999", warrantyDays: "15", condition: "Usado" };
  const [off] = go([all], false); assert.deepEqual([off!.details, off!.actions, off!.write], [[], [], null]); assert.equal(off!.warnings.length, 5, "«ACME» for «Acme» is not worth a note"); assert.ok(off!.warnings.every(issue => issue.code === "IGNORED" && issue.message.includes("«Actualizar también los datos de la ficha»")));
  const [on] = go([all]); assert.deepEqual(on!.errors, []); assert.deepEqual(on!.warnings, []); assert.deepEqual(on!.actions, ["DETAILS"]);
  assert.deepEqual(on!.details, [{ field: "category", before: "Forros", after: "Fundas" }, { field: "brand", before: "Acme", after: "ACME" }, { field: "description", before: null, after: "Suave" }, { field: "barcode", before: null, after: "999" }, { field: "warrantyDays", before: "0", after: "15" }, { field: "condition", before: "Nuevo", after: "Usado" }]);
  assert.deepEqual(on!.write!.itemDetails, { barcode: "999", warrantyDays: 15, condition: "USED", expectedDataVersion: 3 }); assert.deepEqual(on!.write!.productDetails.map(change => change.field), ["category", "brand", "description"]);
  const summary = importSummary([on!], ["Forros"]); assert.deepEqual([summary.details, summary.updates, summary.newCategories], [1, 0, ["Fundas"]]);
  // The same data, another way of writing the category and empty cells are not changes.
  const [same, empty] = go([{ product: "Forro", sku: "FOR-A36", category: "FORROS", brand: "Acme", warrantyDays: "0", condition: "Nuevo" }, { product: "Forro", sku: "FOR-13", barcode: "770001" }]); assert.deepEqual([same!.actions, empty!.actions], [[], []]);
  // Of the whole reference: one row is enough; two new values are an error.
  const [old, changed] = go([{ product: "Forro", sku: "FOR-A36", brand: "Acme" }, { product: "Forro", sku: "FOR-13", brand: "Otra" }]); assert.deepEqual([old!.details, changed!.details], [[], [{ field: "brand", before: "Acme", after: "Otra" }]]);
  const clash = go([{ product: "Forro", sku: "FOR-A36", brand: "Una" }, { product: "Forro", sku: "FOR-13", brand: "Otra" }]); assert.deepEqual(clash[1]!.errors.map(issue => issue.code), ["DETAIL_CONFLICT"]); assert.ok(clash[1]!.errors[0]!.message.includes("fila 2"));
  assert.deepEqual(go([{ product: "Forro", sku: "FOR-A36", barcode: "770001" }])[0]!.errors.map(issue => issue.code), ["BARCODE_TAKEN"]);
  assert.deepEqual(go([{ product: "Forro", sku: "FOR-A36", kind: "Servicio" }])[0]!.errors.map(issue => issue.code), ["KIND_MISMATCH"], "the kind never changes");
});
