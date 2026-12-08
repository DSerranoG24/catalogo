import { z } from "zod";
import { isoDate } from "./expense.schema";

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

// ---- Categories ----
export const createCategorySchema = z.object({ ...operation, name: text(80), icon: optionalText(40).optional() }).strict();
export const updateCategorySchema = z.object({ ...operation, expectedVersion: version, name: text(80).optional(), icon: optionalText(40).optional() }).strict()
  .refine(value => value.name !== undefined || value.icon !== undefined, "Nada que cambiar");
export const reorderCategoriesSchema = z.object({ ...operation, ids: z.array(z.uuid()).max(500) }).strict()
  .refine(value => new Set(value.ids).size === value.ids.length, "Categorías repetidas");
export const deleteCategorySchema = z.object({ ...operation, expectedVersion: version }).strict();

// ---- Variants ----
export const variantInputSchema = z.object({
  sku: skuSchema,
  barcode: barcodeSchema.optional(),
  attributes: attributesSchema.default([]),
  condition: conditionSchema.default("NEW"),
  minimumStock: quantity.default(0),
  warrantyDays: z.number().int().min(0).max(3650).optional(),
  price: z.union([z.null(), money]).optional(),
  cost: z.union([z.null(), money]).optional(),
}).strict().refine(value => value.cost == null || value.price != null, { message: "El costo necesita un precio", path: ["cost"] });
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
/** C-5: «Mostrar en tienda» of one or several references. */
export const storeVisibilitySchema = z.object({ ...operation, productIds: z.array(z.uuid()).min(1).max(100), storeHidden: z.boolean() }).strict()
  .refine(value => new Set(value.productIds).size === value.productIds.length, "Productos repetidos");
export const groupVariantsSchema = z.object({
  ...operation,
  expectedVersion: version,
  variants: z.array(z.object({ itemId: z.uuid(), expectedDataVersion: version, attributes: attributesSchema.optional() }).strict()).min(1).max(100),
}).strict().refine(value => new Set(value.variants.map(variant => variant.itemId)).size === value.variants.length, "Variantes repetidas");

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
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict();
export const searchSchema = z.object({
  q: z.string().trim().min(1).max(160),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

// ---- Offer of a variant (C-3): Bogotá days, both included. The order of the days and the list price are checked with their own message ----
export const setOfferSchema = z.object({ ...operation, expectedTermsVersion: version, price: money.refine(value => value !== "0"), startsOn: isoDate, endsOn: isoDate }).strict();
export const removeOfferSchema = z.object({ ...operation, expectedTermsVersion: version }).strict();

// ---- Bulk price ----
export const bulkPriceSchema = z.object({
  ...operation,
  items: z.array(z.object({ itemId: z.uuid(), expectedTermsVersion: version.nullable() }).strict()).min(1).max(500),
  change: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("SET"), price: money }).strict(),
    z.object({ mode: z.literal("ADD"), amount: z.string().regex(/^[-+]?\d{1,13}$/).refine(value => /^[-+]?\d{1,13}$/.test(value) && BigInt(value.replace(/^\+/, "")) !== 0n) }).strict(),
    z.object({ mode: z.literal("PERCENT"), percent: z.string().regex(/^[-+]?\d{1,3}(\.\d{1,2})?$/).refine(value => Number(value) !== 0 && Number(value) >= -100 && Number(value) <= 1000) }).strict(),
  ]),
}).strict().refine(value => new Set(value.items.map(item => item.itemId)).size === value.items.length, "Variantes repetidas");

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
export const unitStatusSchema = z.enum(["AVAILABLE", "RESERVED", "SOLD", "DAMAGED", "IN_REPAIR", "AT_SUPPLIER", "WRITTEN_OFF"]);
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
  /** I-5a: on a UNIT variant, the units the action takes (as many as quantity). */
  unitIds: z.array(z.uuid()).min(1).max(100).optional(),
  /** I-5a: back from the supplier as a replacement: the new phone. Only with RETURN_FROM_SUPPLIER and one unit. */
  replacement: unitInputSchema.optional(),
}).strict().refine(value => ["SEND_TO_SUPPLIER", "RETURN_FROM_SUPPLIER", "SUPPLIER_WRITE_OFF"].includes(value.action) || (value.supplierName == null && value.supplierNote == null),
  { message: "El proveedor solo aplica a lo que va o viene del proveedor", path: ["supplierName"] })
  .refine(value => !value.unitIds || (new Set(value.unitIds).size === value.unitIds.length && value.unitIds.length === value.quantity), { message: "Un equipo por unidad", path: ["unitIds"] })
  .refine(value => !value.replacement || (value.action === "RETURN_FROM_SUPPLIER" && value.unitIds?.length === 1), { message: "La reposición es de un equipo que vuelve del proveedor", path: ["replacement"] });

export type VariantInput = z.infer<typeof variantInputSchema>;
export type UnitInput = z.infer<typeof unitInputSchema>;
export type ProductListQuery = z.infer<typeof productListSchema>;
