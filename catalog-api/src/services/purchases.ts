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

/** The most an entry may cost in total, also a line of a purchase (CHECK inventory_movements_cost_check). */
export const ENTRY_AMOUNT_MAX = 1000000000000000n;

/**
 * F2c-2b (decision 2A): an entry of `quantity` units at `unitCost` that is not a purchase, with the same formula and rounding. `stock` is the
 * one of before in the three buckets. What the movement keeps, or null when the total is over the limit.
 */
export function entryAverage(stock: number, costBefore: bigint | null, unitCost: bigint, quantity: number) {
  const costTotal = unitCost * BigInt(quantity);
  return costTotal > ENTRY_AMOUNT_MAX ? null : { unitCost, costTotal, costBefore, costAfter: averageCost(BigInt(stock), costBefore, costTotal, BigInt(quantity)) };
}
export type EntryAverage = NonNullable<ReturnType<typeof entryAverage>>;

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

/**
 * F2c-5 (contract 6.5 and 19): the cost of a variant when a purchase is voided. `stock` and `cost` are the ones of this moment (S and C);
 * `line`, what the purchase line stored when it entered. In order:
 * - RESTORED: nothing of the purchase's stock stays (S = q), or the variant is exactly as the purchase left it: the cost of before the
 *   purchase comes back as it was (null: with no cost). The formula alone would drift one peso or more with the rounding of the average.
 * - KEPT_BLANK: the cost is blank today, so there is no average to undo and it stays blank (decision of the owner).
 * - KEPT_NEGATIVE: the formula would go below 0 (another cost was written after): the current cost stays and the panel tells it.
 * - AVERAGED: round((S × C − T) / (S − q)).
 * The caller checks S >= q first.
 */
export type VoidOutcome = "RESTORED" | "KEPT_BLANK" | "KEPT_NEGATIVE" | "AVERAGED";
export function undoAverage(stock: bigint, cost: bigint | null, line: { quantity: bigint; landed: bigint; stockBefore: bigint; costBefore: bigint | null; costAfter: bigint }): { cost: bigint | null; outcome: VoidOutcome } {
  const left = stock - line.quantity;
  if (line.quantity <= 0n || left < 0n) throw new RangeError("undoAverage: quantity > 0 and stock >= quantity");
  if (left === 0n || (left === line.stockBefore && cost === line.costAfter)) return { cost: line.costBefore, outcome: "RESTORED" };
  if (cost === null) return { cost: null, outcome: "KEPT_BLANK" };
  const value = stock * cost - line.landed;
  return value < 0n ? { cost, outcome: "KEPT_NEGATIVE" } : { cost: roundHalfUp(value, left), outcome: "AVERAGED" };
}

/** From which buckets the units of a voided line leave: the available ones first, then the damaged and then those at the supplier. */
export function voidExits(quantity: number, landed: bigint, buckets: { AVAILABLE: number; DAMAGED: number; AT_SUPPLIER: number }) {
  let units = quantity, value = landed;
  const exits: { bucket: "AVAILABLE" | "DAMAGED" | "AT_SUPPLIER"; quantity: number; costTotal: bigint }[] = [];
  for (const bucket of ["AVAILABLE", "DAMAGED", "AT_SUPPLIER"] as const) {
    const taken = Math.min(units, buckets[bucket]);
    if (!taken) continue;
    // The last exit takes the rest, so the costs of the exits add up to the line.
    const costTotal = taken === units ? value : (landed * BigInt(taken)) / BigInt(quantity);
    exits.push({ bucket, quantity: taken, costTotal });
    units -= taken; value -= costTotal;
  }
  if (units) throw new RangeError("voidExits: not enough units");
  return exits;
}

const UNIT_STATE: Record<string, string> = { RESERVED: "está apartado", SOLD: "ya se vendió", DAMAGED: "está averiado", IN_REPAIR: "está en reparación", AT_SUPPLIER: "está donde el proveedor",
  IN_SERVICE: "está en el taller", WRITTEN_OFF: "se dio de baja" };
/** Why a line cannot leave the inventory (decision 1A), as the owner reads it. `sold`: the units sold since the purchase, less the returned ones. */
export function goneMessage(line: { name: string; quantity: number; missing: number; sold: number; units: { imei1: string; status: string }[] }) {
  if (line.units.length) {
    const shown = line.units.slice(0, 3).map(unit => `el ${unit.imei1} ${UNIT_STATE[unit.status] ?? "ya no está disponible"}`).join("; ");
    return `${line.name}: ${shown}${line.units.length > 3 ? ` y ${line.units.length - 3} más` : ""}.`;
  }
  const of = line.quantity === 1 ? `la unidad de ${line.name}` : `${line.missing} de las ${line.quantity} unidades de ${line.name}`;
  return line.sold >= line.missing ? `Ya vendiste ${of}.` : `Ya no ${line.missing === 1 ? "está" : "están"} en existencias ${of}.`;
}
