import { z } from "zod";
import { isoDate } from "./expense.schema";
import { deviceText } from "./compatibility.schema";
import { COMPATIBILITY_VARIANTS_MAX, RESOLVE_NAMES_MAX, VARIANT_MODELS_MAX } from "../services/item-compatibilities";

// Inventario v2, I-2 (docs/inventory-v2-contract.md). Strict bodies; money as strings of COP digits.
const operation = { operationId: z.uuid(), requestId: z.uuid().optional() };
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.union([z.null(), z.string().trim().max(max)]).transform(value => value ? value : null);
// Zod 4 keeps running checks after a failed regex: every refine tests the format before BigInt().
const money = z.string().regex(/^\d{1,19}$/).refine(value => /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n).transform(value => BigInt(value).toString());
const quantity = z.number().int().min(0).max(2147483647);
const version = z.number().int().positive();

export const attributesSchema = z.array(z.object({ name: text(40), value: text(80) }).strict()).max(3)
  .refine(list => new Set(list.map(pair => pair.name.toLocaleLowerCase("es"))).size === list.length, "Atributos repetidos");
export const skuSchema = z.string().trim().min(1).max(80).transform(value => value.toUpperCase()).pipe(z.string().max(80));
export const barcodeSchema = z.union([z.null(), z.string().trim().regex(/^[!-~]{1,64}$/)]);
export const conditionSchema = z.enum(["NEW", "USED", "REFURBISHED"]);

// ---- Compatible models (I-10, contract 9.15; also in the quick creation since I-10b, 9.16) ----
/** An existing model of the account, or a brand and model by name (both reused when they exist, created when not). */
const compatibleModelInput = z.union([
  z.object({ modelId: z.uuid() }).strict(),
  z.object({ brandName: deviceText(100), modelName: deviceText(160) }).strict(),
]);
/** I-10b: the models of a row of the quick creation, or of all of them. Omitted = none, so the bodies of the earlier panel keep their hash. */
const compatibleModels = z.array(compatibleModelInput).min(1).max(VARIANT_MODELS_MAX).optional();
export type CompatibleModelInput = z.infer<typeof compatibleModelInput>;
/** I-10b: names written or pasted in the form: which models of the account they are. */
export const resolveModelsSchema = z.object({ names: z.array(deviceText(261)).min(1).max(RESOLVE_NAMES_MAX) }).strict();

// ---- Categories ----
export const createCategorySchema = z.object({ ...operation, name: text(80), icon: optionalText(40).optional() }).strict();
export const updateCategorySchema = z.object({ ...operation, expectedVersion: version, name: text(80).optional(), icon: optionalText(40).optional() }).strict()
  .refine(value => value.name !== undefined || value.icon !== undefined, "Nada que cambiar");
export const reorderCategoriesSchema = z.object({ ...operation, ids: z.array(z.uuid()).max(500) }).strict()
  .refine(value => new Set(value.ids).size === value.ids.length, "Categorías repetidas");
export const deleteCategorySchema = z.object({ ...operation, expectedVersion: version }).strict();

// ---- Variants ----
const variantFields = {
  sku: skuSchema,
  barcode: barcodeSchema.optional(),
  attributes: attributesSchema.default([]),
  condition: conditionSchema.default("NEW"),
  minimumStock: quantity.default(0),
  warrantyDays: z.number().int().min(0).max(3650).optional(),
  price: z.union([z.null(), money]).optional(),
  cost: z.union([z.null(), money]).optional(),
};
const costNeedsPrice = (value: { cost?: string | null; price?: string | null }) => value.cost == null || value.price != null;
export const variantInputSchema = z.object(variantFields).strict().refine(costNeedsPrice, { message: "El costo necesita un precio", path: ["cost"] });
export const createVariantSchema = z.object({ ...operation, variant: variantInputSchema }).strict();
export const updateVariantSchema = z.object({
  ...operation,
  expectedDataVersion: version,
  sku: skuSchema.optional(),
  barcode: barcodeSchema.optional(),
  attributes: attributesSchema.optional(),
  condition: conditionSchema.optional(),
  minimumStock: quantity.optional(),
  warrantyDays: z.number().int().min(0).max(3650).optional(),
  terms: z.object({ expectedVersion: version.nullable(), price: money, cost: z.union([z.null(), money]) }).strict().optional(),
}).strict();

// ---- References ----
export const createProductSchema = z.object({
  ...operation,
  name: text(160),
  // I-5a: UNIT (phones by IMEI) or QUANTITY; I-7: SERVICE (no stock, list price). Omitted = QUANTITY, so earlier bodies keep their hash.
  kind: z.enum(["QUANTITY", "UNIT", "SERVICE"]).optional(),
  categoryId: z.uuid().nullable().optional(),
  brand: optionalText(80).optional(),
  description: optionalText(2000).optional(),
  variant: variantInputSchema,
}).strict();
/**
 * I-8b: quick creation. Every row is a variant with its values already copied from the common ones (owner's decision of 09/12/2026:
 * copied, not inherited) and its initial stock: an entry «Alta inicial» for QUANTITY; UNIT and SERVICE take none. Up to 100 rows
 * since I-9 (the list of variants: e.g. a case for 67 phone models); 50 before.
 */
export const QUICK_VARIANTS_MAX = 100;
export const quickVariantSchema = z.object({ ...variantFields, initialStock: quantity.default(0), compatibleModels }).strict().refine(costNeedsPrice, { message: "El costo necesita un precio", path: ["cost"] });
const quickVariants = z.array(quickVariantSchema).min(1).max(QUICK_VARIANTS_MAX);
export const quickCreateSchema = z.object({
  ...operation,
  product: z.object({
    name: text(160),
    kind: z.enum(["QUANTITY", "UNIT", "SERVICE"]).default("QUANTITY"),
    /** F4-3: a spare part. Omitted = a product of Inventario, so the bodies of the earlier panel keep their hash. */
    internalUse: z.literal(true).optional(),
    categoryId: z.uuid().nullable().optional(),
    brand: optionalText(80).optional(),
    description: optionalText(2000).optional(),
  }).strict().refine(value => !value.internalUse || value.kind === "QUANTITY", { message: "Un repuesto se maneja por cantidad", path: ["kind"] }),
  variants: quickVariants,
  /** I-10b: «Todas sirven también para»: added to the models of every row. */
  compatibleModelsForAll: compatibleModels,
}).strict();
export const addVariantsSchema = z.object({ ...operation, variants: quickVariants, compatibleModelsForAll: compatibleModels }).strict();
/** I-8b: SKU suggestions (a read): rows with a SKU are checked; rows without one get a free one, unique in the account and in the list. */
export const skuSuggestSchema = z.object({
  name: text(160),
  rows: z.array(z.object({ attributes: attributesSchema.default([]), sku: z.union([z.null(), skuSchema]).optional() }).strict()).min(1).max(QUICK_VARIANTS_MAX),
}).strict();
export type QuickVariantInput = z.infer<typeof quickVariantSchema>;

export const updateProductSchema = z.object({
  ...operation,
  expectedVersion: version,
  name: text(160).optional(),
  categoryId: z.uuid().nullable().optional(),
  brand: optionalText(80).optional(),
  description: optionalText(2000).optional(),
  primaryImageId: z.uuid().nullable().optional(),
}).strict().refine(value => ["name", "categoryId", "brand", "description", "primaryImageId"].some(key => (value as Record<string, unknown>)[key] !== undefined), "Nada que cambiar");
export const archiveProductSchema = z.object({ ...operation, expectedVersion: version }).strict();
/**
 * I-12 «Quitar variante» (contract 9.21): what the preview said it would do and the stock version it read. If either changed, nothing is done
 * (REMOVAL_CHANGED) and the panel shows the preview again.
 */
export const VARIANT_REMOVAL_ACTIONS = ["DELETE", "CORRECT_AND_ARCHIVE", "ARCHIVE"] as const;
export const removeVariantSchema = z.object({ ...operation, expectedAction: z.enum(VARIANT_REMOVAL_ACTIONS), expectedStockVersion: version }).strict();
export const reactivateVariantSchema = z.object({ ...operation }).strict();
/** C-5: «Mostrar en tienda» of one or several references. */
// I-8a: photos (contract 9.12). The upload is multipart: operationId, requestId and alt travel as fields.
export const photoOperationSchema = z.object({ ...operation }).strict();
export const photoUploadSchema = z.object({ ...operation, alt: z.string().trim().max(200).optional().transform(value => value || null) }).strict();
export const photoOrderSchema = z.object({ ...operation, imageIds: z.array(z.uuid()).min(1).max(8) }).strict()
  .refine(value => new Set(value.imageIds).size === value.imageIds.length, "Fotos repetidas");
export const storeVisibilitySchema = z.object({ ...operation, productIds: z.array(z.uuid()).min(1).max(100), storeHidden: z.boolean() }).strict()
  .refine(value => new Set(value.productIds).size === value.productIds.length, "Productos repetidos");
export const groupVariantsSchema = z.object({
  ...operation,
  expectedVersion: version,
  variants: z.array(z.object({ itemId: z.uuid(), expectedDataVersion: version, attributes: attributesSchema.optional() }).strict()).min(1).max(100),
}).strict().refine(value => new Set(value.variants.map(variant => variant.itemId)).size === value.variants.length, "Variantes repetidas");

// ---- Repuestos (F4-3, docs/service-contract.md 19) ----
/** Omitted = Inventario, which never has the spare parts. */
const section = z.enum(["inventory", "parts"]).default("inventory");
export const summaryQuerySchema = z.object({ section }).strict();
/** «Pasar a Repuestos» and back. `accept`: the owner read what changes for a product with history (PRODUCT_MOVE_CONFIRM). */
export const internalUseSchema = z.object({ ...operation, expectedVersion: version, internalUse: z.boolean(), accept: z.literal(true).optional() }).strict();
/** Parts that come in with what each one cost: averaged into the cost of the variant (F2c-2b). */
export const partEntrySchema = z.object({ ...operation, quantity: z.number().int().min(1).max(2147483647), unitCost: money, reason: z.string().trim().min(3).max(300) }).strict();

const flag = z.enum(["true", "false"]).transform(value => value === "true").optional();
export const productListSchema = z.object({
  q: z.string().trim().max(160).default(""),
  categoryId: z.union([z.uuid(), z.literal("none")]).optional(),
  condition: conditionSchema.optional(),
  lowStock: flag,
  outOfStock: flag,
  noPrice: flag,
  compatibleModelId: z.uuid().optional(),
  damaged: flag,
  /** I-5b: «Celulares» (UNIT) or «Accesorios» (QUANTITY). */
  kind: z.enum(["UNIT", "QUANTITY", "SERVICE"]).optional(),
  /** C-5: in the store, hidden by the owner, or shown by the owner but out of it (no photo, no price, hidden category). */
  store: z.enum(["visible", "hidden", "missing"]).optional(),
  status: z.enum(["active", "archived", "all"]).default("active"),
  section,
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict();
export const searchSchema = z.object({
  q: z.string().trim().min(1).max(160),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  section,
}).strict();

// ---- Offer of a variant (C-3): Bogotá days, both included. The order of the days and the list price are checked with their own message ----
export const setOfferSchema = z.object({ ...operation, expectedTermsVersion: version, price: money.refine(value => value !== "0"), startsOn: isoDate, endsOn: isoDate }).strict();
export const removeOfferSchema = z.object({ ...operation, expectedTermsVersion: version }).strict();

// ---- Bulk price ----
// I-8b: the same operation also sets the cost and the minimum stock of the chosen variants. Each part is optional, at least one
// comes; the minimum needs the dataVersion of every variant. A body of before I-8b (only `change`) keeps its meaning and its hash.
export const bulkPriceSchema = z.object({
  ...operation,
  items: z.array(z.object({ itemId: z.uuid(), expectedTermsVersion: version.nullable(), expectedDataVersion: version.optional() }).strict()).min(1).max(500),
  cost: z.union([z.null(), money]).optional(),
  minimumStock: quantity.optional(),
  change: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("SET"), price: money }).strict(),
    z.object({ mode: z.literal("ADD"), amount: z.string().regex(/^[-+]?\d{1,13}$/).refine(value => /^[-+]?\d{1,13}$/.test(value) && BigInt(value.replace(/^\+/, "")) !== 0n) }).strict(),
    z.object({ mode: z.literal("PERCENT"), percent: z.string().regex(/^[-+]?\d{1,3}(\.\d{1,2})?$/).refine(value => Number(value) !== 0 && Number(value) >= -100 && Number(value) <= 1000) }).strict(),
  ]).optional(),
}).strict().refine(value => new Set(value.items.map(item => item.itemId)).size === value.items.length, "Variantes repetidas")
  .refine(value => value.change !== undefined || value.cost !== undefined || value.minimumStock !== undefined, "Nada que cambiar")
  .refine(value => value.minimumStock === undefined || value.items.every(item => item.expectedDataVersion !== undefined), "Falta la versión de alguna variante");

// ---- I-5a: units with IMEI (contract 3.4) ----
/** IMEI: 14 to 16 digits; spaces and hyphens typed or scanned are removed. A 15-digit IMEI with a failing Luhn digit only warns. */
export const imeiSchema = z.string().transform(value => value.replace(/[\s-]/g, "")).pipe(z.string().regex(/^[0-9]{14,16}$/));
export const serialSchema = z.string().trim().regex(/^[!-~]{1,64}$/);
export const unitInputSchema = z.object({
  imei1: imeiSchema,
  imei2: z.union([z.null(), imeiSchema]).optional(),
  serial: z.union([z.null(), serialSchema]).optional(),
  /** Defaults to the variant's condition. */
  condition: conditionSchema.optional(),
  purchaseCost: z.union([z.null(), money]).optional(),
  note: optionalText(300).optional(),
}).strict().refine(value => !value.imei2 || value.imei2 !== value.imei1, { message: "El IMEI 2 repite el IMEI 1", path: ["imei2"] });
/** «Una entrada de N unidades exige N IMEI»: one entry per phone, each with its IMEI. */
export const receiveUnitsSchema = z.object({
  ...operation,
  units: z.array(unitInputSchema).min(1).max(100),
  reason: z.string().trim().min(3).max(300).optional(),
}).strict();
/** QUANTITY → UNIT: every variant of the reference, each with as many units as its available stock (SERVICE is not offered yet). */
export const convertProductSchema = z.object({
  ...operation,
  expectedVersion: version,
  kind: z.literal("UNIT"),
  variants: z.array(z.object({ itemId: z.uuid(), expectedStockVersion: version, units: z.array(unitInputSchema).max(500) }).strict()).min(1).max(50),
}).strict().refine(value => new Set(value.variants.map(variant => variant.itemId)).size === value.variants.length, "Variantes repetidas")
  .refine(value => value.variants.reduce((total, variant) => total + variant.units.length, 0) <= 500, "Hasta 500 equipos por conversión");
export const unitStatusSchema = z.enum(["AVAILABLE", "RESERVED", "SOLD", "DAMAGED", "IN_REPAIR", "AT_SUPPLIER", "WRITTEN_OFF", "IN_SERVICE"]);
export const unitListSchema = z.object({ status: unitStatusSchema.optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();
/** Exact IMEI (spaces and hyphens ignored) or serial (as typed, trimmed). */
export const unitLookupSchema = z.object({ q: z.string().trim().min(1).max(80) }).strict();

// ---- I-4: buckets (I-5a: by unit on a UNIT variant) ----
export const bucketActionSchema = z.object({
  ...operation,
  action: z.enum(["DAMAGE", "REPAIR", "SEND_TO_SUPPLIER", "RETURN_FROM_SUPPLIER", "SUPPLIER_WRITE_OFF", "WRITE_OFF"]),
  quantity: z.number().int().min(1).max(2147483647),
  reason: z.string().trim().min(3).max(300),
  supplierName: optionalText(120).optional(),
  supplierNote: optionalText(300).optional(),
  /** F2c-7: a registered supplier, instead of its name written by hand (the server copies the name). */
  supplierId: z.uuid().optional(),
  /** I-5a: on a UNIT variant, the units the action takes (as many as quantity). */
  unitIds: z.array(z.uuid()).min(1).max(100).optional(),
  /** I-5a: back from the supplier as a replacement: the new phone. Only with RETURN_FROM_SUPPLIER and one unit. */
  replacement: unitInputSchema.optional(),
}).strict().refine(value => ["SEND_TO_SUPPLIER", "RETURN_FROM_SUPPLIER", "SUPPLIER_WRITE_OFF"].includes(value.action) || (value.supplierName == null && value.supplierNote == null && value.supplierId === undefined),
  { message: "El proveedor solo aplica a lo que va o viene del proveedor", path: ["supplierName"] })
  .refine(value => value.supplierId === undefined || value.supplierName == null, { message: "Elige un proveedor registrado o escribe su nombre, no los dos", path: ["supplierId"] })
  .refine(value => !value.unitIds || (new Set(value.unitIds).size === value.unitIds.length && value.unitIds.length === value.quantity), { message: "Un equipo por unidad", path: ["unitIds"] })
  .refine(value => !value.replacement || (value.action === "RETURN_FROM_SUPPLIER" && value.unitIds?.length === 1), { message: "La reposición es de un equipo que vuelve del proveedor", path: ["replacement"] });

export type VariantInput = z.infer<typeof variantInputSchema>;
export type UnitInput = z.infer<typeof unitInputSchema>;
export type ProductListQuery = z.infer<typeof productListSchema>;

// ---- I-10: «También sirve para» (contract 9.15) ----
/** One to 100 variants (the panel checks the limit first with its own message: VARIANT_LIMIT). */
export const addCompatibilitySchema = z.object({ ...operation, itemIds: z.array(z.uuid()).min(1).max(COMPATIBILITY_VARIANTS_MAX).refine(ids => new Set(ids).size === ids.length), model: compatibleModelInput,
  // I-10c: a variant that would pass VARIANT_MODELS_MAX stays as it was and is named in the answer. Omitted = no limit, as in the ficha.
  skipOverLimit: z.literal(true).optional() }).strict();
/** I-10c: the model whose variants are looked for, by id or by brand and name (it need not exist: a read creates nothing). */
const candidatesPage = { page: z.coerce.number().int().min(1).max(10000).default(1),
  // I-10d: only the variants that have the model in «También sirve para», to take it out. Omitted = the ones that are of it.
  having: z.literal("true").optional() };
export const candidatesSchema = z.union([
  z.object({ modelId: z.uuid(), ...candidatesPage }).strict(),
  z.object({ brandName: deviceText(100), modelName: deviceText(160), ...candidatesPage }).strict(),
]);
export const removeCompatibilitySchema = z.object({ ...operation, modelId: z.uuid() }).strict();
/** I-10d: one model out of 1 to 100 variants. */
export const removeCompatibilitiesSchema = z.object({ ...operation, itemIds: z.array(z.uuid()).min(1).max(COMPATIBILITY_VARIANTS_MAX).refine(ids => new Set(ids).size === ids.length), modelId: z.uuid() }).strict();
/** I-12: which of these variants are already of each model by their name (a read, for «Compatibilidades por modelo»). */
export const ownModelCheckSchema = z.object({ itemIds: z.array(z.uuid()).min(1).max(2000).refine(ids => new Set(ids).size === ids.length), models: z.array(compatibleModelInput).min(1).max(VARIANT_MODELS_MAX) }).strict();
export const deviceSuggestSchema = z.object({ q: z.string().trim().min(1).max(160) }).strict();
export const compatibilityHistorySchema = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();
export { COMPATIBILITY_VARIANTS_MAX };
