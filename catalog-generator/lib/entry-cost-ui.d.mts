import type { Variant } from "./inventory-v2-ui.mjs";
type ParseAmount = (text: string) => bigint | null;
export function entryInput(input: { quantity: string; cost: string; price: string; reason: string }, needsPrice: boolean, parseAmount: ParseAmount): { errors: string[]; body: { type: "IN"; quantity: number; reason: string; unitCost?: string; newSalePrice?: string } | null };
export function entryCostMove(variant: Pick<Variant, "stock" | "damagedStock" | "atSupplierStock" | "cost">, quantity: string, cost: string, parseAmount: ParseAmount): { before: string | null; after: string } | null;
