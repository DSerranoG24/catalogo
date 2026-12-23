import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { lockAccountForMoney, lockInventoryOwner } from "./account-lock";
import { lockInventoryIdentity } from "./inventory.repository";
import { isReceiptRef, jsonSafe, receiptRef } from "../services/receipt-ref";

/** What every write of Compras shares (docs/purchases-contract.md, 8): its errors, the idempotent transaction and the lock of the supplier. */
export class PurchaseError extends Error {
  constructor(public readonly code: string, public readonly details?: Record<string, unknown>) { super(code); this.name = "PurchaseError"; }
}
export const fail = (code: string, details?: Record<string, unknown>): never => { throw new PurchaseError(code, details); };
export type Tx = Prisma.TransactionClient;
export type Keys = { operationId: string; requestId: string };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/** requestId identifies a transmission, not the command (the rule of Ventas and Gastos). */
export function purchaseCommandHash(kind: string, resourceId: string, input: object) {
  const { requestId: _transport, ...command } = input as Record<string, unknown>;
  return sha256(JSON.stringify({ kind, resourceId, command }));
}

export type SupplierRow = { id: string; name: string; phone: string | null; note: string | null; active: boolean; version: number; createdAt: Date; updatedAt: Date };
export async function lockSupplier(tx: Tx, ownerId: string, id: string) {
  const [row] = await tx.$queryRaw<SupplierRow[]>`SELECT id, name, phone, note, active, version, "createdAt", "updatedAt" FROM suppliers WHERE id = ${id} AND "ownerId" = ${ownerId} FOR UPDATE`;
  return row ?? fail("SUPPLIER_NOT_FOUND");
}

export function purchaseTransactions(database: PrismaClient) {
  /**
   * One idempotent write: locks, receipt (the same operationId with the same body answers again what it did; with another body,
   * IDEMPOTENCY_CONFLICT), work, receipt. `ref` turns the answer into ids and `replay` reads it again.
   */
  async function mutation<T extends object>(ownerId: string, input: Keys, kind: string, resourceId: string, options: { identity?: boolean },
    work: (tx: Tx) => Promise<T>, ref: (result: T) => Record<string, unknown>, replay: (tx: Tx, ref: Record<string, unknown>) => Promise<T>) {
    const requestHash = purchaseCommandHash(kind, resourceId, input);
    return database.$transaction(async tx => {
      await lockAccountForMoney(tx, ownerId);
      if (options.identity) await lockInventoryIdentity(tx, ownerId);
      const prior = await tx.purchaseOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId: input.operationId } } });
      if (prior) {
        // The hash covers the kind and the resource asked for; the stored resourceId can be the one created (the purchase, the supplier).
        if (prior.kind !== kind || prior.requestHash !== requestHash || !isReceiptRef(prior.responseSnapshot)) fail("IDEMPOTENCY_CONFLICT");
        return { ...jsonSafe<T>(await replay(tx, prior.responseSnapshot as Record<string, unknown>)), idempotent: true };
      }
      const result = await work(tx);
      const fields = ref(result);
      await tx.purchaseOperation.create({ data: { ownerId, operationId: input.operationId, requestId: input.requestId, kind, resourceId: String(fields.resourceId ?? resourceId),
        requestHash, responseSnapshot: receiptRef(fields) as Prisma.InputJsonObject } });
      return { ...jsonSafe<T>(result), idempotent: false };
    }, { timeout: 60000 });
  }
  /** Reads run in a transaction that checks the account is open (users FOR SHARE), like Ventas. */
  const read = <T>(ownerId: string, work: (tx: Tx) => Promise<T>) => database.$transaction(async tx => { await lockInventoryOwner(tx, ownerId); return jsonSafe<T>(await work(tx)); });
  return { mutation, read };
}
