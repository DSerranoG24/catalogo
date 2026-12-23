import { NOT_A_PART } from "../services/spare-parts";
import { prisma } from "../config/prisma";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { inventoryItemSchema, type InventoryMovementInput } from "../schemas/inventory.schema";
import { inventoryBalance } from "../services/inventory-calculation";
import { currentPriceView } from "../services/current-price";
import { PHOTO_ORDER, variantPhoto } from "../services/inventory-photos";
import { randomUUID } from "node:crypto";
import { lockAccountForMoney, lockInventoryOwner } from "./account-lock";

// Kept here for its existing importers; the implementation lives with the account lock order.
export { lockInventoryOwner };

type BatchMovement = { id: string; rowId: string; operationId: string };
function movementData(userId: string, itemId: string, previousStock: number, input: InventoryMovementInput, batch?: BatchMovement) {
  const resultingStock = inventoryBalance(previousStock, input);
  return { ...input, itemId, previousStock, resultingStock, delta: resultingStock - previousStock, actorUserId: userId,
    origin: batch ? "INVENTORY_BATCH" : "MANUAL", batchId: batch?.id ?? null, batchRowId: batch?.rowId ?? null, batchOperationId: batch?.operationId ?? null };
}

export async function lockInventoryIdentity(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('inventory-identity-v1'), hashtext(${userId}))`;
}

type InventoryWithTerms = Prisma.InventoryItemGetPayload<{ include: { commercialTerms: true } }>;
export function inventoryItemView(item: InventoryWithTerms) {
  return { id: item.id, name: item.name, sku: item.sku, stock: item.stock, minimumStock: item.minimumStock, dataVersion: item.dataVersion, stockVersion: item.stockVersion,
    commercialTerms: item.commercialTerms ? { unitSalePrice: item.commercialTerms.unitSalePrice.toString(), referenceUnitCost: item.commercialTerms.referenceUnitCost?.toString() ?? null, currency: "COP" as const, version: item.commercialTerms.version } : null };
}

/** C-3: the answer of the item endpoints. Apart from inventoryItemView, which is stored and compared in the plans of the batches. */
export const pricedInventoryItemView = (item: InventoryWithTerms) => ({ ...inventoryItemView(item), ...currentPriceView(item.commercialTerms) });

export async function applyInventoryMovement(tx: Prisma.TransactionClient, userId: string, itemId: string, input: InventoryMovementInput, batch?: { id: string; rowId: string; operationId: string }) {
  // I-5a: the reference's kind comes with the lock; a UNIT variant's stock only moves with its units (IMEI).
  const rows = await tx.$queryRaw<{ id: string; kind?: string; archived?: boolean }[]>`SELECT i.id, p.kind::text AS kind, i."archivedAt" IS NOT NULL AS archived FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
    WHERE i.id = ${itemId} AND i."userId" = ${userId} FOR UPDATE OF i`;
  if (!rows.length) throw new Error("NOT_FOUND");
  const existing = await tx.inventoryMovement.findUnique({ where: { itemId_key: { itemId, key: input.key } } });
  if (existing) {
    if (existing.type !== input.type || existing.quantity !== input.quantity || existing.reason !== input.reason || existing.batchId !== (batch?.id ?? null)) throw new Error("KEY_CONFLICT");
    return existing;
  }
  if (rows[0]!.kind === "UNIT") throw new Error("UNIT_TRACKED");
  if (rows[0]!.kind === "SERVICE") throw new Error("SERVICE_NO_STOCK"); // I-7
  if (rows[0]!.archived) throw new Error("VARIANT_ARCHIVED"); // I-12: «Quitar variante»; it moves again once reactivated
  const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
  const data = movementData(userId, itemId, item.stock, input, batch);
  await tx.inventoryItem.update({ where: { id: itemId }, data: { stock: data.resultingStock, stockVersion: { increment: 1 } } });
  return tx.inventoryMovement.create({ data });
}

// The caller holds owner, batch and identity locks. Both entry points calculate
// through the same ledger rules; batch receipts handle replay before this write.
export async function applyInventoryBatchMovements(tx: Prisma.TransactionClient, userId: string, requests: { itemId: string; input: InventoryMovementInput; batch: BatchMovement }[]) {
  if (!requests.length) return [];
  const ids = requests.map(row => row.itemId);
  if (new Set(ids).size !== ids.length || ids.length > 500) throw new Error("BATCH_LIMIT");
  const items = await tx.$queryRaw<{ id: string; stock: number; kind: string; archived: boolean }[]>(Prisma.sql`SELECT i.id,i.stock,p.kind::text AS kind,i."archivedAt" IS NOT NULL AS archived FROM inventory_items i JOIN inventory_products p ON p.id=i."productId" AND p."ownerId"=i."userId"
    WHERE i."userId"=${userId} AND i.id IN (${Prisma.join(ids)}) ORDER BY i.id FOR UPDATE OF i`);
  // I-5a: a UNIT variant's stock only moves with its units (IMEI), never with a count.
  if (items.some(item => item.kind === "UNIT")) throw new Error("UNIT_TRACKED");
  if (items.some(item => item.kind === "SERVICE")) throw new Error("SERVICE_NO_STOCK"); // I-7: a service has no stock
  if (items.some(item => item.archived)) throw new Error("VARIANT_ARCHIVED"); // I-12
  const byId = new Map(items.map(item => [item.id, item]));
  const data = requests.map(row => { const item = byId.get(row.itemId); if (!item) throw new Error("NOT_FOUND"); return { id: randomUUID(), ...movementData(userId, row.itemId, item.stock, row.input, row.batch) }; });
  const changes = JSON.stringify(data.map(row => ({ id: row.itemId, stock: row.resultingStock })));
  const count = await tx.$executeRaw`UPDATE inventory_items i SET stock=x.stock,"stockVersion"=i."stockVersion"+1,"updatedAt"=CURRENT_TIMESTAMP FROM jsonb_to_recordset(${changes}::jsonb) AS x(id text,stock integer) WHERE i.id=x.id AND i."userId"=${userId}`;
  if (count !== data.length) throw new Error("STALE_BATCH");
  await tx.inventoryMovement.createMany({ data }); return data;
}

function sameInventoryItem(item: { name: string; sku: string; minimumStock: number }, input: z.infer<typeof inventoryItemSchema>) {
  return item.name === input.name && item.sku === input.sku && item.minimumStock === input.minimumStock;
}

/** Also the grid of a Vender before I-7: without the spare parts. */
export async function listInventory(userId: string, page: number, q: string, database = prisma) {
  const term = q.replace(/[\\%_]/g, "\\$&");
  const where = { userId, archivedAt: null, product: { is: NOT_A_PART }, OR: [{ name: { contains: term, mode: "insensitive" as const } }, { sku: { contains: term, mode: "insensitive" as const } }] };
  return database.$transaction(async tx => ({
    // I-2: imagePath (the variant's main photo, or else its reference's) becomes an optional signed imageUrl in the route.
    items: (await tx.inventoryItem.findMany({ where, include: { commercialTerms: true, images: { orderBy: PHOTO_ORDER, take: 1, select: { storagePath: true } },
      product: { select: { kind: true, images: { orderBy: PHOTO_ORDER, take: 1, select: { storagePath: true } } } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 24, take: 24 }))
      // I-5b: kind (new, optional): Vender asks for the phones of a UNIT line before confirming.
      .map(item => ({ ...pricedInventoryItemView(item), kind: item.product.kind, imagePath: variantPhoto(item.product, item)?.storagePath ?? null })),
    total: await tx.inventoryItem.count({ where }), page,
  }), { isolationLevel: "RepeatableRead" });
}

export async function createInventory(userId: string, input: z.infer<typeof inventoryItemSchema>, database = prisma) {
  try {
    return await database.$transaction(async tx => {
      await lockInventoryOwner(tx, userId);
      await lockInventoryIdentity(tx, userId);
      const existing = await tx.inventoryItem.findFirst({ where: { id: input.id, userId } });
      if (existing) {
        if (!sameInventoryItem(existing, input)) throw new Error("KEY_CONFLICT");
        return existing;
      }
      return tx.inventoryItem.create({ data: { ...input, userId } });
    });
  } catch (error) {
    // A concurrent identical insert may win after the initial read. Recover only an owned match.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const existing = await database.inventoryItem.findFirst({ where: { id: input.id, userId, user: { closedAt: null } } });
    if (!existing || !sameInventoryItem(existing, input)) throw error;
    return existing;
  }
}

export async function moveInventory(userId: string, itemId: string, input: InventoryMovementInput, database = prisma) {
  return database.$transaction(async tx => {
    // Moves stock: account money lock, then users FOR SHARE, then the item (Agents.md, lock order).
    await lockAccountForMoney(tx, userId);
    return applyInventoryMovement(tx, userId, itemId, input);
  });
}

export async function inventoryHistory(userId: string, itemId: string, page: number, database = prisma) {
  return database.$transaction(async tx => {
    if (!await tx.inventoryItem.findFirst({ where: { id: itemId, userId } })) throw new Error("NOT_FOUND");
    return {
      // I-4: the loss of a write-off is BigInt in the database; money travels as a decimal string.
      movements: (await tx.inventoryMovement.findMany({ where: { itemId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 24, take: 24 }))
        .map(movement => ({ ...movement, lossUnitCost: movement.lossUnitCost?.toString() ?? null, lossTotal: movement.lossTotal?.toString() ?? null,
          // F2c-5: also the cost of a purchase; as a BigInt it broke the answer of every variant with one (F2c-2 to F2c-4).
          unitCost: movement.unitCost?.toString() ?? null, costTotal: movement.costTotal?.toString() ?? null })),
      total: await tx.inventoryMovement.count({ where: { itemId } }), page,
    };
  }, { isolationLevel: "RepeatableRead" });
}
