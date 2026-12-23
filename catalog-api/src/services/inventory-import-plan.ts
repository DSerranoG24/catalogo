// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): what each row of an imported file will do. Pure rules: no database and no clock.
import { randomUUID } from "node:crypto";
import { deviceNameKey, deviceText } from "../schemas/compatibility.schema";
import { barcodeSchema, skuSchema, type CompatibleModelInput } from "../schemas/inventory-v2.schema";
import type { ImportField, ImportRow } from "../schemas/inventory-import.schema";
import { deviceNameFold as fold, resolveDeviceNames, VARIANT_MODELS_MAX, type KnownModel } from "./item-compatibilities";
import { freeSku, skuBase } from "./inventory-sku";
import { ownModelRule } from "./model-match";
import { entryAverage } from "./purchases";
import { defaultWarrantyDays, variantName, VARIANT_NAME_MAX, type InventoryCondition, type InventoryKind, type VariantAttribute } from "./inventory-v2";

/** «Color / Capacidad» and «Negro / 128 GB»: a variant with more than one attribute in one cell. */
export const ATTRIBUTE_SEPARATOR = " / ";
export const DEFAULT_ATTRIBUTE = "Modelo";
export const KIND_LABELS: Record<InventoryKind, string> = { QUANTITY: "Por cantidad", UNIT: "Por unidad (IMEI)", SERVICE: "Servicio" };
export const CONDITION_LABELS: Record<InventoryCondition, string> = { NEW: "Nuevo", USED: "Usado", REFURBISHED: "Reacondicionado" };
/** F4-3: the spare parts go in the same sheet, with their section in a column. */
export const SECTION_LABELS = { inventory: "Inventario", parts: "Repuestos" } as const;
export const sectionOf = (value: string) => /^(inventario|productos?|no)$/.test(fold(value)) ? false : /^(repuestos?|si)$/.test(fold(value)) ? true : null;
const sectionName = (internalUse: boolean) => SECTION_LABELS[internalUse ? "parts" : "inventory"];
const INT_MAX = 2147483647, MONEY_MAX = 9223372036854775807n;

export type StateProduct = { id: string; name: string; kind: InventoryKind; archived: boolean; category: string | null; brand: string | null; description: string | null;
  /** F4-3: a spare part; and, whether it has sales (only asked when the file may move products). */ internalUse: boolean; sold?: boolean };
export type StateItem = {
  id: string; productId: string; name: string; sku: string; barcode: string | null; attributes: VariantAttribute[]; condition: InventoryCondition; warrantyDays: number; minimumStock: number;
  stock: number; /** F2c-2b: damaged and at the supplier: they also count for the average cost. */ otherStock?: number; dataVersion: number; price: string | null; cost: string | null; termsVersion: number | null;
  /** The price of an offer in force or to come. */
  offerPrice: string | null;
  /** Its models in use. One not confirmed yet (PENDING) counts for the limit, and the file confirms it. */
  models: { modelId: string; pending: boolean }[];
  /** I-12: archived with «Quitar variante». A file does not change it: the owner reactivates it first. */
  archived?: boolean;
};
export type ImportState = {
  products: StateProduct[]; items: StateItem[]; categories: { id: string; name: string }[]; models: KnownModel[]; brands: { names: string[] }[];
  /** Keys «brand» and «brand|model» of names no longer in use. */
  retired: Set<string>;
  /** «item|quantity» of the entries of other imports in the last 24 hours. */
  recentEntries: Set<string>;
};
export type Issue = { field: ImportField | null; code: string; message: string };
export type RowAction = "CREATE_PRODUCT" | "ADD_VARIANT" | "UPDATE" | "DETAILS" | "MOVE" | "STOCK" | "MODELS";
/** The data of the ficha that change only with «Actualizar también los datos de la ficha». Category, brand and description are of the whole reference. */
export const PRODUCT_DETAILS = ["category", "brand", "description"] as const, ITEM_DETAILS = ["barcode", "warrantyDays", "condition"] as const;
export type ProductDetail = typeof PRODUCT_DETAILS[number];
export type DetailChange = { field: ProductDetail | typeof ITEM_DETAILS[number]; before: string | null; after: string };
export type PlanModel = { key: string; label: string; input: CompatibleModelInput };
export type RowWrite = {
  productId: string; itemId: string;
  product: null | { name: string; kind: InventoryKind; internalUse: boolean; category: string | null; brand: string | null; description: string | null };
  variant: null | { name: string; sku: string; barcode: string | null; attributes: VariantAttribute[]; condition: InventoryCondition; warrantyDays: number; minimumStock: number };
  minimumStock: null | { value: number; expectedDataVersion: number };
  terms: null | { price: string; cost: string | null; expectedVersion: number | null };
  /** Of an existing reference: each value with the one it replaces, which must still be there. */
  productDetails: { field: ProductDetail; before: string | null; after: string }[];
  /** F4-3: the section of an existing reference, in one of its rows. */
  section: null | { before: boolean; after: boolean };
  itemDetails: null | { barcode: string | null; warrantyDays: number | null; condition: InventoryCondition | null; expectedDataVersion: number };
};
export type PlanRow = {
  row: number; product: string; variant: string; sku: string; actions: RowAction[]; errors: Issue[]; warnings: Issue[]; repeat: boolean;
  /** What the panel shows: before and after of what changes. */
  price: { before: string | null; after: string } | null; cost: { before: string | null; after: string } | null; minimumStock: { before: number | null; after: number } | null;
  entry: { quantity: number; unitCost: string; stockBefore: number;
    /** F2c-2b (decision 2A): an entry with «Costo» averages it into the cost of the variant, over `stock` units (the three buckets). Null: the entry has no cost and the one of the variant stays. */
    average: { stock: number; costBefore: string | null; costAfter: string } | null } | null; models: PlanModel[]; details: DetailChange[]; section: { before: string; after: string } | null;
  /** What is written. Null when the row has errors or changes nothing. */
  write: RowWrite | null;
};

const clean = (value: string | undefined) => (value ?? "").normalize("NFC").replace(/[   ]/g, " ").trim();
const oneLine = (value: string) => value.replace(/\s+/g, " ");
export const joinedVariant = (attributes: VariantAttribute[]) => attributes.map(pair => pair.value.trim()).join(ATTRIBUTE_SEPARATOR);

/** «35000», «35.000», «$ 35,000» → "35000"; null when it is not a whole number. */
export function wholeNumber(value: string): string | null {
  const text = value.replace(/^\$|cop$/gi, "").replace(/\s/g, "");
  if (/^\d{1,25}$/.test(text)) return BigInt(text).toString();
  if (text.length <= 33 && (/^\d{1,3}(\.\d{3})+$/.test(text) || /^\d{1,3}(,\d{3})+$/.test(text))) return BigInt(text.replace(/[.,]/g, "")).toString();
  return null;
}
/** A decimal of Excel arrives with six decimals so it is not taken for thousands («35.500000»): shown as it was written. */
const shown = (value: string) => /^-?\d+\.\d{6}$/.test(value) ? value.replace(/0+$/, "").replace(/\.$/, "").replace(".", ",") : value.slice(0, 40);
const KIND_WORDS: [RegExp, InventoryKind][] = [[/^(por )?cantidad$|^accesorio$|^producto$/, "QUANTITY"], [/imei|^(por )?unidad$|^celular(es)?$|^equipos?$|^telefonos?$/, "UNIT"], [/^servicios?$/, "SERVICE"]];
export const kindOf = (value: string) => KIND_WORDS.find(([words]) => words.test(fold(value)))?.[1] ?? null;
const CONDITION_WORDS: [RegExp, InventoryCondition][] = [[/^nuev[oa]$/, "NEW"], [/^usad[oa]$|^de segunda( mano)?$/, "USED"], [/^reacondicionad[oa]$|^refurbished$/, "REFURBISHED"]];
export const conditionOf = (value: string) => CONDITION_WORDS.find(([words]) => words.test(fold(value)))?.[1] ?? null;
const pesos = (value: string) => `$ ${value.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const options = (labels: Record<string, string>) => Object.values(labels).map(label => `«${label}»`).join(", ");

const CELL_MESSAGES: Record<string, string> = {
  FORMULA: "la celda tiene una fórmula. Pega solo el valor", DATE: "la celda tiene una fecha. Escribe el dato como texto o número",
  BOOLEAN: "la celda tiene VERDADERO o FALSO. Escribe el dato", CELL_ERROR: "la celda tiene un error de Excel (por ejemplo #N/A). Escribe el dato",
};

type Parsed = {
  source: ImportRow; plan: PlanRow; text: Record<ImportField, string>; price: string | null; cost: string | null; minimumStock: number | null; entry: number | null; warrantyDays: number | null;
  kind: InventoryKind | null; internalUse: boolean | null; condition: InventoryCondition | null; sku: string | null; barcode: string | null; modelTexts: string[]; item: StateItem | null; product: StateProduct | null;
};
const error = (row: Parsed, field: ImportField | null, code: string, message: string) => { row.plan.errors.push({ field, code, message }); };
const warning = (row: Parsed, field: ImportField | null, code: string, message: string) => { row.plan.warnings.push({ field, code, message }); };
const failedIn = (row: Parsed, field: ImportField) => row.plan.errors.some(issue => issue.field === field);
function grouped<T>(list: T[], key: (entry: T) => string) {
  const groups = new Map<string, T[]>();
  for (const entry of list) { const at = key(entry), group = groups.get(at); if (group) group.push(entry); else groups.set(at, [entry]); }
  return groups;
}

/** Each text once, as it was first written. */
const distinct = (texts: string[]) => { const seen = new Set<string>(); return texts.filter(text => { const key = fold(text); return !seen.has(key) && Boolean(seen.add(key)); }); };

/** Each cell of a row on its own. */
function parseRow(source: ImportRow): Parsed {
  const text = Object.fromEntries((["product", "section", "kind", "category", "brand", "attribute", "variant", "sku", "barcode", "price", "cost", "minimumStock", "warrantyDays", "condition", "entry"] as const)
    .map(field => [field, oneLine(clean(source.values[field]))])) as Record<ImportField, string>;
  text.description = clean(source.values.description); text.models = clean(source.values.models);
  const row: Parsed = { source, text, price: null, cost: null, minimumStock: null, entry: null, warrantyDays: null, kind: null, internalUse: null, condition: null, sku: null, barcode: null, modelTexts: [], item: null, product: null,
    plan: { row: source.row, product: text.product, variant: text.variant, sku: text.sku.toUpperCase(), actions: [], errors: [], warnings: [], repeat: false, price: null, cost: null, minimumStock: null, entry: null, models: [], details: [], section: null, write: null } };
  const broken = new Set((source.issues ?? []).map(issue => issue.field));
  for (const issue of source.issues ?? []) error(row, issue.field, issue.code, CELL_MESSAGES[issue.code]!);
  const read = (field: ImportField, work: (value: string) => void) => { if (!broken.has(field) && text[field]) work(text[field]); };
  if (!text.product && !broken.has("product")) error(row, "product", "PRODUCT_REQUIRED", "falta el nombre del producto");
  for (const [field, max] of [["product", 160], ["category", 80], ["brand", 80], ["description", 2000]] as const) read(field, value => { if (value.length > max) error(row, field, "TOO_LONG", `el texto es demasiado largo: máximo ${max} caracteres`); });
  read("kind", value => { row.kind = kindOf(value); if (!row.kind) error(row, "kind", "KIND_INVALID", `«${shown(value)}» no es un tipo. Usa ${options(KIND_LABELS)}`); });
  read("section", value => { row.internalUse = sectionOf(value); if (row.internalUse === null) error(row, "section", "SECTION_INVALID", `«${shown(value)}» no es una sección. Usa ${options(SECTION_LABELS)}`); });
  read("condition", value => { row.condition = conditionOf(value); if (!row.condition) error(row, "condition", "CONDITION_INVALID", `«${shown(value)}» no es una condición. Usa ${options(CONDITION_LABELS)}`); });
  read("sku", value => { const sku = skuSchema.safeParse(value); if (sku.success) row.sku = sku.data; else error(row, "sku", "TOO_LONG", "el SKU es demasiado largo: máximo 80 caracteres"); });
  read("barcode", value => { const barcode = barcodeSchema.safeParse(value); if (barcode.success) row.barcode = barcode.data; else error(row, "barcode", "BARCODE_INVALID", "el código de barras no lleva espacios ni tildes, y tiene máximo 64 caracteres"); });
  for (const [field, name] of [["price", "el precio"], ["cost", "el costo"]] as const) read(field, value => {
    const number = wholeNumber(value);
    if (number === null) error(row, field, "NUMBER_INVALID", `${name} «${shown(value)}» no es válido. Escribe pesos sin decimales, por ejemplo 35000`);
    else if (BigInt(number) > MONEY_MAX) error(row, field, "NUMBER_TOO_BIG", `${name} es demasiado grande`);
    else row[field] = number;
  });
  for (const [field, name, max, limit] of [["minimumStock", "el stock mínimo", INT_MAX, "2.147.483.647"], ["warrantyDays", "la garantía", 3650, "3.650 días"], ["entry", "la entrada", INT_MAX, "2.147.483.647"]] as const) read(field, value => {
    const number = wholeNumber(value);
    if (field === "entry" && value.startsWith("-")) error(row, field, "ENTRY_NEGATIVE", "la entrada no puede ser negativa. Para bajar existencias usa el ajuste de stock en Inventario");
    else if (number === null) error(row, field, "NUMBER_INVALID", `${name} «${shown(value)}» no es válid${name.startsWith("la") ? "a" : "o"}. Escribe un número entero`);
    else if (BigInt(number) > BigInt(max)) error(row, field, "NUMBER_TOO_BIG", `${name} es demasiado grande: máximo ${limit}`);
    else row[field] = Number(number);
  });
  if (!broken.has("models")) row.modelTexts = distinct(text.models.split(/[,;\n]/).map(value => oneLine(value.trim())).filter(Boolean));
  return row;
}

/** The same SKU or barcode twice in the file. */
function markRepeated(rows: Parsed[], field: "sku" | "barcode", name: string) {
  for (const [value, list] of grouped(rows.filter(row => row[field]), row => row[field]!)) if (list.length > 1) list.forEach((row, index) =>
    error(row, field, "REPEATED_IN_FILE", index ? `${name} «${value}» ya está en la fila ${list[0]!.source.row}` : `${name} «${value}» está repetido en la fila ${list[1]!.source.row}`));
}

/**
 * The plan of a file: one answer per row, in the same order. Rows that share «Producto» are one reference. The stock is never set to a
 * value: «Stock inicial / Entrada» is added by a movement. An empty cell changes nothing. `updateDetails`: the data of the ficha of what
 * already exists change too; without it they are only noted. `moveSections` (F4-3): a row may take its product from Inventario to Repuestos, or
 * back; without it, a row of the other section is an error, so the stock of one never enters in the other.
 */
export function planImport(source: ImportRow[], state: ImportState, newId: () => string = randomUUID, updateDetails = false, moveSections = false): PlanRow[] {
  const productById = new Map(state.products.map(product => [product.id, product])), byName = grouped(state.products, product => fold(product.name)), itemsOf = grouped(state.items, item => item.productId);
  const bySku = new Map(state.items.map(item => [item.sku.toUpperCase(), item])), byBarcode = new Map(state.items.filter(item => item.barcode).map(item => [item.barcode!, item]));
  const categories = new Map(state.categories.map(category => [fold(category.name), category.name]));
  const rows = source.map(parseRow);
  markRepeated(rows, "sku", "el SKU"); markRepeated(rows, "barcode", "el código de barras");

  const moved = new Set<Parsed>();
  // Product by product: which reference and which variant each row is.
  const takenSkus = new Set([...bySku.keys(), ...rows.flatMap(row => row.sku ? [row.sku] : [])]);
  const groups = grouped(rows.filter(row => row.text.product), row => fold(row.text.product)), kinds = new Map<string, InventoryKind>(), sections = new Map<string, boolean>();
  for (const [key, group] of groups) {
    const title = group[0]!.text.product, named = byName.get(key) ?? [];
    let active = named.filter(product => !product.archived);
    for (const row of group) {
      const item = row.sku ? bySku.get(row.sku) : undefined;
      if (!item) continue;
      const owner = productById.get(item.productId)!;
      if (owner.archived) error(row, "sku", "SKU_ARCHIVED", `el SKU «${row.sku}» es de «${owner.name}», que está archivado. Usa otro`);
      else if (item.archived) error(row, "sku", "VARIANT_ARCHIVED", `el SKU «${row.sku}» es de «${item.name}», una variante que quitaste. Reactívala en su ficha de Inventario o usa otro`);
      else if (fold(owner.name) !== key) error(row, "sku", "SKU_OF_OTHER_PRODUCT", `el SKU «${row.sku}» ya es de otro producto: «${owner.name}»`);
      else if (row.text.variant && fold(row.text.variant) !== fold(joinedVariant(item.attributes))) error(row, "sku", "SKU_OF_OTHER_VARIANT", `el SKU «${row.sku}» ya es de «${item.name}». Usa otro para una variante nueva`);
      else { row.item = item; row.product = owner; }
    }
    const rest = group.filter(row => !row.item && !failedIn(row, "sku"));
    // F4-3: the same name may be in both sections: the one written chooses. One section for the whole product.
    const leaderOfSection = group.find(row => row.internalUse !== null), written = leaderOfSection?.internalUse ?? null;
    for (const row of group) if (row.internalUse !== null && row.internalUse !== written) error(row, "section", "SECTION_MISMATCH", `la sección es distinta a la de la fila ${leaderOfSection!.source.row}, que es del mismo producto`);
    if (active.length > 1 && written !== null) { const same = active.filter(product => product.internalUse === written); if (same.length) active = same; }
    const product = active[0] ?? null, existing = product ? itemsOf.get(product.id) ?? [] : [];
    const leaderOfKind = group.find(row => row.kind), kind = product?.kind ?? leaderOfKind?.kind ?? "QUANTITY";
    kinds.set(key, kind); sections.set(key, product?.internalUse ?? written ?? false);
    // F4-7 (D12): no new service in Inventario. One that exists is still read and archived.
    if (!product && kind === "SERVICE") error(leaderOfKind!, "kind", "SERVICE_KIND_RETIRED", "los servicios se registran en Servicio técnico");
    if (!product && written && kind !== "QUANTITY") error(leaderOfSection!, "section", "PART_KIND", "un repuesto se maneja por cantidad: no puede ser un celular con IMEI ni un servicio");
    if (active.length > 1) { for (const row of rest) error(row, "product", "PRODUCT_AMBIGUOUS", `tienes ${active.length} productos llamados «${title}». Escribe el SKU de la variante, o cambia el nombre de uno en Inventario`); continue; }
    const first = (field: "category" | "brand" | "description" | "attribute") => group.find(row => row.text[field])?.text[field] ?? "";
    const productId = product?.id ?? newId(), fresh: Parsed[] = [];
    for (const row of rest) {
      row.product = product;
      if (failedIn(row, "variant") || failedIn(row, "attribute")) continue;
      const { variant, attribute } = row.text, matches = existing.filter(item => fold(joinedVariant(item.attributes)) === fold(variant));
      if (!variant && attribute) { error(row, "variant", "VARIANT_REQUIRED", `falta la variante: escribe cuál es (${attribute.toLowerCase()})`); continue; }
      if (matches.length > 1) { error(row, "variant", "VARIANT_AMBIGUOUS", `tienes ${matches.length} variantes iguales en este producto. Escribe el SKU`); continue; }
      if (matches[0]?.archived) { error(row, "variant", "VARIANT_ARCHIVED", `«${matches[0].name}» es una variante que quitaste. Reactívala en su ficha de Inventario antes de importarla`); continue; }
      if (matches[0]) {
        row.item = matches[0];
        if (row.sku) warning(row, "sku", "IGNORED", `esta variante ya tiene el SKU «${row.item.sku}». Se deja ese`);
        continue;
      }
      if (!variant && existing.length) { error(row, "variant", "VARIANT_REQUIRED", "falta la variante: este producto ya tiene otras"); continue; }
      if (!variant && group.length > 1) { error(row, "variant", "VARIANT_REQUIRED", "falta la variante: hay varias filas de este producto y cada una necesita la suya"); continue; }
      const attributeText = attribute || first("attribute");
      const names = !variant ? [] : attributeText ? attributeText.split(ATTRIBUTE_SEPARATOR).map(name => name.trim()) : existing.find(item => item.attributes.length)?.attributes.map(pair => pair.name) ?? [DEFAULT_ATTRIBUTE];
      const values = !variant ? [] : names.length === 1 ? [variant] : variant.split(ATTRIBUTE_SEPARATOR).map(value => value.trim());
      if (names.length > 3 || names.some(name => !name || name.length > 40) || new Set(names.map(fold)).size !== names.length) { error(row, "attribute", "ATTRIBUTE_INVALID", "el atributo no es válido: hasta 3 distintos de 40 caracteres, separados por « / », por ejemplo «Color / Capacidad»"); continue; }
      if (values.length !== names.length || values.some(value => !value)) { error(row, "variant", "VARIANT_PARTS", `la variante debe tener ${names.length} partes separadas por « / », una para cada atributo: «${names.join(ATTRIBUTE_SEPARATOR)}»`); continue; }
      if (values.some(value => value.length > 80)) { error(row, "variant", "TOO_LONG", "el texto es demasiado largo: máximo 80 caracteres"); continue; }
      const attributes = names.map((name, index) => ({ name, value: values[index]! })), productName = product?.name ?? title, name = variantName(productName, attributes);
      if (!failedIn(row, "product") && name.length > VARIANT_NAME_MAX) { error(row, "variant", "TOO_LONG", `el producto y la variante juntos pasan de ${VARIANT_NAME_MAX} caracteres`); continue; }
      const owner = row.barcode ? byBarcode.get(row.barcode) : undefined;
      if (owner) error(row, "barcode", "BARCODE_TAKEN", `el código de barras «${row.barcode}» ya es de «${owner.name}»`);
      const condition = row.condition ?? "NEW", sku = row.sku ?? freeSku(skuBase(productName, attributes), takenSkus);
      takenSkus.add(sku.toUpperCase()); row.plan.sku = sku; fresh.push(row);
      row.plan.write = { productId, itemId: newId(), product: null, minimumStock: null, terms: null, productDetails: [], section: null, itemDetails: null,
        variant: { name, sku, barcode: row.barcode, attributes, condition, warrantyDays: row.warrantyDays ?? defaultWarrantyDays(kind, condition), minimumStock: row.minimumStock ?? 0 } };
    }
    for (const list of grouped(fresh.filter(row => row.text.variant), row => fold(row.text.variant)).values()) for (const row of list.slice(1)) error(row, "variant", "REPEATED_IN_FILE", `«${row.text.variant}» ya está en la fila ${list[0]!.source.row}`);
    if (product) continue;
    // A new reference: its data come from the first row that has them.
    if (fresh[0]) {
      // The category of the account with that name; a new one, as it is written the first time.
      const category = first("category") || null;
      if (category && !categories.has(fold(category))) categories.set(fold(category), category);
      fresh[0].plan.write!.product = { name: title, kind, internalUse: written ?? false, category: category && categories.get(fold(category))!, brand: first("brand") || null, description: first("description") || null };
      if (named.length) warning(fresh[0], "product", "ARCHIVED_NAMESAKE", "tienes un producto archivado con este nombre. Se crea uno nuevo");
    }
    for (const row of rest) {
      if (row.kind && row.kind !== kind) error(row, "kind", "KIND_MISMATCH", `el tipo es distinto al de la fila ${leaderOfKind!.source.row}, que es del mismo producto`);
      for (const [field, name] of [["category", "la categoría"], ["brand", "la marca"], ["description", "la descripción"]] as const)
        if (row.text[field] && fold(row.text[field]) !== fold(first(field))) warning(row, field, "IGNORED", `${name} es distinta en otra fila de este producto. Se usa la primera`);
    }
  }

  // The same existing variant twice, by its SKU and by its name.
  for (const list of grouped(rows.filter(row => row.item), row => row.item!.id).values()) for (const row of list.slice(1))
    if (!row.plan.errors.some(issue => issue.code === "REPEATED_IN_FILE")) error(row, "variant", "REPEATED_IN_FILE", `esta variante ya está en la fila ${list[0]!.source.row}`);

  // The ficha of each existing reference: what its rows write that is not what it has. One new value for the whole reference.
  for (const group of grouped(rows.filter(row => row.product), row => row.product!.id).values()) for (const [field, name] of DETAIL_NAMES) {
    const product = group[0]!.product!, changed = group.filter(row => row.text[field] && !failedIn(row, field) && differs(field, categoryName(row, field, categories), product[field]));
    if (!updateDetails) { for (const row of changed) if (fold(row.text[field]) !== fold(product[field] ?? "")) notFromExcel(row, field, name); continue; }
    if (!changed[0]) continue;
    const after = categoryName(changed[0], field, categories);
    if (field === "category" && !categories.has(fold(after))) categories.set(fold(after), after);
    for (const row of changed.slice(1)) if (fold(row.text[field]) !== fold(after)) error(row, field, "DETAIL_CONFLICT", `${name} es distinta a la de la fila ${changed[0]!.source.row}, que es del mismo producto. Escribe la misma en las dos`);
    changed[0].plan.details.push({ field, before: product[field], after });
  }

  // F4-3: the section of each existing reference.
  for (const group of grouped(rows.filter(row => row.product), row => row.product!.id).values()) {
    const product = group[0]!.product!, changed = group.filter(row => row.internalUse !== null && row.internalUse !== product.internalUse);
    if (!changed[0]) continue;
    const after = !product.internalUse;
    if (!moveSections) { for (const row of changed) error(row, "section", "SECTION_MOVE", `«${product.name}» está en ${sectionName(product.internalUse)}. Para pasarlo a ${sectionName(after)} marca «Permitir pasar productos entre Inventario y Repuestos», o cambia el nombre o la sección`); continue; }
    if (after && product.kind !== "QUANTITY") { error(changed[0], "section", "PART_KIND", "un repuesto se maneja por cantidad: un celular con IMEI o un servicio no pasan a Repuestos"); continue; }
    changed[0].plan.section = { before: sectionName(product.internalUse), after: sectionName(after) };
    for (const row of group) moved.add(row);
    if (after) warning(changed[0], "section", "SECTION_MOVED", product.sold ? "tiene ventas: se conservan, pero ya no se podrá vender ni se verá en tu tienda" : "pasa a Repuestos: ya no se podrá vender ni se verá en tu tienda");
    else warning(changed[0], "section", "SECTION_MOVED", "pasa a Inventario: se podrá vender. Revisa su precio");
  }

  // The models: known ones by any of their names; new ones, with brand and model.
  const texts = distinct(rows.flatMap(row => row.modelTexts));
  const answers = new Map(resolveDeviceNames(texts, state.models, state.brands).map(answer => [fold(answer.name), answer]));
  for (const row of rows) changesOf(row, kinds.get(fold(row.text.product)) ?? "QUANTITY", (row.product?.internalUse ?? sections.get(fold(row.text.product)) ?? false) !== moved.has(row), state, answers, updateDetails, byBarcode);
  return rows.map(row => row.plan);
}

/** The rule of the own model, built once per file. */
const ownRules = new WeakMap<ImportState, ReturnType<typeof ownModelRule>>();
const ownRuleOf = (state: ImportState) => { let rule = ownRules.get(state); if (!rule) { rule = ownModelRule(state.models); ownRules.set(state, rule); } return rule; };
const DETAIL_NAMES = [["category", "la categoría"], ["brand", "la marca"], ["description", "la descripción"]] as const;
/** A category is the one of the account with that name, however it is written. */
const categoryName = (row: Parsed, field: ProductDetail, categories: Map<string, string>) => field === "category" ? categories.get(fold(row.text.category)) ?? row.text.category : row.text[field];
/** Excel writes the line breaks and the spaces at the ends in its own way: that is not a change. */
const differs = (field: ProductDetail, after: string, before: string | null) => { const plain = (value: string) => { const text = clean(value).replace(/\r\n?/g, "\n"); return field === "description" ? text : oneLine(text); }; return plain(after) !== plain(before ?? ""); };
const notFromExcel = (row: Parsed, field: ImportField, name: string) => warning(row, field, "IGNORED", `${name} de algo que ya existe no se cambia. Para cambiarl${name.startsWith("la") ? "a" : "o"} marca «Actualizar también los datos de la ficha»`);

/** What a row changes, once its reference and its variant are known. `part`: it is a spare part once the file is applied. */
function changesOf(row: Parsed, groupKind: InventoryKind, part: boolean, state: ImportState, answers: Map<string, ReturnType<typeof resolveDeviceNames>[number]>, updateDetails: boolean, byBarcode: Map<string, StateItem>) {
  const { plan, item, product, text } = row, kind = product?.kind ?? groupKind;
  if (product && row.kind && row.kind !== product.kind) error(row, "kind", "KIND_MISMATCH", `este producto ya existe como «${KIND_LABELS[product.kind]}». El tipo no se cambia desde Excel`);
  if (item) {
    plan.sku = item.sku; plan.variant = joinedVariant(item.attributes);
    plan.write = { productId: item.productId, itemId: item.id, product: null, variant: null, minimumStock: null, terms: null, productDetails: [], section: null, itemDetails: null };
    const barcode = row.barcode && row.barcode !== item.barcode ? row.barcode : null, warrantyDays = row.warrantyDays !== null && row.warrantyDays !== item.warrantyDays ? row.warrantyDays : null, condition = row.condition && row.condition !== item.condition ? row.condition : null;
    if (!updateDetails) {
      if (barcode) notFromExcel(row, "barcode", "el código de barras");
      if (warrantyDays !== null) notFromExcel(row, "warrantyDays", "la garantía");
      if (condition) notFromExcel(row, "condition", "la condición");
    } else if (barcode || warrantyDays !== null || condition) {
      const owner = barcode ? byBarcode.get(barcode) : undefined;
      if (owner) error(row, "barcode", "BARCODE_TAKEN", `el código de barras «${barcode}» ya es de «${owner.name}»`);
      if (barcode) plan.details.push({ field: "barcode", before: item.barcode, after: barcode });
      if (warrantyDays !== null) plan.details.push({ field: "warrantyDays", before: String(item.warrantyDays), after: String(warrantyDays) });
      if (condition) plan.details.push({ field: "condition", before: CONDITION_LABELS[item.condition], after: CONDITION_LABELS[condition] });
      plan.write.itemDetails = { barcode, warrantyDays, condition, expectedDataVersion: item.dataVersion };
    }
  }
  // Price, cost and minimum.
  // F4-3: a spare part has no sale price: its cost is kept with the one it had, or 0.
  if (part && row.price !== null) { if (row.price !== "0") warning(row, "price", "IGNORED", "un repuesto no lleva precio de venta. No se guarda"); row.price = null; }
  const price = row.price ?? item?.price ?? (part && row.cost !== null ? "0" : null), unitCost = row.cost ?? item?.cost ?? null;
  // F2c-2b (decision 2A): «Costo» with an entry is what the units that come in cost, and is averaged; without one it replaces the cost.
  const enters = kind === "QUANTITY" && Boolean(row.entry) && row.cost !== null, stock = (item?.stock ?? 0) + (item?.otherStock ?? 0), costBefore = item?.cost ?? null;
  const average = enters ? entryAverage(stock, costBefore === null ? null : BigInt(costBefore), BigInt(row.cost!), row.entry!) : null;
  if (enters && !average) error(row, "cost", "NUMBER_TOO_BIG", "el costo por las unidades que entran pasa del máximo permitido");
  const costAfter = average ? average.costAfter.toString() : row.cost, cost = costAfter ?? costBefore;
  if (row.cost !== null && price === null && !failedIn(row, "price")) error(row, "price", "PRICE_REQUIRED", "falta el precio: el costo se guarda junto con el precio de venta");
  if (row.price !== null && row.price !== (item?.price ?? null)) plan.price = { before: item?.price ?? null, after: row.price };
  if (costAfter !== null && costAfter !== costBefore) plan.cost = { before: costBefore, after: costAfter };
  if (row.minimumStock !== null && row.minimumStock !== (item?.minimumStock ?? 0)) plan.minimumStock = { before: item?.minimumStock ?? null, after: row.minimumStock };
  // The stock that comes in.
  if (kind === "SERVICE") {
    if (row.entry) error(row, "entry", "SERVICE_NO_STOCK", "un servicio no tiene existencias. Deja la celda vacía");
    if (row.minimumStock) error(row, "minimumStock", "SERVICE_NO_STOCK", "un servicio no tiene stock mínimo. Deja la celda vacía");
  } else if (kind === "UNIT" && row.entry) warning(row, "entry", "UNITS_BY_IMEI", "los equipos se registran uno por uno con su IMEI en Inventario. Esta fila no suma existencias");
  else if (row.entry && cost === null) { if (!failedIn(row, "cost")) error(row, "cost", "COST_REQUIRED", "falta el costo porque hay stock"); }
  else if (row.entry && cost !== null) {
    if ((item?.stock ?? 0) + row.entry > INT_MAX) error(row, "entry", "NUMBER_TOO_BIG", "con esta entrada las existencias pasan del máximo permitido");
    plan.entry = { quantity: row.entry, unitCost: unitCost!, stockBefore: item?.stock ?? 0, average: average && { stock, costBefore, costAfter: cost! } };
    if (item && state.recentEntries.has(`${item.id}|${row.entry}`)) { plan.repeat = true; warning(row, "entry", "ENTRY_REPEATED", `ya entraron ${row.entry} de esta variante por Excel en las últimas 24 horas. Confirma solo si es mercancía nueva`); }
  }
  // «También sirve para».
  const models = new Map<string, PlanModel>();
  for (const written of row.modelTexts) {
    const answer = answers.get(fold(written))!, { brand, model } = answer.proposal;
    if (answer.model) { models.set(answer.model.modelId, { key: answer.model.modelId, label: `${answer.model.brand} ${answer.model.name}`.trim(), input: { modelId: answer.model.modelId } }); continue; }
    const brandName = deviceText(100).safeParse(brand), modelName = deviceText(160).safeParse(model);
    if (!brand) error(row, "models", "MODEL_NAME", `«${shown(written)}»: escribe la marca y el modelo, por ejemplo «Samsung A37»`);
    else if (!brandName.success || !modelName.success) error(row, "models", "MODEL_NAME", `«${shown(written)}» no es un modelo válido`);
    else if (state.retired.has(deviceNameKey(brand)) || state.retired.has(`${deviceNameKey(brand)}|${deviceNameKey(model)}`)) error(row, "models", "MODEL_RETIRED", `«${written}» ya no está en uso entre tus modelos`);
    else models.set(`${fold(brand)}|${fold(model)}`, { key: `${fold(brand)}|${fold(model)}`, label: `${brand} ${model}`, input: { brandName: brandName.data, modelName: modelName.data } });
  }
  const confirmed = new Set(item?.models.filter(model => !model.pending).map(model => model.modelId));
  plan.models = [...models.values()].filter(model => !confirmed.has(model.key));
  const total = new Set([...(item?.models ?? []).map(model => model.modelId), ...models.keys()]).size;
  // I-12 (contract 9.21): «Forro IP 14 Pro» is of the IP 14 Pro (the rule of «Compatibilidades por modelo»): that model is not added to it.
  const variant = item ? { name: item.name, attributes: item.attributes } : plan.write?.variant ?? null;
  if (variant) {
    const isOwn = ownRuleOf(state);
    for (const model of plan.models) {
      const input = model.input, match = "modelId" in input ? state.models.find(known => known.modelId === input.modelId)
        : { names: [input.modelName], brandNames: state.brands.find(brand => brand.names.some(name => fold(name) === fold(input.brandName)))?.names ?? [input.brandName] };
      if (match && isOwn(match, { name: variant.name, productName: product?.name ?? text.product, productBrand: product?.brand ?? (text.brand || null), attributes: variant.attributes }))
        error(row, "models", "OWN_MODEL", `«${model.label}»: esta variante ya es de ese modelo; no hace falta agregarlo`);
    }
  }
  if (plan.models.length && total > VARIANT_MODELS_MAX) error(row, "models", "MODEL_LIMIT", `quedaría con ${total} modelos en «También sirve para». Máximo ${VARIANT_MODELS_MAX} modelos por variante`);
  // Notes that do not stop the row.
  if (plan.price && item?.offerPrice && BigInt(plan.price.after) <= BigInt(item.offerPrice)) warning(row, "price", "OFFER_PAUSED", `el precio baja a ${pesos(plan.price.after)} y pausa la oferta de ${pesos(item.offerPrice)}`);
  // With an entry, the cost of its units is said first (the cell to look at); then the one of the average.
  const above = price === null ? undefined : [unitCost, cost].find(value => value !== null && BigInt(value) > BigInt(price));
  if (!part && price !== null && above && (plan.price || plan.cost || plan.entry)) warning(row, "cost", "COST_ABOVE_PRICE", `el costo (${pesos(above)}) es mayor que el precio (${pesos(price)})`);
  if (!part && !item && plan.write && price === null && !plan.errors.length) warning(row, "price", "WITHOUT_PRICE", "queda sin precio: no se podrá vender ni se verá en tu tienda");

  if (plan.errors.length || !plan.write) { plan.write = null; return; }
  if (plan.write.variant) plan.actions.push(plan.write.product ? "CREATE_PRODUCT" : "ADD_VARIANT");
  else if (plan.price || plan.cost || plan.minimumStock) plan.actions.push("UPDATE");
  if (item && plan.minimumStock) plan.write.minimumStock = { value: plan.minimumStock.after, expectedDataVersion: item.dataVersion };
  if (price !== null && (plan.price || plan.cost)) plan.write.terms = { price, cost, expectedVersion: item?.termsVersion ?? null };
  plan.write.productDetails = plan.details.filter((change): change is RowWrite["productDetails"][number] => PRODUCT_DETAILS.some(field => field === change.field));
  if (plan.details.length) plan.actions.push("DETAILS");
  if (plan.section) { plan.write.section = { before: !part, after: part }; plan.actions.push("MOVE"); }
  if (plan.entry) plan.actions.push("STOCK");
  if (plan.models.length) plan.actions.push("MODELS");
  if (!plan.actions.length) plan.write = null;
}

/** The category that a row needs: of its new reference, or the new one of an existing reference. */
export const categoryOf = (row: PlanRow) => row.write?.product?.category ?? row.write?.productDetails.find(change => change.field === "category")?.after ?? null;

/** The figures of the top of the screen. `known`: the names of the categories of the account. */
export function importSummary(rows: PlanRow[], known: string[]) {
  const ok = rows.filter(row => !row.errors.length), has = new Set(known.map(fold)), categories = new Map<string, string>(), models = new Map<string, string>();
  for (const row of ok) {
    const category = categoryOf(row);
    if (category && !has.has(fold(category)) && !categories.has(fold(category))) categories.set(fold(category), category);
    for (const model of row.models) if ("brandName" in model.input) models.set(model.key, model.label);
  }
  return {
    rows: rows.length, withErrors: rows.length - ok.length, withWarnings: rows.filter(row => row.warnings.length).length, unchanged: ok.filter(row => !row.actions.length).length,
    newProducts: ok.filter(row => row.write?.product).length, newVariants: ok.filter(row => row.write?.variant).length, updates: ok.filter(row => row.actions.includes("UPDATE")).length, details: ok.filter(row => row.actions.includes("DETAILS")).length, moves: ok.filter(row => row.actions.includes("MOVE")).length,
    entries: ok.filter(row => row.entry).length, units: ok.reduce((total, row) => total + (row.entry?.quantity ?? 0), 0),
    valueAtCost: ok.reduce((total, row) => total + (row.entry ? BigInt(row.entry.unitCost) * BigInt(row.entry.quantity) : 0n), 0n).toString(),
    compatibilities: ok.reduce((total, row) => total + row.models.length, 0), newModels: [...models.values()], newCategories: [...categories.values()], repeatedEntries: ok.filter(row => row.repeat).length,
  };
}
export type ImportSummary = ReturnType<typeof importSummary>;
