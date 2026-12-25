import type { z } from "zod";
import { prisma } from "../config/prisma";
import { pricedInventoryItemView, lockInventoryIdentity, lockInventoryOwner } from "../repositories/inventory.repository";
import type { inventoryEditSchema, inventoryTermsSchema } from "../schemas/inventory-batch.schema";
import { recordActivity } from "../repositories/business-activity";

// T-3: the batches of before were retired (the import of Inventario is inventory-import.repository). These two edit one item of the old list.
export async function editInventoryItem(userId: string, id: string, input: z.infer<typeof inventoryEditSchema>) {
  return prisma.$transaction(async tx => {
    await lockInventoryOwner(tx, userId); await lockInventoryIdentity(tx, userId);
    await tx.$queryRaw`SELECT id FROM inventory_items WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
    const item = await tx.inventoryItem.findFirst({ where: { id, userId } }); if (!item) throw new Error("NOT_FOUND");
    if (item.dataVersion !== input.expectedVersion) throw new Error("VERSION_CONFLICT");
    await recordActivity(tx, userId, "VARIANT_UPDATED", "VARIANT", id);
    return pricedInventoryItemView(await tx.inventoryItem.update({ where: { id }, data: { name: input.name, sku: input.sku, minimumStock: input.minimumStock }, include: { commercialTerms: true } }));
  });
}
export async function setInventoryTerms(userId: string, id: string, input: z.infer<typeof inventoryTermsSchema>) {
  return prisma.$transaction(async tx => {
    await lockInventoryOwner(tx, userId);
    await tx.$queryRaw`SELECT id FROM inventory_items WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
    const item = await tx.inventoryItem.findFirst({ where: { id, userId }, include: { commercialTerms: true } }); if (!item) throw new Error("NOT_FOUND");
    if ((item.commercialTerms?.version ?? null) !== input.expectedVersion || input.unitSalePrice === undefined || input.referenceUnitCost === undefined) throw new Error("VERSION_CONFLICT");
    await tx.itemCommercialTerms.upsert({ where: { itemId: id }, create: { itemId: id, userId, unitSalePrice: BigInt(input.unitSalePrice), referenceUnitCost: input.referenceUnitCost === null ? null : BigInt(input.referenceUnitCost) }, update: { unitSalePrice: BigInt(input.unitSalePrice), referenceUnitCost: input.referenceUnitCost === null ? null : BigInt(input.referenceUnitCost) } });
    await recordActivity(tx, userId, "VARIANT_PRICE_UPDATED", "VARIANT", id);
    return pricedInventoryItemView(await tx.inventoryItem.findUniqueOrThrow({ where: { id }, include: { commercialTerms: true } }));
  });
}
