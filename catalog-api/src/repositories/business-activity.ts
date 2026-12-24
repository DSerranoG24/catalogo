import type { Prisma } from "@prisma/client";
import { authorIn } from "../config/business-context";

/**
 * A-1c (docs/business-contract.md, 3.6 and 8): who did what leaves no other trace, in the same transaction as the change. What already has a
 * receipt, a movement or an event with its author does not come here. Only ids and these fixed names: never a name, an amount nor a text.
 */
export type BusinessAction =
  | "ORDER_PENDING" | "ORDER_CONFIRMED" | "ORDER_COMPLETED" | "ORDER_CANCELLED" | "ORDER_ANONYMIZED" | "ORDER_DELETED"
  | "STORE_UPDATED" | "BANNER_CREATED" | "BANNER_UPDATED" | "BANNER_DELETED" | "BANNERS_REORDERED"
  | "CUSTOMER_CREATED" | "CUSTOMER_UPDATED" | "CUSTOMER_ARCHIVED" | "CUSTOMER_REACTIVATED"
  | "VARIANT_CREATED" | "VARIANT_UPDATED" | "VARIANT_PRICE_UPDATED" | "VARIANT_IMAGE_ADDED" | "VARIANT_IMAGE_PRIMARY" | "VARIANT_IMAGE_DELETED"
  | "INVENTORY_BATCH_APPLIED" | "INVENTORY_BATCH_CANCELLED" | "INVENTORY_EXPORTED"
  | "RECEIVABLE_SETTINGS_UPDATED";
export type ActivityEntity = "ORDER" | "STORE" | "BANNER" | "CUSTOMER" | "VARIANT" | "INVENTORY_BATCH" | "INVENTORY" | "RECEIVABLE_SETTINGS";

export async function recordActivity(tx: Prisma.TransactionClient, businessId: string, action: BusinessAction, entityKind: ActivityEntity, entityId?: string) {
  // createMany: a single INSERT, without reading the row back.
  await tx.businessActivity.createMany({ data: { businessId, actorId: authorIn(businessId), action, entityKind, entityId: entityId ?? null } });
}
