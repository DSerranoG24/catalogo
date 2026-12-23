// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): pure rules of «Importar / Exportar»: the answers of the API and the texts of the screen.
import { ApiError } from "../api";
import { inventoryFailure } from "../inventory-v2-ui.mjs";
import { formatPesos } from "../pos-ui.mjs";
import { FIELDS, type Field } from "./reader";

export type Issue = { field: Field | null; code: string; message: string };
export type Action = "CREATE_PRODUCT" | "ADD_VARIANT" | "UPDATE" | "DETAILS" | "MOVE" | "STOCK" | "MODELS";
export type Detail = { field: Field; before: string | null; after: string };
export type Row = { row: number; product: string; variant: string; sku: string; actions: Action[]; errors: Issue[]; warnings: Issue[]; repeat: boolean; part: number | null; done: boolean; isNew: boolean;
  price: { before: string | null; after: string } | null; cost: { before: string | null; after: string } | null; minimumStock: { before: number | null; after: number } | null;
  entry: { quantity: number; unitCost: string; stockBefore: number; /** F2c-2b: how the entry averages the cost; null without «Costo», absent with an API before it. */ average?: { stock: number; costBefore: string | null; costAfter: string } | null } | null; models: { label: string; isNew: boolean }[]; details: Detail[]; /** F4-3: between Inventario and Repuestos; absent with an API before it. */ section?: { before: string; after: string } | null };
export type Counts = { products: number; variants: number; updates: number; details: number; entries: number; units: number; compatibilities: number; moves?: number };
export type Summary = { rows: number; withErrors: number; withWarnings: number; unchanged: number; newProducts: number; newVariants: number; updates: number; details: number; moves?: number; entries: number; units: number; valueAtCost: string; compatibilities: number; newModels: string[]; newCategories: string[]; repeatedEntries: number };
export type View = { importId: string | null; status: "ERRORS" | "NOTHING" | "READY" | "PARTIAL" | "APPLIED"; rows: Row[]; summary: Summary; updateDetails: boolean; moveSections?: boolean; repeatedFile: { appliedAt: string } | null; needsRepeatConfirmation: boolean;
  parts: { part: number; rows: number; planHash: string; status: "PENDING" | "APPLIED"; counts: Counts | null }[] };
export type Overview = { current: View | null; previousSheet: boolean; export: { products: number; variants: number; files: number } };
export type Applied = { part: number; counts: Counts; finished: boolean };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const invalid = (): never => { throw new Error("INVALID_REPLY"); };
const COUNTS = ["products", "variants", "updates", "details", "entries", "units", "compatibilities"] as const;
const isCounts = (value: unknown): value is Counts => object(value) && COUNTS.every(name => Number.isSafeInteger(value[name]));
export function parseView(value: unknown): View {
  if (!object(value) || !["ERRORS", "NOTHING", "READY", "PARTIAL", "APPLIED"].includes(String(value.status)) || !Array.isArray(value.rows) || !Array.isArray(value.parts) || !object(value.summary)) return invalid();
  if (!value.rows.every(row => object(row) && Number.isSafeInteger(row.row) && [row.actions, row.errors, row.warnings, row.models, row.details].every(Array.isArray))) return invalid();
  if (!value.parts.every(part => object(part) && Number.isSafeInteger(part.part) && typeof part.planHash === "string" && (part.counts === null || isCounts(part.counts)))) return invalid();
  return value as unknown as View;
}
export function parseOverview(reply: unknown): Overview {
  const value = object(reply) ? reply.result : null;
  if (!object(value) || !object(value.export) || !Number.isSafeInteger(value.export.variants) || !Number.isSafeInteger(value.export.files)) return invalid();
  return { current: value.current ? parseView(value.current) : null, previousSheet: value.previousSheet === true, export: value.export as Overview["export"] };
}
export const parsePreview = (reply: unknown) => parseView(object(reply) ? reply.result : null);
export function parseApplied(reply: unknown): Applied {
  const value = object(reply) ? reply.result : null;
  return object(value) && Number.isSafeInteger(value.part) && isCounts(value.counts) ? { part: value.part as number, counts: value.counts, finished: value.finished === true } : invalid();
}
/** The view after a part is applied, so that «Continuar» goes on from the next one. */
export const withApplied = (view: View, applied: Applied): View => ({ ...view, status: applied.finished ? "APPLIED" : "PARTIAL", rows: view.rows.map(row => row.part === applied.part ? { ...row, done: true } : row),
  parts: view.parts.map(part => part.part === applied.part ? { ...part, status: "APPLIED" as const, counts: applied.counts } : part) });
export function totals(view: View): Counts { const sum = { products: 0, variants: 0, updates: 0, details: 0, entries: 0, units: 0, compatibilities: 0, moves: 0 }; for (const part of view.parts) if (part.counts) { for (const name of COUNTS) sum[name] += part.counts[name]; sum.moves += part.counts.moves ?? 0; } return sum; }
export const progress = (view: View) => { const done = view.parts.filter(part => part.status === "APPLIED"); return { done: done.reduce((sum, part) => sum + part.rows, 0), total: view.parts.reduce((sum, part) => sum + part.rows, 0), part: Math.min(done.length + 1, view.parts.length), parts: view.parts.length }; };

const number = (value: number) => value.toLocaleString("es-CO");
export const plural = (count: number, one: string, many: string) => `${number(count)} ${count === 1 ? one : many}`;
const price = (value: string | null) => value === null ? "sin dato" : formatPesos(value);

export type Filter = "all" | "errors" | "warnings" | "new" | "updates" | "stock" | "unchanged";
export const FILTERS: [Filter, string, (row: Row) => boolean][] = [["all", "Todas", () => true], ["errors", "Con errores", row => row.errors.length > 0], ["warnings", "Con avisos", row => row.warnings.length > 0], ["new", "Nuevas", row => !row.errors.length && row.isNew],
  ["updates", "Actualizan", row => row.actions.includes("UPDATE") || row.actions.includes("DETAILS") || row.actions.includes("MOVE") || row.actions.includes("MODELS") && !row.isNew], ["stock", "Con entrada", row => row.actions.includes("STOCK")], ["unchanged", "Sin cambios", row => !row.errors.length && !row.actions.length]];

/** What the row will do, in the words of the screen. */
export function rowActions(row: Row): { text: string; tone: "ok" | "low" | "out" | "muted" }[] {
  if (row.errors.length) return [{ text: "Hay que corregirla", tone: "out" }];
  if (!row.actions.length) return [{ text: "Sin cambios", tone: "muted" }];
  const changes = [row.price && "precio", row.cost && "costo", row.minimumStock && "mínimo"].filter(Boolean).join(", ").replace(/, ([^,]*)$/, " y $1");
  return row.actions.map(action => ({ tone: "ok" as const, text: { CREATE_PRODUCT: "Crear producto", ADD_VARIANT: "Agregar variante", UPDATE: `Actualizar ${changes}`, DETAILS: "Actualizar ficha", MOVE: `Pasar a ${row.section?.after ?? "otra sección"}`, STOCK: "Entrada de stock", MODELS: "Agregar modelos" }[action] }));
}
export function rowChanges(row: Row): string[] {
  if (row.errors.length) return [];
  const change = (name: string, before: string | null, after: string) => row.isNew ? `${name} ${after}` : `${name} ${before} → ${after}`;
  return [row.section && `De ${row.section.before} a ${row.section.after} (todo el producto)`, row.price && change("Precio", price(row.price.before), price(row.price.after)), row.cost && !rowCost(row) && change("Costo", price(row.cost.before), price(row.cost.after)) + (row.entry || row.cost.before === null ? "" : " (lo reemplaza)"),
    row.minimumStock && change("Stock mínimo", number(row.minimumStock.before ?? 0), number(row.minimumStock.after)),
    row.entry && `Entran ${number(row.entry.quantity)} a ${price(row.entry.unitCost)} c/u${row.isNew ? "" : `: de ${number(row.entry.stockBefore)} a ${number(row.entry.stockBefore + row.entry.quantity)}`}`,
    row.models.length && `También sirve para ${row.models.map(model => `${model.label}${model.isNew ? " (modelo nuevo)" : ""}`).join(", ")}`].filter((text): text is string => Boolean(text));
}
/**
 * F2c-2b: why the cost ends as it does, in a row with an entry. «Costo $ 9.000 → $ 9.167: promedio de 10 unidades a $ 9.000 y 5 que entran a
 * $ 9.500». Null when the plain change says it all (a new variant, a row without an entry, an API before it).
 */
export function rowCost(row: Row): { before: string; after: string; why: string } | null {
  const { entry } = row;
  if (row.errors.length || row.isNew || !entry || entry.average === undefined) return null;
  if (entry.average === null) return { before: price(entry.unitCost), after: price(entry.unitCost), why: "no cambia, porque la entrada no trae costo" };
  const { stock, costBefore, costAfter } = entry.average, enters = `${plural(entry.quantity, "unidad que entra", "unidades que entran")} a ${price(entry.unitCost)}`;
  return { before: costBefore === null ? "sin costo" : price(costBefore), after: price(costAfter), why: costBefore === null ? `no tenía costo: queda el de ${enters}` : stock <= 0 ? `no quedaban unidades: queda el de ${enters}` : `promedio de ${plural(stock, "unidad", "unidades")} a ${price(costBefore)} y ${enters}` };
}
/** The changes of the ficha: «Marca (todo el producto): Acme → Samsung». */
export function rowDetails(row: Row): { name: string; before: string; after: string }[] {
  if (row.errors.length) return [];
  const whole: Field[] = ["category", "brand", "description"], text = (field: Field, value: string | null) => value === null || value === "" ? "sin dato" : field === "warrantyDays" ? plural(Number(value), "día", "días") : value;
  return row.details.map(change => ({ name: `${change.field === "warrantyDays" ? "Garantía" : FIELDS[change.field]}${whole.includes(change.field) ? " (todo el producto)" : ""}`, before: text(change.field, change.before), after: text(change.field, change.after) }));
}
/** «Fila 14, columna Costo: falta el costo porque hay stock.» */
export const issueText = (row: number, issue: Issue) => `Fila ${row}${issue.field ? `, columna ${FIELDS[issue.field]}` : ""}: ${issue.message}.`;
export function summaryCards(summary: Summary): { name: string; value: string; detail?: string }[] {
  return [{ name: "Productos nuevos", value: number(summary.newProducts) }, { name: "Variantes nuevas", value: number(summary.newVariants) }, { name: "Actualizaciones", value: number(summary.updates), detail: "precio, costo o mínimo" }, ...(summary.details ? [{ name: "Fichas que cambian", value: number(summary.details), detail: "categoría, marca, código…" }] : []),
    ...(summary.moves ? [{ name: "Cambian de sección", value: number(summary.moves), detail: "Inventario y Repuestos" }] : []),
    { name: "Unidades que entran", value: number(summary.units), detail: `${formatPesos(summary.valueAtCost)} a costo` }, { name: "Compatibilidades", value: number(summary.compatibilities), detail: summary.newModels.length ? plural(summary.newModels.length, "modelo nuevo", "modelos nuevos") : undefined }, { name: "Sin cambios", value: number(summary.unchanged) }];
}
export const rowsText = (count: number) => plural(count, "fila", "filas");
export function resultLines(counts: Counts): string[] {
  return [counts.products && plural(counts.products, "producto creado", "productos creados"), counts.variants && plural(counts.variants, "variante creada", "variantes creadas"), counts.updates && plural(counts.updates, "variante actualizada", "variantes actualizadas"), counts.details && plural(counts.details, "ficha actualizada", "fichas actualizadas"),
    counts.moves && plural(counts.moves, "producto cambió de sección", "productos cambiaron de sección"),
    counts.units && `${plural(counts.units, "unidad entró", "unidades entraron")} a tu inventario`, counts.compatibilities && plural(counts.compatibilities, "compatibilidad agregada", "compatibilidades agregadas")].filter((text): text is string => Boolean(text));
}
/** A list of names that may be long: «A, B, C y 12 más». */
export const namesText = (names: string[], max = 8) => names.length > max ? `${names.slice(0, max).join(", ")} y ${number(names.length - max)} más` : names.join(", ");

type Failure = { title: string; detail: string };
const FAILURES: Record<string, Failure> = {
  INVALID_IMPORT: { title: "No pudimos leer el archivo", detail: "Usa la plantilla, con hasta 2.000 filas, y no cambies los nombres de las columnas." },
  IMPORT_TOO_LARGE: { title: "El archivo tiene demasiado texto", detail: "Divídelo en dos y súbelos por separado." },
  IMPORT_IN_PROGRESS: { title: "Tienes una importación a medias", detail: "Continúala o descarta lo que falta antes de subir otro archivo." },
  IMPORT_DONE: { title: "Ese archivo ya se importó", detail: "Vuelve a subirlo si quieres importarlo otra vez." },
  IMPORT_NOT_FOUND: { title: "Esa revisión ya no está", detail: "Sube el archivo de nuevo. Lo que ya se aplicó queda guardado." },
  IMPORT_DISCARDED: { title: "Descartaste lo que faltaba", detail: "Sube el archivo de nuevo. Lo que ya se aplicó queda guardado." },
  IMPORT_PART_ORDER: { title: "Falta una parte anterior", detail: "Continúa: se aplica desde donde quedó." },
  IMPORT_STALE: { title: "Tu inventario cambió", detail: "Revisamos de nuevo lo que falta. Míralo y confirma otra vez; lo que ya se aplicó queda guardado." },
  IMPORT_REPEATED: { title: "Parte de esta mercancía ya entró por Excel", detail: "Marca la casilla solo si es mercancía nueva." },
  IMPORT_FILE_NOT_FOUND: { title: "Ese archivo ya no existe", detail: "Recarga la página: tu inventario cambió." },
  PREVIOUS_SHEET_NOT_FOUND: { title: "No hay una hoja anterior guardada", detail: "Recarga la página." },
  RATE_LIMITED: { title: "Vas muy rápido", detail: "Espera unos minutos y continúa. Lo que ya se aplicó queda guardado." },
  ROUTE_NOT_FOUND: { title: "Esta función se está actualizando", detail: "Espera unos minutos y recarga la página." },
};
/** Title and detail in Spanish for any failure; never a raw code. */
export function importFailure(error: unknown): Failure {
  if (error instanceof ApiError) { const code = error.code ?? (error.status === 413 ? "IMPORT_TOO_LARGE" : error.status === 429 ? "RATE_LIMITED" : error.status === 404 ? "ROUTE_NOT_FOUND" : ""); if (FAILURES[code]) return FAILURES[code]; }
  const { title, detail } = inventoryFailure(error);
  return { title, detail };
}
