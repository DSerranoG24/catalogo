import { z } from "zod";
import { isoDate, PAYMENT_METHODS, text, uuid, version } from "./expense.schema";
import { customerPhoneSchema } from "./customer.schema";
import { ENTRY_AMOUNT_MAX } from "../services/purchases";
import { conditionSchema, imeiSchema, serialSchema } from "./inventory-v2.schema";

// Compras F2c-2 (docs/purchases-contract.md, 4 and 6). Strict schemas: ownerId, totals, numbers, costs after the average or a status
// sent by the client are rejected; the server computes them.
export const PURCHASE_LINES_MAX = 200;
export const PURCHASE_UNITS_MAX = 500;
export const PURCHASE_LINE_QUANTITY_MAX = 100000;
/** Contract 4.4: amounts of a purchase up to 1e15 (the database checks the same). */
export const PURCHASE_AMOUNT_MAX = ENTRY_AMOUNT_MAX;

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

/**
 * How it was paid (contract 6.4). Cash (F2c-2, what the published panel sends): only the method; the server pays its total with it. On
 * credit or part and part (F2c-4): paidAmount and creditAmount together, whose sum must be the total, and an optional due date.
 */
const purchasePaymentSchema = z.object({ method: z.enum(PAYMENT_METHODS).optional(), methodNote: nullableText(80), paidAmount: pesos.optional(), creditAmount: pesos.optional(),
  /** F2c-7: what is paid with the credit in favour with this supplier; paid + credit + this = total. */ supplierCreditAmount: pesos.refine(value => value !== "0").optional(), dueDate: isoDate.optional() }).strict()
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if ((value.paidAmount === undefined) !== (value.creditAmount === undefined)) issue("creditAmount", "Lo pagado y lo fiado van juntos");
    if (value.supplierCreditAmount !== undefined && value.creditAmount === undefined) issue("supplierCreditAmount", "Con saldo a favor, di también lo pagado y lo fiado");
    const nothingPaid = value.paidAmount === "0";
    if (nothingPaid && (value.method !== undefined || value.methodNote)) issue("method", "Sin pago no hay medio de pago");
    if (!nothingPaid && value.method === undefined) issue("method", "Elige el medio de pago");
    if (value.method === "OTHER" && !value.methodNote) issue("methodNote", "«Otro» necesita una nota");
    if (value.dueDate !== undefined && (value.creditAmount === undefined || value.creditAmount === "0")) issue("dueDate", "Solo lo fiado tiene vencimiento");
  });

export const registerPurchaseSchema = z.object({
  ...keys,
  supplierId: uuid,
  purchasedOn: isoDate,
  invoiceReference: nullableText(60),
  note: nullableText(300),
  freight: pesos.default("0"),
  payment: purchasePaymentSchema,
  /** The total the panel showed: a different total answers TOTAL_CHANGED and registers nothing. */
  expectedTotal: pesos.optional(),
  lines: z.array(purchaseLineSchema).min(1).max(PURCHASE_LINES_MAX),
}).strict()
  .refine(value => value.lines.reduce((total, line) => total + (line.units?.length ?? 0), 0) <= PURCHASE_UNITS_MAX, { message: "Hasta 500 equipos por compra", path: ["lines"] });

export const purchaseListSchema = z.object({
  supplierId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  status: z.enum(["REGISTERED", "VOIDED", "all"]).default("all"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict().refine(value => !value.from || !value.to || value.from <= value.to, { message: "La fecha final es anterior a la inicial", path: ["to"] });

export type RegisterPurchaseInput = z.infer<typeof registerPurchaseSchema>;

// ---- F2c-4: what is owed to the suppliers (contract 4.6, 4.7, 6.6). Amounts of 1 to 1e15 in strings; Bogotá dates. ----
const debtAmount = pesos.refine(value => value !== "0", "El monto debe ser mayor que 0");
/** What was owed before the app: an amount, an optional due date and note. */
export const supplierOpeningDebtSchema = z.object({ ...keys, amount: debtAmount, dueDate: isoDate.optional(), note: nullableText(300) }).strict();
/** An abono: to the chosen purchase or opening debt, or to the oldest first. `reference` is its note («Nota o referencia»). expectedDebt: what the screen showed. */
export const supplierPaymentSchema = z.object({ ...keys, amount: debtAmount, method: z.enum(PAYMENT_METHODS).optional(), /** F2c-7: with the credit in favour, not with money. */ fromCredit: z.literal(true).optional(), methodNote: text(3, 80).optional(), reference: nullableText(100), paidOn: isoDate.optional(),
  purchaseId: uuid.optional(), openingDebtId: uuid.optional(), expectedDebt: pesos.optional() }).strict()
  .refine(value => (value.method === undefined) === (value.fromCredit === true), { message: "Elige el medio de pago o el saldo a favor", path: ["method"] })
  .refine(value => (value.method === "OTHER") === (value.methodNote !== undefined), { message: "La nota del medio es obligatoria con «Otro» y solo con «Otro»", path: ["methodNote"] })
  .refine(value => value.purchaseId === undefined || value.openingDebtId === undefined, { message: "Elige una compra o una deuda inicial, no las dos", path: ["openingDebtId"] });
export const supplierPaymentReversalSchema = z.object({ ...keys, reason: z.string().trim().min(3).max(300) }).strict();
export const payablesListSchema = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();

// ---- F2c-5: voiding (contract 6.5 and 19). expectedRevision: the preview that the owner confirmed (its stock and costs). ----
const voidReason = z.string().trim().min(3).max(300);
export const voidPurchaseSchema = z.object({ ...keys, expectedVersion: z.number().int().min(1), reason: voidReason, expectedRevision: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict();
export const voidOpeningDebtSchema = z.object({ ...keys, reason: voidReason }).strict();

// ---- F2c-7: returns to the supplier (contract 23). Values, costs and who is the supplier of a purchase are computed by the server. ----
const count = z.number().int().min(0).max(PURCHASE_LINE_QUANTITY_MAX);
/** Units of a variant: how many leave the available ones and how many were at the supplier; or the phones, by id. */
const returnLineSchema = z.object({ itemId: uuid, available: count.optional(), atSupplier: count.optional(), unitIds: z.array(uuid).min(1).max(100).optional() }).strict()
  .refine(value => value.unitIds ? value.available === undefined && value.atSupplier === undefined && new Set(value.unitIds).size === value.unitIds.length : (value.available ?? 0) + (value.atSupplier ?? 0) > 0, "Elige qué devuelves");
const returnFields = {
  /** Exactly one: the purchase it comes from, or the supplier of goods that were not registered in Compras. */
  purchaseId: uuid.optional(), supplierId: uuid.optional(),
  lines: z.array(returnLineSchema).min(1).max(PURCHASE_LINES_MAX).refine(lines => new Set(lines.map(line => line.itemId)).size === lines.length, "Variantes repetidas"),
  settlement: z.enum(["CREDIT", "REFUND"]),
  /** What the supplier recognises, up to the value of the goods (the default). */ amount: pesos.optional(),
};
const oneSource = (value: { purchaseId?: string | undefined; supplierId?: string | undefined }) => (value.purchaseId === undefined) !== (value.supplierId === undefined);
export const previewReturnSchema = z.object(returnFields).strict().refine(oneSource, "Elige la compra o el proveedor");
export const registerReturnSchema = z.object({ ...keys, ...returnFields, reason: voidReason, returnedOn: isoDate.optional(),
  refund: z.object({ method: z.enum(PAYMENT_METHODS), methodNote: text(3, 80).optional(), reference: nullableText(100) }).strict().optional(),
  expectedRevision: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict().refine(oneSource, "Elige la compra o el proveedor")
  .refine(value => (value.settlement === "REFUND") === (value.refund !== undefined), { message: "El medio del reembolso va solo con un reembolso", path: ["refund"] })
  .refine(value => !value.refund || (value.refund.method === "OTHER") === (value.refund.methodNote !== undefined), { message: "«Otro» necesita una nota", path: ["refund"] });
export const reverseReturnSchema = z.object({ ...keys, expectedVersion: version, reason: voidReason }).strict();
export const returnListSchema = z.object({ supplierId: uuid.optional(), purchaseId: uuid.optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();
export const returnOptionsSchema = z.object({ purchaseId: uuid.optional(), itemId: uuid.optional() }).strict().refine(value => (value.purchaseId === undefined) !== (value.itemId === undefined));
