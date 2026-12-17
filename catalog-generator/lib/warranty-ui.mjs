// Inventario v2, I-6 (docs/inventory-v2-contract.md 5.2 and 9.7): warranties and claims as the sale detail shows them. Days are
// Bogotá days (YYYY-MM-DD); the server writes them at delivery.
import { bogotaToday, formatDay } from "./fiado-ui.mjs";

/** «En garantía hasta dd/mm/aaaa», «Garantía vencida» or «Sin garantía» for a line or unit of a delivered sale. */
export function warrantyLabel(warranty, today = bogotaToday()) {
  if (!warranty) return { tone: "muted", text: "Sin garantía", active: false };
  const end = String(warranty.endsOn).slice(0, 10);
  return end >= today ? { tone: "ok", text: `En garantía hasta ${formatDay(end)}`, active: true } : { tone: "out", text: `Garantía vencida (${formatDay(end)})`, active: false };
}
/** The current warranty of a line (QUANTITY) or of a unit of the line (UNIT): the latest row. */
export function warrantyOf(line, unitId = null) {
  const rows = (line.warranties ?? []).filter(row => (row.unitId ?? null) === unitId);
  return rows.at(-1) ?? null;
}
export const CLAIM_STATUS = {
  OPEN: { label: "Abierto", tone: "low" }, EXCHANGED: { label: "Cambiado", tone: "ok" }, REJECTED: { label: "Rechazado", tone: "out" },
  CLOSED: { label: "Cerrado", tone: "muted" }, IN_SERVICE: { label: "En servicio técnico", tone: "low" },
};
export const CLAIM_EVENTS = { OPENED: "Reclamo abierto", EXCHANGED: "Cambio por otro igual", REJECTED: "Reclamo rechazado", CLOSED: "Reclamo cerrado",
  SENT_TO_SERVICE: "Enviado a servicio técnico", RETURNED_FROM_SERVICE: "Volvió de servicio técnico" };

/**
 * What can be claimed in a sale: each line still out (not fully returned) of a delivered sale; a phone line, each open unit. With the
 * warranty label and whether a claim is already in progress for it. A line without a product (a repair) is not claimed here.
 */
export function claimTargets(sale, claims = [], today = bogotaToday()) {
  if (sale.status !== "DELIVERED") return [];
  const returned = new Map();
  for (const ret of sale.returns ?? []) for (const line of ret.lines) returned.set(line.saleLineId, (returned.get(line.saleLineId) ?? 0) + line.receivedQuantity);
  const busy = new Set(claims.filter(claim => claim.status === "OPEN" || claim.status === "IN_SERVICE").map(claim => `${claim.saleLineId}:${claim.unitId ?? ""}`));
  return sale.lines.filter(line => line.inventoryItemId && line.quantity - (returned.get(line.id) ?? 0) > 0).flatMap(line => {
    const open = (line.units ?? []).filter(unit => unit.releasedAt === null);
    const targets = open.length ? open.map(unit => ({ key: `${line.id}:${unit.unitId}`, saleLineId: line.id, unitId: unit.unitId, itemId: line.inventoryItemId, label: `${line.itemName} · IMEI ${unit.imei1}` }))
      : [{ key: `${line.id}:`, saleLineId: line.id, unitId: null, itemId: line.inventoryItemId, label: line.itemName }];
    return targets.map(target => ({ ...target, warranty: warrantyLabel(warrantyOf(line, target.unitId), today), busy: busy.has(target.key) }));
  });
}
/** The body of POST /sales/:id/claims, or the errors to show. Out of warranty needs the confirmation and its reason. */
export function claimBody(target, reason, confirmOut, outReason) {
  const errors = [];
  if (!target) errors.push("Elige el producto del reclamo.");
  if (String(reason ?? "").trim().length < 3) errors.push("Escribe el motivo del cliente (3 a 300 caracteres).");
  const out = target && !target.warranty.active;
  if (out && !confirmOut) errors.push("Confirma que abres el reclamo aunque la garantía no esté vigente.");
  if (out && String(outReason ?? "").trim().length < 3) errors.push("Escribe por qué lo aceptas fuera de plazo (3 a 300 caracteres).");
  if (errors.length) return { errors };
  return { errors, body: { saleLineId: target.saleLineId, ...(target.unitId ? { unitId: target.unitId } : {}), customerReason: reason.trim(),
    ...(out ? { confirmOutOfWarranty: true, outOfWarrantyReason: outReason.trim() } : {}) } };
}
