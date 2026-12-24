import type { Prisma, ServiceOrder } from "@prisma/client";
import { bogotaToday } from "./receivables";
import { ServiceOrderError } from "./service-orders";
import { authorIn } from "../config/business-context";

/**
 * A device at a colleague, F4-6 (docs/service-contract.md, D4 and 22.2): one row of service_order_costs from the day it goes to the day it comes back,
 * with what they charged, which is an internal cost. `amount` null: not known yet; the profit says it is incomplete until it is written.
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
const MARGIN = 300_000; // Five minutes for a clock that is not exact.
const cop = (value: bigint) => `$ ${value.toLocaleString("es-CO")}`;

function past(value: string | undefined, from: Date, code: string) {
  const now = new Date(), at = value ? new Date(value) : now;
  if (at.getTime() > now.getTime() + MARGIN || bogotaToday(at) < bogotaToday(from)) fail(code);
  return at;
}
export const sendToColleague = (tx: Tx, order: ServiceOrder, input: { name: string; note?: string | null; sentAt?: string }) =>
  tx.serviceOrderCost.create({ data: { ownerId: order.ownerId, orderId: order.id, kind: "COLLEAGUE", colleagueName: input.name, colleagueNote: input.note ?? null, sentAt: past(input.sentAt, order.createdAt, "SERVICE_COLLEAGUE_DATE"), createdById: authorIn(order.ownerId) } });

export async function backFromColleague(tx: Tx, order: ServiceOrder, input: { amount?: bigint | null; returnedAt?: string }) {
  const cost = await tx.serviceOrderCost.findFirst({ where: { orderId: order.id, ownerId: order.ownerId, kind: "COLLEAGUE", returnedAt: null }, orderBy: { createdAt: "desc" } });
  if (!cost) return fail("SERVICE_COLLEAGUE_NOT_FOUND");
  const at = past(input.returnedAt, cost.sentAt!, "SERVICE_COLLEAGUE_DATE");
  await tx.serviceOrderCost.update({ where: { id: cost.id }, data: { returnedAt: at < cost.sentAt! ? cost.sentAt! : at, amount: input.amount ?? null } });
}
/** What they charged, written wrong or not known until now. The history keeps both figures. */
export async function correctColleagueCost(tx: Tx, order: ServiceOrder, costId: string, input: { amount: bigint; reason?: string | null }) {
  const cost = await tx.serviceOrderCost.findFirst({ where: { id: costId, orderId: order.id, ownerId: order.ownerId, kind: "COLLEAGUE" } });
  if (!cost) return fail("SERVICE_COLLEAGUE_NOT_FOUND");
  if (!cost.returnedAt) fail("SERVICE_COLLEAGUE_FIRST");
  if (cost.amount === input.amount) fail("SERVICE_COLLEAGUE_COST_SAME");
  if (cost.amount !== null && !input.reason) fail("SERVICE_COLLEAGUE_REASON");
  await tx.serviceOrderCost.update({ where: { id: cost.id }, data: { amount: input.amount } });
  return `${cost.amount === null ? `Cobró ${cop(input.amount)}` : `De ${cop(cost.amount)} a ${cop(input.amount)}`}${input.reason ? `: ${input.reason}` : ""}`.slice(0, 300);
}
