import type { Product } from "./inventory-v2-ui.mjs";
export type MoveImpact = { sales: number; drafts: number; pendingOrders: number; serviceOrders: number; withoutPrice: number };
export function sectionUnavailable(error: unknown): boolean;
export function costRange(product: Pick<Product, "variants">): string;
export function moveNotice(impact: Partial<MoveImpact> | null | undefined, toParts: boolean): string[];
export function partEntryInput(input: { quantity: string; cost: string; reason: string }, parseAmount: (text: string) => bigint | null): { errors: string[]; body: { quantity: number; unitCost: string; reason: string } | null };
