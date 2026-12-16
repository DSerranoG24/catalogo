import { z } from "zod";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): «Importar / Exportar Excel». The browser reads the file and sends its cells as
// text; every rule is checked here and in inventory-import-plan.ts. Money and quantities arrive as they were written.

/** Rows with data per file (owner's prompt of I-11). */
export const IMPORT_ROWS_MAX = 2000;
/** Rows per batch: a file of 2,000 is 10 batches, each one transaction (the tables of the batches take up to 500). */
export const IMPORT_PART_SIZE = 200;
/** The proxy of the panel has the same limit for this route (backend-proxy-limits.ts). */
export const IMPORT_BODY_LIMIT = 4 * 1024 * 1024;

export const IMPORT_FIELDS = ["product", "section", "kind", "category", "brand", "description", "attribute", "variant", "sku", "barcode", "price", "cost", "minimumStock", "warrantyDays", "condition", "entry", "models"] as const;
export type ImportField = typeof IMPORT_FIELDS[number];

/** Longer than any valid cell: the planner says which one is too long and how much fits. */
const cell = z.string().max(5000).regex(/^[^\u0000]*$/);
const values = z.object(Object.fromEntries(IMPORT_FIELDS.map(field => [field, cell.optional()])) as Record<ImportField, z.ZodOptional<typeof cell>>).strict();
/** What the reader could not turn into text: the planner reports it in its row and column. */
export const CELL_ISSUES = ["FORMULA", "DATE", "BOOLEAN", "CELL_ERROR"] as const;
export const importRowSchema = z.object({
  row: z.number().int().min(2).max(1048576),
  values,
  issues: z.array(z.object({ field: z.enum(IMPORT_FIELDS), code: z.enum(CELL_ISSUES) }).strict()).max(IMPORT_FIELDS.length).optional(),
}).strict();
export type ImportRow = z.infer<typeof importRowSchema>;

/** `updateDetails`: «Actualizar también los datos de la ficha», and `moveSections` (F4-3): «Permitir pasar productos entre Inventario y Repuestos». Both off unless the owner ticks them. */
export const importPreviewSchema = z.object({ importId: z.uuid(), updateDetails: z.boolean().default(false), moveSections: z.boolean().default(false), rows: z.array(importRowSchema).min(1).max(IMPORT_ROWS_MAX) }).strict()
  .refine(value => new Set(value.rows.map(row => row.row)).size === value.rows.length, "Filas repetidas");
/** `acceptRepeat`: «Sí, es mercancía nueva», asked for when an entry looks like one already imported. */
export const importApplySchema = z.object({ planHash: z.string().regex(/^[a-f0-9]{64}$/), acceptRepeat: z.boolean().default(false) }).strict();
export const importExportSchema = z.object({ file: z.string().regex(/^[1-9]\d{0,3}$/).transform(Number).default(1) }).strict();
export const emptySchema = z.object({}).strict();
