// F2c-7 (docs/purchases-contract.md, 23): the pure rules of a return to the supplier. Whole pesos in BigInt; never a float.
import { roundHalfUp, undoAverage, type VoidOutcome } from "./purchases";

/** The return number as the owner reads it: DP-0001. */
export const returnLabel = (number: number) => `DP-${String(number).padStart(4, "0")}`;

/**
 * What `quantity` units of a purchase line are worth, at its cost with freight. The last units take the rest, so several partial returns
 * add up to the line to the peso and never more. `returned`: the units and pesos of the returns in force.
 */
export function returnValue(line: { quantity: number; landedTotal: bigint }, returned: { quantity: number; cost: bigint }, quantity: number) {
  const left = line.quantity - returned.quantity, rest = line.landedTotal - returned.cost;
  if (quantity <= 0 || quantity > left) throw new RangeError("returnValue: 0 < quantity <= what is left");
  if (quantity === left) return rest;
  const value = roundHalfUp(line.landedTotal * BigInt(quantity), BigInt(line.quantity));
  return value < rest ? value : rest;
}

/**
 * The cost of the variant after a return: the rule of voiding a purchase (undoAverage). Giving back a whole line can restore the cost of
 * before the purchase; a part never does. With nothing left in stock there is nothing to average: the cost stays (KEPT_EMPTY).
 */
export type ReturnOutcome = VoidOutcome | "KEPT_EMPTY";
export function averageAfterReturn(stock: bigint, cost: bigint | null, leaving: { quantity: bigint; landed: bigint },
  purchase: { quantity: bigint; stockBefore: bigint; costBefore: bigint | null; costAfter: bigint } | null): { cost: bigint | null; outcome: ReturnOutcome } {
  if (purchase && purchase.quantity === leaving.quantity) return undoAverage(stock, cost, { ...purchase, landed: leaving.landed });
  if (stock === leaving.quantity) return { cost, outcome: "KEPT_EMPTY" };
  return undoAverage(stock, cost, { ...leaving, stockBefore: -1n, costBefore: null, costAfter: -1n });
}

/** The cost of each bucket's exit of a quantity line: its part, and the rest on the last one. */
export function exitCosts(value: bigint, available: number, atSupplier: number) {
  const first = available && atSupplier ? (value * BigInt(available)) / BigInt(available + atSupplier) : available ? value : 0n;
  return { AVAILABLE: first, AT_SUPPLIER: value - first };
}

/** Decision 3A (docs/sales-contract.md): the cost of a line of phones is the rounded average of their own costs; null when one has none. */
export function unitLineCost(costs: (bigint | null)[]) {
  if (!costs.length || costs.some(cost => cost === null)) return null;
  return roundHalfUp((costs as bigint[]).reduce((sum, cost) => sum + cost, 0n), BigInt(costs.length));
}
