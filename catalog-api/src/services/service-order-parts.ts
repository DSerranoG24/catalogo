import { Prisma, type ServiceOrder } from "@prisma/client";
import { searchCondition } from "../repositories/inventory-v2.repository";
import { compatibleModelsFor, variantsOfModel } from "../repositories/item-compatibilities.repository";
import { compatibleView } from "./item-compatibilities";
import { customerPays, orderCode, productsPay, ServiceOrderError, servicePays } from "./service-orders";
import { ONLY_PARTS, sectionSql } from "./spare-parts";
import { authorIn } from "../config/business-context";

/**
 * Spare parts of a service order, F4-3 (docs/service-contract.md, 19). Each use is a row of service_order_costs with the cost of that day and one
 * OUT linked to it. The row is never edited: a part that was not installed comes back with the opposite movement, and the row only gets the mark
 * of its return (`restockedAt`), which takes it out of the costs. The caller holds the money lock and the order FOR UPDATE.
 * F4-6: the products of the inventory that go with the order (service-order-products.ts) move and are settled with the same functions.
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
const COST_MAX = 1_000_000_000_000n;
export const PART_OPTIONS_MAX = 30;
export type PartDecision = { costId: string; decision: "RETURN" | "INSTALLED" };

export async function moveStock(tx: Tx, order: ServiceOrder, cost: { id: string; itemId: string; quantity: number; kind?: string }, type: "IN" | "OUT", key: string, reason: string) {
  const [item] = await tx.$queryRaw<{ stock: number }[]>`SELECT stock FROM inventory_items WHERE id = ${cost.itemId} AND "userId" = ${order.ownerId} FOR UPDATE`;
  const previous = item!.stock, resulting = type === "IN" ? previous + cost.quantity : previous - cost.quantity;
  const product = cost.kind === "PRODUCT";
  if (resulting < 0) fail("SERVICE_PART_STOCK", { available: previous }, product ? (previous ? `Solo hay ${previous} en existencia de ese producto.` : "No hay existencias de ese producto. Registra la entrada en Inventario antes de agregarlo.") : previous ? `Solo hay ${previous} en existencia. Registra la entrada en Repuestos o usa menos.` : "No hay existencias de ese repuesto. Registra la entrada en Repuestos antes de usarlo.");
  if (resulting > 2147483647) fail("SERVICE_PART_LIMIT");
  await tx.inventoryItem.update({ where: { id: cost.itemId }, data: { stock: resulting, stockVersion: { increment: 1 } } });
  await tx.inventoryMovement.create({ data: { itemId: cost.itemId, key, type, quantity: cost.quantity, previousStock: previous, resultingStock: resulting, delta: resulting - previous, reason, actorUserId: authorIn(order.ownerId), origin: "SERVICE_ORDER", serviceOrderId: order.id, serviceOrderCostId: cost.id } });
}
/** The version of the order also rises with its parts: what another tab read is no longer how it is. */
export const touch = (tx: Tx, id: string) => tx.serviceOrder.update({ where: { id }, data: { updatedAt: new Date() } });

export async function usePart(tx: Tx, order: ServiceOrder, input: { operationId: string; itemId: string; quantity: number }) {
  if (order.status === "READY") fail("SERVICE_PART_READY");
  const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_items WHERE id = ${input.itemId} AND "userId" = ${order.ownerId} FOR UPDATE`;
  if (!locked) return fail("SERVICE_PART_NOT_FOUND");
  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: input.itemId }, include: { commercialTerms: true, product: { select: { internalUse: true, status: true } } } });
  if (!item.product.internalUse) fail("SERVICE_PART_REQUIRED");
  if (item.product.status === "ARCHIVED" || item.archivedAt) fail("SERVICE_PART_ARCHIVED"); // I-12: also a variant archived with «Quitar variante»
  const unitCost = item.commercialTerms?.referenceUnitCost ?? null, amount = unitCost === null ? null : unitCost * BigInt(input.quantity);
  if (amount !== null && amount > COST_MAX) fail("SERVICE_PART_LIMIT");
  const cost = await tx.serviceOrderCost.create({ data: { ownerId: order.ownerId, orderId: order.id, kind: "PART", itemId: input.itemId, quantity: input.quantity, unitCost, amount, createdById: authorIn(order.ownerId) } });
  await moveStock(tx, order, { id: cost.id, itemId: input.itemId, quantity: input.quantity }, "OUT", input.operationId, `Repuesto usado en ${orderCode(order.number)}`);
  return { after: await touch(tx, order.id), costId: cost.id };
}

type PartRow = { id: string; kind: string; itemId: string | null; quantity: number | null; restockedAt: Date | null };
async function restock(tx: Tx, order: ServiceOrder, cost: PartRow, reason: string) {
  const row = { id: cost.id, kind: cost.kind, itemId: cost.itemId!, quantity: cost.quantity! };
  await tx.serviceOrderCost.update({ where: { id: cost.id }, data: { restockedAt: new Date(), restockReason: reason } });
  // One return for each use: its id is the key of the movement.
  await moveStock(tx, order, row, "IN", cost.id, `${cost.kind === "PRODUCT" ? "Producto" : "Repuesto"} devuelto de ${orderCode(order.number)}`);
}
export async function returnPart(tx: Tx, order: ServiceOrder, costId: string, reason: string, kind: "PART" | "PRODUCT" = "PART") {
  const cost = await tx.serviceOrderCost.findFirst({ where: { id: costId, orderId: order.id, ownerId: order.ownerId, kind } });
  if (!cost) return fail(kind === "PART" ? "SERVICE_PART_NOT_FOUND" : "SERVICE_PRODUCT_NOT_FOUND");
  if (cost.restockedAt) fail(kind === "PART" ? "SERVICE_PART_RETURNED" : "SERVICE_PRODUCT_RETURNED");
  await restock(tx, order, cost, reason);
  return touch(tx, order.id);
}

const usedParts = (tx: Tx, order: ServiceOrder, kinds: ("PART" | "PRODUCT")[]) => tx.serviceOrderCost.findMany({ where: { orderId: order.id, ownerId: order.ownerId, kind: { in: kinds }, restockedAt: null }, include: { item: { select: { name: true, sku: true } } }, orderBy: [{ itemId: "asc" }, { id: "asc" }] });
/**
 * An order that is not going to be repaired (rejected or cancelled): the owner says what happened to each part used. Without every answer nothing
 * changes, and the refusal has the list. An installed one stays as a cost of the order, and since F4-5 it keeps that answer: it is not asked again.
 * In the order of the items, as every lock of them. F4-6: the same question for the products («se lo quedó el cliente»), and only for them when the
 * device is abandoned: its parts are inside.
 */
export async function settleParts(tx: Tx, order: ServiceOrder, operationId: string, decisions: PartDecision[], reason: string, kinds: ("PART" | "PRODUCT")[] = ["PART", "PRODUCT"]) {
  const parts = (await usedParts(tx, order, kinds)).filter(part => !part.installedAt), chosen = new Map(decisions.map(row => [row.costId, row.decision]));
  if (decisions.some(row => !parts.some(part => part.id === row.costId))) fail("SERVICE_PARTS_CHANGED");
  const pending = parts.filter(part => !chosen.has(part.id));
  if (pending.length) fail("SERVICE_PARTS_PENDING", { parts: parts.map(part => ({ costId: part.id, itemId: part.itemId, name: part.item!.name, sku: part.item!.sku, quantity: part.quantity, amount: part.amount?.toString() ?? null, kind: part.kind, billing: part.billing })) },
    parts.some(part => part.kind === "PRODUCT") ? "La orden tiene repuestos o productos. Di de cada uno si vuelve a las existencias o si se queda con el equipo." : undefined);
  for (const part of parts) {
    if (chosen.get(part.id) === "RETURN") { await restock(tx, order, part, reason); continue; }
    await tx.serviceOrderCost.update({ where: { id: part.id }, data: { installedAt: new Date() } });
    await tx.serviceOrderEvent.create({ data: { ownerId: order.ownerId, orderId: order.id, action: part.kind === "PRODUCT" ? "PRODUCT_KEPT" : "PART_INSTALLED", reason: `${part.quantity} × ${part.item!.name}`.slice(0, 300), operationId, actorId: authorIn(order.ownerId) } });
  }
}

type CostRow = Prisma.ServiceOrderCostGetPayload<{ include: { item: { select: { name: true; sku: true } } } }>;
/** What the order costs so far, and the profit: what the customer pays less those costs. It is provisional until the order is delivered. */
export function costsView(order: Parameters<typeof customerPays>[0], costs: CostRow[]) {
  const live = costs.filter(row => !row.restockedAt), products = productsPay(costs), service = servicePays(order), pays = customerPays(order, products);
  const spent = (test: (row: CostRow) => boolean) => live.filter(test).reduce((sum, row) => sum + (row.amount ?? 0n), 0n), total = spent(() => true);
  return {
    /** «Paga el cliente» in its two parts. `service` null: without a quote yet, or an order that charges nothing any more. */
    charges: { service: service?.toString() ?? null, products: (order.status === "CANCELLED" || order.status === "ABANDONED" ? 0n : products).toString(), total: pays?.toString() ?? null },
    products: costs.filter(row => row.kind === "PRODUCT").map(row => ({ id: row.id, itemId: row.itemId, name: row.item?.name ?? "", sku: row.item?.sku ?? "", quantity: row.quantity, billing: row.billing, listPrice: row.unitPrice?.toString() ?? null,
      unitPrice: row.unitPrice === null ? null : (row.unitPrice - row.unitDiscount).toString(), total: row.unitPrice === null ? null : ((row.unitPrice - row.unitDiscount) * BigInt(row.quantity!)).toString(), offerApplied: row.offerApplied,
      discountReason: row.discountReason, unitCost: row.unitCost?.toString() ?? null, amount: row.amount?.toString() ?? null, status: row.restockedAt ? "RETURNED" as const : row.installedAt ? "KEPT" as const : "ADDED" as const,
      addedAt: row.createdAt.toISOString(), returnedAt: row.restockedAt?.toISOString() ?? null, returnReason: row.restockReason })),
    colleague: costs.filter(row => row.kind === "COLLEAGUE").map(row => ({ id: row.id, name: row.colleagueName, note: row.colleagueNote, sentAt: row.sentAt?.toISOString() ?? null, returnedAt: row.returnedAt?.toISOString() ?? null, amount: row.amount?.toString() ?? null })),
    parts: costs.filter(row => row.kind === "PART").map(row => ({ id: row.id, itemId: row.itemId, name: row.item?.name ?? "", sku: row.item?.sku ?? "", quantity: row.quantity, unitCost: row.unitCost?.toString() ?? null, amount: row.amount?.toString() ?? null,
      status: row.restockedAt ? "RETURNED" as const : row.installedAt ? "INSTALLED" as const : "USED" as const, installedAt: row.installedAt?.toISOString() ?? null, usedAt: row.createdAt.toISOString(), returnedAt: row.restockedAt?.toISOString() ?? null, returnReason: row.restockReason })),
    /** `withoutCost`: uses whose part had no cost that day: the profit does not count them. */
    costs: { parts: spent(row => row.kind === "PART").toString(), products: spent(row => row.kind === "PRODUCT").toString(), colleague: spent(row => row.kind === "COLLEAGUE").toString(), total: total.toString(), withoutCost: live.filter(row => row.amount === null).length },
    provisionalProfit: pays === null ? null : (pays - total).toString(),
  };
}

/**
 * The parts to choose from in an order. Without a text, the ones that fit its device, by their name or by «También sirve para»; with one, every
 * part that matches it. The ones that fit go first, then the ones with stock.
 */
export async function partOptions(tx: Tx, order: ServiceOrder, q: string) {
  const { ownerId } = order, names = order.deviceBrandLabel && order.deviceModelLabel ? { brandName: order.deviceBrandLabel, modelName: order.deviceModelLabel } : null;
  // A model out of use since the reception is looked for by the name that the order keeps.
  const inUse = order.deviceModelId && await tx.deviceModel.findFirst({ where: { id: order.deviceModelId, ownerId, retiredAt: null, brand: { retiredAt: null } }, select: { id: true } });
  const query = inUse ? { modelId: inUse.id } : names, fits = new Map(query ? (await variantsOfModel(tx, ownerId, query, fail, true)).all.map(({ row, reasons }) => [row.id, reasons.includes("COMPATIBLE") ? "COMPATIBLE" as const : "NAME" as const]) : []);
  const condition = q ? searchCondition(q) : null;
  if (q && !condition) return { parts: [], hasMore: false };
  const ids = condition ? (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT i.id FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
    WHERE i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND p.status = 'ACTIVE' AND ${sectionSql("p", true)} AND (${condition.sql} OR i.sku = ${q.trim().toUpperCase()} OR i.barcode = ${q.trim()})`)).map(row => row.id) : [...fits.keys()];
  const rows = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: ids }, archivedAt: null, product: { is: { ...ONLY_PARTS, status: "ACTIVE" } } }, select: { id: true, productId: true, name: true, sku: true, stock: true, commercialTerms: { select: { referenceUnitCost: true } } } });
  const rank = (row: { id: string; stock: number }) => (fits.has(row.id) ? 0 : 2) + (row.stock > 0 ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "es") || (a.id < b.id ? -1 : 1));
  const page = rows.slice(0, PART_OPTIONS_MAX), models = await compatibleModelsFor(tx, ownerId, page.map(row => row.id));
  return { parts: page.map(row => ({ itemId: row.id, productId: row.productId, name: row.name, sku: row.sku, stock: row.stock, unitCost: row.commercialTerms?.referenceUnitCost?.toString() ?? null, fitsDevice: fits.get(row.id) ?? null, compatibleModels: (models.get(row.id) ?? []).map(compatibleView) })),
    hasMore: rows.length > PART_OPTIONS_MAX };
}
