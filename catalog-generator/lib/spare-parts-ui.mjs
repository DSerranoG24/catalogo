// Repuestos F4-3 (docs/service-contract.md, 19): pure rules of the section. The same products of Inventario with `internalUse`: they are used in
// service orders, have no sale price and are never in Vender nor in the store. The server decides; these only put it in words.
import { shortPesos } from "./inventory-v2-ui.mjs";

/** An API before F4-3 refuses the section (400): the page says it is not available yet instead of showing the products of Inventario. */
export const sectionUnavailable = error => error?.status === 400 && error?.code === "INVALID_INVENTORY_QUERY";

/** «$ 95.000», «$ 80.000 – $ 95.000» or «Sin costo»: what a part costs, in the place of the price of a product. */
export function costRange(product) {
  const costs = product.variants.filter(variant => variant.cost !== null).map(variant => BigInt(variant.cost));
  if (!costs.length) return "Sin costo";
  const low = costs.reduce((a, b) => a < b ? a : b), high = costs.reduce((a, b) => a > b ? a : b);
  return low === high ? shortPesos(low.toString()) : `${shortPesos(low.toString())} – ${shortPesos(high.toString())}`;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const number = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
/** What «Pasar a Repuestos» (or back to Inventario) changes, with what the server counted: one sentence each. */
export function moveNotice(impact, toParts) {
  const sales = number(impact?.sales), drafts = number(impact?.drafts), orders = number(impact?.pendingOrders), services = number(impact?.serviceOrders), withoutPrice = number(impact?.withoutPrice);
  if (toParts) return [
    sales && `Está en ${count(sales, "venta", "ventas")}: el historial se conserva, pero ya no se podrá vender suelto.`,
    drafts && `Está en ${count(drafts, "venta en curso", "ventas en curso")} sin confirmar: quítalo de ahí para poder ${drafts === 1 ? "confirmarla" : "confirmarlas"}.`,
    orders && `Está en ${count(orders, "pedido pendiente", "pedidos pendientes")} de la tienda: no se ${orders === 1 ? "podrá" : "podrán"} convertir en venta.`,
  ].filter(Boolean);
  return [
    sales && `Está en ${count(sales, "venta", "ventas")} de antes: el historial se conserva y se podrá vender de nuevo.`,
    services && `Se usó en ${count(services, "orden de servicio", "órdenes de servicio")}: esos costos se conservan, pero ya no se podrá usar en otras.`,
    withoutPrice && `${count(withoutPrice, "variante no tiene", "variantes no tienen")} precio de venta: escríbelo antes de vender.`,
  ].filter(Boolean);
}

/** «Entrada» of a part: how many came in and what each one cost (0 is a cost) → the body, or the errors. */
export function partEntryInput({ quantity, cost, reason }, parseAmount) {
  const errors = [], units = /^\d{1,9}$/.test(String(quantity ?? "").trim()) ? Number(String(quantity).trim()) : 0, unitCost = String(cost ?? "").trim() ? parseAmount(cost) : null;
  if (units < 1) errors.push("Escribe una cantidad de 1 o más.");
  if (unitCost === null) errors.push("Escribe cuánto costó cada uno (puede ser 0).");
  if (String(reason ?? "").trim().length < 3) errors.push("El motivo es obligatorio (3 a 300 caracteres).");
  return errors.length ? { errors, body: null } : { errors, body: { quantity: units, unitCost: unitCost.toString(), reason: String(reason).trim() } };
}
