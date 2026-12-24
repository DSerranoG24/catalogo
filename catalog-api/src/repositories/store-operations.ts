import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { canonicalRequest } from "../services/inventory-v2";
import { InventoryV2Error, lockInventoryWrite } from "./inventory-v2.repository";

/**
 * Catálogo, C-7b (docs/catalog-contract.md, 7): the idempotency receipts of the store, «Mi negocio» and the deletion of a catalog live in
 * store_operations. A receipt keeps only ids, states and counts, never personal data nor texts of the business: a repeated operation
 * answers the same receipt, and what the screen shows is read again (the store, the ficha, the categories). The database refuses
 * anything else (CHECK store_operations_valid), and the closure of the account deletes them.
 */
export const STORE_OPERATION_KINDS = ["CATALOG_DELETE", "STORE_CREATE", "STORE_PUBLICATION", "STORE_FEATURED", "STORE_CATEGORIES", "STORE_BRAND", "BUSINESS_PROFILE", "BUSINESS_LOGO"] as const;
export type StoreOperationKind = typeof STORE_OPERATION_KINDS[number];
/** Flat: numbers, booleans and, only under a key ending in «Id», an identifier. */
export type StoreReceipt = Record<string, number | boolean | string>;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/;
type Tx = Prisma.TransactionClient;

/** The same rule as the CHECK of the table, before writing: a mistake fails here with a clear code and not as a database error. */
export function assertStoreReceipt(result: unknown): asserts result is StoreReceipt {
  const allowed = (key: string, value: unknown) => typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
    || (key.endsWith("Id") && typeof value === "string" && IDENTIFIER.test(value));
  if (!result || typeof result !== "object" || Array.isArray(result) || !Object.entries(result).every(([key, value]) => allowed(key, value))) throw new Error("STORE_RECEIPT_NOT_ALLOWED");
}

/** The receipt of this operation of the owner, or null. The caller already holds the account lock. */
export const findStoreReceipt = (tx: Tx, ownerId: string, operationId: string) => tx.storeOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId } } });

export async function saveStoreReceipt(tx: Tx, ownerId: string, operationId: string, kind: StoreOperationKind, requestHash: string, result: StoreReceipt) {
  assertStoreReceipt(result);
  await tx.storeOperation.create({ data: { ownerId, operationId, kind, requestHash, result } });
}

const fail = (code: string): never => { throw new InventoryV2Error(code); };

/**
 * The idempotent write of the store and «Mi negocio»: the locks of Inventario v2 ("money": the account money lock first), the receipt
 * and the work. The hash is the one of C-6 and C-7 (kind, resource and body), so the receipts moved by the migration still match.
 */
export function makeStoreWrite(database = prisma) {
  return async function write<T extends StoreReceipt>(ownerId: string, operationId: string, kind: StoreOperationKind, resourceId: string, input: unknown, locks: "standard" | "money",
    work: (tx: Tx) => Promise<{ result: T }>): Promise<{ result: T; idempotent: boolean }> {
    const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind: kind, resourceId, input })).digest("hex");
    return database.$transaction(async tx => {
      await lockInventoryWrite(tx, ownerId, locks);
      const prior = await findStoreReceipt(tx, ownerId, operationId);
      if (prior) {
        if (prior.kind !== kind || prior.requestHash !== requestHash) fail("IDEMPOTENCY_CONFLICT");
        return { result: prior.result as T, idempotent: true };
      }
      const { result } = await work(tx);
      await saveStoreReceipt(tx, ownerId, operationId, kind, requestHash, result);
      return { result, idempotent: false };
    }, { timeout: 30000 });
  };
}
