import { Prisma, type ServiceOrder } from "@prisma/client";
import type { z } from "zod";
import { searchCondition } from "../repositories/inventory-v2.repository";
import { variantsOfModel } from "../repositories/item-compatibilities.repository";
import type { addProductSchema } from "../schemas/service-order.schema";
import { currentPriceView, precioVigente } from "./current-price";
import { discountReasonOf } from "./sale-customer";
import { orderCode, ServiceOrderError } from "./service-orders";
import { moveStock, PART_OPTIONS_MAX, touch } from "./service-order-parts";
import { NOT_A_PART, sectionSql } from "./spare-parts";
import { authorIn } from "../config/business-context";

/**
 * Products of the inventory in a service order, F4-6 (docs/service-contract.md, 22.1). Like a part, each one is a row of service_order_costs with one
 * OUT linked to it the moment it is added, and it comes back with the opposite movement. INCLUDED: a gift, so only a cost. CHARGED: with the
 * price of that day (precioVigente) and, if it is cut, its reason (V-1); the delivery makes it a line of the sale. None of it changes later: to
 * change how it is billed, it is taken out and added again. The caller holds the money lock and the order FOR UPDATE.
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
const LIMIT = 1_000_000_000_000n;

export async function addProduct(tx: Tx, order: ServiceOrder, input: z.infer<typeof addProductSchema>) {
  const { ownerId } = order, quantity = BigInt(input.quantity), charged = input.billing === "CHARGED";
  if (charged && order.type === "WARRANTY") fail("SERVICE_PRODUCT_WARRANTY");
  const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_items WHERE id = ${input.itemId} AND "userId" = ${ownerId} FOR UPDATE`;
  if (!locked) return fail("SERVICE_PRODUCT_NOT_FOUND");
  const { commercialTerms: terms, product, archivedAt } = await tx.inventoryItem.findUniqueOrThrow({ where: { id: input.itemId }, select: { commercialTerms: true, archivedAt: true, product: { select: { kind: true, internalUse: true, status: true } } } });
  if (product.kind === "UNIT") fail("SERVICE_PRODUCT_UNIT");
  if (product.kind === "SERVICE") fail("SERVICE_PRODUCT_SERVICE");
  if (product.internalUse) fail("SERVICE_PRODUCT_PART");
  if (product.status === "ARCHIVED" || archivedAt) fail("SERVICE_PRODUCT_ARCHIVED"); // I-12: also a variant archived with «Quitar variante»
  const unitCost = terms?.referenceUnitCost ?? null, amount = unitCost === null ? null : unitCost * quantity;
  let billed: Prisma.ServiceOrderCostUncheckedCreateInput | object = {};
  if (charged) {
    if (!terms || terms.unitSalePrice === 0n) return fail("SERVICE_PRODUCT_PRICE");
    // The sale has one line for each product.
    if (await tx.serviceOrderCost.findFirst({ where: { orderId: order.id, ownerId, itemId: input.itemId, billing: "CHARGED", restockedAt: null }, select: { id: true } })) fail("SERVICE_PRODUCT_REPEATED");
    const { currentPrice, offerApplied } = precioVigente(terms), final = input.finalUnitPrice ?? currentPrice, cut = currentPrice - final;
    if (input.expectedPrice !== undefined && input.expectedPrice !== currentPrice) fail("SERVICE_PRODUCT_PRICE_CHANGED", { currentPrice: currentPrice.toString() });
    if (cut < 0n) fail("PRICE_ABOVE_LIST");
    if (currentPrice * quantity > LIMIT) fail("SERVICE_PART_LIMIT");
    const reason = cut > 0n ? discountReasonOf(input) : null;
    billed = { unitPrice: currentPrice, unitDiscount: cut, offerApplied, termsVersion: terms.version, discountReason: reason?.text ?? null, discountReasonCode: reason?.code ?? null };
  }
  if (amount !== null && amount > LIMIT) fail("SERVICE_PART_LIMIT");
  const cost = await tx.serviceOrderCost.create({ data: { ownerId, orderId: order.id, kind: "PRODUCT", billing: input.billing, itemId: input.itemId, quantity: input.quantity, unitCost, amount, createdById: authorIn(ownerId), ...billed } });
  await moveStock(tx, order, { id: cost.id, kind: "PRODUCT", itemId: input.itemId, quantity: input.quantity }, "OUT", input.operationId, `Producto ${charged ? "vendido" : "incluido"} en ${orderCode(order.number)}`);
  return { after: await touch(tx, order.id), costId: cost.id };
}

/**
 * What can be added: without a text, what fits the device of the order (a glass, a case); with one, what the search of Vender finds. A phone with
 * IMEI comes too, so that the owner reads why it is not added here.
 */
export async function productOptions(tx: Tx, order: ServiceOrder, q: string) {
  const { ownerId } = order, condition = q ? searchCondition(q) : null;
  if (q && !condition) return { products: [], hasMore: false };
  const inUse = order.deviceModelId && await tx.deviceModel.findFirst({ where: { id: order.deviceModelId, ownerId, retiredAt: null, brand: { retiredAt: null } }, select: { id: true } });
  const fits = new Set(inUse ? (await variantsOfModel(tx, ownerId, { modelId: inUse.id }, fail)).all.map(({ row }) => row.id) : []);
  const ids = condition ? (await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT i.id FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
    WHERE i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND p.status = 'ACTIVE' AND p.kind <> 'SERVICE' AND ${sectionSql("p")} AND (${condition.sql} OR i.sku = ${q.trim().toUpperCase()} OR i.barcode = ${q.trim()})`)).map(row => row.id) : [...fits];
  const rows = await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: ids }, archivedAt: null, product: { is: { ...NOT_A_PART, status: "ACTIVE", kind: { not: "SERVICE" } } } }, select: { id: true, name: true, sku: true, stock: true, commercialTerms: true, product: { select: { kind: true } } } });
  const rank = (row: { id: string; stock: number }) => (fits.has(row.id) ? 0 : 2) + (row.stock > 0 ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "es") || (a.id < b.id ? -1 : 1));
  return { products: rows.slice(0, PART_OPTIONS_MAX).map(row => ({ itemId: row.id, name: row.name, sku: row.sku, kind: row.product.kind, stock: row.stock, listPrice: row.commercialTerms?.unitSalePrice.toString() ?? null, ...currentPriceView(row.commercialTerms),
    unitCost: row.commercialTerms?.referenceUnitCost?.toString() ?? null, fitsDevice: fits.has(row.id) })), hasMore: rows.length > PART_OPTIONS_MAX };
}
