import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { fail, lockSupplier, type Tx } from "./purchase-core";
import { purchaseBalances } from "./payables.repository";
import { lockUnits, moveUnit } from "./inventory-units";
import { goneMessage, purchaseLabel, roundHalfUp, undoAverage, voidExits } from "../services/purchases";
import { returnLabel } from "../services/supplier-returns";
import { keepDraftsOnCostChange, lockDraftSales } from "../services/draft-cost";
import { authorIn } from "../config/business-context";

/**
 * Voiding a purchase (F2c-5, docs/purchases-contract.md, 6.5 and 19). Decision 1A: only while everything that entered is still in stock.
 * Nothing is deleted: each line gets its compensating exits, its phones leave the inventory and its cost is undone. The preview and the
 * write share `voidPlan`, so what the owner confirms is what is done.
 */
/** Phones of each UNIT variant that are still in the shop (reserved ones too): the base of its average (contract 6.1). */
export async function phonesInShop(tx: Tx, ownerId: string, itemIds: string[]) {
  if (!itemIds.length) return new Map<string, number>();
  const rows = await tx.$queryRaw<{ itemId: string; n: number }[]>(Prisma.sql`
    SELECT "itemId", count(*)::int AS n FROM inventory_units WHERE "ownerId" = ${ownerId} AND "itemId" IN (${Prisma.join(itemIds)})
       AND status IN ('AVAILABLE', 'RESERVED', 'DAMAGED', 'IN_REPAIR', 'AT_SUPPLIER') GROUP BY "itemId"`);
  return new Map(rows.map(row => [row.itemId, row.n]));
}

/** The returns in force of a purchase: while it has one, it is not voided. */
async function activeReturns(tx: Tx, ownerId: string, purchaseId: string) {
  return (await tx.supplierReturn.findMany({ where: { ownerId, purchaseId, status: "REGISTERED" }, orderBy: { number: "asc" }, select: { id: true, number: true } })).map(row => ({ id: row.id, label: returnLabel(row.number) }));
}

/** What voiding this purchase would do now, line by line, and what prevents it. Reads only. */
export async function voidPlan(tx: Tx, ownerId: string, purchaseId: string) {
  const purchase = await tx.purchase.findFirst({ where: { id: purchaseId, ownerId }, include: { supplier: { select: { id: true, name: true } },
    lines: { orderBy: { position: "asc" }, include: { units: { orderBy: { position: "asc" }, include: { unit: { select: { id: true, imei1: true, status: true } } } } } } } }) ?? fail("PURCHASE_NOT_FOUND");
  const itemIds = purchase.lines.map(line => line.itemId);
  const items = new Map((await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } }, select: { id: true, productId: true, product: { select: { internalUse: true } }, stock: true, damagedStock: true, atSupplierStock: true,
    commercialTerms: { select: { referenceUnitCost: true, version: true } } } })).map(item => [item.id, item]));
  const phones = await phonesInShop(tx, ownerId, purchase.lines.filter(line => line.units.length).map(line => line.itemId));
  // Sold since the purchase, less what came back (also as damaged): it only words the refusal.
  const sold = new Map((await tx.$queryRaw<{ itemId: string; n: number }[]>(Prisma.sql`
    SELECT "itemId", sum(-delta)::int AS n FROM inventory_movements WHERE origin = 'SALE' AND "itemId" IN (${Prisma.join(itemIds)}) AND "createdAt" >= ${purchase.createdAt} GROUP BY "itemId"`)).map(row => [row.itemId, row.n]));
  const balance = (await purchaseBalances(tx, ownerId, [purchaseId])).get(purchaseId) ?? 0n;
  const lines = purchase.lines.map(line => {
    const item = items.get(line.itemId)!, isUnit = line.units.length > 0, cost = item.commercialTerms?.referenceUnitCost ?? null;
    const buckets = { AVAILABLE: item.stock, DAMAGED: item.damagedStock, AT_SUPPLIER: item.atSupplierStock };
    const stock = isUnit ? phones.get(item.id) ?? 0 : item.stock + item.damagedStock + item.atSupplierStock;
    const gone = line.units.filter(row => row.unit.status !== "AVAILABLE").map(row => ({ unitId: row.unitId, imei1: row.unit.imei1, status: row.unit.status }));
    const missing = isUnit ? gone.length : Math.max(0, line.quantity - stock);
    const after = missing ? null : undoAverage(BigInt(stock), cost, { quantity: BigInt(line.quantity), landed: line.landedTotal, stockBefore: BigInt(line.stockBefore), costBefore: line.costBefore, costAfter: line.costAfter });
    return { line, item, buckets, stock, cost, gone, missing, after,
      message: missing ? goneMessage({ name: line.itemNameSnapshot, quantity: line.quantity, missing, sold: sold.get(line.itemId) ?? 0, units: gone }) : null };
  });
  const paid = purchase.status === "REGISTERED" ? purchase.creditAmount - balance : 0n;
  const revision = createHash("sha256").update(JSON.stringify(lines.map(l => [l.line.id, l.buckets, l.stock, String(l.cost), l.after && String(l.after.cost)]))).digest("hex");
  // F2c-7: a purchase with returns in force is not voided: they are reversed first.
  return { purchase, lines, paid, revision, returns: await activeReturns(tx, ownerId, purchaseId) };
}
type VoidPlan = Awaited<ReturnType<typeof voidPlan>>;
const goneDetails = (plan: VoidPlan) => plan.lines.filter(l => l.missing > 0).map(l => ({ lineId: l.line.id, itemId: l.line.itemId, productId: l.item.productId, part: l.item.product.internalUse, itemName: l.line.itemNameSnapshot, quantity: l.line.quantity, missing: l.missing, units: l.gone, message: l.message }));

/** The preview that the owner confirms: units that leave, cost before and after of each line, notices and, if it cannot be, why. */
export async function voidPreview(tx: Tx, ownerId: string, purchaseId: string) {
  const plan = await voidPlan(tx, ownerId, purchaseId), { purchase } = plan, gone = goneDetails(plan);
  return {
    purchaseId, label: purchaseLabel(purchase.number), version: purchase.version, status: purchase.status, supplier: purchase.supplier,
    canVoid: purchase.status === "REGISTERED" && plan.paid === 0n && !plan.returns.length && !gone.length, revision: plan.revision,
    total: purchase.total, paidAmount: purchase.paidAmount, creditAmount: purchase.creditAmount,
    /** What the abonos have paid of its credit: above 0 it is not voided until they are reversed. */ appliedPayments: plan.paid, activeReturns: plan.returns,
    blockers: gone,
    lines: plan.lines.map(l => ({ lineId: l.line.id, itemId: l.line.itemId, productId: l.item.productId, itemName: l.line.itemNameSnapshot, sku: l.line.skuSnapshot, quantity: l.line.quantity,
      stockBefore: l.stock, stockAfter: l.after ? l.stock - l.line.quantity : null, costBefore: l.cost, costAfter: l.after?.cost ?? null, outcome: l.after?.outcome ?? null,
      units: l.line.units.map(row => ({ unitId: row.unitId, imei1: row.unit.imei1, status: row.unit.status })) })),
  };
}

/**
 * Voids it, inside the money transaction. Locks after the account and the receipt: sales in draft of its variants -> supplier -> purchase ->
 * items by id -> phones by id. The purchase becomes VOIDED before its lines get their three figures (the triggers ask for that order).
 */
export async function voidPurchase(tx: Tx, ownerId: string, purchaseId: string, input: { operationId: string; expectedVersion: number; expectedRevision?: string | undefined; reason: string }) {
  const found = await tx.purchase.findFirst({ where: { id: purchaseId, ownerId }, select: { supplierId: true, lines: { select: { itemId: true, units: { select: { unitId: true } } } } } }) ?? fail("PURCHASE_NOT_FOUND");
  const itemIds = found.lines.map(line => line.itemId).sort();
  const drafts = await lockDraftSales(tx, ownerId, itemIds);
  await lockSupplier(tx, ownerId, found.supplierId);
  await tx.$queryRaw`SELECT id FROM purchases WHERE id = ${purchaseId} AND "ownerId" = ${ownerId} FOR UPDATE`;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM inventory_items WHERE "userId" = ${ownerId} AND id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`);
  const units = await lockUnits(tx, ownerId, found.lines.flatMap(line => line.units.map(row => row.unitId)));

  const plan = await voidPlan(tx, ownerId, purchaseId), { purchase } = plan;
  if (purchase.status === "VOIDED") fail("PURCHASE_ALREADY_VOIDED");
  if (purchase.version !== input.expectedVersion) fail("VERSION_CONFLICT");
  if (plan.paid > 0n) fail("PURCHASE_HAS_PAYMENTS", { supplierId: purchase.supplierId, appliedPayments: plan.paid.toString() });
  if (plan.returns.length) fail("PURCHASE_HAS_RETURNS", { returns: plan.returns });
  const gone = goneDetails(plan);
  if (gone.length) fail("PURCHASE_STOCK_GONE", { lines: gone });
  if (input.expectedRevision !== undefined && input.expectedRevision !== plan.revision) fail("VOID_PREVIEW_CHANGED");

  const reason = `Anulación de la compra ${purchaseLabel(purchase.number)}`;
  await tx.purchase.update({ where: { id: purchaseId }, data: { status: "VOIDED", voidedAt: new Date(), voidReason: input.reason, voidOperationId: input.operationId } });
  for (const { line, item, buckets, stock, cost, after } of plan.lines) {
    const left = { ...buckets };
    const exit = async (values: { bucket: keyof typeof left; quantity: number; costTotal: bigint; unitId?: string }) => {
      const previous = left[values.bucket]; left[values.bucket] = previous - values.quantity;
      await tx.inventoryMovement.create({ data: { itemId: item.id, key: `${input.operationId}:${values.unitId ?? `${line.position}:${values.bucket}`}`, type: "OUT", quantity: values.quantity, previousStock: previous,
        resultingStock: left[values.bucket], delta: -values.quantity, reason, actorUserId: authorIn(ownerId), origin: "PURCHASE", bucket: values.bucket, purchaseId, purchaseLineId: line.id, unitId: values.unitId ?? null,
        unitCost: roundHalfUp(values.costTotal, BigInt(values.quantity)), costTotal: values.costTotal } });
    };
    if (line.units.length) for (const row of line.units) {
      await moveUnit(tx, ownerId, units.get(row.unitId)!, "WRITTEN_OFF", { action: "PURCHASE_VOIDED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
      await exit({ bucket: "AVAILABLE", quantity: 1, costTotal: row.landedUnitCost, unitId: row.unitId });
    } else for (const part of voidExits(line.quantity, line.landedTotal, buckets)) await exit(part);
    await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: left.AVAILABLE, damagedStock: left.DAMAGED, atSupplierStock: left.AT_SUPPLIER, stockVersion: { increment: 1 } } });
    // Only the cost changes: the price of sale that the purchase may have set stays, and the sales in draft take the new cost.
    if (item.commercialTerms && after!.cost !== cost) {
      const saved = await tx.itemCommercialTerms.update({ where: { itemId: item.id }, data: { referenceUnitCost: after!.cost } });
      await keepDraftsOnCostChange(tx, drafts, item.id, item.commercialTerms.version, saved.version, after!.cost);
    }
    // voidCostAfter cannot be null in the table: a blank result is stored as 0 and read back from the other columns (voidedLine).
    await tx.purchaseLine.update({ where: { id: line.id }, data: { voidStockBefore: stock, voidCostBefore: cost, voidCostAfter: after!.cost ?? 0n } });
  }
}

/** What the void did to a line, computed again from its immutable columns: the only way to tell «no cost» from a cost of $0. */
export function voidedLine(line: { quantity: number; landedTotal: bigint; stockBefore: number; costBefore: bigint | null; costAfter: bigint; voidStockBefore: number | null; voidCostBefore: bigint | null }) {
  if (line.voidStockBefore === null) return null;
  const after = undoAverage(BigInt(line.voidStockBefore), line.voidCostBefore, { quantity: BigInt(line.quantity), landed: line.landedTotal, stockBefore: BigInt(line.stockBefore), costBefore: line.costBefore, costAfter: line.costAfter });
  return { stockBefore: line.voidStockBefore, stockAfter: line.voidStockBefore - line.quantity, costBefore: line.voidCostBefore, costAfter: after.cost, outcome: after.outcome };
}
