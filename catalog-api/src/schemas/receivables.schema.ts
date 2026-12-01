import { z } from "zod";
import { MAX_PAYMENT_AMOUNT, salePaymentMethodSchema } from "./sales.schema";
import { isCalendarDate } from "../services/receivables";

// Cartera por cobrar F2-2 (docs/sales-payments-cartera-contract.md section 8). Strict bodies; amounts are COP
// integers as strings (1 to 1e12); calendar dates are "YYYY-MM-DD" (Bogotá).
const uuid = z.uuid();
const keys = { operationId: uuid, requestId: uuid };
const isAmount = (v: unknown): v is string => typeof v === "string" && /^\d{1,13}$/.test(v) && BigInt(v) >= 1n && BigInt(v) <= MAX_PAYMENT_AMOUNT;
const amount = z.string().refine(isAmount, "Monto entre 1 y 1.000.000.000.000");
/** expectedDebt / expectedCredit: what the screen showed, 0 included. */
const shown = z.string().refine(v => /^\d{1,13}$/.test(v) && BigInt(v) <= MAX_PAYMENT_AMOUNT, "Monto entre 0 y 1.000.000.000.000");
const calendarDate = z.string().refine(isCalendarDate, "Fecha AAAA-MM-DD entre 2000 y 2100");
const reason = z.string().trim().min(3).max(300);
const methodNote = z.string().trim().min(3).max(80);
const reference = z.string().trim().min(1).max(100);
const oneDocument = (v: { saleId?: string; openingDebtId?: string }, ctx: z.RefinementCtx) => {
  if (v.saleId !== undefined && v.openingDebtId !== undefined) ctx.addIssue({ code: "custom", path: ["openingDebtId"], message: "Elige una venta o una deuda inicial, no las dos." });
};

/** Abono: to the chosen document or oldest first. cashReceived (CASH only, >= amount) is informative. */
export const receiptSchema = z.object({ ...keys, amount, method: salePaymentMethodSchema, methodNote: methodNote.optional(), reference: reference.optional(), cashReceived: amount.optional(),
  receivedOn: calendarDate.optional(), saleId: uuid.optional(), openingDebtId: uuid.optional(), expectedDebt: shown.optional() }).strict()
  .superRefine((v, ctx) => {
    oneDocument(v, ctx);
    if ((v.method === "OTHER") !== (v.methodNote !== undefined)) ctx.addIssue({ code: "custom", path: ["methodNote"], message: "La nota es obligatoria con OTHER y solo con OTHER." });
    if (v.cashReceived !== undefined && (v.method !== "CASH" || !isAmount(v.amount) || !isAmount(v.cashReceived) || BigInt(v.cashReceived) < BigInt(v.amount)))
      ctx.addIssue({ code: "custom", path: ["cashReceived"], message: "El efectivo recibido solo aplica a pagos en efectivo y no puede ser menor que el monto." });
  });
export const receiptVoidSchema = z.object({ ...keys, reason }).strict();
/** «Cruzar saldo a favor»: to the chosen document or oldest first. */
export const applyCreditSchema = z.object({ ...keys, amount, saleId: uuid.optional(), openingDebtId: uuid.optional(), expectedCredit: shown.optional() }).strict().superRefine(oneDocument);
export const openingDebtSchema = z.object({ ...keys, amount, dueDate: calendarDate, note: z.string().trim().min(1).max(300).optional() }).strict();
export const openingDebtVoidSchema = z.object({ ...keys, reason }).strict();
export const dueDateChangeSchema = z.object({ ...keys, expectedVersion: z.number().int().positive(), dueDate: calendarDate, reason }).strict();
export const paymentTermsSchema = z.object({ ...keys, expectedVersion: z.number().int().positive(), paymentTermDays: z.number().int().min(0).max(365) }).strict();
export const receivableSettingsSchema = z.object({ expectedVersion: z.number().int().min(0).optional(), defaultTermDays: z.number().int().min(0).max(365) }).strict();
/** List filters: all, open (owes), overdue, due_soon (within 7 days), current, credit (has credit in favour). */
export const receivablesListSchema = z.object({
  filter: z.enum(["all", "open", "overdue", "due_soon", "current", "credit"]).default("all"),
  q: z.string().trim().max(160).transform(value => value.replace(/\s+/g, " ")).default(""),
  cursor: z.string().max(200).optional(),
}).strict();
