import type { Prisma, ServiceOrder } from "@prisma/client";
import type { CreateServiceOrder } from "../schemas/service-order.schema";
import { lockUnits, moveUnit } from "../repositories/inventory-units";
import { bogotaToday } from "./receivables";
import { orderCode, ServiceOrderError } from "./service-orders";
import { dayText, inWarranty } from "./warranties";
import { claimEvent, exchangeClaim, lockClaim, lockSale, rejectClaim, WarrantyError } from "./warranty.service";
import { authorIn } from "../config/business-context";

/**
 * Orders of warranty, F4-6 (docs/service-contract.md, D7 and 22.3). They charge nothing: what they use is a cost. One comes from
 *
 * - a repair already delivered (`originOrderId`), in its days or, outside them, with the reason of the owner; or
 * - a claim on a product that was sold (`claimId`, I-6): the claim is IN_SERVICE while the order is open, and its phone too. When the order ends
 *   the claim always leaves that status: repaired, closed; without repair, the owner says in the same delivery if it is exchanged, refused or
 *   decided later; cancelled, open again as it was.
 *
 * Locks (Agents.md): customer → sale → claim → order → item → unit. The caller has the first one, of the account.
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
type CreateWarranty = Extract<CreateServiceOrder, { type: "WARRANTY" }>;
export type ClaimDecision = { decision: "EXCHANGE"; replacementUnitId?: string; reason?: string | null } | { decision: "REJECT"; reason: string } | { decision: "LATER" };

/** What the new order copies from where it comes. The customer is already locked. */
export async function warrantySource(tx: Tx, ownerId: string, input: CreateWarranty) {
  if (input.originOrderId) {
    await tx.$queryRaw`SELECT id FROM service_orders WHERE id = ${input.originOrderId} AND "ownerId" = ${ownerId} FOR UPDATE`;
    const origin = await tx.serviceOrder.findFirst({ where: { id: input.originOrderId, ownerId } });
    if (!origin) return fail("SERVICE_ORDER_NOT_FOUND");
    if (origin.status !== "DELIVERED" || origin.outcome !== "REPAIRED") fail("SERVICE_WARRANTY_ORIGIN");
    const open = await tx.serviceOrder.findFirst({ where: { ownerId, originOrderId: origin.id, type: "WARRANTY", status: { notIn: ["DELIVERED", "ABANDONED", "CANCELLED"] } }, select: { id: true, number: true } });
    if (open) fail("SERVICE_WARRANTY_OPEN", { orderId: open.id }, `Esa reparación ya tiene una garantía abierta: ${orderCode(open.number)}.`);
    const endsOn = origin.warrantyEndsOn && dayText(origin.warrantyEndsOn), covered = endsOn !== null && inWarranty(endsOn, bogotaToday(new Date()));
    if (!covered && !(input.confirmOutOfWarranty && input.outOfWarrantyReason)) fail("SERVICE_OUT_OF_WARRANTY", { endsOn });
    const { deviceBrandId, deviceBrandLabel, deviceModelId, deviceModelLabel, deviceColor, deviceImei, deviceSerial } = origin;
    return { data: { originOrderId: origin.id, outOfWarranty: !covered, outOfWarrantyReason: covered ? null : input.outOfWarrantyReason!, deviceBrandId, deviceBrandLabel, deviceModelId, deviceModelLabel, deviceColor, deviceImei, deviceSerial } };
  }
  const found = await tx.warrantyClaim.findFirst({ where: { id: input.claimId!, ownerId }, select: { saleId: true } });
  if (!found) throw new WarrantyError("CLAIM_NOT_FOUND");
  const sale = await lockSale(tx, ownerId, found.saleId), claim = await lockClaim(tx, ownerId, found.saleId, input.claimId!, input.expectedClaimVersion);
  if (claim.status !== "OPEN") throw new WarrantyError("CLAIM_NOT_OPEN");
  const line = sale.lines.find(row => row.id === claim.saleLineId)!;
  if (line.quantity <= line.returns.reduce((total, row) => total + row.receivedQuantity, 0)) throw new WarrantyError("CLAIM_LINE_RETURNED");
  const unit = claim.unitId ? await tx.inventoryUnit.findFirstOrThrow({ where: { id: claim.unitId, ownerId } }) : null;
  return { data: { warrantyClaimId: claim.id, deviceImei: unit?.imei1 ?? null, deviceSerial: unit?.serial ?? null }, claim };
}

const lockUnit = async (tx: Tx, ownerId: string, itemId: string, unitId: string) => {
  await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${itemId} AND "userId" = ${ownerId} FOR UPDATE`;
  return (await lockUnits(tx, ownerId, [unitId])).get(unitId)!;
};
/** OPEN → IN_SERVICE, with its phone. In the transaction that creates the order. */
export async function claimToWorkshop(tx: Tx, order: ServiceOrder, claim: NonNullable<Awaited<ReturnType<typeof lockClaim>>>, operationId: string) {
  const { ownerId } = order, reason = `Enviado a servicio técnico (${orderCode(order.number)})`;
  await tx.warrantyClaim.update({ where: { id: claim.id }, data: { status: "IN_SERVICE" } });
  await claimEvent(tx, ownerId, claim.id, claim.version + 1, "SENT_TO_SERVICE", "OPEN", "IN_SERVICE", reason, operationId);
  if (!claim.unitId) return;
  const unit = await lockUnit(tx, ownerId, claim.itemId, claim.unitId);
  if (unit.status !== "SOLD") throw new WarrantyError("CLAIM_UNIT_CHANGED");
  await moveUnit(tx, ownerId, unit, "IN_SERVICE", { action: "SEND_TO_SERVICE", reason, operationId, saleId: claim.saleId, actorId: authorIn(ownerId) });
}

/** The sale and the claim of an order, FOR UPDATE, before the order. Null in any other order. */
export async function lockOrderClaim(tx: Tx, ownerId: string, claimId: string | null) {
  if (!claimId) return null;
  const { saleId } = await tx.warrantyClaim.findFirstOrThrow({ where: { id: claimId, ownerId }, select: { saleId: true } });
  return { sale: await lockSale(tx, ownerId, saleId), claim: await lockClaim(tx, ownerId, saleId, claimId) };
}
type Locked = Awaited<ReturnType<typeof lockOrderClaim>>;

/** IN_SERVICE → CLOSED (it was solved in the workshop) or OPEN (it has to be solved another way). The phone is the customer's again: SOLD. */
async function leaveWorkshop(tx: Tx, order: ServiceOrder, locked: NonNullable<Locked>, to: "CLOSED" | "OPEN", reason: string, operationId: string) {
  const { claim } = locked, { ownerId } = order, now = new Date();
  if (claim.unitId) {
    const unit = await lockUnit(tx, ownerId, claim.itemId, claim.unitId);
    if (unit.status === "IN_SERVICE") await moveUnit(tx, ownerId, unit, "SOLD", { action: "RETURN_FROM_SERVICE", reason, operationId, saleId: claim.saleId, actorId: authorIn(ownerId) });
  }
  const after = await tx.warrantyClaim.update({ where: { id: claim.id }, data: to === "CLOSED" ? { status: "CLOSED", resolutionReason: reason, resolvedById: authorIn(ownerId), resolvedAt: now, closedAt: now } : { status: "OPEN" } });
  await claimEvent(tx, ownerId, claim.id, after.version, to === "CLOSED" ? "CLOSED" : "RETURNED_FROM_SERVICE", "IN_SERVICE", to, reason, operationId);
  return after;
}

/** At the end of the order, in its transaction. Without a claim there is nothing to do. */
export async function endClaim(tx: Tx, order: ServiceOrder, locked: Locked, operationId: string, decision?: ClaimDecision) {
  if (!locked || locked.claim.status !== "IN_SERVICE") return;
  const code = orderCode(order.number);
  if (order.status === "CANCELLED") { await leaveWorkshop(tx, order, locked, "OPEN", `Orden cancelada (${code})`, operationId); return; }
  if (order.status === "ABANDONED") { await leaveWorkshop(tx, order, locked, "CLOSED", `El cliente no recogió el equipo (${code})`, operationId); return; }
  if (order.outcome === "REPAIRED") { if (decision) fail("SERVICE_CLAIM_REPAIRED"); await leaveWorkshop(tx, order, locked, "CLOSED", `Reparado y devuelto (${code})`, operationId); return; }
  if (!decision) return fail("SERVICE_CLAIM_DECISION");
  const open = await leaveWorkshop(tx, order, locked, "OPEN", `Sin arreglo en el taller (${code})`, operationId);
  if (decision.decision === "EXCHANGE") await exchangeClaim(tx, order.ownerId, locked.sale, open, { operationId, replacementUnitId: decision.replacementUnitId, reason: decision.reason ?? undefined });
  if (decision.decision === "REJECT") await rejectClaim(tx, order.ownerId, open, { operationId, reason: decision.reason });
}

/** What the detail, the list and the receipts say of where a warranty comes from. */
export const warrantyInclude = {
  originOrder: { select: { id: true, number: true, warrantyEndsOn: true } },
  warrantyClaim: { select: { id: true, saleId: true, status: true, version: true, unitId: true, itemId: true, customerReason: true, saleLine: { select: { itemName: true } } } },
} satisfies Prisma.ServiceOrderInclude;
