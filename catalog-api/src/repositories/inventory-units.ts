import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { UnitStatus } from "../services/inventory-units";

/**
 * Inventario v2, I-5a (docs/inventory-v2-contract.md 3.4 and 9.5): the unit writes shared by the inventory repository and the sale
 * service. Every caller already holds the account money lock (Agents.md); units are the last rows locked, FOR UPDATE by id, after the
 * inventory items. A status change always goes with its event (the database checks it at commit: inventory_unit_history).
 */
type Tx = Prisma.TransactionClient;

/** A unit error with details for the answer (unitIds, imei…). The message is the stable code. */
export class UnitOperationError extends Error {
  constructor(public readonly code: string, public readonly details: Record<string, unknown> = {}) { super(code); this.name = "UnitOperationError"; }
}

export type LockedUnit = { id: string; itemId: string; status: UnitStatus; version: number; purchaseCost: bigint | null; imei1: string; imei2: string | null; serial: string | null; condition: string };

/**
 * F2c-5b and F2c-8 (docs/purchases-contract.md, 21 and 24): a unit whose purchase was voided, or that was given back to its supplier, no longer
 * takes its IMEI nor its serial. The database frees it when the same IMEI enters again (inventory_unit_guard sets identityReleasedAt). A return
 * that was reversed does not free anything, and one whose phone was freed cannot be reversed. `stillHere`: the units that still take theirs.
 */
export const stillHere = { NOT: { status: "WRITTEN_OFF", OR: [{ events: { some: { action: "PURCHASE_VOIDED" } } }, { supplierReturnUnits: { some: { line: { supplierReturn: { status: "REGISTERED" } } } } }] } } satisfies Prisma.InventoryUnitWhereInput;
/** Several units with one IMEI: the one that takes it now goes first, then the latest. */
export const currentUnitFirst = [{ identityReleasedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "asc" }] satisfies Prisma.InventoryUnitOrderByWithRelationInput[];

/** Locks the owner's units by id (FOR UPDATE, in id order) and reads them after the lock. Units of another owner are not returned. */
export async function lockUnits(tx: Tx, ownerId: string, ids: string[]): Promise<Map<string, LockedUnit>> {
  const unique = [...new Set(ids)].sort();
  if (!unique.length) return new Map();
  const rows = await tx.$queryRaw<LockedUnit[]>(Prisma.sql`
    SELECT id, "itemId", status::text AS status, version, "purchaseCost", imei1, imei2, serial, condition::text AS condition
      FROM inventory_units WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join(unique)}) ORDER BY id FOR UPDATE`);
  return new Map(rows.map(row => [row.id, row]));
}

export type UnitEvent = { action: string; reason: string; operationId: string; saleId?: string | null; actorId: string };

/** Moves a locked unit to another status and writes its event (version n + 1, from → to). Updates the given row in place. */
export async function moveUnit(tx: Tx, ownerId: string, unit: LockedUnit, to: UnitStatus, event: UnitEvent) {
  const updated = await tx.inventoryUnit.update({ where: { id: unit.id }, data: { status: to }, select: { version: true } });
  await tx.inventoryUnitEvent.create({ data: {
    id: randomUUID(), ownerId, unitId: unit.id, unitVersion: updated.version, action: event.action, fromStatus: unit.status, toStatus: to,
    reason: event.reason, operationId: event.operationId, saleId: event.saleId ?? null, actorId: event.actorId,
  } });
  unit.status = to; unit.version = updated.version;
}

export type NewUnit = { imei1: string; imei2?: string | null; serial?: string | null; condition: string; purchaseCost?: string | null; note?: string | null };

/** Creates an AVAILABLE unit of a UNIT variant with its first event (version 1, from nothing to AVAILABLE). */
export async function insertUnit(tx: Tx, ownerId: string, itemId: string, input: NewUnit, event: UnitEvent): Promise<LockedUnit> {
  const id = randomUUID();
  const row = await tx.inventoryUnit.create({ data: {
    id, ownerId, itemId, imei1: input.imei1, imei2: input.imei2 ?? null, serial: input.serial ?? null, condition: input.condition as never,
    purchaseCost: input.purchaseCost == null ? null : BigInt(input.purchaseCost), note: input.note ?? null,
  } });
  await tx.inventoryUnitEvent.create({ data: {
    id: randomUUID(), ownerId, unitId: id, unitVersion: 1, action: event.action, fromStatus: null, toStatus: "AVAILABLE",
    reason: event.reason, operationId: event.operationId, saleId: event.saleId ?? null, actorId: event.actorId,
  } });
  return { id, itemId, status: "AVAILABLE", version: 1, purchaseCost: row.purchaseCost, imei1: row.imei1, imei2: row.imei2, serial: row.serial, condition: row.condition };
}

/**
 * An IMEI or serial already used in the account (any unit, any status, except the ones of a voided purchase or given back to a supplier): which product and variant it
 * belongs to (contract 8). The only check of every path that brings phones in.
 * Only the owner's units are read: another account's IMEI is never revealed (contract 7).
 */
export async function identifierTaken(tx: Tx, ownerId: string, units: { imei1: string; imei2?: string | null; serial?: string | null }[]) {
  const imeis = units.flatMap(unit => [unit.imei1, unit.imei2].filter((value): value is string => !!value));
  const serials = units.flatMap(unit => unit.serial ? [unit.serial] : []);
  if (!imeis.length && !serials.length) return null;
  const [hit] = await tx.$queryRaw<{ imei1: string; imei2: string | null; serial: string | null; itemId: string; variantName: string; productId: string; productName: string }[]>(Prisma.sql`
    SELECT u.imei1, u.imei2, u.serial, u."itemId", i.name AS "variantName", p.id AS "productId", p.name AS "productName"
      FROM inventory_units u JOIN inventory_items i ON i.id = u."itemId" AND i."userId" = u."ownerId" JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
     WHERE u."ownerId" = ${ownerId}
       AND (${imeis.length ? Prisma.sql`u.imei1 IN (${Prisma.join(imeis)}) OR u.imei2 IN (${Prisma.join(imeis)})` : Prisma.sql`FALSE`}
            OR ${serials.length ? Prisma.sql`u.serial IN (${Prisma.join(serials)})` : Prisma.sql`FALSE`})
       AND NOT (u.status = 'WRITTEN_OFF' AND (EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u.id AND e.action = 'PURCHASE_VOIDED')
         OR EXISTS (SELECT 1 FROM supplier_return_units ru JOIN supplier_return_lines rl ON rl.id = ru."lineId" JOIN supplier_returns r ON r.id = rl."returnId" WHERE ru."unitId" = u.id AND r.status = 'REGISTERED')))
     ORDER BY u."createdAt", u.id LIMIT 1`);
  if (!hit) return null;
  const imei = imeis.find(value => value === hit.imei1 || value === hit.imei2);
  const details = { productId: hit.productId, productName: hit.productName, variantId: hit.itemId, variantName: hit.variantName };
  return imei ? new UnitOperationError("IMEI_TAKEN", { imei, ...details }) : new UnitOperationError("SERIAL_TAKEN", { serial: serials.find(value => value === hit.serial), ...details });
}

/** Unit movement row: quantity 1, the unit named; the caller passes the balances of its bucket. */
export function unitMovement(itemId: string, unitId: string, key: string, values: { type: "IN" | "OUT" | "TRANSFER"; bucket?: "AVAILABLE" | "DAMAGED" | "AT_SUPPLIER"; previousStock: number; resultingStock: number;
  reason: string; actorUserId: string; origin: "MANUAL" | "SALE"; saleId?: string; saleLineId?: string; saleMovementRole?: "SALE_CONFIRMATION" | "SALE_CANCELLATION" | "SALE_RETURN_RESELLABLE" | "SALE_RETURN_DAMAGED";
  transferId?: string | null; lossUnitCost?: bigint | null; lossTotal?: bigint | null; supplierName?: string | null; supplierNote?: string | null; supplierId?: string }) {
  return {
    itemId, unitId, key, type: values.type, quantity: 1, previousStock: values.previousStock, resultingStock: values.resultingStock, delta: values.resultingStock - values.previousStock,
    reason: values.reason, actorUserId: values.actorUserId, origin: values.origin, bucket: values.bucket ?? "AVAILABLE", transferId: values.transferId ?? null,
    saleId: values.saleId ?? null, saleLineId: values.saleLineId ?? null, saleMovementRole: values.saleMovementRole ?? null,
    lossUnitCost: values.lossUnitCost ?? null, lossTotal: values.lossTotal ?? null, supplierName: values.supplierName ?? null, supplierNote: values.supplierNote ?? null, supplierId: values.supplierId ?? null,
  } satisfies Prisma.InventoryMovementUncheckedCreateInput;
}
