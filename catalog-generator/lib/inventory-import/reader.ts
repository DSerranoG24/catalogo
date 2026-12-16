import { ImportReadError, XLSX_LIMITS } from "../product-import/contracts";
import { inspectWorkbook, inspectXml } from "../product-import/xml-guard";
import { sanitizedZip, verifyAndUnzip } from "../product-import/zip";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): reads a file of «Importar / Exportar» in the browser. It only finds the columns and turns
// cells into text; what each row means is decided by the API. The ZIP and XML defenses are the ones of lib/product-import.

export const IMPORT_ROWS_MAX = 2000;
export const IMPORT_BODY_MAX = 4 * 1024 * 1024;
/** Rows looked at: blank or formatted ones below the data are left out, not counted. */
const SCAN = { rows: 10_000, columns: 26, tags: 600_000 };

export const FIELDS = { product: "Producto", section: "Sección", kind: "Tipo", category: "Categoría", brand: "Marca", description: "Descripción", attribute: "Atributo", variant: "Variante", sku: "Código (SKU)", barcode: "Código de barras",
  price: "Precio", cost: "Costo", minimumStock: "Stock mínimo", warrantyDays: "Garantía (días)", condition: "Condición", entry: "Stock inicial / Entrada", models: "También sirve para" } as const;
export type Field = keyof typeof FIELDS;
export type ImportRow = { row: number; values: Partial<Record<Field, string>>; issues?: { field: Field; code: "FORMULA" | "DATE" | "BOOLEAN" | "CELL_ERROR" }[] };
export type ReadFile = { rows: ImportRow[]; /** Columns that are not of the template. */ ignored: string[]; /** It has hidden rows or a filter: they are read too. */ hidden: boolean };
/** An error of the whole file, in words for the person. */
export class ImportFileError extends Error { constructor(message: string) { super(message); this.name = "ImportFileError"; } }

const key = (value: unknown) => String(value ?? "").normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const ALIASES: Record<string, Field> = { ...Object.fromEntries(Object.entries(FIELDS).map(([field, header]) => [key(header), field as Field])),
  nombredelproducto: "product", atributos: "attribute", variantes: "variant", sku: "sku", codigo: "sku", codigobarras: "barcode", preciodeventa: "price", precioventa: "price", costounitario: "cost", minimo: "minimumStock",
  garantia: "warrantyDays", garantiaendias: "warrantyDays", stockinicial: "entry", entrada: "entry", compatibilidades: "models" };
const INFORMATIVE = new Set(["stockactual"]);

/** A number of Excel as text. One that is not whole keeps six decimals, so that 35.500 is never read as thirty-five thousand. */
function numberText(value: number) { return Number.isInteger(value) && Math.abs(value) < 1e21 ? BigInt(value).toString() : value.toFixed(6); }

const messages: Partial<Record<string, string>> = {
  SHEET_INVALID: "No pudimos leer la hoja «Inventario». Usa la plantilla: hasta 2.000 filas y 26 columnas.",
  READ_FAILED: "No pudimos leer el archivo. Ábrelo en Excel, guárdalo otra vez como .xlsx y vuelve a intentarlo.",
  XML_INVALID: "El archivo está dañado o tiene algo que no admitimos. Copia tus datos en la plantilla y vuelve a intentarlo.",
  ZIP_INVALID: "El archivo no es un Excel (.xlsx) válido. Ábrelo en Excel y guárdalo como «Libro de Excel (.xlsx)».",
};
export const fileErrorText = (error: unknown) => error instanceof ImportFileError ? error.message : error instanceof ImportReadError ? messages[error.code] ?? error.message : messages.READ_FAILED!;

export function requireExcel(file: Pick<File, "name" | "size">) {
  if (/\.(xls|xlsm|xlsb|csv|ods|numbers)$/i.test(file.name)) throw new ImportFileError("Guarda el archivo como «Libro de Excel (.xlsx)» y súbelo de nuevo.");
  if (!/\.xlsx$/i.test(file.name)) throw new ImportFileError("Elige un archivo de Excel (.xlsx).");
  if (file.size > XLSX_LIMITS.compressed) throw new ImportFileError("El archivo pesa más de 5 MB. Quita imágenes o divídelo en dos.");
}

export async function readImport(bytes: Uint8Array, readSheet: (input: ArrayBuffer, sheet: string) => Promise<unknown[][]>): Promise<ReadFile> {
  const { files } = verifyAndUnzip(bytes), names: string[] = [];
  if (!files["xl/workbook.xml"]) throw new ImportReadError("ZIP_INVALID");
  inspectXml(files["xl/workbook.xml"], { open: (tag, attributes) => { if (tag === "sheet" && attributes.name) names.push(attributes.name); } });
  const sheet = names.find(name => key(name) === "inventario") ?? names[0];
  if (!sheet) throw new ImportReadError("SHEET_INVALID");
  const { formulas, errors, hidden } = inspectWorkbook(files, { sheet, ...SCAN });
  const matrix = await readSheet(sanitizedZip(files).buffer as ArrayBuffer, sheet);
  const top = matrix.slice(0, 10).findIndex(cells => cells.some(cell => ALIASES[key(cell)] === "product"));
  if (top < 0) throw new ImportFileError("No encontramos la columna «Producto» en la hoja «Inventario». Usa la plantilla y no cambies los nombres de las columnas.");
  const fields = new Map<number, Field>(), ignored: string[] = [];
  matrix[top]!.forEach((cell, column) => {
    const name = key(cell), field = ALIASES[name];
    if (!name || INFORMATIVE.has(name)) return;
    if (!field) { ignored.push(String(cell).trim().slice(0, 60)); return; }
    if ([...fields.values()].includes(field)) throw new ImportFileError(`La columna «${FIELDS[field]}» está dos veces. Deja solo una.`);
    fields.set(column, field);
  });
  const rows: ImportRow[] = [];
  for (let index = top + 1; index < matrix.length; index++) {
    const values: ImportRow["values"] = {}, issues: NonNullable<ImportRow["issues"]> = [];
    for (const [column, field] of fields) {
      const cell = matrix[index]![column], at = `${index + 1}:${column}`;
      if (formulas.has(at)) issues.push({ field, code: "FORMULA" });
      else if (errors.has(at)) issues.push({ field, code: "CELL_ERROR" });
      else if (cell instanceof Date) issues.push({ field, code: "DATE" });
      else if (typeof cell === "boolean") issues.push({ field, code: "BOOLEAN" });
      else if (cell !== null && cell !== undefined) { const text = typeof cell === "number" ? numberText(cell) : String(cell); if (text.trim()) values[field] = text.slice(0, 5000); }
    }
    if (Object.keys(values).length || issues.length) rows.push({ row: index + 1, values, ...(issues.length ? { issues } : {}) });
  }
  if (!rows.length) throw new ImportFileError("El archivo no tiene filas. Escribe tus productos en la hoja «Inventario» y guárdalo.");
  if (rows.length > IMPORT_ROWS_MAX) throw new ImportFileError(`El archivo tiene ${rows.length.toLocaleString("es-CO")} filas y el máximo es ${IMPORT_ROWS_MAX.toLocaleString("es-CO")}. Divídelo en dos.`);
  if (new TextEncoder().encode(JSON.stringify(rows)).length > IMPORT_BODY_MAX - 1024) throw new ImportFileError("El archivo tiene demasiado texto. Divídelo en dos o acorta las descripciones.");
  return { rows, ignored, hidden };
}
