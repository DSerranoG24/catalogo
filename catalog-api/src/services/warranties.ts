// Inventario v2, I-6 (docs/inventory-v2-contract.md 5.2 and 9.7): pure rules of sold warranties. Dates are Bogotá days (YYYY-MM-DD).
import { addDays, bogotaToday } from "./receivables";

/** Start (the Bogotá day of delivery) and end (start + days) of a warranty; null with 0 days («Sin garantía»). */
export function warrantyDates(deliveredAt: Date, days: number) {
  if (!Number.isSafeInteger(days) || days <= 0) return null;
  const startsOn = bogotaToday(deliveredAt);
  return { startsOn, endsOn: addDays(startsOn, days) };
}

/** In warranty on the Bogotá day `today` when it ends that day or later. */
export const inWarranty = (endsOn: string, today: string = bogotaToday(new Date())) => endsOn >= today;

/** A Date of a DATE column (UTC midnight) as YYYY-MM-DD. */
export const dayText = (value: Date) => value.toISOString().slice(0, 10);

/** Claim status changes (the database enforces them again). */
export const CLAIM_NEXT: Record<string, string[]> = { OPEN: ["EXCHANGED", "REJECTED"], EXCHANGED: ["CLOSED"], REJECTED: ["CLOSED"] };

/** Spanish message of each warranty error (no code reaches the screen raw). */
export const WARRANTY_ERRORS: Record<string, [number, string]> = {
  CLAIM_SALE_NOT_DELIVERED: [409, "Solo se reclaman productos de una venta entregada."],
  CLAIM_LINE_NOT_FOUND: [404, "No encontramos esa línea en la venta."],
  CLAIM_LINE_RETURNED: [409, "Esa línea ya se devolvió completa: no admite reclamos."],
  CLAIM_UNIT_REQUIRED: [400, "Elige el equipo (IMEI) del reclamo."],
  CLAIM_UNIT_NOT_IN_SALE: [404, "Ese equipo no está en esta venta."],
  CLAIM_ALREADY_OPEN: [409, "Ya hay un reclamo abierto para ese producto. Resuélvelo antes de abrir otro."],
  OUT_OF_WARRANTY_CONFIRMATION_REQUIRED: [409, "La garantía está vencida o no se registró. Confirma que quieres abrir el reclamo igual y escribe el motivo."],
  CLAIM_NOT_FOUND: [404, "No encontramos ese reclamo."],
  CLAIM_NOT_OPEN: [409, "Ese reclamo ya se resolvió. Recarga la venta."],
  CLAIM_NOT_RESOLVED: [409, "Solo se cierra un reclamo resuelto (cambio o rechazo)."],
  CLAIM_VERSION_CONFLICT: [409, "El reclamo cambió. Recarga la venta antes de seguir."],
  REPLACEMENT_UNIT_REQUIRED: [400, "Elige el equipo nuevo que se entrega en cambio."],
  REPLACEMENT_UNIT_NOT_FOUND: [404, "No encontramos ese equipo en este producto."],
  REPLACEMENT_UNIT_NOT_AVAILABLE: [409, "Ese equipo ya no está disponible. Elige otro."],
  EXCHANGE_NO_STOCK: [409, "No hay unidades disponibles de ese producto para hacer el cambio. Registra una entrada o rechaza el reclamo."],
  CLAIM_UNIT_CHANGED: [409, "El equipo del reclamo ya no está en la venta (se devolvió o cambió). Recarga la venta."],
};
