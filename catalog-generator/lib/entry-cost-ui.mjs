// F2c-2b (docs/purchases-contract.md, 20): an entry of units with its cost averages the cost of the variant, as a purchase does. Pure rules of
// «Existencias»; the server computes what is saved.
import { averageBase, averageCost } from "./purchases-ui.mjs";

const units = text => /^\d{1,9}$/.test(String(text ?? "").trim()) ? Number(String(text).trim()) : 0;

/** «Entrada» of a product: the cost is optional; with it, a product without a sale price needs one. The body, or the errors. */
export function entryInput({ quantity, cost, price, reason }, needsPrice, parseAmount) {
  const errors = [], count = units(quantity), written = String(cost ?? "").trim() !== "", unitCost = written ? parseAmount(cost) : null, newSalePrice = written && needsPrice && String(price ?? "").trim() ? parseAmount(price) : null;
  if (count < 1) errors.push("Escribe una cantidad de 1 o más.");
  if (written && unitCost === null) errors.push("El costo no es válido: escribe pesos sin decimales.");
  if (written && needsPrice && newSalePrice === null) errors.push("Escribe el precio de venta: el costo se guarda junto con él.");
  if (String(reason ?? "").trim().length < 3) errors.push("El motivo es obligatorio (3 a 300 caracteres).");
  return errors.length ? { errors, body: null } : { errors, body: { type: "IN", quantity: count, reason: String(reason).trim(), ...(unitCost === null ? {} : { unitCost: unitCost.toString() }), ...(newSalePrice === null ? {} : { newSalePrice: newSalePrice.toString() }) } };
}
/** The cost before and after the entry being written, or null while there is nothing to show. */
export function entryCostMove(variant, quantity, cost, parseAmount) {
  const count = units(quantity), unitCost = String(cost ?? "").trim() ? parseAmount(cost) : null;
  if (count < 1 || unitCost === null) return null;
  return { before: variant.cost, after: averageCost(BigInt(averageBase(variant, "QUANTITY")), variant.cost === null ? null : BigInt(variant.cost), unitCost * BigInt(count), BigInt(count)).toString() };
}
