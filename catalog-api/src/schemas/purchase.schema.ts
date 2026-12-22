import { z } from "zod";
import { isoDate, PAYMENT_METHODS, text, uuid, version } from "./expense.schema";
import { customerPhoneSchema } from "./customer.schema";
import { conditionSchema, imeiSchema, serialSchema } from "./inventory-v2.schema";

// Compras F2c-2 (docs/purchases-contract.md, 4 and 6). Strict schemas: ownerId, totals, numbers, costs after the average or a status
// sent by the client are rejected; the server computes them.
export const PURCHASE_LINES_MAX = 200;
export const PURCHASE_UNITS_MAX = 500;
export const PURCHASE_LINE_QUANTITY_MAX = 100000;
/** Contract 4.4: amounts of a purchase up to 1e15 (the database checks the same). */
export const PURCHASE_AMOUNT_MAX = 1000000000000000n;

const keys = { operationId: uuid, requestId: uuid };
/** COP as a string of digits, 0 to 1e15. Never a JSON number. */
const pesos = z.string().regex(/^(0|[1-9][0-9]{0,15})$/).refine(value => /^(0|[1-9][0-9]{0,15})$/.test(value) && BigInt(value) <= PURCHASE_AMOUNT_MAX);
/** A sale price of 1 to 1e12, as the commercial terms accept it. */
const salePrice = z.string().regex(/^[1-9][0-9]{0,12}$/).refine(value => /^[1-9][0-9]{0,12}$/.test(value) && BigInt(value) <= 1000000000000n);
const nullableText = (max: number) => z.union([z.null(), text(1, max)]).optional();

export const supplierNameSchema = text(2, 120);
export const createSupplierSchema = z.object({ ...keys, name: supplierNameSchema, phone: z.union([z.null(), customerPhoneSchema]).optional(), note: nullableText(300) }).strict();
export const updateSupplierSchema = z.object({ ...keys, expectedVersion: version, name: supplierNameSchema.optional(), phone: z.union([z.null(), customerPhoneSchema]).optional(), note: nullableText(300) }).strict()
  .refine(value => value.name !== undefined || value.phone !== undefined || value.note !== undefined, "Nada que cambiar");
export const supplierStateSchema = z.object({ ...keys, expectedVersion: version }).strict();
export const supplierListSchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(["active", "inactive", "all"]).default("active"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict();

/** A phone of a UNIT line: its cost is the purchase's (contract 6.3), never sent. */
export const purchaseUnitSchema = z.object({
  imei1: imeiSchema,
  imei2: z.union([z.null(), imeiSchema]).optional(),
  serial: z.union([z.null(), serialSchema]).optional(),
  condition: conditionSchema.optional(),
  note: z.union([z.null(), z.string().trim().max(300)]).transform(value => value ? value : null).optional(),
}).strict().refine(value => !value.imei2 || value.imei2 !== value.imei1, { message: "El IMEI 2 repite el IMEI 1", path: ["imei2"] });

export const purchaseLineSchema = z.object({
  itemId: uuid,
  quantity: z.number().int().min(1).max(PURCHASE_LINE_QUANTITY_MAX),
  /** What the supplier charged per unit, without freight. */
  unitCost: pesos,
  /** Only for a sellable variant without a price (contract 6.7). */
  newSalePrice: salePrice.optional(),
  units: z.array(purchaseUnitSchema).max(100).optional(),
}).strict();

export const registerPurchaseSchema = z.object({
  ...keys,
  supplierId: uuid,
  purchasedOn: isoDate,
  invoiceReference: nullableText(60),
  note: nullableText(300),
  freight: pesos.default("0"),
  /** F2c-2: cash only. The whole total is paid with this method; credit and partial payments come in F2c-4. */
  payment: z.object({ method: z.enum(PAYMENT_METHODS), methodNote: nullableText(80) }).strict(),
  /** The total the panel showed: a different total answers TOTAL_CHANGED and registers nothing. */
  expectedTotal: pesos.optional(),
  lines: z.array(purchaseLineSchema).min(1).max(PURCHASE_LINES_MAX),
}).strict()
  .refine(value => value.lines.reduce((total, line) => total + (line.units?.length ?? 0), 0) <= PURCHASE_UNITS_MAX, { message: "Hasta 500 equipos por compra", path: ["lines"] })
  .refine(value => value.payment.method !== "OTHER" || Boolean(value.payment.methodNote), { message: "«Otro» necesita una nota", path: ["payment", "methodNote"] });

export const purchaseListSchema = z.object({
  supplierId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  status: z.enum(["REGISTERED", "VOIDED", "all"]).default("all"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict().refine(value => !value.from || !value.to || value.from <= value.to, { message: "La fecha final es anterior a la inicial", path: ["to"] });

export type RegisterPurchaseInput = z.infer<typeof registerPurchaseSchema>;
