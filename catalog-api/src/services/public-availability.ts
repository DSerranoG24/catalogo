export type PublicAvailability = "AVAILABLE" | "LOW" | "OUT";

/** «Últimas unidades» of a variant without a minimum of its own (docs/catalog-contract.md, D5). */
const DEFAULT_LOW_STOCK = 2;

/** What the store may say about stock, never the number (contract 4.5). `stock` is the available bucket; in UNIT, the available units. */
export function publicAvailability(stock: number, minimumStock = 0): PublicAvailability {
  if (stock <= 0) return "OUT";
  return stock <= (minimumStock > 0 ? minimumStock : DEFAULT_LOW_STOCK) ? "LOW" : "AVAILABLE";
}

/** The card of a reference shows the best state of its variants. */
export function bestAvailability(states: readonly PublicAvailability[]): PublicAvailability {
  return states.includes("AVAILABLE") ? "AVAILABLE" : states.includes("LOW") ? "LOW" : "OUT";
}
