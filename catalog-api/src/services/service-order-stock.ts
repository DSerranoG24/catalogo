import { Prisma, type ServiceOrder } from "@prisma/client";
import type { z } from "zod";
import { insertUnit, lockUnits, moveUnit, notVoided } from "../repositories/inventory-units";
import { searchCondition } from "../repositories/inventory-v2.repository";
import type { passToStockSchema } from "../schemas/service-order.schema";
import { defaultWarrantyDays } from "./inventory-v2";
import { orderCode, ServiceOrderError } from "./service-orders";
import { PART_OPTIONS_MAX } from "./service-order-parts";
import { authorIn } from "../config/business-context";

/**
 * «Pasar a inventario» of an abandoned device, F4-6 (docs/service-contract.md, 7, 16.5 and 22.5): one entry of 1, linked to the order, and only once.
 *
 * - REENTRY: the account already knows that IMEI because it sold it. Its unit comes back (SOLD → AVAILABLE), used and with a cost of 0; its sale
 *   keeps its figures and only releases the phone.
 * - UNIT: an IMEI that the account never had: a used unit with a cost of 0.
 * - QUANTITY: without IMEI, or for parts: one more of a product or of a spare part.
 *
 * The caller holds the money and the identity locks, and the order FOR UPDATE. The item and then the unit are locked here.
 */
type Tx = Prisma.TransactionClient;
type Input = z.infer<typeof passToStockSchema>;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };

/** The unit of the account with the IMEI or the serial of the order, or the one of its claim; never one of a voided purchase (F2c-5b). */
async function knownUnit(tx: Tx, order: ServiceOrder, imei: string | null) {
  const claim = order.warrantyClaimId ? await tx.warrantyClaim.findFirst({ where: { id: order.warrantyClaimId, ownerId: order.ownerId }, select: { unitId: true } }) : null;
  const same = [...(claim?.unitId ? [{ id: claim.unitId }] : []), ...(imei ? [{ imei1: imei }, { imei2: imei }] : []), ...(order.deviceSerial ? [{ serial: order.deviceSerial }] : [])];
  if (!same.length) return null;
  return tx.inventoryUnit.findFirst({ where: { ownerId: order.ownerId, OR: same, ...notVoided }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, itemId: true, status: true, imei1: true, item: { select: { name: true, sku: true, archivedAt: true, product: { select: { status: true } } } } } });
}

/** A new reference for the device: one variant, used and with a cost of 0, so its profit is the whole price. Its SKU comes from the order. */
async function newReference(tx: Tx, order: ServiceOrder, kind: "UNIT" | "QUANTITY", input: NonNullable<Input["newProduct"]>) {
  const { ownerId } = order, base = orderCode(order.number), taken = new Set((await tx.inventoryItem.findMany({ where: { userId: ownerId, sku: { startsWith: base } }, select: { sku: true } })).map(row => row.sku));
  let sku = base;
  for (let next = 2; taken.has(sku); next++) sku = `${base}-${next}`;
  const part = input.internalUse === true;
  const product = await tx.inventoryProduct.create({ data: { ownerId, name: input.name, kind, internalUse: part } });
  const item = await tx.inventoryItem.create({ data: { userId: ownerId, productId: product.id, name: input.name, sku, condition: "USED", warrantyDays: defaultWarrantyDays(kind, "USED") } });
  if (part || input.price != null) await tx.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: part ? 0n : input.price!, referenceUnitCost: 0n } });
  return item.id;
}

export async function passToStock(tx: Tx, order: ServiceOrder, input: Input) {
  const { ownerId } = order, { operationId } = input, reason = `Equipo abandonado de ${orderCode(order.number)}`;
  if (order.status !== "ABANDONED") fail("SERVICE_STOCK_STATUS");
  if (order.stockItemId) fail("SERVICE_STOCK_DONE");
  const imei = order.deviceImei ?? input.imei ?? null, known = await knownUnit(tx, order, imei);
  if (input.mode === "REENTRY" && !known) return fail("SERVICE_STOCK_UNKNOWN");
  if (input.mode !== "REENTRY" && known) fail("SERVICE_STOCK_KNOWN", {}, `Ese equipo ya está en tu inventario: ${known.item.name}. Elige «Volver a ingresarlo».`);
  if (known && known.status !== "SOLD") fail("SERVICE_STOCK_UNIT_STATUS");
  if (input.mode === "UNIT" && !imei) fail("SERVICE_STOCK_IMEI");
  const kind = input.mode === "QUANTITY" ? "QUANTITY" as const : "UNIT" as const;
  const itemId = known ? known.itemId : input.itemId ?? await newReference(tx, order, kind, input.newProduct!);
  const [item] = await tx.$queryRaw<{ stock: number; name: string; kind: string; status: string }[]>`SELECT i.stock, i.name, p.kind::text AS kind, CASE WHEN i."archivedAt" IS NOT NULL THEN 'ARCHIVED' ELSE p.status::text END AS status FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
    WHERE i.id = ${itemId} AND i."userId" = ${ownerId} FOR UPDATE OF i`;
  if (!item) return fail("SERVICE_PRODUCT_NOT_FOUND");
  if (item.status === "ARCHIVED") fail("SERVICE_PRODUCT_ARCHIVED");
  if (item.kind !== kind) fail("SERVICE_STOCK_KIND", {}, kind === "UNIT" ? "Ese producto no se maneja por IMEI. Elige uno que sí, o crea uno nuevo." : "Ese producto se maneja por IMEI. Elige uno por cantidad, o crea uno nuevo.");
  if (item.stock >= 2147483647) fail("SERVICE_PART_LIMIT");
  let unitId: string | null = null;
  if (known) {
    const unit = (await lockUnits(tx, ownerId, [known.id])).get(known.id)!;
    if (unit.status !== "SOLD") fail("SERVICE_STOCK_UNIT_STATUS");
    await tx.saleLineUnit.updateMany({ where: { ownerId, unitId: unit.id, releasedAt: null }, data: { releasedAt: new Date(), releaseKind: "SERVICE_REENTRY" } });
    await tx.inventoryUnit.update({ where: { id: unit.id }, data: { condition: "USED", purchaseCost: 0n } });
    await moveUnit(tx, ownerId, unit, "AVAILABLE", { action: "SERVICE_REENTRY", reason, operationId, actorId: authorIn(ownerId) });
    unitId = unit.id;
  } else if (kind === "UNIT") unitId = (await insertUnit(tx, ownerId, itemId, { imei1: imei!, serial: order.deviceSerial, condition: "USED", purchaseCost: "0" }, { action: "RECEIVED", reason, operationId, actorId: authorIn(ownerId) })).id;
  await tx.inventoryMovement.create({ data: { itemId, unitId, key: unitId ? `${operationId}:${unitId}` : operationId, type: "IN", quantity: 1, previousStock: item.stock, resultingStock: item.stock + 1, delta: 1, reason, actorUserId: authorIn(ownerId), origin: "SERVICE_ORDER", serviceOrderId: order.id } });
  await tx.inventoryItem.update({ where: { id: itemId }, data: { stock: item.stock + 1, stockVersion: { increment: 1 } } });
  const after = await tx.serviceOrder.update({ where: { id: order.id }, data: { stockItemId: itemId, stockUnitId: unitId } });
  return { after, name: item.name };
}

/** What the panel needs to ask: if the account already knows the device, and the products it can go into. */
export async function stockOptions(tx: Tx, order: ServiceOrder, { q, kind, imei }: { q: string; kind: "UNIT" | "QUANTITY"; imei?: string | null }) {
  const { ownerId } = order, unit = await knownUnit(tx, order, order.deviceImei ?? imei ?? null), condition = q ? searchCondition(q) : null;
  const rows = condition ? await tx.$queryRaw<{ itemId: string; name: string; sku: string; stock: number; internalUse: boolean; unitCost: string | null }[]>(Prisma.sql`SELECT i.id AS "itemId", i.name, i.sku, i.stock, p."internalUse", t."referenceUnitCost"::text AS "unitCost"
      FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId" LEFT JOIN item_commercial_terms t ON t."itemId" = i.id
     WHERE i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND p.status = 'ACTIVE' AND p.kind::text = ${kind} AND (${condition.sql} OR i.sku = ${q.trim().toUpperCase()}) ORDER BY i.name, i.id LIMIT ${PART_OPTIONS_MAX}`) : [];
  return { known: unit ? { unitId: unit.id, itemId: unit.itemId, name: unit.item.name, sku: unit.item.sku, imei: unit.imei1, canReturn: unit.status === "SOLD" && unit.item.product.status === "ACTIVE" && !unit.item.archivedAt } : null, items: rows };
}
