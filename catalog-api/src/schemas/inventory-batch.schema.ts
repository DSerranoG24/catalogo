import { z } from "zod";

const blank = (value: unknown) => value === null || (typeof value === "string" && !value.trim()) ? undefined : value;
export const inventoryMoney = z.preprocess(value => {
  value = blank(value);
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
}, z.string().trim().regex(/^\d{1,19}$/).refine(value => /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n)
  .transform(value => BigInt(value).toString()).optional());
export const inventoryEditSchema = z.object({ expectedVersion: z.number().int().positive(), name: z.string().trim().min(1).max(160), sku: z.string().trim().min(1).max(80).transform(value => value.toUpperCase()).pipe(z.string().max(80)), minimumStock: z.number().int().min(0).max(2147483647) }).strict();
export const inventoryTermsSchema = z.object({ expectedVersion: z.number().int().positive().nullable(), unitSalePrice: inventoryMoney, referenceUnitCost: inventoryMoney.nullable() }).strict().refine(value => value.unitSalePrice !== undefined && value.referenceUnitCost !== undefined);
export const inventoryTermsView = z.object({ unitSalePrice: z.string(), referenceUnitCost: z.string().nullable(), currency: z.literal("COP"), version: z.number().int() });
export const inventoryItemViewSchema = z.object({ id: z.uuid(), name: z.string(), sku: z.string(), minimumStock: z.number().int(), stock: z.number().int(), dataVersion: z.number().int(), stockVersion: z.number().int(), commercialTerms: inventoryTermsView.nullable() });
export type InventoryItemView = z.infer<typeof inventoryItemViewSchema>;
