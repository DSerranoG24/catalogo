// Compras F2c-2 (docs/purchases-contract.md, 6.1 to 6.3): the pure rules of a purchase, shared by the repository, the tests and,
// from F2c-2b, the other entries of stock with a cost (option 2A). Whole pesos in BigInt; never a float.

/** Rounds n / d to the nearest peso, half up, for n >= 0 and d > 0: (2n + d) / 2d in integer division. */
export function roundHalfUp(n: bigint, d: bigint) {
  if (d <= 0n || n < 0n) throw new RangeError("roundHalfUp: n >= 0 and d > 0");
  return (2n * n + d) / (2n * d);
}

/**
 * The weighted average cost of D1 (contract 6.1). `stock` is the stock before the entry (the three buckets, C8); `cost`, the current
 * reference cost (null when unknown); `landed`, what the entry costs in total (its value plus its share of the freight); `quantity`, the
 * units that enter. With no stock or no cost, the new cost is the entry's: there is nothing to average against. The average uses the
 * total of the entry, not a rounded unit cost, so it is rounded once.
 */
export function averageCost(stock: bigint, cost: bigint | null, landed: bigint, quantity: bigint) {
  if (quantity <= 0n || landed < 0n) throw new RangeError("averageCost: quantity > 0 and landed >= 0");
  if (stock <= 0n || cost === null) return roundHalfUp(landed, quantity);
  return roundHalfUp(stock * cost + landed, stock + quantity);
}

/**
 * The freight of D2 (contract 6.2), in line order: each line but the last gets floor(F × value / V) and the last the rest, so the parts
 * always add up to F. With every line at $0 (V = 0) it is shared by quantity, with the same rule.
 */
export function shareFreight(lines: { value: bigint; quantity: number }[], freight: bigint) {
  if (freight < 0n) throw new RangeError("shareFreight: freight >= 0");
  if (!lines.length) return [];
  if (freight === 0n) return lines.map(() => 0n);
  const total = lines.reduce((sum, line) => sum + line.value, 0n);
  const weights = total > 0n ? lines.map(line => line.value) : lines.map(line => BigInt(line.quantity));
  const base = total > 0n ? total : weights.reduce((sum, weight) => sum + weight, 0n);
  const parts = weights.map(weight => (freight * weight) / base);
  parts[parts.length - 1] = freight - parts.slice(0, -1).reduce((sum, part) => sum + part, 0n);
  return parts;
}

/** The cost of each phone of a line (contract 6.3): floor(landed / q) and the last one with the rest, so they add up to the line. */
export function unitCosts(landed: bigint, quantity: number) {
  if (quantity <= 0 || landed < 0n) throw new RangeError("unitCosts: quantity > 0 and landed >= 0");
  const each = landed / BigInt(quantity);
  return Array.from({ length: quantity }, (_, index) => index === quantity - 1 ? landed - each * BigInt(quantity - 1) : each);
}

/** The purchase number as the owner reads it: CP-0001 (more digits from 10.000 on). */
export const purchaseLabel = (number: number) => `CP-${String(number).padStart(4, "0")}`;

/** A supplier's name as it is kept (trimmed, single spaces) and its key: the same rule as the categories of Gastos. */
export const supplierName = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ");
export const supplierKey = (name: string) => supplierName(name).toLowerCase();
