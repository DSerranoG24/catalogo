export type RawSaleStatus = "DRAFT" | "CONFIRMED" | "DELIVERED" | "CANCELLED" | "RETURNED";
export type DisplayStatus = RawSaleStatus | "PARTIALLY_RETURNED";
export type SaleLine = { id: string; /** null on a workshop line (F4-5): it has no product. */ inventoryItemId: string | null; serviceOrderId?: string | null; quantity: number; itemName: string; sku: string; unitPrice: string; unitDiscount: string; lineTotal: string; unitCost?: string | null;
  /** I-7: the list price of a service line (its unitPrice is the charged price); null or absent on products. */ listPrice?: string | null;
  /** C-3: the price was the offer of that day. Absent with an older API. */ offerApplied?: boolean;
  /** V-1: why a product line's price was cut (null without a cut, or on a discount saved before V-1) and the quick reason chosen. */
  discountReason?: string | null; discountReasonCode?: string | null;
  /** I-5b: the phones of a UNIT line (IMEI and serial), open until cancelled or returned. */
  units?: { unitId: string; imei1: string; imei2: string | null; serial: string | null; releasedAt: string | null; releaseKind: string | null; returnId: string | null }[];
  /** I-6: the warranties written at delivery (per unit for phones). */
  warranties?: import("./warranty-ui.mjs").Warranty[] };
export type SaleReturnLine = { id?: string; saleLineId: string; receivedQuantity: number; resellableQuantity: number; damagedQuantity: number };
export type SaleReturn = { id: string; reason: string; createdAt?: string; lines: SaleReturnLine[] };
export type Sale = {
  id: string; status: RawSaleStatus; version: number; currency: "COP"; subtotal: string; discountTotal: string; total: string;
  createdAt?: string; confirmedAt?: string | null; deliveredAt?: string | null; cancelledAt?: string | null; returnedAt?: string | null;
  customerId?: string | null; customerNameSnapshot?: string | null; customerPhoneSnapshot?: string | null; customerEmailSnapshot?: string | null;
  customerName?: string | null; customerPhone?: string | null; sourceOrderId?: string | null;
  customer?: { id?: string; fullName: string; phone?: string; archivedAt: string | null } | null;
  lines: SaleLine[]; returns: SaleReturn[];
  /** F2a-2b block, validated with salePayments (lib/sale-detail-ui.mjs). */
  paymentMode?: "TRACKED" | "LEGACY"; payments?: unknown;
  /** F2-2: term fixed on confirming and due date fixed at delivery (a DATE as ISO, Bogotá day). */
  paymentTermDays?: number | null; paymentDueDate?: string | null;
  /** I-6: the sale's warranty claims with their history (detail only). */
  warrantyClaims?: import("./warranty-ui.mjs").Claim[];
  /** V-1: BELOW_COST per product line sold below its reference cost (PATCH /sales/:id and GET /sales/:id); accepted, only shown. */
  warnings?: { code: string; saleLineId: string; inventoryItemId: string; unitCost: string; finalUnitPrice: string }[];
};
export type DraftLine = { inventoryItemId: string; itemName: string; sku: string; unitPrice: string | null; stock: number | null; quantity: string; unitDiscount: string };
export type Failure = { title: string; detail: string; action: "reload" | "refreshPrices" | "retry" | "login" | null };
export type ReturnRows = Record<string, { resellable: string; damaged: string }>;
export const SALE_STATUSES: DisplayStatus[];
export const STATUS_LABELS: Record<DisplayStatus, string>;
export const STATUS_TONES: Record<DisplayStatus, string>;
export function formatCop(value: string | bigint): string;
export function parseMoneyInput(raw: unknown): string | null;
export function parseQuantityInput(raw: unknown): number | null;
export function parseSale(value: unknown): Sale;
export function parseSaleList(value: unknown): Sale[];
export function lineBalances(sale: Sale): Map<string, { sold: number; returned: number; pending: number }>;
export function hasPendingUnits(sale: Sale): boolean;
export function displayStatus(sale: Sale): DisplayStatus;
export function allowedActions(sale: Sale): { editDraft: boolean; confirm: boolean; confirmAndDeliver: boolean; deliver: boolean; cancel: boolean; registerReturn: boolean };
export function itemCount(sale: Sale): number;
export function buyerName(sale: Sale): string | null;
export function draftEstimate(lines: DraftLine[]): { rows: { lineTotal: string | null }[]; subtotal: string; discountTotal: string; total: string };
export function validateDraft(lines: DraftLine[]): string[];
export function buildReturn(sale: Sale, rows: ReturnRows, reason: string): { errors: string[]; lines: Omit<SaleReturnLine, "id">[]; reason: string };
export function intentFingerprint(action: string, saleId: string, body: unknown): string;
export function describeFailure(error: unknown): Failure;
export function insufficientItems(lines: SaleLine[], items: { id: string; stock: number }[]): { name: string; sku: string; available: number; requested: number }[];
export function formatDate(value: string | null | undefined): string | null;
