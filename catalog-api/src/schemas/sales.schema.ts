import { z } from "zod";
import { unitInputSchema } from "./inventory-v2.schema";
const money = z.preprocess(v => typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v, z.string().refine(v => /^\d+$/.test(v) && BigInt(v) <= 9223372036854775807n, "COP entero válido"));
const quantity = z.number().int().positive().max(2147483647);
const uuid = z.uuid();
export const saleOperationStatusSchema = z.enum(["PREPARED", "SUCCEEDED", "REJECTED", "ABANDONED"]);
export const saleMovementRoleSchema = z.enum(["SALE_CONFIRMATION", "SALE_CANCELLATION", "SALE_RETURN_RESELLABLE", "SALE_RETURN_DAMAGED"]);
export const saleOperationSchema = z.object({ operationId: uuid, requestId: uuid, expectedSaleVersion: z.number().int().positive().nullable(), status: saleOperationStatusSchema, requestHash: z.string().regex(/^[a-f0-9]{64}$/), responseSnapshot: z.unknown().nullable() }).strict();
/** V-1: the quick reasons of a price cut; OTHER is a typed text. */
export const DISCOUNT_REASON_CODES = ["NEGOTIATION", "FREQUENT_CUSTOMER", "PRODUCT_DETAIL", "OTHER"] as const;
export const DISCOUNT_REASON_LABELS: Record<(typeof DISCOUNT_REASON_CODES)[number], string> = {
  NEGOTIATION: "Negociación con el cliente", FREQUENT_CUSTOMER: "Cliente frecuente", PRODUCT_DETAIL: "Producto con detalle", OTHER: "Otro" };
/**
 * I-7: unitPrice only on a service line (the price charged, 0 to 1e12); omitted on products, so earlier bodies keep their hash.
 * V-1: a product line sends either unitDiscount (as before) or finalUnitPrice (the price per unit after the cut; the server turns it
 * into unitDiscount = list price − final price). A cut needs discountReason (3 to 200 characters, DISCOUNT_REASON_REQUIRED) and may
 * name the quick reason chosen (discountReasonCode). Bodies without the new fields parse and hash as before.
 */
export const saleLineInputSchema = z.object({ inventoryItemId: uuid, quantity, unitDiscount: money.optional(), unitPrice: money.optional(),
  finalUnitPrice: money.optional(), discountReason: z.string().trim().min(3).max(200).optional(), discountReasonCode: z.enum(DISCOUNT_REASON_CODES).optional() }).strict()
  .superRefine((v, ctx) => {
    if ((v.unitDiscount === undefined) === (v.finalUnitPrice === undefined)) ctx.addIssue({ code: "custom", path: ["unitDiscount"], message: "Envía el descuento por unidad o el precio final, uno de los dos." });
    if (v.finalUnitPrice !== undefined && v.unitPrice !== undefined) ctx.addIssue({ code: "custom", path: ["finalUnitPrice"], message: "El precio final es de productos; un servicio cambia su precio." });
  });
export const createSaleSchema = z.object({ operationId: uuid, requestId: uuid, customerId: uuid.nullable().optional(), customerName: z.string().trim().max(160).optional(), customerPhone: z.string().trim().max(40).optional() }).strict();
export const updateDraftSaleSchema = z.object({ operationId: uuid, expectedVersion: z.number().int().positive(), lines: z.array(saleLineInputSchema).min(1).max(100), customerId: uuid.nullable().optional(), customerName: z.string().trim().max(160).nullable().optional(), customerPhone: z.string().trim().max(40).nullable().optional() }).strict();
// ---- Payments of a sale (F2a-2b, docs/sales-payments-cartera-contract.md). Amounts: COP integers as strings, 1..1e12. ----
export const MAX_PAYMENT_AMOUNT = 1_000_000_000_000n;
// Zod runs every refinement, so each one guards its own BigInt conversion.
const isAmount = (v: unknown): v is string => typeof v === "string" && /^\d+$/.test(v) && BigInt(v) >= 1n && BigInt(v) <= MAX_PAYMENT_AMOUNT;
export const paymentAmount = money.refine(isAmount, "Monto entre 1 y 1.000.000.000.000");
export const salePaymentMethodSchema = z.enum(["CASH", "NEQUI", "DAVIPLATA", "BANK_TRANSFER", "CARD", "OTHER"]);
const methodNote = z.string().trim().min(3).max(80);
const reference = z.string().trim().min(1).max(100);
const moneyReason = z.string().trim().min(3).max(300);
const noteRule = (v: { method: string; methodNote?: string }, ctx: z.RefinementCtx) => {
  if ((v.method === "OTHER") !== (v.methodNote !== undefined)) ctx.addIssue({ code: "custom", path: ["methodNote"], message: "La nota es obligatoria con OTHER y solo con OTHER." });
};
/** One real payment. cashReceived (CASH only, >= amount) is informative: the change is shown, never stored. */
export const salePaymentInputSchema = z.object({ method: salePaymentMethodSchema, amount: paymentAmount, methodNote: methodNote.optional(), reference: reference.optional(), cashReceived: paymentAmount.optional() }).strict()
  .superRefine((v, ctx) => {
    noteRule(v, ctx);
    if (v.cashReceived !== undefined && (v.method !== "CASH" || !isAmount(v.cashReceived) || !isAmount(v.amount) || BigInt(v.cashReceived) < BigInt(v.amount))) ctx.addIssue({ code: "custom", path: ["cashReceived"], message: "El efectivo recibido solo aplica a pagos en efectivo y no puede ser menor que el monto." });
  });
export const refundInputSchema = z.object({ method: salePaymentMethodSchema, methodNote: methodNote.optional(), reference: reference.optional() }).strict().superRefine(noteRule);
export const paymentsField = z.array(salePaymentInputSchema).max(10);
/** Sending payments or customerCreditAmount (even payments: []) is what makes a confirmed sale TRACKED; omitting both keeps today's LEGACY flow. */
const paymentFields = { payments: paymentsField.optional(), customerCreditAmount: paymentAmount.optional() };

/**
 * Fiado (F2-2): creditAmount names the balance left on credit at delivery and must equal it; without it a delivery with
 * a balance is SALE_BALANCE_DUE. confirmCreditLimit goes ahead over the customer's limit (409 CREDIT_LIMIT_EXCEEDED).
 */
export const paymentTermDays = z.number().int().min(0).max(365);
/**
 * I-5a (docs/inventory-v2-contract.md 1.2 #2 and 5.1): the units chosen for each UNIT line, by its inventory item (a sale has one line
 * per item). As many as the line's quantity; omitted when the sale has no UNIT line, so older bodies hash as before.
 */
export const saleUnitPicksSchema = z.array(z.object({ inventoryItemId: uuid, unitIds: z.array(uuid).min(1).max(100) }).strict()).min(1).max(100)
  .refine(list => new Set(list.map(pick => pick.inventoryItemId)).size === list.length, "Una línea por artículo");
const creditFields = { creditAmount: paymentAmount.optional(), confirmCreditLimit: z.boolean().optional() };
export const confirmSaleSchema = z.object({ operationId: uuid, requestId: uuid, expectedVersion: z.number().int().positive(), deliverImmediately: z.boolean().default(false), ...paymentFields,
  paymentTermDays: paymentTermDays.optional(), ...creditFields, units: saleUnitPicksSchema.optional() }).strict().superRefine((v, ctx) => {
  if (!v.deliverImmediately && (v.creditAmount !== undefined || v.confirmCreditLimit !== undefined)) ctx.addIssue({ code: "custom", path: ["creditAmount"], message: "El fiado nace al entregar." });
});
export const transitionSaleSchema = z.object({ operationId: uuid, requestId: uuid, expectedVersion: z.number().int().positive() }).strict();
/** Delivery: payments, and (F2-2) the customer to link and the fiado. */
export const deliverSaleSchema = transitionSaleSchema.extend({ ...paymentFields, customerId: uuid.optional(), ...creditFields }).strict();
export const cancelSaleSchema = transitionSaleSchema.extend({ reason: z.string().trim().min(3).max(300), refundNow: refundInputSchema.optional() }).strict();
/** I-5a: on a UNIT line, each returned unit and whether it can be sold again; the counts match the line's quantities. */
export const returnedUnitSchema = z.union([
  z.object({ unitId: uuid, disposition: z.enum(["RESELLABLE", "DAMAGED"]) }).strict(),
  // I-5b: a line sold before its variant had units has none recorded: the returned phone is registered with its IMEI.
  z.object({ newUnit: unitInputSchema, disposition: z.enum(["RESELLABLE", "DAMAGED"]) }).strict(),
]);
export const returnLineSchema = z.object({ saleLineId: uuid, receivedQuantity: quantity, resellableQuantity: z.number().int().min(0), damagedQuantity: z.number().int().min(0),
  units: z.array(returnedUnitSchema).min(1).max(100).optional() }).strict().superRefine((v, ctx) => { if (v.resellableQuantity + v.damagedQuantity !== v.receivedQuantity) ctx.addIssue({ code: "custom", message: "La disposición debe coincidir con la cantidad recibida.", path: ["resellableQuantity"] }); });
export const returnSaleSchema = transitionSaleSchema.extend({ reason: z.string().trim().min(3).max(300), lines: z.array(returnLineSchema).min(1).max(100), refundNow: refundInputSchema.optional() }).strict();
/** Anticipo on a CONFIRMED sale: at least one payment or some customer credit. */
export const salePaymentsSchema = transitionSaleSchema.extend(paymentFields).strict().superRefine((v, ctx) => {
  if (!v.payments?.length && v.customerCreditAmount === undefined) ctx.addIssue({ code: "custom", path: ["payments"], message: "Registra al menos un pago." });
});
export const voidSalePaymentSchema = transitionSaleSchema.extend({ reason: moneyReason }).strict();
/** «Anular y reemplazar» (F2a-3c): the reason of the void and the right payment, for the same amount as the voided one. */
export const replaceSalePaymentSchema = transitionSaleSchema.extend({ reason: moneyReason, payment: salePaymentInputSchema }).strict();
export const saleCustomerLinkSchema = transitionSaleSchema.extend({ customerId: uuid }).strict();
export const saleRefundSchema = transitionSaleSchema.extend({ amount: paymentAmount, method: salePaymentMethodSchema, methodNote: methodNote.optional(), reference: reference.optional(), reason: moneyReason }).strict().superRefine(noteRule);
export const creditRefundSchema = z.object({ operationId: uuid, requestId: uuid, amount: paymentAmount, method: salePaymentMethodSchema, methodNote: methodNote.optional(), reference: reference.optional(), reason: moneyReason }).strict().superRefine(noteRule);
export const creditRefundVoidSchema = z.object({ operationId: uuid, requestId: uuid, reason: moneyReason }).strict();
export const convertOrderToSaleSchema = z.object({
  operationId: uuid,
  requestId: uuid,
  customerId: uuid.nullable().optional(),
  mode: z.enum(["DRAFT", "CONFIRMED", "DELIVERED"]).default("DRAFT"),
  acceptPriceDifference: z.boolean().default(false),
  ...paymentFields,
  paymentTermDays: paymentTermDays.optional(),
  units: saleUnitPicksSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.mode === "DRAFT" && value.units !== undefined) ctx.addIssue({ code: "custom", path: ["units"], message: "Los equipos se eligen al confirmar." });
  if (value.operationId === value.requestId) ctx.addIssue({ code: "custom", path: ["requestId"], message: "operationId y requestId deben ser distintos." });
  if (value.mode === "DRAFT" && (value.payments !== undefined || value.customerCreditAmount !== undefined || value.paymentTermDays !== undefined)) ctx.addIssue({ code: "custom", path: ["payments"], message: "Un borrador no registra pagos." });
});

// ---- I-6: warranty claims (docs/inventory-v2-contract.md 5.2 and 9.7) ----
const claimText = z.string().trim().min(3).max(300);
const claimOperation = { operationId: uuid, requestId: uuid.optional() };
/** A claim on a delivered line (QUANTITY) or unit (UNIT). Out of warranty: confirmOutOfWarranty and its reason. */
export const openClaimSchema = z.object({ ...claimOperation, saleLineId: uuid, unitId: uuid.optional(), customerReason: claimText,
  confirmOutOfWarranty: z.boolean().optional(), outOfWarrantyReason: claimText.optional() }).strict()
  .refine(value => !value.outOfWarrantyReason || value.confirmOutOfWarranty === true, { message: "El motivo de fuera de plazo va con la confirmación", path: ["outOfWarrantyReason"] });
/** An exchange for another of the same variant; a phone names the one given. */
export const exchangeClaimSchema = z.object({ ...claimOperation, expectedVersion: z.number().int().positive(), replacementUnitId: uuid.optional(), reason: claimText.optional() }).strict();
export const rejectClaimSchema = z.object({ ...claimOperation, expectedVersion: z.number().int().positive(), reason: claimText }).strict();
export const closeClaimSchema = z.object({ ...claimOperation, expectedVersion: z.number().int().positive(), reason: claimText.optional() }).strict();
/** GET /sales: «Con reclamo abierto» (I-6). */
export const saleListQuerySchema = z.object({ claim: z.literal("open").optional() }).strict();
