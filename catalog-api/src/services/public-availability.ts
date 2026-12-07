export type PublicAvailability = "AVAILABLE" | "LOW" | "OUT";

/**
 * What the store may say about stock, never the number. LOW is the low-stock rule of Inventario and Inicio: it needs a minimum
 * above 0. Products without inventory have no minimum.
 */
export function publicAvailability(stock: number, minimumStock = 0): PublicAvailability {
  if (stock <= 0) return "OUT";
  return minimumStock > 0 && stock <= minimumStock ? "LOW" : "AVAILABLE";
}
