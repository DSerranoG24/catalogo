// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): the Excel files of «Importar / Exportar»: the template, the inventory in the same
// format, the rows still to import and the document of the old free sheet.
import { IMPORT_ROWS_MAX, type ImportField, type ImportRow } from "../schemas/inventory-import.schema";
import { CONDITION_LABELS, joinedVariant, KIND_LABELS, SECTION_LABELS, ATTRIBUTE_SEPARATOR, type StateItem, type StateProduct } from "./inventory-import-plan";
import { writeXlsx, type Cell, type CellStyle, type Sheet } from "./xlsx-writer";

/** The columns in order. The panel recognizes them by this name, in any order (lib/inventory-import/reader.ts). */
export const IMPORT_COLUMNS: { field: ImportField; header: string; width: number; number?: true; help: string }[] = [
  { field: "product", header: "Producto", width: 34, help: "Obligatorio. Las filas con el mismo producto son un solo producto con varias variantes." },
  { field: "section", header: "Sección", width: 14, help: "«Inventario» (lo que vendes) o «Repuestos» (lo que usas en el taller y no se vende suelto). Vacío: Inventario en lo nuevo, y donde está en lo que ya tienes." },
  { field: "kind", header: "Tipo", width: 18, help: "«Por cantidad» (accesorios), «Por unidad (IMEI)» (celulares) o «Servicio». Vacío: por cantidad." },
  { field: "category", header: "Categoría", width: 20, help: "Si no existe, se crea." },
  { field: "brand", header: "Marca", width: 16, help: "La marca del producto." },
  { field: "description", header: "Descripción", width: 36, help: "Hasta 2.000 caracteres. Basta con escribirla en la primera fila del producto." },
  { field: "attribute", header: "Atributo", width: 20, help: "En qué se diferencian las variantes: Modelo, Color… Con dos: «Color / Capacidad». Vacío: Modelo." },
  { field: "variant", header: "Variante", width: 24, help: "El valor del atributo: «Samsung A36». Con dos atributos: «Negro / 128 GB». Déjala vacía si el producto no tiene variantes." },
  { field: "sku", header: "Código (SKU)", width: 20, help: "Único en tu inventario. Vacío: se crea solo. Con él se reconoce una variante que ya tienes." },
  { field: "barcode", header: "Código de barras", width: 20, help: "Sin espacios. Opcional." },
  { field: "price", header: "Precio", width: 14, number: true, help: "Precio de venta en pesos, sin decimales. Los repuestos no llevan precio." },
  { field: "cost", header: "Costo", width: 14, number: true, help: "Lo que te costó cada unidad que entra. Obligatorio si hay stock. Con una entrada se promedia; sin entrada, reemplaza el costo que hay." },
  { field: "minimumStock", header: "Stock mínimo", width: 14, number: true, help: "Con cuántas unidades quieres que te avise." },
  { field: "warrantyDays", header: "Garantía (días)", width: 14, number: true, help: "Vacío: la de siempre (180 días un celular nuevo, 30 uno usado, 0 lo demás)." },
  { field: "condition", header: "Condición", width: 18, help: "Nuevo, Usado o Reacondicionado. Vacío: Nuevo." },
  { field: "entry", header: "Stock inicial / Entrada", width: 16, number: true, help: "Unidades que entran. Se suman a las que ya tienes; nunca las reemplazan. Vacío: no entra nada. Los celulares no: se registran después con su IMEI." },
  { field: "models", header: "También sirve para", width: 40, help: "Otros modelos a los que les sirve, separados por coma: «Samsung A37, Samsung A56». Máximo 10 por variante." },
];
/** Only in the export: what there is now. It is not read when the file comes back. */
export const CURRENT_STOCK_HEADER = "Stock actual";
const column = (field: ImportField) => IMPORT_COLUMNS.findIndex(entry => entry.field === field);
const lists = [{ column: column("section"), options: Object.values(SECTION_LABELS) }, { column: column("kind"), options: Object.values(KIND_LABELS) }, { column: column("condition"), options: Object.values(CONDITION_LABELS) }];
const header = (name: string): Cell => ({ value: name, style: "header" });
const styled = (value: string | number | undefined, style: CellStyle): Cell => ({ value: value ?? "", style });

/** Digits as a number of Excel while it can keep them all; longer ones as text. */
const numeric = (value: string | null): Cell => value === null ? null : Number.isSafeInteger(Number(value)) ? Number(value) : value;

type Example = Partial<Record<ImportField, string | number>>;
const cases: Example[] = ["Samsung A36", "Samsung A56", "iPhone 13", "iPhone 13 Pro", "Xiaomi Redmi Note 13"].map((variant, index) => ({
  product: "Forro silicona mate", section: "Inventario", kind: "Por cantidad", category: "Forros", brand: "Genérico", ...(index ? {} : { description: "Forro de silicona con interior suave." }), attribute: "Modelo", variant, price: 25000, cost: 9000, minimumStock: 2, warrantyDays: 0, condition: "Nuevo", entry: index === 2 ? 10 : 5,
  ...(index === 0 ? { models: "Samsung A37" } : {}),
}));
const phone: Example = { product: "Samsung Galaxy A36", section: "Inventario", kind: "Por unidad (IMEI)", category: "Celulares", brand: "Samsung", attribute: "Color / Capacidad", variant: "Negro / 128 GB", price: 1250000, cost: 1020000, minimumStock: 1, warrantyDays: 180, condition: "Nuevo" };
const part: Example = { product: "Pantalla Galaxy", section: "Repuestos", kind: "Por cantidad", category: "Pantallas", attribute: "Modelo", variant: "Samsung A36", cost: 95000, minimumStock: 1, warrantyDays: 0, condition: "Nuevo", entry: 2, models: "Samsung A37" };
export const EXAMPLE_ROWS = [...cases, phone, part];

function instructions(): Sheet {
  const blank = IMPORT_COLUMNS.map((): Cell => null);
  const line = (value: string): Cell[] => [{ value, style: "text" }];
  return { name: "Instrucciones", columns: IMPORT_COLUMNS.map(entry => ({ width: entry.width })), rows: [
    [{ value: "Cómo llenar la hoja «Inventario»", style: "title" }],
    line("1. Escribe una fila por cada variante. No cambies los nombres de las columnas."),
    line("2. Guarda el archivo como .xlsx y súbelo en Inventario › Importar / Exportar."),
    line("3. Antes de guardar verás qué hará cada fila y qué falta. Nada cambia hasta que confirmes."),
    line("En lo que ya tienes, una celda vacía no cambia nada. De una variante que ya existe se actualizan el precio, el costo y el stock mínimo, entran unidades y se agregan modelos."),
    line("Si una fila trae costo y entrada, el costo se promedia con lo que ya tienes: 10 unidades a $ 9.000 más 5 a $ 9.500 quedan a $ 9.167. Si trae costo sin entrada, reemplaza el costo."),
    line("La categoría, la marca, la descripción, el código de barras, la garantía y la condición de lo que ya tienes solo cambian si al subir el archivo marcas «Actualizar también los datos de la ficha»."),
    line("Los repuestos van en la misma hoja, con «Repuestos» en la columna Sección. Un producto no cambia de sección por una fila: para eso marca «Permitir pasar productos entre Inventario y Repuestos» al subir el archivo."),
    line(`Hasta ${IMPORT_ROWS_MAX.toLocaleString("es-CO").replace(",", ".")} filas por archivo.`),
    [null],
    [{ value: "Qué va en cada columna", style: "title" }],
    ...IMPORT_COLUMNS.map((entry): Cell[] => [{ value: entry.header, style: "example" }, { value: entry.help, style: "text" }]),
    [null],
    [{ value: "Ejemplo: un forro para 5 modelos, un celular y un repuesto", style: "title" }],
    IMPORT_COLUMNS.map(entry => header(entry.header)),
    ...EXAMPLE_ROWS.map(row => IMPORT_COLUMNS.map(entry => styled(row[entry.field], entry.number ? "exampleNumber" : "example"))),
    blank,
    line("El celular no lleva entrada: después de importarlo, registra cada equipo con su IMEI en Inventario."),
  ] };
}
function inventorySheet(rows: Cell[][], currentStock: boolean): Sheet {
  const at = column("entry"), extra = { header: CURRENT_STOCK_HEADER, width: 14, number: true as const };
  const columns = currentStock ? [...IMPORT_COLUMNS.slice(0, at), extra, ...IMPORT_COLUMNS.slice(at)] : IMPORT_COLUMNS;
  return { name: "Inventario", freeze: true, columns: columns.map(entry => ({ width: entry.width, style: entry.number ? "number" as const : "text" as const })), rows: [columns.map(entry => header(entry.header)), ...rows], lists };
}
export const templateXlsx = () => writeXlsx([inventorySheet([], false), instructions()]);

export type ExportProduct = StateProduct & { items: (Omit<StateItem, "models"> & { models: { label: string }[] })[] };
/** Whole products in files of at most 2,000 rows, so each one can be uploaded again. A single larger product is cut. */
export function exportFiles(products: ExportProduct[], max = IMPORT_ROWS_MAX): ExportProduct[][] {
  const files: ExportProduct[][] = [[]]; let rows = 0;
  for (const product of products) for (let at = 0; at < product.items.length; at += max) {
    const part = at || product.items.length > max ? { ...product, items: product.items.slice(at, at + max) } : product;
    if (rows && rows + part.items.length > max) { files.push([]); rows = 0; }
    files.at(-1)!.push(part); rows += part.items.length;
  }
  return files;
}
export function exportXlsx(products: ExportProduct[]) {
  const rows = products.flatMap(product => product.items.map((item, index): Cell[] => [
    product.name, SECTION_LABELS[product.internalUse ? "parts" : "inventory"], KIND_LABELS[product.kind], product.category, product.brand, index ? null : product.description,
    item.attributes.map(pair => pair.name).join(ATTRIBUTE_SEPARATOR), joinedVariant(item.attributes), item.sku, item.barcode, product.internalUse ? null : numeric(item.price), numeric(item.cost),
    product.kind === "SERVICE" ? null : item.minimumStock, item.warrantyDays, CONDITION_LABELS[item.condition], product.kind === "SERVICE" ? null : item.stock, null, item.models.map(model => model.label).join(", "),
  ]));
  return writeXlsx([inventorySheet(rows, true), instructions()]);
}
/** The rows still to import of a file cut halfway, as they were written. */
export function pendingXlsx(rows: ImportRow[]) {
  return writeXlsx([inventorySheet(rows.map(row => IMPORT_COLUMNS.map(entry => { const value = row.values[entry.field] ?? ""; return entry.number && /^\d{1,15}$/.test(value) ? Number(value) : value; })), false), instructions()]);
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** I-11: the document of the free sheet retired in I-3 (inventory_workbooks), as it was saved: only the values. Null when it has none. */
export function previousSheetXlsx(snapshot: string) {
  let root: Record<string, unknown>;
  try { root = record(JSON.parse(snapshot)); } catch { return null; }
  const all = record(root.sheets), used = new Set<string>(), sheets: Sheet[] = [];
  for (const id of Array.isArray(root.sheetOrder) ? root.sheetOrder : Object.keys(all)) {
    const sheet = record(all[String(id)]), rows: Cell[][] = [];
    for (const [row, cells] of Object.entries(record(sheet.cellData))) for (const [at, raw] of Object.entries(record(cells))) {
      const cell = record(raw), rich = record(record(cell.p).body).dataStream, value = cell.v ?? (typeof rich === "string" ? rich.replace(/[\r\n]+$/, "") : null);
      if (value === null || value === undefined || value === "" || Number(row) > 10000 || Number(at) > 200) continue;
      const list = rows[Number(row)] ??= [];
      list[Number(at)] = { value: typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e15 ? value : String(value).slice(0, 32767), style: typeof value === "number" ? "general" : "text" };
    }
    if (!rows.length) continue;
    const base = String(sheet.name ?? "Hoja").replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 26) || "Hoja"; let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase());
    sheets.push({ name, rows: Array.from(rows, row => Array.from(row ?? [], cell => cell ?? null)) });
  }
  return sheets.length ? writeXlsx(sheets) : null;
}
