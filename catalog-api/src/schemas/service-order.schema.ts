import { z } from "zod";
import { deviceText } from "./compatibility.schema";
import { createCustomerSchema } from "./customer.schema";
import { imeiSchema, serialSchema } from "./inventory-v2.schema";
import { DISCOUNT_REASON_CODES, paymentAmount, paymentsField, paymentTermDays, salePaymentInputSchema } from "./sales.schema";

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

/** F4-8: the estimated value. A change needs its reason, which the service asks for: whether there was one before is not in the body. */
const estimate = { amount: money.refine(value => value > 0n), note: optional(text(1, 300)) };
export const estimateServiceOrderSchema = z.object({ ...versioned, ...estimate, reason: optional(text(3, 300)) }).strict();

export const createRepairOrderSchema = z.object({
  ...keys, type: z.literal("REPAIR"), ...customer, device: deviceSchema, reportedFault: text(3, 1000), intakeNotes: optional(text(1, 2000)),
  accessories: accessoriesSchema.default([]), accessoriesNote: optional(text(1, 300)),
  checklist: checklistSchema.default({}), diagnosticPrice: money.nullable().optional(), unlock: unlockSchema.nullable().optional(), advance: advance.nullable().optional(), estimate: z.object(estimate).strict().nullable().optional(),
}).strict().refine(value => oneCustomer(value) && Boolean(value.customerId || value.customer), { path: ["customer"] });
export const createQuickOrderSchema = z.object({ ...keys, type: z.literal("QUICK"), ...customer, workDescription: text(3, 1000), price: money, device: deviceSchema.nullable().optional() })
  .strict().refine(oneCustomer, { path: ["customer"] });
/**
 * F4-6: the device comes back for its warranty: of a repair delivered (`originOrderId`) or of a claim on a product sold (`claimId`, I-6). The customer and
 * the device are the ones of where it comes from; only a claim of a sale without a customer may bring one. Outside its days, a repair needs a reason.
 */
export const createWarrantyOrderSchema = z.object({
  ...keys, type: z.literal("WARRANTY"), originOrderId: z.uuid().optional(), claimId: z.uuid().optional(), expectedClaimVersion: z.number().int().min(1).optional(), ...customer, reportedFault: text(3, 1000), intakeNotes: optional(text(1, 2000)),
  accessories: accessoriesSchema.default([]), accessoriesNote: optional(text(1, 300)), checklist: checklistSchema.default({}), unlock: unlockSchema.nullable().optional(),
  confirmOutOfWarranty: z.boolean().optional(), outOfWarrantyReason: optional(text(3, 300)),
}).strict().refine(value => Boolean(value.originOrderId) !== Boolean(value.claimId), { path: ["originOrderId"] })
  .refine(value => oneCustomer(value) && (Boolean(value.claimId) || !(value.customerId || value.customer)), { path: ["customer"] });
export type CreateServiceOrder = z.infer<typeof createRepairOrderSchema> | z.infer<typeof createQuickOrderSchema> | z.infer<typeof createWarrantyOrderSchema>;
/** By its type, so that an error says the field and not «invalid union». */
export const parseCreateServiceOrder = (body: unknown): CreateServiceOrder => {
  const type = (body as { type?: unknown } | null | undefined)?.type;
  return type === "QUICK" ? createQuickOrderSchema.parse(body) : type === "WARRANTY" ? createWarrantyOrderSchema.parse(body) : createRepairOrderSchema.parse(body);
};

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
/** F4-6: a product of the inventory. Its price is the one of today; the body may only lower it, with its reason (V-1), and say which one the owner was seeing. */
export const addProductSchema = z.object({ ...versioned, itemId: z.uuid(), quantity: z.number().int().min(1).max(9999), billing: z.enum(["INCLUDED", "CHARGED"]), finalUnitPrice: money.optional(), expectedPrice: money.optional(),
  discountReason: z.string().trim().min(3).max(200).optional(), discountReasonCode: z.enum(DISCOUNT_REASON_CODES).optional() }).strict()
  .refine(value => value.billing === "CHARGED" || (value.finalUnitPrice === undefined && value.expectedPrice === undefined && !value.discountReason && !value.discountReasonCode), { path: ["finalUnitPrice"] });
/** F4-6: to a colleague and back. `amount` null or absent: what they charged is not known yet. */
export const sendColleagueSchema = z.object({ ...versioned, name: text(2, 120), note: optional(text(1, 300)), sentAt: z.iso.datetime({ offset: true }).optional() }).strict();
export const returnColleagueSchema = z.object({ ...versioned, result: z.enum(["READY", "IN_REPAIR", "NOT_REPAIRABLE"]), amount: money.nullable().optional(), returnedAt: z.iso.datetime({ offset: true }).optional(), reason: optional(text(3, 300)) }).strict();
export const colleagueCostSchema = z.object({ ...versioned, amount: money, reason: optional(text(3, 200)) }).strict();
export const reminderSchema = z.object(versioned).strict();
export const abandonSchema = z.object({ ...versioned, parts: partDecisions }).strict();
const newProductSchema = z.object({ name: text(1, 160), price: money.nullable().optional(), internalUse: z.boolean().optional() }).strict();
export const passToStockSchema = z.object({ ...versioned, mode: z.enum(["REENTRY", "UNIT", "QUANTITY"]), itemId: z.uuid().optional(), newProduct: newProductSchema.optional(), imei: optional(imeiSchema) }).strict()
  .refine(value => value.mode === "REENTRY" ? !value.itemId && !value.newProduct : Boolean(value.itemId) !== Boolean(value.newProduct), { path: ["itemId"] })
  .refine(value => value.mode === "QUANTITY" || !value.newProduct?.internalUse, { path: ["newProduct"] });
export const stockOptionsSchema = z.object({ q: z.string().trim().max(160).default(""), kind: z.enum(["UNIT", "QUANTITY"]).default("UNIT"), imei: optional(imeiSchema) }).strict();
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
  paymentTermDays: paymentTermDays.optional(), warrantyDays: z.number().int().min(0).max(3650).optional(), warrantyNote: optional(text(1, 300)),
  /** F4-8: who takes the device, and that the customer approved a value above the last estimate. */
  pickupName: optional(text(1, 160)), confirmFinalValue: z.boolean().optional(),
  /** F4-6: what happens with the claim of a product sold that could not be repaired. */
  claim: z.discriminatedUnion("decision", [
    z.object({ decision: z.literal("EXCHANGE"), replacementUnitId: z.uuid().optional(), reason: optional(text(3, 300)) }).strict(),
    z.object({ decision: z.literal("REJECT"), reason: text(3, 300) }).strict(),
    z.object({ decision: z.literal("LATER") }).strict(),
  ]).optional() }).strict();
/**
 * F4-7: «Servicio rápido» in Vender: a quick service created and delivered in one operation, with the payments of the sale. `draft`: the ticket of
 * Vender with products; its lines become products charged in the order and the draft itself becomes the sale, so it is never left behind.
 * The prices are the server's: the draft's, checked again against the price of today.
 */
export const quickSaleSchema = z.object({ ...keys, ...customer, workDescription: text(3, 1000), price: money, device: deviceSchema.nullable().optional(),
  draft: z.object({ saleId: z.uuid(), expectedVersion: z.number().int().min(1) }).strict().optional(),
  payments: paymentsField.optional(), customerCreditAmount: paymentAmount.optional(), creditAmount: paymentAmount.optional(), confirmCreditLimit: z.boolean().optional(), paymentTermDays: paymentTermDays.optional(),
}).strict().refine(oneCustomer, { path: ["customer"] });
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
  group: z.enum(["open", "inWorkshop", "toDiagnose", "waitingApproval", "inRepair", "atColleague", "ready", "toRemind", "toAbandon"]).optional(),
  type: z.enum(["REPAIR", "QUICK", "WARRANTY"]).optional(),
  page: z.string().regex(/^[1-9][0-9]{0,4}$/).transform(Number).pipe(z.number().max(10000)).default(1),
}).strict().refine(value => !(value.status && value.group), { path: ["group"] });
export type ServiceOrderListQuery = z.infer<typeof serviceOrderListSchema>;

export const serviceSettingsSchema = z.object({ ...versioned, printedTerms: optional(text(1, 4000)), reminderDays: z.number().int().min(1).max(3650), abandonDays: z.number().int().min(1).max(3650),
  /** F4-5. Optional: the panel before it does not send it, and then it stays as it is. */
  allowCredit: z.boolean().optional() }).strict();
