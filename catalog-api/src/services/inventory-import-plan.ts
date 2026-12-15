// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): what each row of an imported file will do. Pure rules: no database and no clock.
import { randomUUID } from "node:crypto";
import { deviceNameKey, deviceText } from "../schemas/compatibility.schema";
import { barcodeSchema, skuSchema, type CompatibleModelInput } from "../schemas/inventory-v2.schema";
import type { ImportField, ImportRow } from "../schemas/inventory-import.schema";
import { deviceNameFold as fold, resolveDeviceNames, VARIANT_MODELS_MAX, type KnownModel } from "./item-compatibilities";
import { freeSku, skuBase } from "./inventory-sku";
import { defaultWarrantyDays, variantName, VARIANT_NAME_MAX, type InventoryCondition, type InventoryKind, type VariantAttribute } from "./inventory-v2";

/** «Color / Capacidad» and «Negro / 128 GB»: a variant with more than one attribute in one cell. */
export const ATTRIBUTE_SEPARATOR = " / ";
export const DEFAULT_ATTRIBUTE = "Modelo";
export const KIND_LABELS: Record<InventoryKind, string> = { QUANTITY: "Por cantidad", UNIT: "Por unidad (IMEI)", SERVICE: "Servicio" };
export const CONDITION_LABELS: Record<InventoryCondition, string> = { NEW: "Nuevo", USED: "Usado", REFURBISHED: "Reacondicionado" };
const INT_MAX = 2147483647, MONEY_MAX = 9223372036854775807n;

export type StateProduct = { id: string; name: string; kind: InventoryKind; archived: boolean; category: string | null; brand: string | null; description: string | null };
export type StateItem = {
  id: string; productId: string; name: string; sku: string; barcode: string | null; attributes: VariantAttribute[]; condition: InventoryCondition; warrantyDays: number; minimumStock: number;
  stock: number; dataVersion: number; price: string | null; cost: string | null; termsVersion: number | null;
  /** The price of an offer in force or to come. */
  offerPrice: string | null;
  /** Its models in use. One not confirmed yet (PENDING) counts for the limit, and the file confirms it. */
  models: { modelId: string; pending: boolean }[];
};
export type ImportState = {
  products: StateProduct[]; items: StateItem[]; categories: { id: string; name: string }[]; models: KnownModel[]; brands: { names: string[] }[];
  /** Keys «brand» and «brand|model» of names no longer in use. */
  retired: Set<string>;
  /** «item|quantity» of the entries of other imports in the last 24 hours. */
  recentEntries: Set<string>;
};
export type Issue = { field: ImportField | null; code: string; message: string };
export type RowAction = "CREATE_PRODUCT" | "ADD_VARIANT" | "UPDATE" | "STOCK" | "MODELS";
export type PlanModel = { key: string; label: string; input: CompatibleModelInput };
export type RowWrite = {
  productId: string; itemId: string;
  product: null | { name: string; kind: InventoryKind; category: string | null; brand: string | null; description: string | null };
  variant: null | { name: string; sku: string; barcode: string | null; attributes: VariantAttribute[]; condition: InventoryCondition; warrantyDays: number; minimumStock: number };
  minimumStock: null | { value: number; expectedDataVersion: number };
  terms: null | { price: string; cost: string | null; expectedVersion: number | null };
};
export type PlanRow = {
  row: number; product: string; variant: string; sku: string; actions: RowAction[]; errors: Issue[]; warnings: Issue[]; repeat: boolean;
  /** What the panel shows: before and after of what changes. */
  price: { before: string | null; after: string } | null; cost: { before: string | null; after: string } | null; minimumStock: { before: number | null; after: number } | null;
  entry: { quantity: number; unitCost: string; stockBefore: number } | null; models: PlanModel[];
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
  kind: InventoryKind | null; condition: InventoryCondition | null; sku: string | null; barcode: string | null; modelTexts: string[]; item: StateItem | null; product: StateProduct | null;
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
  const text = Object.fromEntries((["product", "kind", "category", "brand", "attribute", "variant", "sku", "barcode", "price", "cost", "minimumStock", "warrantyDays", "condition", "entry"] as const)
    .map(field => [field, oneLine(clean(source.values[field]))])) as Record<ImportField, string>;
  text.description = clean(source.values.description); text.models = clean(source.values.models);
  const row: Parsed = { source, text, price: null, cost: null, minimumStock: null, entry: null, warrantyDays: null, kind: null, condition: null, sku: null, barcode: null, modelTexts: [], item: null, product: null,
    plan: { row: source.row, product: text.product, variant: text.variant, sku: text.sku.toUpperCase(), actions: [], errors: [], warnings: [], repeat: false, price: null, cost: null, minimumStock: null, entry: null, models: [], write: null } };
  const broken = new Set((source.issues ?? []).map(issue => issue.field));
  for (const issue of source.issues ?? []) error(row, issue.field, issue.code, CELL_MESSAGES[issue.code]!);
  const read = (field: ImportField, work: (value: string) => void) => { if (!broken.has(field) && text[field]) work(text[field]); };
  if (!text.product && !broken.has("product")) error(row, "product", "PRODUCT_REQUIRED", "falta el nombre del producto");
  for (const [field, max] of [["product", 160], ["category", 80], ["brand", 80], ["description", 2000]] as const) read(field, value => { if (value.length > max) error(row, field, "TOO_LONG", `el texto es demasiado largo: máximo ${max} caracteres`); });
  read("kind", value => { row.kind = kindOf(value); if (!row.kind) error(row, "kind", "KIND_INVALID", `«${shown(value)}» no es un tipo. Usa ${options(KIND_LABELS)}`); });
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
 * value: «Stock inicial / Entrada» is added by a movement. An empty cell changes nothing.
 */
export function planImport(source: ImportRow[], state: ImportState, newId: () => string = randomUUID): PlanRow[] {
  const productById = new Map(state.products.map(product => [product.id, product])), byName = grouped(state.products, product => fold(product.name)), itemsOf = grouped(state.items, item => item.productId);
  const bySku = new Map(state.items.map(item => [item.sku.toUpperCase(), item])), byBarcode = new Map(state.items.filter(item => item.barcode).map(item => [item.barcode!, item]));
  const categories = new Map(state.categories.map(category => [fold(category.name), category.name]));
  const rows = source.map(parseRow);
  markRepeated(rows, "sku", "el SKU"); markRepeated(rows, "barcode", "el código de barras");

  // Product by product: which reference and which variant each row is.
  const takenSkus = new Set([...bySku.keys(), ...rows.flatMap(row => row.sku ? [row.sku] : [])]);
  const groups = grouped(rows.filter(row => row.text.product), row => fold(row.text.product)), kinds = new Map<string, InventoryKind>();
  for (const [key, group] of groups) {
    const title = group[0]!.text.product, named = byName.get(key) ?? [], active = named.filter(product => !product.archived);
    for (const row of group) {
      const item = row.sku ? bySku.get(row.sku) : undefined;
      if (!item) continue;
      const owner = productById.get(item.productId)!;
      if (owner.archived) error(row, "sku", "SKU_ARCHIVED", `el SKU «${row.sku}» es de «${owner.name}», que está archivado. Usa otro`);
      else if (fold(owner.name) !== key) error(row, "sku", "SKU_OF_OTHER_PRODUCT", `el SKU «${row.sku}» ya es de otro producto: «${owner.name}»`);
      else if (row.text.variant && fold(row.text.variant) !== fold(joinedVariant(item.attributes))) error(row, "sku", "SKU_OF_OTHER_VARIANT", `el SKU «${row.sku}» ya es de «${item.name}». Usa otro para una variante nueva`);
      else { row.item = item; row.product = owner; }
    }
    const rest = group.filter(row => !row.item && !failedIn(row, "sku"));
    const product = active[0] ?? null, existing = product ? itemsOf.get(product.id) ?? [] : [];
    const leaderOfKind = group.find(row => row.kind), kind = product?.kind ?? leaderOfKind?.kind ?? "QUANTITY";
    kinds.set(key, kind);
    if (active.length > 1) { for (const row of rest) error(row, "product", "PRODUCT_AMBIGUOUS", `tienes ${active.length} productos llamados «${title}». Escribe el SKU de la variante, o cambia el nombre de uno en Inventario`); continue; }
    const first = (field: "category" | "brand" | "description" | "attribute") => group.find(row => row.text[field])?.text[field] ?? "";
    const productId = product?.id ?? newId(), fresh: Parsed[] = [];
    for (const row of rest) {
      row.product = product;
      if (failedIn(row, "variant") || failedIn(row, "attribute")) continue;
      const { variant, attribute } = row.text, matches = existing.filter(item => fold(joinedVariant(item.attributes)) === fold(variant));
      if (!variant && attribute) { error(row, "variant", "VARIANT_REQUIRED", `falta la variante: escribe cuál es (${attribute.toLowerCase()})`); continue; }
      if (matches.length > 1) { error(row, "variant", "VARIANT_AMBIGUOUS", `tienes ${matches.length} variantes iguales en este producto. Escribe el SKU`); continue; }
      if (matches[0]) {
        row.item = matches[0];
        if (row.sku) warning(row, "sku", "IGNORED", `esta variante ya tiene el SKU «${row.item.sku}». Se deja ese`);
        continue;
      }
      if (!variant && existing.length) { error(row, "variant", "VARIANT_REQUIRED", "falta la variante: este producto ya tiene otras"); continue; }
      if (!variant && group.length > 1) { error(row, "variant", "VARIANT_REQUIRED", "falta la variante: hay varias filas de este producto y cada una necesita la suya"); continue; }
      const written = attribute || first("attribute");
      const names = !variant ? [] : written ? written.split(ATTRIBUTE_SEPARATOR).map(name => name.trim()) : existing.find(item => item.attributes.length)?.attributes.map(pair => pair.name) ?? [DEFAULT_ATTRIBUTE];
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
      row.plan.write = { productId, itemId: newId(), product: null, minimumStock: null, terms: null,
        variant: { name, sku, barcode: row.barcode, attributes, condition, warrantyDays: row.warrantyDays ?? defaultWarrantyDays(kind, condition), minimumStock: row.minimumStock ?? 0 } };
    }
    for (const list of grouped(fresh.filter(row => row.text.variant), row => fold(row.text.variant)).values()) for (const row of list.slice(1)) error(row, "variant", "REPEATED_IN_FILE", `«${row.text.variant}» ya está en la fila ${list[0]!.source.row}`);
    if (product) continue;
    // A new reference: its data come from the first row that has them.
    if (fresh[0]) {
      // The category of the account with that name; a new one, as it is written the first time.
      const category = first("category") || null;
      if (category && !categories.has(fold(category))) categories.set(fold(category), category);
      fresh[0].plan.write!.product = { name: title, kind, category: category && categories.get(fold(category))!, brand: first("brand") || null, description: first("description") || null };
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

  // The models: known ones by any of their names; new ones, with brand and model.
  const texts = distinct(rows.flatMap(row => row.modelTexts));
  const answers = new Map(resolveDeviceNames(texts, state.models, state.brands).map(answer => [fold(answer.name), answer]));
  for (const row of rows) changesOf(row, kinds.get(fold(row.text.product)) ?? "QUANTITY", state, answers);
  return rows.map(row => row.plan);
}

/** What a row changes, once its reference and its variant are known. */
function changesOf(row: Parsed, groupKind: InventoryKind, state: ImportState, answers: Map<string, ReturnType<typeof resolveDeviceNames>[number]>) {
  const { plan, item, product, text } = row, kind = product?.kind ?? groupKind;
  const notFromExcel = (field: ImportField, name: string) => warning(row, field, "IGNORED", `${name} de algo que ya existe no se cambia desde Excel. Cámbial${name.startsWith("la") ? "a" : "o"} en Inventario`);
  if (product) {
    if (row.kind && row.kind !== product.kind) error(row, "kind", "KIND_MISMATCH", `este producto ya existe como «${KIND_LABELS[product.kind]}». El tipo no se cambia desde Excel`);
    if (text.category && fold(text.category) !== fold(product.category ?? "")) notFromExcel("category", "la categoría");
    if (text.brand && fold(text.brand) !== fold(product.brand ?? "")) notFromExcel("brand", "la marca");
    if (text.description && fold(text.description) !== fold(product.description ?? "")) notFromExcel("description", "la descripción");
  }
  if (item) {
    plan.sku = item.sku; plan.variant = joinedVariant(item.attributes);
    if (row.barcode && row.barcode !== item.barcode) notFromExcel("barcode", "el código de barras");
    if (row.warrantyDays !== null && row.warrantyDays !== item.warrantyDays) notFromExcel("warrantyDays", "la garantía");
    if (row.condition && row.condition !== item.condition) notFromExcel("condition", "la condición");
    plan.write = { productId: item.productId, itemId: item.id, product: null, variant: null, minimumStock: null, terms: null };
  }
  // Price, cost and minimum.
  const price = row.price ?? item?.price ?? null, cost = row.cost ?? item?.cost ?? null;
  if (row.cost !== null && price === null && !failedIn(row, "price")) error(row, "price", "PRICE_REQUIRED", "falta el precio: el costo se guarda junto con el precio de venta");
  if (row.price !== null && row.price !== (item?.price ?? null)) plan.price = { before: item?.price ?? null, after: row.price };
  if (row.cost !== null && row.cost !== (item?.cost ?? null)) plan.cost = { before: item?.cost ?? null, after: row.cost };
  if (row.minimumStock !== null && row.minimumStock !== (item?.minimumStock ?? 0)) plan.minimumStock = { before: item?.minimumStock ?? null, after: row.minimumStock };
  // The stock that comes in.
  if (kind === "SERVICE") {
    if (row.entry) error(row, "entry", "SERVICE_NO_STOCK", "un servicio no tiene existencias. Deja la celda vacía");
    if (row.minimumStock) error(row, "minimumStock", "SERVICE_NO_STOCK", "un servicio no tiene stock mínimo. Deja la celda vacía");
  } else if (kind === "UNIT" && row.entry) warning(row, "entry", "UNITS_BY_IMEI", "los equipos se registran uno por uno con su IMEI en Inventario. Esta fila no suma existencias");
  else if (row.entry && cost === null) { if (!failedIn(row, "cost")) error(row, "cost", "COST_REQUIRED", "falta el costo porque hay stock"); }
  else if (row.entry && cost !== null) {
    if ((item?.stock ?? 0) + row.entry > INT_MAX) error(row, "entry", "NUMBER_TOO_BIG", "con esta entrada las existencias pasan del máximo permitido");
    plan.entry = { quantity: row.entry, unitCost: cost, stockBefore: item?.stock ?? 0 };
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
  if (plan.models.length && total > VARIANT_MODELS_MAX) error(row, "models", "MODEL_LIMIT", `quedaría con ${total} modelos en «También sirve para» y el máximo es ${VARIANT_MODELS_MAX}`);
  // Notes that do not stop the row.
  if (plan.price && item?.offerPrice && BigInt(plan.price.after) <= BigInt(item.offerPrice)) warning(row, "price", "OFFER_PAUSED", `el precio baja a ${pesos(plan.price.after)} y pausa la oferta de ${pesos(item.offerPrice)}`);
  if (price !== null && cost !== null && (plan.price || plan.cost || plan.entry) && BigInt(cost) > BigInt(price)) warning(row, "cost", "COST_ABOVE_PRICE", `el costo (${pesos(cost)}) es mayor que el precio (${pesos(price)})`);
  if (!item && plan.write && price === null && !plan.errors.length) warning(row, "price", "WITHOUT_PRICE", "queda sin precio: no se podrá vender ni se verá en tu tienda");

  if (plan.errors.length || !plan.write) { plan.write = null; return; }
  if (plan.write.variant) plan.actions.push(plan.write.product ? "CREATE_PRODUCT" : "ADD_VARIANT");
  else if (plan.price || plan.cost || plan.minimumStock) plan.actions.push("UPDATE");
  if (item && plan.minimumStock) plan.write.minimumStock = { value: plan.minimumStock.after, expectedDataVersion: item.dataVersion };
  if (price !== null && (plan.price || plan.cost)) plan.write.terms = { price, cost, expectedVersion: item?.termsVersion ?? null };
  if (plan.entry) plan.actions.push("STOCK");
  if (plan.models.length) plan.actions.push("MODELS");
  if (!plan.actions.length) plan.write = null;
}

/** The figures of the top of the screen. `known`: the names of the categories of the account. */
export function importSummary(rows: PlanRow[], known: string[]) {
  const ok = rows.filter(row => !row.errors.length), has = new Set(known.map(fold)), categories = new Map<string, string>(), models = new Map<string, string>();
  for (const row of ok) {
    const category = row.write?.product?.category;
    if (category && !has.has(fold(category)) && !categories.has(fold(category))) categories.set(fold(category), category);
    for (const model of row.models) if ("brandName" in model.input) models.set(model.key, model.label);
  }
  return {
    rows: rows.length, withErrors: rows.length - ok.length, withWarnings: rows.filter(row => row.warnings.length).length, unchanged: ok.filter(row => !row.actions.length).length,
    newProducts: ok.filter(row => row.write?.product).length, newVariants: ok.filter(row => row.write?.variant).length, updates: ok.filter(row => row.actions.includes("UPDATE")).length,
    entries: ok.filter(row => row.entry).length, units: ok.reduce((total, row) => total + (row.entry?.quantity ?? 0), 0),
    valueAtCost: ok.reduce((total, row) => total + (row.entry ? BigInt(row.entry.unitCost) * BigInt(row.entry.quantity) : 0n), 0n).toString(),
    compatibilities: ok.reduce((total, row) => total + row.models.length, 0), newModels: [...models.values()], newCategories: [...categories.values()], repeatedEntries: ok.filter(row => row.repeat).length,
  };
}
export type ImportSummary = ReturnType<typeof importSummary>;
