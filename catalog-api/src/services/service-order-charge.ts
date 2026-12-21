import { Prisma, type ServiceOrder } from "@prisma/client";
import type { z } from "zod";
import type { advanceServiceOrderSchema, deliverServiceOrderSchema } from "../schemas/service-order.schema";
import { profitOf, SOLD, soldAtSql } from "./profit";
import { receiptRef } from "./receipt-ref";
import { dateValue, dueDateFor } from "./receivables";
import { defaultTermDays } from "./receivables.service";
import { customerCredit, ledgerWriter, netPaid, recordPayments, returnedValue, reversedIds, type PaymentMethod } from "./sale-payment";
import { settleDelivery } from "./sale.service";
import { orderCode, productsPay, ServiceOrderError } from "./service-orders";
import { writeDeliveryWarranties } from "./warranty.service";

/**
 * The money of a service order, F4-5 (docs/service-contract.md, 21). There is no second logic of money: the charge is a delivered sale with one
 * line without an item, and an advance is credit of the customer (customer_credit_entries) that names its order. While the order is open the
 * database keeps that part for it; when it ends, what was not charged is plain credit. The caller holds the money lock, the customer and the
 * order FOR UPDATE (Agents.md).
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n);
const deviceName = (order: Pick<ServiceOrder, "deviceBrandLabel" | "deviceModelLabel">) => [order.deviceBrandLabel, order.deviceModelLabel].filter(Boolean).join(" ");

/** Advances of an order that were not voided. */
async function advancesTotal(tx: Tx, order: Pick<ServiceOrder, "id" | "ownerId">) {
  const entries = await tx.customerCreditEntry.findMany({ where: { ownerId: order.ownerId, serviceOrderId: order.id }, select: { id: true, kind: true, amount: true, reversesEntryId: true } });
  const undone = reversedIds(entries);
  return sum(entries.filter(entry => entry.kind === "SERVICE_ADVANCE" && !undone.has(entry.id)).map(entry => entry.amount));
}

export async function recordAdvance(tx: Tx, order: ServiceOrder, operationId: string, advance: z.infer<typeof advanceServiceOrderSchema>["advance"]) {
  if (!order.customerId) return fail("SERVICE_ADVANCE_CUSTOMER");
  return ledgerWriter(tx, order.ownerId, operationId).credit(order.customerId, { kind: "SERVICE_ADVANCE", amount: BigInt(advance.amount), serviceOrderId: order.id, method: advance.method,
    methodNote: advance.methodNote ?? null, reference: advance.reference ?? null });
}
/** A wrong advance: the opposite entry with its reason, while the order is open. Giving money back is «Devolver dinero» of Cartera. */
export async function voidAdvance(tx: Tx, order: ServiceOrder, entryId: string, operationId: string, reason: string) {
  const entry = await tx.customerCreditEntry.findFirst({ where: { id: entryId, ownerId: order.ownerId, serviceOrderId: order.id, kind: "SERVICE_ADVANCE" } });
  if (!entry) return fail("SERVICE_ADVANCE_NOT_FOUND");
  if (await tx.customerCreditEntry.findUnique({ where: { reversesEntryId: entryId }, select: { id: true } })) fail("SERVICE_ADVANCE_VOIDED");
  await ledgerWriter(tx, order.ownerId, operationId).credit(entry.customerId, { kind: "REVERSAL", amount: entry.amount, serviceOrderId: order.id, reversesEntryId: entryId, reason });
}

/**
 * The sale of an order that is DELIVERED already in this transaction (so its advances are not reserved any more). The price is the total of the
 * order and the cost, its internal costs; nothing of this comes from the request. First the advances, then the payments, and only with the
 * setting on and a customer may a balance stay as fiado. Without anything to charge there is no sale.
 *
 * F4-6: each product charged is a line of its own, with the price, the cut and the cost agreed the day it was added; its stock left with the order,
 * so the sale moves none. The line of the service does not carry that cost, and it is not there if the service is worth 0.
 */
export async function chargeOrder(tx: Tx, order: ServiceOrder, input: Omit<z.infer<typeof deliverServiceOrderSchema>, "expectedVersion">, draftId?: string) {
  const { ownerId } = order, costs = await tx.serviceOrderCost.findMany({ where: { orderId: order.id, ownerId, restockedAt: null }, include: { item: { select: { name: true, sku: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const products = costs.filter(cost => cost.billing === "CHARGED"), service = order.total!, total = service + productsPay(products), payments = input.payments ?? [], extra = input.customerCreditAmount === undefined ? 0n : BigInt(input.customerCreditAmount);
  if (total === 0n && (payments.length || extra > 0n || input.creditAmount !== undefined)) fail("SERVICE_NOTHING_TO_CHARGE");
  if (service === 0n && !products.length) return null;
  if (input.creditAmount !== undefined) {
    if (!order.customerId) fail("CUSTOMER_REQUIRED_FOR_CREDIT");
    if (!(await tx.serviceSettings.findUnique({ where: { ownerId }, select: { allowCredit: true } }))?.allowCredit) fail("SERVICE_CREDIT_DISABLED");
  }
  const customer = order.customerId ? await tx.customer.findFirstOrThrow({ where: { id: order.customerId, ownerId }, select: { fullName: true, phone: true, email: true } }) : null;
  const termDays = input.paymentTermDays ?? await defaultTermDays(tx, ownerId), deliveredAt = order.deliveredAt!, code = orderCode(order.number), device = deviceName(order);
  const cut = sum(products.map(row => row.unitDiscount * BigInt(row.quantity!)));
  // F4-7: the draft of Vender becomes this sale (DRAFT → DELIVERED); its lines were taken out and are the ones of the order now.
  const data = {
    status: "DELIVERED" as const, subtotal: total + cut, discountTotal: cut, total, confirmedAt: deliveredAt, deliveredAt, paymentMode: "TRACKED" as const, paymentTermDays: termDays, paymentDueDate: dateValue(dueDateFor(deliveredAt, termDays)),
    ...(customer ? { customerId: order.customerId, customerNameSnapshot: customer.fullName, customerPhoneSnapshot: customer.phone, customerEmailSnapshot: customer.email, customerName: customer.fullName, customerPhone: customer.phone }
      : draftId ? { customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null, customerName: null, customerPhone: null } : {}),
    lines: { create: [
      ...(service > 0n ? [{ serviceOrderId: order.id, quantity: 1, itemName: `Servicio técnico ${code}${device ? ` · ${device}` : ""}`, sku: code, unitPrice: service, unitCost: sum(costs.filter(cost => cost.billing !== "CHARGED").map(cost => cost.amount ?? 0n)), unitDiscount: 0n, lineTotal: service, commercialTermsVersion: 0 }] : []),
      ...products.map(row => ({ serviceCostId: row.id, inventoryItemId: row.itemId, quantity: row.quantity!, itemName: row.item!.name, sku: row.item!.sku, unitPrice: row.unitPrice!, unitCost: row.unitCost, unitDiscount: row.unitDiscount,
        lineTotal: (row.unitPrice! - row.unitDiscount) * BigInt(row.quantity!), commercialTermsVersion: row.termsVersion!, offerApplied: row.offerApplied, discountReason: row.discountReason, discountReasonCode: row.discountReasonCode })),
    ] },
  };
  const sale = draftId ? await tx.sale.update({ where: { id: draftId }, data: { ...data, version: { increment: 1 } } }) : await tx.sale.create({ data: { ...data, userId: ownerId, version: 1 } });
  // The operation of the sale: Cartera tells with it what was paid at the delivery from what was paid later.
  await tx.saleOperation.create({ data: { id: input.operationId, saleId: sale.id, userId: ownerId, type: "DELIVER", requestId: input.requestId ?? input.operationId, expectedSaleVersion: null, requestHash: "0".repeat(64), status: "SUCCEEDED", completedAt: deliveredAt,
    responseSnapshot: receiptRef({ saleId: sale.id, status: sale.status, version: sale.version, payments: true }) as Prisma.InputJsonObject } });
  const ledger = ledgerWriter(tx, ownerId, input.operationId), advances = await advancesTotal(tx, order), applied = advances < total ? advances : total;
  if (applied > 0n) await recordPayments(tx, ledger, ownerId, sale.id, [], applied.toString());
  await recordPayments(tx, ledger, ownerId, sale.id, payments, extra > 0n ? extra.toString() : undefined);
  await settleDelivery(tx, ownerId, sale.id, input);
  // The products have the warranty of Inventario, as in any sale. The one of the service is the order's.
  if (products.length) await writeDeliveryWarranties(tx, ownerId, sale.id, deliveredAt);
  return sale.id;
}

const METHODS: Record<PaymentMethod, string> = { CASH: "Efectivo", NEQUI: "Nequi", DAVIPLATA: "Daviplata", BANK_TRANSFER: "Transferencia", CARD: "Tarjeta", OTHER: "Otro" };
export const methodLabel = (method: string | null, note?: string | null) => method === "OTHER" && note ? note : METHODS[method as PaymentMethod] ?? "Pago";

/** Advances, charge and free credit of an order, as they are now. */
export async function moneyView(tx: Tx, order: Pick<ServiceOrder, "id" | "ownerId" | "customerId" | "total">) {
  const { ownerId } = order;
  const rows = await tx.customerCreditEntry.findMany({ where: { ownerId, serviceOrderId: order.id }, orderBy: [{ createdAt: "asc" }, { position: "asc" }, { id: "asc" }] });
  const undone = new Map(rows.flatMap(row => row.reversesEntryId ? [[row.reversesEntryId, row] as const] : []));
  const entries = rows.filter(row => row.kind === "SERVICE_ADVANCE").map(row => ({ id: row.id, amount: row.amount.toString(), method: row.method, methodNote: row.methodNote, reference: row.reference, createdAt: row.createdAt.toISOString(),
    voided: undone.has(row.id), voidReason: undone.get(row.id)?.reason ?? null }));
  const total = sum(entries.filter(entry => !entry.voided).map(entry => BigInt(entry.amount)));
  const line = await tx.saleLine.findFirst({ where: { OR: [{ serviceOrderId: order.id }, { serviceCost: { orderId: order.id } }] }, select: { saleId: true } });
  const sale = line && await tx.sale.findFirst({ where: { id: line.saleId, userId: ownerId }, include: { lines: true, returns: { include: { lines: true } }, paymentEntries: { orderBy: [{ createdAt: "asc" }, { position: "asc" }, { id: "asc" }], include: { receipt: { select: { method: true, methodNote: true } } } } } });
  let charge = null;
  if (sale) {
    const voided = reversedIds(sale.paymentEntries), paid = netPaid(sale.paymentEntries), returned = returnedValue(sale.lines, sale.returns), owed = (sale.status === "RETURNED" ? 0n : sale.total - returned) - paid;
    let fromAdvances = total < sale.total ? total : sale.total;
    const payments = sale.paymentEntries.filter(entry => ["PAYMENT", "CREDIT_USE", "RECEIPT_ALLOCATION"].includes(entry.kind) && !voided.has(entry.id)).map(entry => {
      // The first use of credit of the delivery is the one of the advances (chargeOrder).
      const advance = entry.kind === "CREDIT_USE" && fromAdvances > 0n && entry.amount === fromAdvances;
      if (advance) fromAdvances = 0n;
      const method = entry.method ?? entry.receipt?.method ?? null, note = entry.methodNote ?? entry.receipt?.methodNote ?? null;
      return { label: advance ? "Abonos anteriores" : entry.kind === "CREDIT_USE" ? "Saldo a favor" : methodLabel(method, note), kind: advance ? "ADVANCE" as const : entry.kind, method, amount: entry.amount.toString(), createdAt: entry.createdAt.toISOString() };
    });
    charge = { saleId: sale.id, status: sale.status, total: sale.total.toString(), paid: paid.toString(), balance: (owed > 0n ? owed : 0n).toString(), returned: returned.toString(), dueDate: sale.paymentDueDate?.toISOString().slice(0, 10) ?? null, payments };
  }
  return { advances: { total: total.toString(), entries }, charge, availableCredit: order.customerId ? (await customerCredit(tx, ownerId, order.customerId)).available.toString() : null };
}

/**
 * Internal costs of the orders that ended without a charge (contract 16.3): cancelled, abandoned (F4-6), or delivered for $0 (rejected or not
 * repairable without a diagnosis, warranty). A product charged has its cost in its own line. They lower the profit the day the order ended. Inicio and «Ganancia del mes» read the same rows. `at` is UTC wall time.
 */
export const unchargedCostsSql = (ownerId: string) => Prisma.sql`SELECT coalesce(o."cancelledAt", o."deliveredAt", o."abandonedAt") AS at, c.amount
  FROM service_orders o JOIN service_order_costs c ON c."orderId" = o.id AND c."restockedAt" IS NULL
  WHERE o."ownerId" = ${ownerId} AND o.status IN ('CANCELLED', 'DELIVERED', 'ABANDONED') AND NOT EXISTS (SELECT 1 FROM "SaleLine" x WHERE x."serviceOrderId" = o.id OR x."serviceCostId" = c.id)`;
/** A charge with a cost that nobody wrote: a part, a product included or what a colleague charged. */
export const withoutCostSql = Prisma.sql`EXISTS (SELECT 1 FROM service_order_costs c WHERE c."orderId" = l."serviceOrderId" AND c."restockedAt" IS NULL AND c.amount IS NULL AND c.billing IS DISTINCT FROM 'CHARGED')`;

/** «Ganancia del mes» of the workshop, with the rules of Inicio: what was charged since the 1st (Bogotá), less what was returned and the internal costs. F4-6: with the products that the orders charged; one that comes back to the stock takes its cost with it. */
export async function monthProfit(tx: Pick<Tx, "$queryRaw">, ownerId: string) {
  const [row] = await tx.$queryRaw<{ charged: string; cost: string; returned: string; uncharged: string; withoutCost: number }[]>(Prisma.sql`
    WITH b AS (SELECT (date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota') AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC' AS since),
    charged AS (SELECT coalesce(sum(l."lineTotal"::numeric), 0) AS amount, coalesce(sum(l."unitCost"::numeric * l.quantity), 0) AS cost, (count(DISTINCT s.id) FILTER (WHERE l."unitCost" IS NULL OR ${withoutCostSql}))::int AS missing
      FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" CROSS JOIN b WHERE s."userId" = ${ownerId} AND (l."serviceOrderId" IS NOT NULL OR l."serviceCostId" IS NOT NULL) AND s.status IN ${SOLD} AND ${soldAtSql()} >= b.since),
    returned AS (SELECT coalesce(sum((l."unitPrice" - l."unitDiscount")::numeric * rl."receivedQuantity"), 0) AS amount, coalesce(sum(coalesce(l."unitCost", 0)::numeric * rl."resellableQuantity"), 0) AS cost
      FROM "SaleReturn" r JOIN "SaleReturnLine" rl ON rl."returnId" = r.id JOIN "SaleLine" l ON l.id = rl."saleLineId" CROSS JOIN b WHERE r."userId" = ${ownerId} AND (l."serviceOrderId" IS NOT NULL OR l."serviceCostId" IS NOT NULL) AND r."createdAt" >= b.since),
    uncharged AS (SELECT coalesce(sum(u.amount::numeric), 0) AS amount, (count(*) FILTER (WHERE u.amount IS NULL))::int AS missing FROM (${unchargedCostsSql(ownerId)}) u CROSS JOIN b WHERE u.at >= b.since)
    SELECT c.amount::text AS charged, (c.cost - r.cost)::text AS cost, r.amount::text AS returned, u.amount::text AS uncharged, c.missing + u.missing AS "withoutCost" FROM charged c, returned r, uncharged u`);
  const { charged, cost, returned, uncharged, withoutCost } = row!;
  // R2b: the gross profit of Inicio. The expenses of the business are not of the workshop.
  const { gross } = profitOf({ sales: BigInt(charged) - BigInt(returned), cost: BigInt(cost) + BigInt(uncharged), expenses: null });
  return { charged, returned, costs: cost, unchargedCosts: uncharged, profit: gross.toString(), withoutCost };
}
