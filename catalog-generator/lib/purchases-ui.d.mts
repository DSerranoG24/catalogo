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
export const PAYMENT_MODES: { id: "CASH"; label: string; detail: string }[];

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
export type PurchaseForm = { supplierId: string; purchasedOn: string; freight: string; invoiceReference: string; note: string; method: PaymentMethod; methodNote: string; lines: PurchaseLine[] };
export type PreviewLine = { key: string; quantity: number; value: bigint; share: bigint; landed: bigint; landedUnit: bigint; costBefore: bigint | null; costAfter: bigint; units: bigint[] | null };
export type PurchasePreview = { complete: boolean; lines: PreviewLine[]; subtotal: bigint | null; freight: bigint | null; total: bigint | null };
export type PurchaseBody = { supplierId: string; purchasedOn: string; freight: string; payment: { method: PaymentMethod; methodNote?: string }; invoiceReference?: string; note?: string; expectedTotal: string;
  lines: { itemId: string; quantity: number; unitCost: string; newSalePrice?: string; units?: { imei1: string; imei2?: string; serial?: string }[] }[] };

export function parsePesos(text: string, options?: { max?: bigint; empty?: bigint | null }): bigint | null;
export function parseQuantity(text: string): number | null;
export function needsPrice(line: Pick<PurchaseLine, "part" | "price">): boolean;
export function lineQuantity(line: Pick<PurchaseLine, "kind" | "units" | "quantity">): number | null;
export function emptyUnit(key: string): PurchaseUnitRow;
export function purchasePreview(lines: PurchaseLine[], freight: string): PurchasePreview;
export function validatePurchase(form: PurchaseForm, today?: string): { errors: string[]; lineErrors: Record<string, string[]>; warnings: Record<string, string[]>; preview: PurchasePreview; body: PurchaseBody | null };
export function validateSupplier(form: { name: string; phone: string; note: string }): { errors: string[]; body: { name: string; phone: string | null; note: string | null } | null };

export type Period = "all" | "today" | "month" | "range";
export function periodRange(period: Period, today: string, from?: string, to?: string): { from?: string; to?: string } | null;
export function formatDay(value: string): string;

export type Supplier = { id: string; name: string; phone: string | null; note: string | null; active: boolean; version: number; purchases: number; lastPurchasedOn: string | null };
export type PurchaseRow = { id: string; number: number; label: string; status: "REGISTERED" | "VOIDED"; purchasedOn: string; supplier: { id: string; name: string; active: boolean }; total: string; lines: number; units: number | null };
export type PurchaseDetailLine = { id: string; position: number; itemId: string; itemName: string; sku: string; quantity: number; unitCost: string; lineValue: string; freightShare: string; landedTotal: string;
  landedUnitCost: string; stockBefore: number; costBefore: string | null; costAfter: string | null; newSalePrice: string | null;
  units: { unitId: string; position: number; landedUnitCost: string; imei1: string; imei2: string | null; serial: string | null }[] };
export type PurchaseDetail = { id: string; number: number; label: string; status: "REGISTERED" | "VOIDED"; purchasedOn: string; supplier: { id: string; name: string; active: boolean };
  invoiceReference: string | null; note: string | null; subtotal: string; freight: string; total: string; paidAmount: string; paidMethod: string | null; paidMethodNote: string | null; createdAt: string | null; lines: PurchaseDetailLine[] };
export type VariantHit = { productId: string; variantId: string; productName: string; name: string; sku: string; kind: "QUANTITY" | "UNIT" | "SERVICE"; part: boolean; price: string | null; attributes: string; exact: boolean };

export function parseSupplierList(value: unknown): { items: Supplier[]; page: number; hasMore: boolean };
export function parseSupplierReply(value: unknown): Supplier;
export function parsePurchaseList(value: unknown): { items: PurchaseRow[]; page: number; hasMore: boolean };
export function parsePurchaseDetail(value: unknown): { purchase: PurchaseDetail; idempotent: boolean };
export function parseVariantSuppliers(value: unknown): { itemId: string; suppliers: VariantSupplier[] };
export function parseVariantSearch(value: unknown, part?: boolean): { hits: VariantHit[]; exact: VariantHit | null };
export function lastWith(suppliers: VariantSupplier[] | null | undefined, supplierId: string): LastCost | null;

export type PurchaseFailure = { title: string; detail: string; action: "retry" | "login" | "reload" | "reactivate" | "confirmTotal" | "list" | "useExisting" | null; code: string | null; details: Record<string, unknown> | null };
export function describePurchaseFailure(error: unknown): PurchaseFailure;
export function failedItems(failure: PurchaseFailure | null): string[];
export function serverTotal(failure: PurchaseFailure | null): string | null;
