import type { PaymentMethod } from "./expenses-ui.mjs";
import type { UnitCounts } from "./inventory-units-ui.mjs";
export { formatCop } from "./sales-ui.mjs";
export { bogotaToday, minExpenseDate, PAYMENT_LABELS, PAYMENT_METHODS } from "./expenses-ui.mjs";

export const PURCHASE_LINES_MAX: number;
export const PURCHASE_UNITS_MAX: number;
export const LINE_UNITS_MAX: number;
export const LINE_QUANTITY_MAX: number;
export const PURCHASE_AMOUNT_MAX: bigint;
export const SALE_PRICE_MAX: bigint;
export type PaymentMode = "CASH" | "CREDIT" | "MIXED";
export const PAYMENT_MODES: { id: PaymentMode; label: string; detail: string }[];
export const DUE_DATE_MAX: string;

export function roundHalfUp(n: bigint, d: bigint): bigint;
export function averageCost(stock: bigint, cost: bigint | null, landed: bigint, quantity: bigint): bigint;
export function shareFreight(lines: { value: bigint; quantity: number }[], freight: bigint): bigint[];
export function unitCosts(landed: bigint, quantity: number): bigint[];
export function purchaseLabel(number: number): string;
export function averageBase(variant: { stock: number; damagedStock: number; atSupplierStock: number; units: UnitCounts | null }, kind: string): number;

export type PurchaseUnitRow = { key: string; imei1: string; imei2: string; serial: string };
export type LastCost = { purchaseId: string; label: string; purchasedOn: string; unitCost: string; landedUnitCost: string };
export type VariantSupplier = { supplierId: string; name: string; active: boolean; purchases: number; last: LastCost | null };
/** One line of the form: the variant (read when it was picked) and what the owner typed. */
export type PurchaseLine = {
  key: string; itemId: string; productId: string; name: string; sku: string; kind: "QUANTITY" | "UNIT"; part: boolean;
  /** The list price, null when it has none (it asks for one); the reference cost, null when unknown. */ price: string | null; cost: string | null;
  /** The base of the average (6.1). */ base: number;
  quantity: string; unitCost: string; newSalePrice: string; units: PurchaseUnitRow[];
  /** «A quién le compro esto» of the variant; null while it loads or if it could not. */ suppliers: VariantSupplier[] | null;
};
export type PurchaseForm = { supplierId: string; purchasedOn: string; freight: string; invoiceReference: string; note: string; mode: PaymentMode; /** Only «Una parte y otra». */ paidAmount: string; /** Optional, only with something owed. */ dueDate: string;
  method: PaymentMethod; methodNote: string; /** F2c-7: pay with the credit in favour with this supplier; `credit` is what there is. */ useCredit?: boolean; credit?: string; lines: PurchaseLine[] };
export type PaymentSplit = { paid: bigint | null; credit: bigint | null; /** From the credit in favour (F2c-7). */ favour: bigint; error: string | null };
export type PreviewLine = { key: string; quantity: number; value: bigint; share: bigint; landed: bigint; landedUnit: bigint; costBefore: bigint | null; costAfter: bigint; units: bigint[] | null };
export type PurchasePreview = { complete: boolean; lines: PreviewLine[]; subtotal: bigint | null; freight: bigint | null; total: bigint | null };
export type PurchaseBody = { supplierId: string; purchasedOn: string; freight: string; payment: { method?: PaymentMethod; methodNote?: string; paidAmount?: string; creditAmount?: string; supplierCreditAmount?: string; dueDate?: string }; invoiceReference?: string; note?: string; expectedTotal: string;
  lines: { itemId: string; quantity: number; unitCost: string; newSalePrice?: string; units?: { imei1: string; imei2?: string; serial?: string }[] }[] };

export function parsePesos(text: string, options?: { max?: bigint; empty?: bigint | null }): bigint | null;
export function parseQuantity(text: string): number | null;
export function needsPrice(line: Pick<PurchaseLine, "part" | "price">): boolean;
export function lineQuantity(line: Pick<PurchaseLine, "kind" | "units" | "quantity">): number | null;
export function emptyUnit(key: string): PurchaseUnitRow;
export function purchasePreview(lines: PurchaseLine[], freight: string): PurchasePreview;
export function validatePurchase(form: PurchaseForm, today?: string): { errors: string[]; lineErrors: Record<string, string[]>; warnings: Record<string, string[]>; preview: PurchasePreview; split: PaymentSplit; body: PurchaseBody | null };
export function splitPayment(mode: PaymentMode, paidText: string, total: bigint | null, favour?: bigint): PaymentSplit;
export function bodyForTotal(body: PurchaseBody, total: string): PurchaseBody | null;
export function validateSupplier(form: { name: string; phone: string; note: string }): { errors: string[]; body: { name: string; phone: string | null; note: string | null } | null };

export type Period = "all" | "today" | "month" | "range";
export function periodRange(period: Period, today: string, from?: string, to?: string): { from?: string; to?: string } | null;
export function formatDay(value: string): string;
export function isDay(value: string | null | undefined): boolean;

export type Supplier = { id: string; name: string; phone: string | null; note: string | null; active: boolean; version: number; purchases: number; lastPurchasedOn: string | null };
export type PurchaseRow = { id: string; number: number; label: string; status: "REGISTERED" | "VOIDED"; purchasedOn: string; supplier: { id: string; name: string; active: boolean }; total: string; lines: number; units: number | null; balance: string };
export type ReturnRow = { id: string; label: string; status: "REGISTERED" | "REVERSED"; settlement: "CREDIT" | "REFUND"; amount: string; returnedOn: string };
export type PurchaseDetailLine = { id: string; position: number; itemId: string; productId: string | null; part: boolean; itemName: string; sku: string; quantity: number; unitCost: string; lineValue: string; freightShare: string; landedTotal: string;
  /** F2c-7. */ returned: number; landedUnitCost: string; stockBefore: number; costBefore: string | null; costAfter: string | null; newSalePrice: string | null; voided: { stockAfter: number; costBefore: string | null; costAfter: string | null } | null;
  units: { unitId: string; position: number; landedUnitCost: string; imei1: string; imei2: string | null; serial: string | null }[] };
export type PurchaseDetail = { id: string; number: number; label: string; status: "REGISTERED" | "VOIDED"; purchasedOn: string; supplier: { id: string; name: string; active: boolean };
  invoiceReference: string | null; note: string | null; subtotal: string; freight: string; total: string; paidAmount: string; creditAmount: string; balance: string; /** F2c-7; null with an API before it. */ returns: ReturnRow[] | null; paidWithCredit: string; dueDate: string | null; voidedOn: string | null; voidReason: string | null; paidMethod: string | null; paidMethodNote: string | null; createdAt: string | null; lines: PurchaseDetailLine[] };
export type VariantHit = { productId: string; variantId: string; productName: string; name: string; sku: string; kind: "QUANTITY" | "UNIT" | "SERVICE"; part: boolean; price: string | null; attributes: string; exact: boolean };

export function parseSupplierList(value: unknown): { items: Supplier[]; page: number; hasMore: boolean };
export function parseSupplierReply(value: unknown): Supplier;
export function parsePurchaseList(value: unknown): { items: PurchaseRow[]; page: number; hasMore: boolean };
export function parsePurchaseDetail(value: unknown): { purchase: PurchaseDetail; idempotent: boolean };
export function parseVariantSuppliers(value: unknown): { itemId: string; suppliers: VariantSupplier[] };
export function parseVariantSearch(value: unknown, part?: boolean): { hits: VariantHit[]; exact: VariantHit | null };
export function lastWith(suppliers: VariantSupplier[] | null | undefined, supplierId: string): LastCost | null;

// ---- Lo que debo (F2c-4) ----
export type PayableDocument = { type: "PURCHASE" | "OPENING_DEBT"; id: string; label: string; since: string; dueDate: string | null; status: "OVERDUE" | "DUE_SOON" | "CURRENT" | "NO_DUE_DATE"; daysOverdue: number; daysToDue: number; amount: string; balance: string };
export type OwedSupplier = { id: string; name: string; phone: string | null; active: boolean };
export type PayableRow = { supplier: OwedSupplier; debt: string; overdue: string; documents: number; oldest: PayableDocument; oldestPurchase: PayableDocument | null; lastPayment: { id: string; amount: string; paidOn: string } | null };
export type SupplierPayment = { id: string; amount: string; method: string; methodNote: string | null; reference: string | null; paidOn: string; fromCredit: boolean; supplierReturn: { id: string; label: string } | null; allocations: { type: string; id: string; label: string; amount: string }[]; reversal: { reason: string; date: string | null } | null };
/** `applied`: what the abonos paid of it (then it is not voided until they are reversed). */
export type OpeningDebt = { id: string; amount: string; note: string | null; applied: string; canVoid: boolean; voided: { date: string | null; reason: string } | null };
export type MovementKind = "PURCHASE" | "PURCHASE_VOIDED" | "OPENING_DEBT" | "OPENING_DEBT_VOIDED" | "PAYMENT" | "REVERSAL";
export type SupplierPayables = { supplier: OwedSupplier; /** F2c-7. */ credit: string; returns: ReturnRow[]; debt: string; overdue: string; documents: PayableDocument[]; payments: SupplierPayment[]; openingDebts: OpeningDebt[]; movements: { kind: MovementKind; id: string; date: string; label: string; amount: string; balance: string }[] };
export type MovementRow = { key: string; kind: MovementKind; id: string; date: string; label: string; adds: boolean; amount: string; balance: string; payment: SupplierPayment | null; debt: OpeningDebt | null; reversed: boolean };
export type PaymentForm = { amount: string; method: PaymentMethod; methodNote: string; reference: string; paidOn: string; /** "" is the oldest first; otherwise documentKey(). */ target: string };
export function documentKey(document: Pick<PayableDocument, "type" | "id">): string;
export function validatePayment(form: PaymentForm, documents: PayableDocument[], today?: string, total?: string | null): { errors: string[]; body: Record<string, unknown> | null };
export function validateCreditPayment(form: Pick<PaymentForm, "amount" | "target">, documents: PayableDocument[], credit: string): { errors: string[]; body: Record<string, unknown> | null };
export function validateOpeningDebt(form: { amount: string; dueDate: string; note: string }): { errors: string[]; body: Record<string, unknown> | null };
export function reversalReasonError(reason: string): string | null;
export function payableStatusLabel(document: Pick<PayableDocument, "status" | "daysOverdue" | "daysToDue">): string;
export function movementRows(statement: SupplierPayables): MovementRow[];
export type SupplierCredits = { total: string; items: { supplierId: string; name: string; credit: string }[] };
export function parsePayables(value: unknown): { total: string; suppliers: number; credit: SupplierCredits; page: number; hasMore: boolean; items: PayableRow[] };
export function parseSupplierPayables(value: unknown): SupplierPayables;
export function debtAfter(value: unknown): string | null;
export function payablesUnavailable(error: unknown): boolean;

// ---- Voiding (F2c-5) ----
export type VoidPreviewLine = { itemId: string; itemName: string; quantity: number; stockBefore: number; stockAfter: number | null; costBefore: string | null; costAfter: string | null; outcome: "RESTORED" | "KEPT_BLANK" | "KEPT_NEGATIVE" | "AVERAGED" | null; units: { unitId: string; imei1: string }[] };
export type VoidBlocker = { itemId: string; productId: string; itemName: string; part: boolean; message: string };
export type VoidPreview = { purchaseId: string; label: string; version: number; revision: string; status: "REGISTERED" | "VOIDED"; canVoid: boolean; supplier: { id: string; name: string }; paidAmount: string; creditAmount: string; appliedPayments: string; activeReturns: { id: string; label: string }[]; blockers: VoidBlocker[]; lines: VoidPreviewLine[] };
export function parseVoidPreview(value: unknown): VoidPreview;
export function voidCostNote(line: Pick<VoidPreviewLine, "outcome" | "costAfter">): string | null;
export function fichaPath(row: Pick<VoidBlocker, "productId" | "itemId" | "part">): string;

export type PurchaseFailure = { title: string; detail: string; action: "retry" | "login" | "reload" | "reactivate" | "confirmTotal" | "list" | "useExisting" | null; code: string | null; details: Record<string, unknown> | null };
export function describePurchaseFailure(error: unknown): PurchaseFailure;
export function failedItems(failure: PurchaseFailure | null): string[];
export function serverTotal(failure: PurchaseFailure | null): string | null;
export function serverDebt(failure: PurchaseFailure | null): string | null;
