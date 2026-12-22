import { Prisma } from "@prisma/client";

/**
 * F2c-2, decision of the owner (22/12/2026; docs/sales-contract.md, «El precio cambió»): a change that only touches the cost of a variant
 * (a purchase, «Editar costo») no longer invalidates the sales in draft. The database raises the terms version on any change of price,
 * offer or cost (trigger inventory_terms_version), and the confirmation compares that version: so the write that changes only the cost
 * moves the draft lines that saw the version before to the new version and the new cost, in its own transaction. A line saved with an
 * older version (a change of price in between) is not touched and still answers PRICE_CHANGED. No migration.
 *
 * Lock order (Agents.md): the drafts are sales, so they are locked FOR UPDATE, by id, before the inventory items. A draft saved by another
 * transaction after this lock keeps the version it read and is confirmed with PRICE_CHANGED, as before: never a wrong cost.
 */
type Tx = Prisma.TransactionClient;

/** Locks the owner's sales in draft that have a line of any of these variants (FOR UPDATE, by id). Before the items. */
export async function lockDraftSales(tx: Tx, ownerId: string, itemIds: string[]): Promise<string[]> {
  const unique = [...new Set(itemIds)].sort();
  if (!unique.length) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT s.id FROM "Sale" s
     WHERE s."userId" = ${ownerId} AND s.status = 'DRAFT'
       AND EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."saleId" = s.id AND l."inventoryItemId" IN (${Prisma.join(unique)}))
     ORDER BY s.id FOR UPDATE OF s`);
  return rows.map(row => row.id);
}

/**
 * After a change of only the cost of one variant (price, offer and currency equal): the lines of the locked drafts that were saved with
 * `fromVersion` take `toVersion` and the new cost, the one that will be in force when they are confirmed. Returns how many lines moved.
 */
export async function keepDraftsOnCostChange(tx: Tx, saleIds: string[], itemId: string, fromVersion: number, toVersion: number, cost: bigint | null) {
  if (!saleIds.length || fromVersion === toVersion) return 0;
  return tx.$executeRaw(Prisma.sql`
    UPDATE "SaleLine" SET "commercialTermsVersion" = ${toVersion}, "unitCost" = ${cost}
     WHERE "saleId" IN (${Prisma.join(saleIds)}) AND "inventoryItemId" = ${itemId} AND "commercialTermsVersion" = ${fromVersion}`);
}

/** True when two versions of the terms differ only in the cost: the rule above applies. */
export function onlyCostChanged(before: TermsFields, after: TermsFields) {
  return before.currency === after.currency && before.unitSalePrice === after.unitSalePrice && before.offerPrice === after.offerPrice
    && day(before.offerStartsOn) === day(after.offerStartsOn) && day(before.offerEndsOn) === day(after.offerEndsOn) && before.referenceUnitCost !== after.referenceUnitCost;
}
type TermsFields = { currency: string; unitSalePrice: bigint; referenceUnitCost: bigint | null; offerPrice: bigint | null; offerStartsOn: Date | null; offerEndsOn: Date | null };
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
