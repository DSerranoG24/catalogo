import { saleIdFrom } from "./sale-detail-ui.mjs";

// Pedidos › «Convertir a venta» (F2a-4): one operationId per conversion intention, kept across every retry until a
// definitive answer, and errors in plain words (never the raw code).

export const ALREADY_CONVERTED = "Este pedido ya se convirtió en venta";
export const HISTORY_PATH = "/dashboard/ventas/historial";
export const saleHref = saleId => `${HISTORY_PATH}?venta=${saleId}`;

/** Keys of unresolved conversions, one per order and intention (mode, price acceptance). */
export class ConversionKeys {
  #keys = new Map();
  keyFor(fingerprint, newId) {
    if (!this.#keys.has(fingerprint)) this.#keys.set(fingerprint, newId());
    return this.#keys.get(fingerprint);
  }
  complete(fingerprint) { this.#keys.delete(fingerprint); }
}

/**
 * The server answered about this operation: a success or a 4xx business error. No connection, 5xx, 401 (the request
 * may not have been read), 408 and 429 are not definitive: the next attempt reuses the operationId, so a sale created
 * behind a lost response is returned instead of being created again.
 */
export function isDefinitiveFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  return status !== null && status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}

const RETRY = "Reintenta: se enviará la misma operación y no se duplicará la venta.";
const MESSAGES = {
  PART_NOT_SELLABLE: "Un producto del pedido es ahora un repuesto y no se vende suelto. Pásalo de nuevo a Inventario para vender este pedido. No se creó la venta.",
  VARIANT_ARCHIVED: "Un producto del pedido se quitó del inventario (variante archivada). Reactívalo en «Variantes quitadas» de su producto para vender este pedido. No se creó la venta.",
  STOCK_INSUFFICIENT: "No hay existencias suficientes para confirmar esta venta. Puedes convertirla como borrador o corregir el inventario.",
  ORDER_ITEM_NOT_INVENTORY: "Uno o más productos del pedido no están vinculados al inventario.",
  PRICE_REQUIRED: "Un producto del pedido no tiene precio configurado en Inventario.",
  ORDER_STATUS_NOT_CONVERTIBLE: "Este pedido ya no se puede convertir por su estado actual.",
  ORDER_CONVERSION_DELIVERY_REMOVED: "Un pedido ya no se convierte y entrega en un paso. Conviértelo en venta confirmada y cóbrala y entrégala desde Historial.",
  ORDER_BUYER_PHONE_TOO_LONG: "El teléfono del pedido es demasiado largo para la venta. No se creó la venta.",
  IDEMPOTENCY_CONFLICT: "La solicitud ya fue procesada con datos diferentes. Actualiza los pedidos antes de reintentar.",
  ORDER_NOT_FOUND: "No encontramos este pedido. Actualiza los pedidos.",
  CUSTOMER_NOT_FOUND: "El cliente elegido ya no está disponible.",
  CUSTOMER_ARCHIVED: "El cliente elegido está archivado.",
};

/**
 * What the panel shows for a failed conversion:
 * - alreadyConverted: the message, and the sale to open when the API sent its saleId (older APIs do not: link to Historial);
 * - priceConfirmation: the prices of today are not the ones of the order; the sale keeps the ones of the order (D17). `lines` has
 *   both prices of each product (empty with an API before C-5);
 * - message: plain words, with a retry hint when the answer was not definitive.
 */
export function conversionFailure(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  const code = typeof error?.code === "string" ? error.code : null;
  if (code === "ORDER_ALREADY_CONVERTED") {
    const details = typeof error?.details === "object" && error.details !== null ? error.details : {};
    return { kind: "alreadyConverted", message: ALREADY_CONVERTED, saleId: saleIdFrom(details.saleId) };
  }
  if (code === "PRICE_DIFFERENCE_REQUIRES_CONFIRMATION") {
    const amount = value => typeof value === "string" && /^\d+$/.test(value);
    return { kind: "priceConfirmation", lines: (Array.isArray(error?.details?.lines) ? error.details.lines : []).filter(line => typeof line?.productName === "string" && amount(line.orderPrice) && amount(line.currentPrice))
      .map(line => ({ productName: line.productName, orderPrice: line.orderPrice, currentPrice: line.currentPrice })) };
  }
  // I-5b: a phone of the order needs its unit (IMEI): the panel asks for them and sends again; one taken meanwhile asks again.
  const details = typeof error?.details === "object" && error.details !== null ? error.details : {};
  if (code === "UNITS_REQUIRED" && Array.isArray(details.lines)) return { kind: "unitsRequired", lines: details.lines.filter(line => typeof line?.inventoryItemId === "string" && Number.isSafeInteger(line?.quantity)).map(line => ({ inventoryItemId: line.inventoryItemId, quantity: line.quantity })) };
  if (code === "UNIT_NOT_AVAILABLE") return { kind: "unitTaken", message: "Uno de los equipos elegidos ya no está disponible: otra venta lo tomó. Elige otro.", unitIds: Array.isArray(details.unitIds) ? details.unitIds.filter(id => typeof id === "string") : [] };
  if (status === null) return { kind: "message", message: `No se pudo conectar con el servidor. ${RETRY}` };
  if (status === 401) return { kind: "message", message: "Tu sesión expiró. Inicia sesión de nuevo para convertir el pedido." };
  if (code && MESSAGES[code]) return { kind: "message", message: MESSAGES[code] };
  if (status >= 500 || status === 408 || status === 429) return { kind: "message", message: `El servidor no pudo convertir el pedido. ${RETRY}` };
  return { kind: "message", message: "No se pudo convertir el pedido." };
}

/**
 * Sends one conversion. `send(path, body)` resolves with the API reply or throws its error (ApiError has status, code
 * and details). A new requestId on every transmission; the operationId only changes after a definitive answer.
 */
export async function convertOrder({ keys, send, orderId, mode, acceptPriceDifference, units, newId = () => crypto.randomUUID() }) {
  // A confirmed conversion records its payments: an advance of 0 (F2a-3c); it is charged in the sale's detail.
  // I-5b: with the phones chosen for its UNIT lines (only when confirming); they are part of the intention.
  const intent = { mode, acceptPriceDifference, ...(mode === "CONFIRMED" ? { payments: [] } : {}), ...(mode === "CONFIRMED" && units?.length ? { units } : {}) };
  const fingerprint = JSON.stringify({ orderId, ...intent });
  const operationId = keys.keyFor(fingerprint, newId);
  try {
    const reply = await send(`/orders/${orderId}/convert-to-sale`, { operationId, requestId: newId(), ...intent });
    keys.complete(fingerprint);
    return { ok: true, sale: reply.sale, idempotent: reply.idempotent === true };
  } catch (error) {
    if (isDefinitiveFailure(error)) keys.complete(fingerprint);
    return { ok: false, failure: conversionFailure(error) };
  }
}
