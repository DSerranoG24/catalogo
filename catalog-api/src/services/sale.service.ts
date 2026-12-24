// @ts-nocheck
import { assertSellable } from "./spare-parts";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { lockInventoryOwner } from "../repositories/inventory.repository";
import { lockAccountForMoney } from "../repositories/account-lock";
import { z } from "zod";
import { createInternalSale, updateInternalSaleDraft, withPriceWarnings, saleCustomerInclude, findActiveSaleCustomer, orderBuyerSnapshots, captureCustomer } from "./sale-customer";
import { isSameSaleCommand, saleCommandHash } from "./sale-operation-hash";
import { isReceiptRef, receiptRef, refText, type ReceiptRef } from "./receipt-ref";
import { createSaleSchema, updateDraftSaleSchema, confirmSaleSchema, deliverSaleSchema, cancelSaleSchema, returnSaleSchema, convertOrderToSaleSchema } from "../schemas/sales.schema";
import { attachPayments, CREDIT_SALES_ENABLED, ledgerWriter, PaymentError, recordPayments, reversedIds, saleMoneyState, settleSale } from "./sale-payment";
import { checkCreditLimit, defaultTermDays } from "./receivables.service";
import { dateValue, dueDateFor } from "./receivables";
import { precioVigente } from "./current-price";
import { bogotaToday } from "./expense-dates";
import { lockUnits, UnitOperationError } from "../repositories/inventory-units";
import { lockInventoryIdentity } from "../repositories/inventory.repository";
import { claimsOfSale, writeDeliveryWarranties } from "./warranty.service";
import { cancelLineUnits, checkReturnUnits, newReturnUnitsFree, deliverSaleUnits, openUnitIds, planUnitPicks, returnLineUnits, saleLineUnitsInclude, saleLineWarrantiesInclude, sellLineUnits, takeUnits } from "./sale-units";
import { authorIn } from "../config/business-context";

/** A second key for an order that already has a sale (F2a-4): the message stays the code; saleId is the owner's sale. */
export class OrderAlreadyConvertedError extends Error {
  constructor(readonly saleId: string) { super("ORDER_ALREADY_CONVERTED"); this.name = "OrderAlreadyConvertedError"; }
}

/** C-5: the lines whose price today is not the one of the order, with both, so the panel shows them. The order's price is the one that is kept (D17). */
export class OrderPriceDifferenceError extends Error {
  constructor(readonly lines: { productName: string; quantity: number; orderPrice: string; currentPrice: string }[]) { super("PRICE_DIFFERENCE_REQUIRES_CONFIRMATION"); this.name = "OrderPriceDifferenceError"; }
}

const jsonSafe = (value: unknown) => JSON.parse(JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v));
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** The columns of an order line that the conversion reads. Explicit: order_items.productId (the catalog before C-4) leaves the database in C-8b. */
const orderLineForSale = { productName: true, quantity: true, unitPrice: true, offerApplied: true, inventoryItemId: true, inventoryItem: { include: { commercialTerms: true, product: { select: { internalUse: true } } } } } satisfies Prisma.OrderItemSelect;
const byItem = <T extends { inventoryItemId: string }>(lines: T[]) => [...lines].sort((a, b) => compare(a.inventoryItemId, b.inventoryItemId));
// Mutation responses (and their stored receipts) carry the lines and every return of the sale.
// I-5a: each line carries its units (IMEI and serial, never the unit's cost).
export const saleResultInclude = { lines: { include: { units: saleLineUnitsInclude, warranties: saleLineWarrantiesInclude } }, returns: { include: { lines: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } satisfies Prisma.SaleInclude;

/**
 * Fiado at delivery (F2-2). Without creditAmount a delivered TRACKED sale must be fully paid (SALE_BALANCE_DUE), as
 * before: a client that does not know about fiado never creates a debt. With it, the balance left after the payments
 * must be exactly creditAmount, the sale needs a customer, and the customer's limit is checked (409
 * CREDIT_LIMIT_EXCEEDED unless confirmCreditLimit). The debt is born here, at delivery (decision 3).
 */
export async function settleDelivery(tx: any, userId: string, saleId: string, input: { creditAmount?: string; confirmCreditLimit?: boolean }) {
  const { sale, figures } = await saleMoneyState(tx, userId, saleId);
  if (input.creditAmount === undefined) { if (figures.balance > 0n) throw new Error("SALE_BALANCE_DUE"); return; }
  if (!CREDIT_SALES_ENABLED) throw new Error("CREDIT_NOT_ENABLED");
  if (!sale.customerId) throw new Error("CUSTOMER_REQUIRED_FOR_CREDIT");
  if (figures.balance === 0n || BigInt(input.creditAmount) !== figures.balance) throw new PaymentError("CREDIT_AMOUNT_MISMATCH", { balance: figures.balance.toString() });
  await checkCreditLimit(tx, userId, sale.customerId, figures.balance, input.confirmCreditLimit === true);
}

/** `today`: the Bogotá day of the prices; the tests move it to the day after an offer. */
export function makeSaleService(database = prisma, today = () => bogotaToday()) {
  async function own(tx: any, userId: string, id: string) { const sale = await tx.sale.findFirst({ where: { id, userId }, include: saleCustomerInclude(userId) }); if (!sale) throw new Error("NOT_FOUND"); return sale; }
  async function operation(tx: any, userId: string, saleId: string, input: { operationId: string; requestId?: string; expectedVersion?: number | null }, type: string) {
    return tx.saleOperation.create({ data: { id: input.operationId, saleId, userId, type, requestId: input.requestId ?? input.operationId, expectedSaleVersion: input.expectedVersion ?? null, requestHash: saleCommandHash(input), status: "PREPARED" } });
  }
  // Lock order shared by confirm/deliver/cancel/return (Agents.md): account money lock -> users FOR SHARE ->
  // Sale FOR UPDATE -> items ORDER BY id FOR UPDATE.
  // The receipt is looked up by operationId only, before status/version checks: same key and same
  // content (any requestId) replays it; same key with other content is a conflict.
  async function begin(tx: any, userId: string, saleId: string, input: { operationId: string; requestId?: string; customerId?: string }, type: string) {
    await lockAccountForMoney(tx, userId);
    // I-5b: a return that registers phones (their IMEI) takes the per-owner identity lock (step 2, before any row), like an inventory entry.
    if ((input as { lines?: { units?: object[] }[] }).lines?.some(line => line.units?.some(unit => "newUnit" in unit))) await lockInventoryIdentity(tx, userId);
    // F2-2: a delivery that links a customer takes it before the sale (rows by kind: customer -> sale).
    if (input.customerId) await tx.$queryRaw`SELECT id FROM customers WHERE id = ${input.customerId} AND "ownerId" = ${userId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} AND "userId" = ${userId} FOR UPDATE`;
    const sale = await own(tx, userId, saleId);
    const previous = await tx.saleOperation.findFirst({ where: { userId, id: input.operationId } });
    if (!previous) return { sale, replayed: undefined };
    if (previous.saleId !== saleId || previous.type !== type || !isSameSaleCommand(previous.requestHash, input)) throw new Error("IDEMPOTENCY_CONFLICT");
    if (previous.status !== "SUCCEEDED") return { sale, replayed: undefined };
    // S-2: a receipt written since S-2 keeps only ids and states; the answer is the sale read again.
    if (isReceiptRef(previous.responseSnapshot)) return { sale, replayed: jsonSafe(await replaySale(tx, userId, previous.responseSnapshot)) };
    return { sale, replayed: previous.responseSnapshot ?? jsonSafe(sale) };
  }
  async function lockItems(tx: any, userId: string, ids: string[]) {
    const unique = [...new Set(ids)].sort(compare);
    if (!unique.length) return new Map();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM inventory_items WHERE "userId" = ${userId} AND id IN (${Prisma.join(unique)}) ORDER BY id FOR UPDATE`);
    // Read balances only after the rows are locked, so a concurrent sale's committed stock is visible.
    // I-5a: the reference's kind tells the UNIT lines, which move their chosen units.
    const items = await tx.inventoryItem.findMany({ where: { userId, id: { in: unique } }, include: { commercialTerms: true, product: { select: { kind: true, internalUse: true } } } });
    return new Map(items.map((item: any) => [item.id, item]));
  }
  // ---- Payments (F2a-2b). A request with payments or customerCreditAmount makes the sale TRACKED; without them
  // the LEGACY flow, results and errors are exactly the previous ones.
  const tracks = (input: { payments?: unknown; customerCreditAmount?: unknown }) => input.payments !== undefined || input.customerCreditAmount !== undefined;
  async function trackedResult(tx: any, userId: string, saleId: string) {
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: saleResultInclude });
    return (await attachPayments(tx, userId, [sale], true))[0];
  }
  // refundNow («Devolver ahora») only exists for TRACKED sales without a customer.
  function checkRefundNow(sale: any, input: { refundNow?: unknown }) {
    if (input.refundNow === undefined) return;
    if (sale.paymentMode !== "TRACKED") throw new Error("LEGACY_SALE_PAYMENTS_UNSUPPORTED");
    if (sale.customerId) throw new Error("REFUND_NOW_REQUIRES_NO_CUSTOMER");
  }
  /**
   * S-2: the receipt keeps the sale's id, status and version and whether the answer carried its payments (TRACKED); never
   * the customer, the units' IMEI or any reason. A repetition answers with the sale read again in the same shape.
   */
  async function succeed(tx: any, op: { id: string }, updated: { id: string; status: string; version: number; payments?: unknown }) {
    const responseSnapshot = receiptRef({ saleId: updated.id, status: updated.status, version: updated.version, payments: "payments" in updated });
    await tx.saleOperation.update({ where: { id: op.id }, data: { status: "SUCCEEDED", completedAt: new Date(), responseSnapshot } });
  }
  async function replaySale(tx: any, userId: string, ref: ReceiptRef) {
    const saleId = refText(ref, "saleId");
    if (ref.payments === true) return trackedResult(tx, userId, saleId);
    return tx.sale.findFirstOrThrow({ where: { id: saleId, userId }, include: saleResultInclude });
  }
  return {
    // Lock order: account money lock -> users FOR SHARE -> order FOR UPDATE -> (new sale) -> items ORDER BY id FOR UPDATE.
    // The money lock comes first so account closure (money lock -> orders -> catalogs -> users) cannot interleave.
    async convertOrderToSale(userId: string, orderId: string, input: z.infer<typeof convertOrderToSaleSchema>) { input = convertOrderToSaleSchema.parse(input); return database.$transaction(async tx => {
      await lockAccountForMoney(tx, userId);
      await tx.$queryRaw`SELECT o.id FROM orders o JOIN catalogs c ON c.id=o."catalogId" WHERE o.id=${orderId} AND c."userId"=${userId} FOR UPDATE`;
      const existingOperation = await tx.saleOperation.findFirst({ where: { userId, id: input.operationId }, include: { sale: { include: saleResultInclude } } });
      if (existingOperation) { if (existingOperation.type !== "ORDER_CONVERSION" || existingOperation.sale?.userId !== userId || existingOperation.sale?.sourceOrderId !== orderId || !isSameSaleCommand(existingOperation.requestHash, input)) throw new Error("IDEMPOTENCY_CONFLICT"); return { sale: existingOperation.sale, idempotent: true }; }
      // F2a-3c (owner's decision): a converted order becomes a CONFIRMED sale that is charged and delivered from its
      // detail in Historial; delivering in the same call is no longer offered. Earlier receipts still replay above.
      if (input.mode === "DELIVERED") throw new Error("ORDER_CONVERSION_DELIVERY_REMOVED");
      const order = await tx.order.findFirst({ where: { id: orderId, catalog: { userId } }, include: { items: { select: orderLineForSale }, catalog: true } });
      if (!order) throw new Error("ORDER_NOT_FOUND");
      // A second key for an already converted order: the order lock serializes them; answer with a conflict, not a unique-index 500.
      // F2a-4: the error carries the owner's existing sale so the panel can open it (the lookup is scoped to userId).
      const existingSale = await tx.sale.findFirst({ where: { sourceOrderId: orderId, userId }, select: { id: true } });
      if (existingSale) throw new OrderAlreadyConvertedError(existingSale.id);
      if (!["PENDING", "CONFIRMED"].includes(order.status)) throw new Error("ORDER_STATUS_NOT_CONVERTIBLE");
      const customer = input.customerId ? await findActiveSaleCustomer(tx, userId, input.customerId) : null;
      // C-4: the variant the buyer chose. Since C-8b a line without one (an order of the catalog before C-4) cannot be converted.
      const bases = order.items.map(line => { const item = line.inventoryItem; if (!item) throw new Error("ORDER_ITEM_NOT_INVENTORY"); return { line, item }; });
      assertSellable(bases.map(row => row.item));
      // Confirmed/delivered conversions read stock, terms and cost only after locking the items in id order.
      const locked = input.mode === "DRAFT" ? null : await lockItems(tx, userId, bases.map(row => row.item.id));
      // C-3: compared with the price of today (precioVigente). The order keeps its frozen price (sales contract, 9) and whether it was an offer.
      const day = today();
      const lines = bases.map(({ line, item: base }) => { const item = locked ? locked.get(base.id) : base; if (!item) throw new Error("ORDER_ITEM_NOT_INVENTORY"); if (!item.commercialTerms) throw new Error("PRICE_REQUIRED"); const { currentPrice, offerApplied } = precioVigente(item.commercialTerms, day); const orderPrice = BigInt(line.unitPrice); const discount = 0n; return { line, item, orderPrice, currentPrice, discount, offerApplied: line.offerApplied === true || (offerApplied && orderPrice === currentPrice), total: orderPrice * BigInt(line.quantity) }; }).sort((a, b) => compare(a.item.id, b.item.id));
      const different = input.acceptPriceDifference ? [] : lines.filter(row => row.currentPrice !== row.orderPrice);
      if (different.length) throw new OrderPriceDifferenceError(different.map(row => ({ productName: row.line.productName ?? row.item.name, quantity: row.line.quantity, orderPrice: row.orderPrice.toString(), currentPrice: row.currentPrice.toString() })));
      // I-7: a service line has no stock: no check and no movement (contract 1.2 #4).
      const isService = (item: any) => item?.product?.kind === "SERVICE";
      if (locked) for (const row of lines) if (!isService(row.item) && row.item.stock < row.line.quantity) throw new Error("STOCK_INSUFFICIENT");
      // I-5a (contract 8): a UNIT line of the order takes the units chosen in the conversion dialog, as on confirming.
      const picks = locked ? planUnitPicks(lines.map((row: any) => ({ inventoryItemId: row.item.id, quantity: row.line.quantity, kind: row.item.product?.kind })), input.units) : new Map();
      const units = picks.size ? await takeUnits(tx, userId, picks) : new Map();
      // Every confirmed conversion records its payments (TRACKED); without payments it is an advance of 0.
      const tracked = input.mode !== "DRAFT";
      if (tracked && input.customerCreditAmount !== undefined && !customer) throw new Error("CUSTOMER_REQUIRED_FOR_CREDIT");
      const subtotal = lines.reduce((sum: bigint, row: any) => sum + row.total, 0n);
      const sale = await tx.sale.create({ data: { userId, sourceOrderId: order.id, customerId: customer?.id ?? null, ...orderBuyerSnapshots(order), customerName: order.customerName, customerPhone: order.customerPhone, subtotal, discountTotal: 0n, total: subtotal, status: "DRAFT" } });
      const saleLines = new Map();
      for (const row of lines) saleLines.set(row.item.id, await tx.saleLine.create({ data: { saleId: sale.id, inventoryItemId: row.item.id, quantity: row.line.quantity, itemName: row.item.name, sku: row.item.sku, unitPrice: row.orderPrice, unitCost: row.item.commercialTerms.referenceUnitCost, unitDiscount: row.discount, lineTotal: row.total, commercialTermsVersion: row.item.commercialTerms.version, offerApplied: row.offerApplied } }));
      const op = await tx.saleOperation.create({ data: { id: input.operationId, saleId: sale.id, userId, type: "ORDER_CONVERSION", requestId: input.requestId, expectedSaleVersion: 1, requestHash: saleCommandHash(input), status: "PREPARED" } });
      if (input.mode !== "DRAFT") {
        for (const row of lines) {
          const chosen = picks.get(row.item.id);
          if (chosen) { await sellLineUnits(tx, userId, { saleId: sale.id, saleLineId: saleLines.get(row.item.id).id, operationId: input.operationId, item: row.item, units: chosen.map((id: string) => units.get(id)), deliver: false, reason: "Conversión de pedido" }); continue; }
          if (isService(row.item)) continue;
          await tx.inventoryItem.update({ where: { id: row.item.id }, data: { stock: { decrement: row.line.quantity }, stockVersion: { increment: 1 } } }); await tx.inventoryMovement.create({ data: { itemId: row.item.id, saleId: sale.id, saleLineId: saleLines.get(row.item.id).id, saleMovementRole: "SALE_CONFIRMATION", key: input.operationId, type: "OUT", quantity: row.line.quantity, previousStock: row.item.stock, resultingStock: row.item.stock - row.line.quantity, delta: -row.line.quantity, reason: "Conversión de pedido", actorUserId: authorIn(userId), origin: "SALE" } });
        }
        // F2-2: the payment term is fixed on confirming (the business default unless the request sets one).
        await tx.sale.update({ where: { id: sale.id }, data: { status: input.mode, confirmedAt: new Date(), deliveredAt: input.mode === "DELIVERED" ? new Date() : null, version: { increment: 1 },
          ...(tracked ? { paymentMode: "TRACKED", paymentTermDays: input.paymentTermDays ?? await defaultTermDays(tx, userId) } : {}) } });
        if (tracked) {
          await recordPayments(tx, ledgerWriter(tx, userId, input.operationId), userId, sale.id, input.payments ?? [], input.customerCreditAmount);
        }
      }
      const result = tracked ? await trackedResult(tx, userId, sale.id) : await tx.sale.findUniqueOrThrow({ where: { id: sale.id }, include: saleResultInclude });
      await succeed(tx, op, result); return { sale: result, idempotent: false };
    }); },
    // Reads add the server-calculated `payments` block (summary in the list, movements and customer credit in the detail).
    // I-6: `claim: "open"` lists only the sales with a claim in progress («Con reclamo abierto»).
    async list(userId: string, query: { claim?: "open" } = {}) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); return attachPayments(tx, userId, await tx.sale.findMany({ where: { userId, ...(query.claim === "open" ? { warrantyClaims: { some: { ownerId: userId, status: { in: ["OPEN", "IN_SERVICE"] } } } } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50, include: saleCustomerInclude(userId) }), false); }); },
    // I-6: the detail adds the sale's warranty claims with their history.
    async get(userId: string, saleId: string) { return database.$transaction(async tx => { await lockInventoryOwner(tx, userId); const sale = (await attachPayments(tx, userId, [await own(tx, userId, saleId)], true))[0];
      // V-1: BELOW_COST warnings of the lines (a restored ticket shows them again).
      return { ...withPriceWarnings(sale), warrantyClaims: await claimsOfSale(tx, userId, saleId) }; }); },
    create: (userId: string, input: z.infer<typeof createSaleSchema>) => createInternalSale(userId, input, database),
    updateDraft: (userId: string, saleId: string, input: z.infer<typeof updateDraftSaleSchema>) => updateInternalSaleDraft(userId, saleId, input, database, today),
    async confirm(userId: string, saleId: string, input: z.input<typeof confirmSaleSchema>) { return database.$transaction(async tx => {
      const { sale, replayed } = await begin(tx, userId, saleId, input, "CONFIRM"); if (replayed !== undefined) return replayed;
      // F2a-3c: every new confirmation records how it was paid (TRACKED). An advance of 0 is payments: [].
      // Receipts of earlier confirmations without payments still replay above.
      if (!tracks(input)) throw new Error("PAYMENTS_REQUIRED");
      if (sale.status !== "DRAFT" || sale.version !== input.expectedVersion) throw new Error("VERSION_CONFLICT");
      const op = await operation(tx, userId, saleId, input, "CONFIRM");
      const lines = byItem(sale.lines); const items = await lockItems(tx, userId, lines.map(line => line.inventoryItemId));
      assertSellable(items.values()); // F4-3: its product may have become a spare part since the ticket was saved
      // I-7: a service line skips the stock check and its movement (contract 1.2 #4); its terms version is still checked.
      const service = (item: any) => item?.product?.kind === "SERVICE";
      // C-3: the price saved in the ticket must still be the price of today. A draft converted from an order and not edited since
      // keeps the order's frozen price, whose difference was accepted when converting: only its terms version is checked.
      const day = today();
      const frozen = Boolean(sale.sourceOrderId) && !await tx.saleOperation.findFirst({ where: { userId, saleId, type: "UPDATE_DRAFT", status: "SUCCEEDED" }, select: { id: true } });
      for (const line of lines) { const item = items.get(line.inventoryItemId); if (!item || (!service(item) && item.stock < line.quantity)) throw new Error("STOCK_INSUFFICIENT"); if (!item.commercialTerms || item.commercialTerms.version !== line.commercialTermsVersion) throw new Error("PRICE_CHANGED");
        // An offer starts or ends without a new version. A service line charges its own price: its list price is the one compared.
        if (!frozen && precioVigente(item.commercialTerms, day).currentPrice !== BigInt(line.listPrice ?? line.unitPrice)) throw new Error("PRICE_CHANGED"); }
      // I-5a (contract 1.2 #2): each UNIT line brings its chosen units, as many as its quantity; they are locked after the items.
      const picks = planUnitPicks(lines.map(line => ({ inventoryItemId: line.inventoryItemId, quantity: line.quantity, kind: items.get(line.inventoryItemId)?.product?.kind })), input.units);
      const units = picks.size ? await takeUnits(tx, userId, picks) : new Map();
      for (const line of lines) { const item = items.get(line.inventoryItemId); const chosen = picks.get(line.inventoryItemId);
        if (chosen) { await sellLineUnits(tx, userId, { saleId, saleLineId: line.id, operationId: input.operationId, item, units: chosen.map(id => units.get(id)), deliver: input.deliverImmediately === true, reason: "Confirmación de venta" }); continue; }
        if (service(item)) continue;
        await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: { decrement: line.quantity }, stockVersion: { increment: 1 } } }); await tx.inventoryMovement.create({ data: { itemId: item.id, saleId, saleLineId: line.id, saleMovementRole: "SALE_CONFIRMATION", key: input.operationId, type: "OUT", quantity: line.quantity, previousStock: item.stock, resultingStock: item.stock - line.quantity, delta: -line.quantity, reason: "Confirmación de venta", actorUserId: authorIn(userId), origin: "SALE" } }); }
      const status = input.deliverImmediately ? "DELIVERED" : "CONFIRMED";
      // F2-2: the term is fixed on confirming; a delivery fixes the due date (Bogotá day of delivery + term), paid or not.
      const termDays = input.paymentTermDays ?? await defaultTermDays(tx, userId);
      const deliveredAt = input.deliverImmediately ? new Date() : null;
      await tx.sale.update({ where: { id: saleId }, data: { status, confirmedAt: new Date(), deliveredAt, version: { increment: 1 }, paymentMode: "TRACKED", paymentTermDays: termDays,
        ...(deliveredAt ? { paymentDueDate: dateValue(dueDateFor(deliveredAt, termDays)) } : {}) }, include: saleResultInclude });
      await recordPayments(tx, ledgerWriter(tx, userId, input.operationId), userId, saleId, input.payments, input.customerCreditAmount);
      if (input.deliverImmediately) await settleDelivery(tx, userId, saleId, input);
      // I-6: the warranty of each line or unit, with the variant's days now (0 days: none).
      if (deliveredAt) await writeDeliveryWarranties(tx, userId, saleId, deliveredAt);
      const result = await trackedResult(tx, userId, saleId);
      await succeed(tx, op, result); return result;
    }); },
    async transition(userId: string, saleId: string, input: z.infer<typeof deliverSaleSchema>) { return database.$transaction(async tx => {
      const { sale, replayed } = await begin(tx, userId, saleId, input, "DELIVER"); if (replayed !== undefined) return replayed;
      if (sale.status !== "CONFIRMED" || sale.version !== input.expectedVersion) throw new Error("INVALID_TRANSITION");
      const tracked = sale.paymentMode === "TRACKED";
      if ((tracks(input) || input.creditAmount !== undefined || input.customerId !== undefined) && !tracked) throw new Error("LEGACY_SALE_PAYMENTS_UNSUPPORTED");
      const op = await operation(tx, userId, saleId, input, "DELIVER");
      // I-5a: the reserved units of the sale become SOLD (units locked after the sale; no stock moves).
      if (openUnitIds(sale.lines).length) await deliverSaleUnits(tx, userId, saleId, input.operationId, sale.lines);
      // F2-2 (decision 2): the delivery may link or change the customer (to give credit), with fresh snapshots,
      // unless the sale uses credit in favour of the previous customer. After delivery the customer is fixed.
      let customer = {};
      if (tracked && input.customerId && input.customerId !== sale.customerId) {
        const { entries } = await saleMoneyState(tx, userId, saleId);
        const undone = reversedIds(entries);
        if (entries.some(entry => entry.kind === "CREDIT_USE" && !undone.has(entry.id))) throw new Error("CUSTOMER_CHANGE_BLOCKED");
        customer = await captureCustomer(tx, userId, input.customerId);
      }
      const deliveredAt = new Date();
      const termDays = tracked ? sale.paymentTermDays ?? await defaultTermDays(tx, userId) : null;
      const updated = await tx.sale.update({ where: { id: saleId }, data: { status: "DELIVERED", deliveredAt, version: { increment: 1 }, ...customer,
        ...(tracked ? { paymentTermDays: termDays, paymentDueDate: dateValue(dueDateFor(deliveredAt, termDays)) } : {}) }, include: saleResultInclude });
      // I-6: the warranty of each line or unit, in the delivery's transaction.
      await writeDeliveryWarranties(tx, userId, saleId, deliveredAt);
      if (!tracked) { await succeed(tx, op, updated); return updated; }
      if (tracks(input)) await recordPayments(tx, ledgerWriter(tx, userId, input.operationId), userId, saleId, input.payments, input.customerCreditAmount);
      await settleDelivery(tx, userId, saleId, input);
      const result = await trackedResult(tx, userId, saleId);
      await succeed(tx, op, result); return result;
    }); },
    // Only CONFIRMED sales are cancelled. A DELIVERED sale is corrected with a return.
    async cancel(userId: string, saleId: string, input: z.infer<typeof cancelSaleSchema>) { return database.$transaction(async tx => {
      const { sale, replayed } = await begin(tx, userId, saleId, input, "CANCEL"); if (replayed !== undefined) return replayed;
      if (sale.status !== "CONFIRMED" || sale.version !== input.expectedVersion) throw new Error("INVALID_TRANSITION");
      checkRefundNow(sale, input);
      const op = await operation(tx, userId, saleId, input, "CANCEL");
      const lines = byItem(sale.lines); const items = await lockItems(tx, userId, lines.map(line => line.inventoryItemId));
      // I-5a: the reserved units go back to AVAILABLE, each with its own IN (units locked after the items).
      const units = await lockUnits(tx, userId, openUnitIds(sale.lines));
      for (const line of lines) { const item = items.get(line.inventoryItemId); if (!item) throw new Error("ITEM_NOT_FOUND");
        const open = openUnitIds([line]);
        if (open.length) { await cancelLineUnits(tx, userId, { saleId, saleLineId: line.id, operationId: input.operationId, reason: input.reason, item, unitIds: open, units }); continue; }
        if (item.product?.kind === "SERVICE") continue; // I-7: a service has no stock to put back
        await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: { increment: line.quantity }, stockVersion: { increment: 1 } } }); await tx.inventoryMovement.create({ data: { itemId: item.id, saleId, saleLineId: line.id, saleMovementRole: "SALE_CANCELLATION", key: input.operationId, type: "IN", quantity: line.quantity, previousStock: item.stock, resultingStock: item.stock + line.quantity, delta: line.quantity, reason: input.reason, actorUserId: authorIn(userId), origin: "SALE" } }); }
      const updated = await tx.sale.update({ where: { id: saleId }, data: { status: "CANCELLED", cancelledAt: new Date(), version: { increment: 1 } }, include: saleResultInclude });
      if (sale.paymentMode !== "TRACKED") { await succeed(tx, op, updated); return updated; }
      // Everything received is excess: to the customer's credit balance, or «por devolver» / refundNow without a customer.
      await settleSale(tx, ledgerWriter(tx, userId, input.operationId), userId, saleId, { refundNow: input.refundNow, reason: input.reason });
      const result = await trackedResult(tx, userId, saleId);
      await succeed(tx, op, result); return result;
    }); },
    // Partial, cumulative returns. Each call is one SaleReturn with its own receipt, reason and movements.
    // The sale stays DELIVERED until every unit of every line has been returned, then becomes RETURNED.
    async returnSale(userId: string, saleId: string, input: z.infer<typeof returnSaleSchema>) { return database.$transaction(async tx => {
      const { sale, replayed } = await begin(tx, userId, saleId, input, "RETURN"); if (replayed !== undefined) return replayed;
      if (sale.status !== "DELIVERED" || sale.version !== input.expectedVersion) throw new Error("INVALID_TRANSITION");
      if (new Set(input.lines.map(line => line.saleLineId)).size !== input.lines.length) throw new Error("RETURN_LINE_DUPLICATE");
      checkRefundNow(sale, input);
      // Under the Sale lock no other return of this sale can interleave; the database trigger re-checks per line.
      const previous = await tx.saleReturnLine.findMany({ where: { saleLineId: { in: sale.lines.map(l => l.id) } }, select: { saleLineId: true, receivedQuantity: true } });
      const returned = new Map<string, number>();
      for (const row of previous) returned.set(row.saleLineId, (returned.get(row.saleLineId) ?? 0) + row.receivedQuantity);
      const rows = input.lines.map(line => { const saleLine = sale.lines.find(l => l.id === line.saleLineId); if (!saleLine) throw new Error("RETURN_LINE_NOT_FOUND"); if ((returned.get(saleLine.id) ?? 0) + line.receivedQuantity > saleLine.quantity) throw new Error("RETURN_EXCEEDS_SOLD"); return { line, saleLine }; }).sort((a, b) => compare(a.saleLine.inventoryItemId, b.saleLine.inventoryItemId));
      const op = await operation(tx, userId, saleId, input, "RETURN");
      // I-4: the damaged quantity also moves stock (into the damaged bucket), so those items are locked too.
      const items = await lockItems(tx, userId, rows.filter(row => row.saleLine.inventoryItemId && (row.line.resellableQuantity || row.line.damagedQuantity)).map(row => row.saleLine.inventoryItemId));
      // I-5a: a UNIT line says per unit whether it is resellable or damaged; its units are locked after the items. A line sold
      // before its variant had units (no units recorded) cannot move a unit back: UNIT_RETURN_UNSUPPORTED.
      for (const { line, saleLine } of rows) {
        const unitLine = items.get(saleLine.inventoryItemId)?.product?.kind === "UNIT";
        if (!unitLine) { if (line.units?.length) throw new UnitOperationError("UNITS_NOT_ALLOWED", { saleLineId: line.saleLineId }); continue; }
        // I-5b: a line sold before its variant had units (none recorded) registers each returned phone with its IMEI.
        checkReturnUnits(line, openUnitIds([saleLine]), !(saleLine.units ?? []).length);
      }
      const newUnits = rows.flatMap(row => (row.line.units ?? []).flatMap(unit => "newUnit" in unit ? [unit.newUnit] : []));
      if (newUnits.length) await newReturnUnitsFree(tx, userId, newUnits);
      const units = await lockUnits(tx, userId, rows.flatMap(row => (row.line.units ?? []).flatMap(unit => "unitId" in unit ? [unit.unitId] : [])));
      // F4-5: the charge of a service order. Its row goes after the sale (Agents.md); the order is not opened again, its history says it.
      // F4-6: also the one that charged a product of the inventory, whose line is like any other: its stock comes back with this return.
      const costIds = rows.flatMap(row => row.saleLine.serviceCostId ?? []);
      const charged = costIds.length ? await tx.serviceOrderCost.findMany({ where: { ownerId: userId, id: { in: costIds } }, select: { orderId: true } }) : [];
      const services = [...new Set([...rows.flatMap(row => row.saleLine.serviceOrderId ?? []), ...charged.map(cost => cost.orderId)])].sort(compare);
      if (services.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM service_orders WHERE "ownerId" = ${userId} AND id IN (${Prisma.join(services)}) ORDER BY id FOR UPDATE`);
      const ret = await tx.saleReturn.create({ data: { saleId, userId, operationId: input.operationId, reason: input.reason } });
      for (const { line, saleLine } of rows) { await tx.saleReturnLine.create({ data: { returnId: ret.id, saleLineId: line.saleLineId, receivedQuantity: line.receivedQuantity, ...(saleLine.serviceOrderId ? { resellableQuantity: 0, damagedQuantity: line.receivedQuantity } : { resellableQuantity: line.resellableQuantity, damagedQuantity: line.damagedQuantity }) } }); returned.set(saleLine.id, (returned.get(saleLine.id) ?? 0) + line.receivedQuantity);
        // Its parts were already used, so the cost stays (nothing is resellable) and no stock moves.
        if (saleLine.serviceOrderId) continue;
        if (items.get(saleLine.inventoryItemId)?.product?.kind === "SERVICE") continue; // I-7: a returned service moves no stock (its money is settled below)
        if (line.units?.length) { const item = items.get(saleLine.inventoryItemId); if (!item) throw new Error("ITEM_NOT_FOUND"); await returnLineUnits(tx, userId, { saleId, saleLineId: saleLine.id, returnId: ret.id, operationId: input.operationId, reason: input.reason, item, returned: line.units, units }); continue; }
        if (line.resellableQuantity) { const item = items.get(saleLine.inventoryItemId); if (!item) throw new Error("ITEM_NOT_FOUND"); await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: { increment: line.resellableQuantity }, stockVersion: { increment: 1 } } }); await tx.inventoryMovement.create({ data: { itemId: item.id, saleId, saleLineId: saleLine.id, saleMovementRole: "SALE_RETURN_RESELLABLE", key: input.operationId, type: "IN", quantity: line.resellableQuantity, previousStock: item.stock, resultingStock: item.stock + line.resellableQuantity, delta: line.resellableQuantity, reason: input.reason, actorUserId: authorIn(userId), origin: "SALE" } }); item.stock += line.resellableQuantity; }
        // I-4 (contract 4): what comes back damaged enters the damaged bucket with its movement (key «<operationId>:damaged»,
        // so a line with both parts keeps one key per bucket). Returns before I-4 are not migrated.
        if (line.damagedQuantity) { const item = items.get(saleLine.inventoryItemId); if (!item) throw new Error("ITEM_NOT_FOUND"); await tx.inventoryItem.update({ where: { id: item.id }, data: { damagedStock: { increment: line.damagedQuantity } } }); await tx.inventoryMovement.create({ data: { itemId: item.id, saleId, saleLineId: saleLine.id, saleMovementRole: "SALE_RETURN_DAMAGED", bucket: "DAMAGED", key: `${input.operationId}:damaged`, type: "IN", quantity: line.damagedQuantity, previousStock: item.damagedStock, resultingStock: item.damagedStock + line.damagedQuantity, delta: line.damagedQuantity, reason: input.reason, actorUserId: authorIn(userId), origin: "SALE" } }); item.damagedStock += line.damagedQuantity; } }
      for (const orderId of services) await tx.serviceOrderEvent.create({ data: { ownerId: userId, orderId, action: "SALE_RETURNED", reason: input.reason, operationId: input.operationId, actorId: authorIn(userId) } });
      const complete = sale.lines.every(l => (returned.get(l.id) ?? 0) === l.quantity);
      const updated = await tx.sale.update({ where: { id: saleId }, data: { ...(complete ? { status: "RETURNED", returnedAt: new Date() } : {}), version: { increment: 1 } }, include: saleResultInclude });
      if (sale.paymentMode !== "TRACKED") { await succeed(tx, op, updated); return updated; }
      // The return lowers the effective total first against what is owed; only what was paid beyond it is excess.
      await settleSale(tx, ledgerWriter(tx, userId, input.operationId), userId, saleId, { refundNow: input.refundNow, reason: input.reason });
      const result = await trackedResult(tx, userId, saleId);
      await succeed(tx, op, result); return result;
    }); },
  };
}
