import type { PaymentMethod } from "./expenses-ui.mjs";
export { fichaPath } from "./purchases-ui.mjs";

export type Settlement = "CREDIT" | "REFUND";
export const SETTLEMENTS: { id: Settlement; label: string; detail: string }[];
export function settlementLabel(settlement: Settlement): string;
export type ReturnUnit = { unitId: string; imei1: string; status: string; cost: string | null; returnable: boolean };
/** What can go back of one variant: `left`, of its purchase (or all there is, without one). */
export type ReturnableRow = { itemId: string; itemName: string; kind: "QUANTITY" | "UNIT"; left: number; returned: number; damaged: number; available: number; atSupplier: number; unitCost: string | null; units: ReturnUnit[] };
export type ReturnForm = { quantities: Record<string, { available?: string; atSupplier?: string }>; units: string[]; settlement: Settlement; /** The supplier recognised another amount. */ otherAmount: boolean; amount: string;
  method: PaymentMethod; methodNote: string; reference: string; reason: string; returnedOn: string };
export type ReturnSource = { key: string; purchaseId: string | null; label: string; row: ReturnableRow };
export type ReturnLine = { itemId: string; productId: string | null; part: boolean; itemName: string; quantity: number; available: number; atSupplier: number; value: string; stockBefore: number; stockAfter: number; costBefore: string | null; costAfter: string | null; outcome: string | null; units: { unitId: string; imei1: string; cost: string | null }[] };
type Applied = { key: string; label: string; amount: string }[];
export type ReturnPreview = { value: string; amount: string; revision: string; supplierName: string; debtBefore: string; debtAfter: string; toCredit: string; documents: Applied; lines: ReturnLine[] };
export type SupplierReturn = { id: string; label: string; status: "REGISTERED" | "REVERSED"; version: number; returnedOn: string; reason: string; supplier: { id: string; name: string }; purchase: { id: string; label: string } | null; settlement: Settlement; value: string; amount: string;
  refundMethod: string | null; refundMethodNote: string | null; refundReference: string | null; documents: Applied; toCredit: string; reversedOn: string | null; reversalReason: string | null; lines: ReturnLine[] };

export function emptyReturnForm(today: string): ReturnForm;
export function parsePurchaseReturnOptions(value: unknown): { purchase: { id: string; label: string; purchasedOn: string | null }; supplier: { id: string; name: string }; rows: ReturnableRow[] };
export function parseItemReturnOptions(value: unknown): { itemName: string; lastSupplier: { id: string; name: string } | null; sources: ReturnSource[] };
export function buildReturn(source: { purchaseId?: string | null; supplierId?: string | null }, rows: ReturnableRow[], form: ReturnForm, options?: { today?: string; since?: string | null }): { errors: string[]; ask: Record<string, unknown> | null; body: Record<string, unknown> | null };
export function parseReturnPreview(value: unknown): ReturnPreview;
export function parseSupplierReturn(value: unknown): SupplierReturn;
export function settlementText(result: { settlement: Settlement; amount: string; toCredit: string; documents: Applied }, supplierName: string): string;
export function returnCostNote(line: Pick<ReturnLine, "outcome">): string | null;
export function looksLikeGoods(description: string, category?: string): boolean;
