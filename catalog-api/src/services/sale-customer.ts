import { assertSellable } from "./spare-parts";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { lockInventoryOwner } from "../repositories/inventory.repository";
import { createSaleSchema, DISCOUNT_REASON_CODES, DISCOUNT_REASON_LABELS, updateDraftSaleSchema } from "../schemas/sales.schema";
import { precioVigente } from "./current-price";
import { bogotaToday } from "./expense-dates";
import { isSameSaleCommand, saleCommandHash } from "./sale-operation-hash";
import { saleLineUnitsInclude, saleLineWarrantiesInclude } from "./sale-units";

// Read responses (GET /sales, GET /sales/:id) carry every return so the panel can show what
// is returned and pending per line, and the "partially returned" state, after a reload.
export const saleCustomerInclude = (userId: string) => ({
  // I-5a: the units of each line (IMEI and serial; never the unit's cost).
  lines: { include: { units: saleLineUnitsInclude, warranties: saleLineWarrantiesInclude } },
  returns: { include: { lines: true }, orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] },
  // creditLimit (F2-2) is a BigInt: the sales routes write it as a string.
  customer: { where: { ownerId: userId }, select: { id: true, fullName: true, phone: true, email: true, archivedAt: true, creditLimit: true } },
} satisfies Prisma.SaleInclude);

/** I-7: the highest price a service line may charge (contract 1.2 #3). */
export const SERVICE_PRICE_MAX = 1_000_000_000_000n;
const emptySnapshot = { customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null };

export async function findActiveSaleCustomer(tx: Prisma.TransactionClient, userId: string, customerId: string) {
  // Customer edit/archive must wait until the sale and its snapshot have committed.
  await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customerId} AND "ownerId" = ${userId} FOR SHARE`;
  const customer = await tx.customer.findFirst({ where: { id: customerId, ownerId: userId }, select: { id: true, fullName: true, phone: true, email: true, archivedAt: true } });
  if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
  if (customer.archivedAt) throw new Error("CUSTOMER_ARCHIVED");
  return customer;
}

export async function captureCustomer(tx: Prisma.TransactionClient, userId: string, customerId: string) {
  const customer = await findActiveSaleCustomer(tx, userId, customerId);
  return { customerId: customer.id, customerNameSnapshot: customer.fullName, customerPhoneSnapshot: customer.phone,
    customerEmailSnapshot: customer.email, customerName: customer.fullName, customerPhone: customer.phone };
}

export function orderBuyerSnapshots(order: { customerName?: string | null; customerPhone?: string | null; customerEmail?: string | null }) {
  // Match the public order contract; never truncate a legacy buyer's phone.
  if (order.customerPhone && order.customerPhone.length > 24) throw new Error("ORDER_BUYER_PHONE_TOO_LONG");
  return {
    customerNameSnapshot: order.customerName ?? null,
    customerPhoneSnapshot: order.customerPhone ?? null,
    customerEmailSnapshot: order.customerEmail || null,
  };
}

export async function createInternalSale(userId: string, raw: z.infer<typeof createSaleSchema>, database = prisma) {
  const input = createSaleSchema.parse(raw);
  return database.$transaction(async tx => {
    await lockInventoryOwner(tx, userId);
    // Serialize retries before inserting the Sale, including an absent operation key.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sale-create-v1'), hashtext(${userId}))`;
    // Same operationId + same content (any requestId) replays; same operationId + other content conflicts.
    const previous = await tx.saleOperation.findFirst({ where: { userId, id: input.operationId } });
    if (previous) {
      if (previous.type !== "CREATE" || !isSameSaleCommand(previous.requestHash, input)) throw new Error("IDEMPOTENCY_CONFLICT");
      const sale = await tx.sale.findFirst({ where: { id: previous.saleId, userId }, include: saleCustomerInclude(userId) });
      if (!sale) throw new Error("NOT_FOUND");
      return sale;
    }
    const customer = input.customerId ? await captureCustomer(tx, userId, input.customerId) : {
      ...emptySnapshot, customerName: input.customerName, customerPhone: input.customerPhone,
    };
    const sale = await tx.sale.create({ data: { userId, ...customer }, include: saleCustomerInclude(userId) });
    await tx.saleOperation.create({ data: { id: input.operationId, requestId: input.requestId, saleId: sale.id, userId,
      type: "CREATE", requestHash: saleCommandHash(input), status: "SUCCEEDED", completedAt: new Date() } });
    return sale;
  });
}

export async function updateInternalSaleDraft(userId: string, saleId: string, raw: z.infer<typeof updateDraftSaleSchema>, database = prisma, today = () => bogotaToday()) {
  const input = updateDraftSaleSchema.parse(raw);
  return database.$transaction(async tx => {
    await lockInventoryOwner(tx, userId);
    await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} AND "userId" = ${userId} FOR UPDATE`;
    const sale = await tx.sale.findFirst({ where: { id: saleId, userId }, include: saleCustomerInclude(userId) });
    if (!sale) throw new Error("NOT_FOUND");
    const previous = await tx.saleOperation.findFirst({ where: { saleId, userId, id: input.operationId } });
    if (previous) {
      if (previous.type !== "UPDATE_DRAFT" || !isSameSaleCommand(previous.requestHash, input)) throw new Error("IDEMPOTENCY_CONFLICT");
      return withPriceWarnings(sale);
    }
    if (sale.status !== "DRAFT") throw new Error("INVALID_TRANSITION");
    if (sale.version !== input.expectedVersion) throw new Error("VERSION_CONFLICT");
    let customer: Prisma.SaleUncheckedUpdateInput = {};
    if (input.customerId !== undefined && input.customerId !== sale.customerId) {
      customer = input.customerId ? await captureCustomer(tx, userId, input.customerId) : {
        ...emptySnapshot, customerName: input.customerName ?? null, customerPhone: input.customerPhone ?? null,
      };
    } else if (!sale.customerId) {
      customer = { customerName: input.customerName, customerPhone: input.customerPhone };
    }
    // I-7: the reference's kind: a service's price is editable (its list price is copied), a product's is the terms' price.
    const items = await tx.inventoryItem.findMany({ where: { userId, id: { in: input.lines.map(line => line.inventoryItemId) } }, include: { commercialTerms: true, product: { select: { kind: true, internalUse: true } } } });
    if (items.length !== input.lines.length) throw new Error("ITEM_NOT_FOUND");
    assertSellable(items); // F4-3: a spare part is not sold on its own
    await tx.saleLine.deleteMany({ where: { saleId } });
    let subtotal = 0n, discountTotal = 0n;
    const day = today();
    for (const line of input.lines) {
      const item = items.find(item => item.id === line.inventoryItemId);
      if (!item?.commercialTerms) throw new Error("PRICE_REQUIRED");
      const service = (item as { product?: { kind?: string } }).product?.kind === "SERVICE";
      if (line.unitPrice !== undefined && !service) throw new Error("PRICE_NOT_EDITABLE");
      // V-1: a service keeps I-7 (its price is edited directly); the final price and the reason are for products.
      if (service && (line.finalUnitPrice !== undefined || line.discountReason !== undefined || line.discountReasonCode !== undefined)) throw new Error("DISCOUNT_NOT_FOR_SERVICE");
      // C-3: the list price of the line is the price of today, the offer included; a cut is measured against it.
      const { currentPrice, offerApplied } = precioVigente(item.commercialTerms, day);
      const listPrice = service ? currentPrice : null;
      const price = service && line.unitPrice !== undefined ? BigInt(line.unitPrice) : currentPrice;
      if (line.finalUnitPrice !== undefined && BigInt(line.finalUnitPrice) > price) throw new Error("PRICE_ABOVE_LIST");
      const discount = line.finalUnitPrice !== undefined ? price - BigInt(line.finalUnitPrice) : BigInt(line.unitDiscount ?? "0");
      if (service && (price > SERVICE_PRICE_MAX || listPrice! > SERVICE_PRICE_MAX)) throw new Error("SERVICE_PRICE_OUT_OF_RANGE");
      if (discount > price) throw new Error("INVALID_DISCOUNT");
      // V-1: every cut on a product carries its reason, copied on the line. A quick reason without text takes its label.
      const reason = !service && discount > 0n ? discountReasonOf(line) : null;
      const lineTotal = (price - discount) * BigInt(line.quantity);
      subtotal += price * BigInt(line.quantity); discountTotal += discount * BigInt(line.quantity);
      await tx.saleLine.create({ data: { saleId, inventoryItemId: item.id, quantity: line.quantity, itemName: item.name, sku: item.sku,
        unitPrice: price, unitCost: item.commercialTerms.referenceUnitCost, unitDiscount: discount, lineTotal, commercialTermsVersion: item.commercialTerms.version, offerApplied, ...(service ? { listPrice } : {}),
        ...(reason ? { discountReason: reason.text, discountReasonCode: reason.code } : {}) } });
    }
    const updated = await tx.sale.update({ where: { id: saleId, userId }, data: { ...customer, subtotal, discountTotal, total: subtotal - discountTotal, version: { increment: 1 } }, include: saleCustomerInclude(userId) });
    await tx.saleOperation.create({ data: { id: input.operationId, requestId: input.operationId, saleId, userId, type: "UPDATE_DRAFT",
      expectedSaleVersion: input.expectedVersion, requestHash: saleCommandHash(input), status: "SUCCEEDED", completedAt: new Date() } });
    return withPriceWarnings(updated);
  });
}

type ReasonInput = { discountReason?: string; discountReasonCode?: (typeof DISCOUNT_REASON_CODES)[number] };
/** V-1: the reason of a cut; a quick one without text takes its label. Also for the products of a service order (F4-6). */
export function discountReasonOf(line: ReasonInput) {
  const code = line.discountReasonCode ?? null;
  const text = line.discountReason ?? (code && code !== "OTHER" ? DISCOUNT_REASON_LABELS[code] : undefined);
  if (!text) throw new Error("DISCOUNT_REASON_REQUIRED");
  return { text, code };
}

/**
 * V-1: a product line whose final price (unitPrice − unitDiscount) is below its reference cost is accepted; the answer says so
 * (BELOW_COST, with that cost) so Vender can show it. Service lines have no stock cost to compare, nor has the charge of a service order (F4-5).
 */
export function priceWarnings(lines: { id: string; inventoryItemId: string | null; unitPrice: bigint; unitDiscount: bigint; unitCost: bigint | null; listPrice?: bigint | null }[]) {
  return lines.filter(line => line.listPrice == null && line.inventoryItemId !== null && line.unitCost !== null && line.unitPrice - line.unitDiscount < line.unitCost)
    .map(line => ({ code: "BELOW_COST" as const, saleLineId: line.id, inventoryItemId: line.inventoryItemId!, unitCost: line.unitCost!, finalUnitPrice: line.unitPrice - line.unitDiscount }));
}
export const withPriceWarnings = <T extends { lines: Parameters<typeof priceWarnings>[0] }>(sale: T) => ({ ...sale, warnings: priceWarnings(sale.lines) });
