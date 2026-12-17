import { z } from "zod";
import { deviceText } from "./compatibility.schema";
import { createCustomerSchema } from "./customer.schema";
import { imeiSchema, serialSchema } from "./inventory-v2.schema";
import { paymentAmount, paymentsField, paymentTermDays, salePaymentInputSchema } from "./sales.schema";

/** Servicio técnico, F4-2 (docs/service-contract.md). Amounts are whole COP as text; totals, numbers and statuses are never accepted from a client. */
const keys = { operationId: z.uuid(), requestId: z.uuid().optional() };
const versioned = { ...keys, expectedVersion: z.number().int().min(1) };
const money = z.string().regex(/^\d{1,13}$/).transform(value => BigInt(value)).refine(value => value <= 1_000_000_000_000n);
const text = (min: number, max: number) => z.string().trim().min(min).max(max).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/);
/** An empty field is a field without data. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(value => typeof value === "string" && !value.trim() ? null : value, schema.nullable().optional());

/** PIN: digits. PATTERN: the points of the 3 × 3 grid in order, from 1 to 9 («1258»). PASSWORD: as it is written, with its spaces. */
export const unlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PIN"), value: z.string().regex(/^\d{1,20}$/) }).strict(),
  z.object({ kind: z.literal("PATTERN"), value: z.string().regex(/^[1-9]{4,9}$/).refine(value => new Set(value).size === value.length) }).strict(),
  z.object({ kind: z.literal("PASSWORD"), value: z.string().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]*$/) }).strict(),
]);

export const ACCESSORIES = ["CHARGER", "CASE", "SIM", "MEMORY_CARD", "OTHER"] as const;
const accessoriesSchema = z.array(z.enum(ACCESSORIES)).max(ACCESSORIES.length).refine(list => new Set(list).size === list.length);
const reviewed = z.enum(["OK", "FAIL", "NOT_TESTED"]).optional();
const checklistSchema = z.object({ powersOn: reviewed, screen: reviewed, touch: reviewed, cameras: reviewed, buttons: reviewed, charging: reviewed, audio: reviewed, signal: reviewed, scratches: reviewed, moisture: reviewed }).strict();
/** A model of the dictionary (its brand comes with it), or a brand and a model by name: they are reused if they exist and created with the order if not (I-10b). */
const oneModel = (value: { modelId?: string; brandName?: string; modelName?: string }) => value.modelId ? !value.brandName && !value.modelName : Boolean(value.brandName && value.modelName);
const deviceSchema = z.object({ modelId: z.uuid().optional(), brandName: deviceText(100).optional(), modelName: deviceText(160).optional(), color: optional(text(1, 40)), imei: optional(imeiSchema), serial: optional(serialSchema) }).strict().refine(oneModel, { path: ["modelId"] });
const customer = { customerId: z.uuid().optional(), customer: createCustomerSchema.optional() };
const oneCustomer = (value: { customerId?: string; customer?: unknown }) => !(value.customerId && value.customer);

/** F4-5: one payment per advance, with the means of payment of Ventas. The change is not for an advance: it is only shown. */
const advance = salePaymentInputSchema.refine(value => value.cashReceived === undefined, { path: ["cashReceived"] });

export const createRepairOrderSchema = z.object({
  ...keys, type: z.literal("REPAIR"), ...customer, device: deviceSchema, reportedFault: text(3, 1000), intakeNotes: optional(text(1, 2000)),
  accessories: accessoriesSchema.default([]), accessoriesNote: optional(text(1, 300)),
  checklist: checklistSchema.default({}), diagnosticPrice: money.nullable().optional(), unlock: unlockSchema.nullable().optional(), advance: advance.nullable().optional(),
}).strict().refine(value => oneCustomer(value) && Boolean(value.customerId || value.customer), { path: ["customer"] });
export const createQuickOrderSchema = z.object({ ...keys, type: z.literal("QUICK"), ...customer, workDescription: text(3, 1000), price: money, device: deviceSchema.nullable().optional() })
  .strict().refine(oneCustomer, { path: ["customer"] });
export type CreateServiceOrder = z.infer<typeof createRepairOrderSchema> | z.infer<typeof createQuickOrderSchema>;
/** By its type, so that an error says the field and not «invalid union». */
export const parseCreateServiceOrder = (body: unknown): CreateServiceOrder =>
  (body as { type?: unknown } | null | undefined)?.type === "QUICK" ? createQuickOrderSchema.parse(body) : createRepairOrderSchema.parse(body);

export const stepServiceOrderSchema = z.object({ ...versioned, reason: optional(text(3, 300)) }).strict();
export const quoteServiceOrderSchema = z.object({ ...versioned, repairPrice: money, diagnosticPrice: money.nullable().optional(), workDescription: optional(text(3, 1000)) }).strict();
/** `approvedAt`: when the customer said yes; without it, now. */
export const approveServiceOrderSchema = z.object({ ...versioned, method: z.enum(["IN_PERSON", "WHATSAPP", "CALL"]), approvedAt: z.iso.datetime({ offset: true }).optional(), note: optional(text(1, 300)) }).strict();
/** F4-3: what happened to each part used, when the repair is not going on. Without it, the order answers with the list. */
const partDecisions = z.array(z.object({ costId: z.uuid(), decision: z.enum(["RETURN", "INSTALLED"]) }).strict()).max(200).refine(list => new Set(list.map(row => row.costId)).size === list.length).optional();
export const rejectServiceOrderSchema = z.object({ ...versioned, reason: optional(text(3, 300)), parts: partDecisions }).strict();
export const cancelServiceOrderSchema = z.object({ ...versioned, reason: text(3, 300), parts: partDecisions }).strict();
export const usePartSchema = z.object({ ...versioned, itemId: z.uuid(), quantity: z.number().int().min(1).max(9999) }).strict();
export const returnPartSchema = z.object({ ...versioned, reason: text(3, 300) }).strict();
export const partOptionsSchema = z.object({ q: z.string().trim().max(160).default("") }).strict();
export const priceServiceOrderSchema = z.object({ ...versioned, repairPrice: money.optional(), diagnosticPrice: money.nullable().optional(), reason: optional(text(3, 300)) }).strict()
  .refine(value => value.repairPrice !== undefined || value.diagnosticPrice !== undefined, { path: ["repairPrice"] });
/** F4-2b: the data of the reception that were written wrong. Only what comes changes; null or an empty text clears it. The model and the customer are not here. */
export const intakeServiceOrderSchema = z.object({ ...versioned, color: optional(text(1, 40)), imei: optional(imeiSchema), serial: optional(serialSchema), reportedFault: text(3, 1000).optional(), intakeNotes: optional(text(1, 2000)),
  accessories: accessoriesSchema.optional(), accessoriesNote: optional(text(1, 300)), checklist: checklistSchema.optional() }).strict();
/** F4-5: the brand and the model written wrong: one of the dictionary, or by name, as in the reception. */
export const deviceServiceOrderSchema = z.object({ ...versioned, modelId: z.uuid().optional(), brandName: deviceText(100).optional(), modelName: deviceText(160).optional() }).strict().refine(oneModel, { path: ["modelId"] });
/**
 * F4-5: delivering charges what the server calculates; the body only says how it is paid. The advances of the order go first, without asking.
 * `customerCreditAmount`: other credit of the customer. `creditAmount`: the balance that stays as fiado, exact, as in Ventas.
 */
export const deliverServiceOrderSchema = z.object({ ...versioned, payments: paymentsField.optional(), customerCreditAmount: paymentAmount.optional(), creditAmount: paymentAmount.optional(), confirmCreditLimit: z.boolean().optional(),
  paymentTermDays: paymentTermDays.optional(), warrantyDays: z.number().int().min(0).max(3650).optional(), warrantyNote: optional(text(1, 300)) }).strict();
export const advanceServiceOrderSchema = z.object({ ...versioned, advance }).strict();
export const voidAdvanceSchema = z.object({ ...versioned, reason: text(3, 300) }).strict();
export const deleteUnlockSchema = z.object(versioned).strict();
export const unlockServiceOrderSchema = z.object({ ...versioned, unlock: unlockSchema }).strict();
export const serviceNoteSchema = z.object({ ...keys, visibility: z.enum(["INTERNAL", "CUSTOMER"]), body: text(1, 1000), annulsId: z.uuid().optional() }).strict();
export const servicePhotoSchema = z.object(keys).strict();

export const SERVICE_PAGE_SIZE = 25;
export const serviceOrderListSchema = z.object({
  q: z.string().trim().max(160).transform(value => value.replace(/\s+/g, " ")).default(""),
  status: z.enum(["RECEIVED", "DIAGNOSING", "QUOTED", "APPROVED", "REJECTED", "IN_REPAIR", "AT_COLLEAGUE", "NOT_REPAIRABLE", "READY", "DELIVERED", "ABANDONED", "CANCELLED"]).optional(),
  group: z.enum(["open", "inWorkshop", "toDiagnose", "waitingApproval", "inRepair", "ready", "toAbandon"]).optional(),
  type: z.enum(["REPAIR", "QUICK", "WARRANTY"]).optional(),
  page: z.string().regex(/^[1-9][0-9]{0,4}$/).transform(Number).pipe(z.number().max(10000)).default(1),
}).strict().refine(value => !(value.status && value.group), { path: ["group"] });
export type ServiceOrderListQuery = z.infer<typeof serviceOrderListSchema>;

export const serviceSettingsSchema = z.object({ ...versioned, printedTerms: optional(text(1, 4000)), reminderDays: z.number().int().min(1).max(3650), abandonDays: z.number().int().min(1).max(3650),
  /** F4-5. Optional: the panel before it does not send it, and then it stays as it is. */
  allowCredit: z.boolean().optional() }).strict();
