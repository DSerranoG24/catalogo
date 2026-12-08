export type DiscountReasonCode = "NEGOTIATION" | "FREQUENT_CUSTOMER" | "PRODUCT_DETAIL" | "OTHER";
/** V-1: a cut on a ticket line: the final price per unit and its reason (the label of a quick reason, or the typed text). */
export type TicketCut = { finalPrice: string; reason: string; reasonCode: DiscountReasonCode };
export const DISCOUNT_REASONS: { code: DiscountReasonCode; label: string }[];
export function parseFinalPrice(input: string, listPrice: string, offerApplied?: boolean): { price: string; error?: undefined } | { error: string; price?: undefined };
export function checkCut(input: { listPrice: string; finalText: string; code: DiscountReasonCode | null; other: string; offerApplied?: boolean }): { errors: string[]; cut: TicketCut | null };
export function cutText(listPrice: string, finalPrice: string): string;
export function belowCost(finalPrice: string, unitCost: string | null | undefined): boolean;
export function lineCut(line: { unitPrice: string; unitDiscount: string; listPrice?: string | null; discountReason?: string | null; discountReasonCode?: string | null }):
  { listPrice: string; finalPrice: string; discount: string; reason: string | null; reasonCode: string | null } | null;
export function hasCut(sale: { lines?: { unitPrice: string; unitDiscount: string; listPrice?: string | null }[] }): boolean;
export function belowCostWarning(sale: { warnings?: unknown } | null | undefined, saleLineId: string): { unitCost: string } | null;
export function cutFields(line: { unitDiscount: string; cut?: TicketCut }): { finalUnitPrice: string; discountReason: string; discountReasonCode: DiscountReasonCode } | { unitDiscount: string };
export function sameCut(saved: { unitPrice: string; unitDiscount: string; discountReason?: string | null; discountReasonCode?: string | null },
  wanted: { unitDiscount?: string; finalUnitPrice?: string; discountReason?: string; discountReasonCode?: string }): boolean;
