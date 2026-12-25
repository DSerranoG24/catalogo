import type { Prisma, ServiceOrder } from "@prisma/client";
import { authorIn } from "../config/business-context";
import { planEstimate, ServiceOrderError, type EstimateInput } from "./service-orders";

/**
 * F4-8 (docs/service-contract.md, 24): the estimated value of a repair. It is information for the customer: it is not the diagnosis nor the quote, and it
 * creates no debt nor sale. Every value is a row that never changes, with who wrote it and, from the second one on, why. The caller holds the order.
 */
type Tx = Prisma.TransactionClient;

const lastEstimate = (tx: Tx, orderId: string) => tx.serviceOrderEstimate.findFirst({ where: { orderId }, orderBy: { position: "desc" }, select: { position: true, amount: true, note: true } });

export async function writeEstimate(tx: Tx, order: ServiceOrder, operationId: string, input: EstimateInput) {
  const last = await lastEstimate(tx, order.id), next = planEstimate(order, last, input);
  return tx.serviceOrderEstimate.create({ data: { ...next, kind: "ESTIMATE", position: (last?.position ?? 0) + 1, ownerId: order.ownerId, orderId: order.id, operationId, actorId: authorIn(order.ownerId) } });
}

/** The order is DELIVERED already in this transaction. For more than the last estimate the customer had to say yes, and that stays written; for the same or less nothing is asked. */
export async function approveFinalValue(tx: Tx, order: ServiceOrder, total: bigint, operationId: string, confirmed: boolean) {
  const last = await lastEstimate(tx, order.id);
  if (!last || total <= last.amount) return;
  if (!confirmed) throw new ServiceOrderError("SERVICE_ESTIMATE_APPROVAL", { estimate: last.amount.toString(), total: total.toString() });
  await tx.serviceOrderEstimate.create({ data: { kind: "FINAL_APPROVED", amount: total, position: last.position + 1, ownerId: order.ownerId, orderId: order.id, operationId, actorId: authorIn(order.ownerId) } });
}
