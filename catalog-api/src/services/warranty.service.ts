import { createHash, randomUUID } from "node:crypto";
import { Prisma, type WarrantyClaim } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { lockAccountForMoney } from "../repositories/account-lock";
import { lockUnits, moveUnit, type LockedUnit } from "../repositories/inventory-units";
import { canonicalRequest } from "./inventory-v2";
import { isReceiptRef, jsonSafe, receiptRef, refText } from "./receipt-ref";
import { bogotaToday } from "./receivables";
import { dateValue } from "./receivables";
import { orderCode } from "./service-orders";
import { dayText, inWarranty, warrantyDates } from "./warranties";
import type { closeClaimSchema, exchangeClaimSchema, openClaimSchema, rejectClaimSchema } from "../schemas/sales.schema";
import { authorIn } from "../config/business-context";

/**
 * Inventario v2, I-6 (docs/inventory-v2-contract.md 5.2 and 9.7): sold warranties and warranty claims.
 *
 * - The warranty of each delivered line (QUANTITY) or unit (UNIT) is written in the delivery's transaction with the variant's days at
 *   that moment; 0 days writes nothing («Sin garantía»).
 * - A claim never creates a sale nor moves money. An exchange moves stock with origin WARRANTY, linked to its claim: the returned item
 *   enters the damaged bucket (a phone becomes DAMAGED) and another one of the same variant leaves the available bucket (a phone,
 *   chosen, becomes SOLD and inherits the original end of warranty).
 * - Every write: account money lock → receipt (compatibility_operations, resourceKind WARRANTY_CLAIM_*) → sale FOR UPDATE → claim FOR
 *   UPDATE → item FOR UPDATE → units FOR UPDATE by id; one transaction; idempotent by operationId.
 */
type Tx = Prisma.TransactionClient;
export class WarrantyError extends Error {
  constructor(public readonly code: string, public readonly details: Record<string, unknown> = {}) { super(code); this.name = "WarrantyError"; }
}
const fail = (code: string, details?: Record<string, unknown>): never => { throw new WarrantyError(code, details); };

/** Writes the warranties of a sale just delivered (inside its transaction). Units: one row per open unit of the line. */
export async function writeDeliveryWarranties(tx: Tx, userId: string, saleId: string, deliveredAt: Date) {
  // The charge of a service order (F4-5) has no item: its warranty is the one of the order.
  const lines = (await tx.saleLine.findMany({ where: { saleId }, select: { id: true, inventoryItemId: true, units: { where: { releasedAt: null }, select: { unitId: true } } } }))
    .flatMap(line => line.inventoryItemId ? [{ ...line, inventoryItemId: line.inventoryItemId }] : []);
  if (!lines.length) return;
  const items = await tx.inventoryItem.findMany({ where: { userId, id: { in: lines.map(line => line.inventoryItemId) } }, select: { id: true, warrantyDays: true } });
  const days = new Map(items.map(item => [item.id, item.warrantyDays ?? 0]));
  const rows: Prisma.SaleLineWarrantyCreateManyInput[] = [];
  for (const line of lines) {
    const dates = warrantyDates(deliveredAt, days.get(line.inventoryItemId) ?? 0);
    if (!dates) continue;
    const base = { ownerId: userId, saleId, saleLineId: line.id, itemId: line.inventoryItemId, days: days.get(line.inventoryItemId)!, startsOn: dateValue(dates.startsOn), endsOn: dateValue(dates.endsOn) };
    if (line.units?.length) for (const unit of line.units) rows.push({ id: randomUUID(), ...base, unitId: unit.unitId });
    else rows.push({ id: randomUUID(), ...base });
  }
  if (rows.length) await tx.saleLineWarranty.createMany({ data: rows });
}

const claimInclude = { events: { orderBy: { claimVersion: "asc" as const } }, serviceOrders: { orderBy: { number: "desc" as const }, take: 1, select: { id: true, number: true, status: true } } } satisfies Prisma.WarrantyClaimInclude;
type ClaimRow = Prisma.WarrantyClaimGetPayload<{ include: typeof claimInclude }>;
/** A claim as the panel reads it (dates as ISO; never a cost). */
export function claimView(claim: ClaimRow) {
  return {
    id: claim.id, saleId: claim.saleId, saleLineId: claim.saleLineId, itemId: claim.itemId, unitId: claim.unitId, warrantyId: claim.warrantyId, customerReason: claim.customerReason,
    outOfWarranty: claim.outOfWarranty, outOfWarrantyReason: claim.outOfWarrantyReason, status: claim.status, resolutionReason: claim.resolutionReason, replacementUnitId: claim.replacementUnitId,
    version: claim.version, resolvedAt: claim.resolvedAt?.toISOString() ?? null, closedAt: claim.closedAt?.toISOString() ?? null, createdAt: claim.createdAt.toISOString(),
    // F4-6: the last order of the workshop for this claim.
    serviceOrder: claim.serviceOrders[0] ? { id: claim.serviceOrders[0].id, code: orderCode(claim.serviceOrders[0].number), status: claim.serviceOrders[0].status } : null,
    events: claim.events.map(event => ({ version: event.claimVersion, action: event.action, fromStatus: event.fromStatus, toStatus: event.toStatus, reason: event.reason, createdAt: event.createdAt.toISOString() })),
  };
}
/** The claims of a sale, oldest first, with their history (for the sale detail). */
export async function claimsOfSale(tx: Tx, userId: string, saleId: string) {
  return (await tx.warrantyClaim.findMany({ where: { saleId, ownerId: userId }, include: claimInclude, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map(claimView);
}

/** The sale FOR UPDATE (after the money lock and the receipt), with its lines, their open units and returned quantities. */
export async function lockSale(tx: Tx, ownerId: string, saleId: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Sale" WHERE id = ${saleId} AND "userId" = ${ownerId} FOR UPDATE`;
  if (!row) fail("NOT_FOUND");
  const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: { include: { units: { where: { releasedAt: null }, select: { unitId: true } }, returns: { select: { receivedQuantity: true } } } } } });
  return sale;
}
export async function lockClaim(tx: Tx, ownerId: string, saleId: string, claimId: string, expectedVersion?: number) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM warranty_claims WHERE id = ${claimId} AND "ownerId" = ${ownerId} AND "saleId" = ${saleId} FOR UPDATE`;
  if (!row) fail("CLAIM_NOT_FOUND");
  const claim = await tx.warrantyClaim.findUniqueOrThrow({ where: { id: claimId } });
  if (expectedVersion !== undefined && claim.version !== expectedVersion) fail("CLAIM_VERSION_CONFLICT", { version: claim.version });
  return claim;
}
export async function claimEvent(tx: Tx, ownerId: string, claimId: string, version: number, action: string, fromStatus: string | null, toStatus: string, reason: string, operationId: string) {
  await tx.warrantyClaimEvent.create({ data: { id: randomUUID(), ownerId, claimId, claimVersion: version, action, fromStatus: fromStatus as never, toStatus: toStatus as never, reason, operationId, actorId: authorIn(ownerId) } });
}
const pending = (line: { quantity: number; returns: { receivedQuantity: number }[] }) => line.quantity - line.returns.reduce((total, row) => total + row.receivedQuantity, 0);

type LockedSale = Awaited<ReturnType<typeof lockSale>>;
/** The exchange of an OPEN claim, already locked with its sale. Also the one of a claim that comes back from the workshop without repair (F4-6). */
export async function exchangeClaim(tx: Tx, ownerId: string, sale: LockedSale, claim: WarrantyClaim, input: { operationId: string; replacementUnitId?: string; reason?: string }) {
  const line = sale.lines.find(row => row.id === claim.saleLineId)!;
  if (pending(line) <= 0) fail("CLAIM_LINE_RETURNED");
  if (claim.unitId && !input.replacementUnitId) fail("REPLACEMENT_UNIT_REQUIRED");
  if (!claim.unitId && input.replacementUnitId) fail("REPLACEMENT_UNIT_NOT_FOUND");
  const [item] = await tx.$queryRaw<{ id: string; stock: number; damagedStock: number }[]>`SELECT id, stock, "damagedStock" FROM inventory_items WHERE id = ${claim.itemId} AND "userId" = ${ownerId} FOR UPDATE`;
  let units = new Map<string, LockedUnit>();
  if (claim.unitId) {
    units = await lockUnits(tx, ownerId, [claim.unitId, input.replacementUnitId!]);
    const given = units.get(input.replacementUnitId!);
    if (!given || given.itemId !== claim.itemId) fail("REPLACEMENT_UNIT_NOT_FOUND");
    if (given!.status !== "AVAILABLE") fail("REPLACEMENT_UNIT_NOT_AVAILABLE", { unitIds: [given!.id] });
    if (units.get(claim.unitId)?.status !== "SOLD" || !line.units.some(unit => unit.unitId === claim.unitId)) fail("CLAIM_UNIT_CHANGED");
  }
  if (item!.stock < 1) fail("EXCHANGE_NO_STOCK", { stock: item!.stock });
  const reason = input.reason ?? "Cambio por garantía";
  const base = { itemId: claim.itemId, quantity: 1, reason, actorUserId: authorIn(ownerId), origin: "WARRANTY", warrantyClaimId: claim.id } as const;
  await tx.inventoryMovement.create({ data: { ...base, key: `${input.operationId}:in`, type: "IN", bucket: "DAMAGED", previousStock: item!.damagedStock, resultingStock: item!.damagedStock + 1, delta: 1, unitId: claim.unitId } });
  await tx.inventoryMovement.create({ data: { ...base, key: `${input.operationId}:out`, type: "OUT", bucket: "AVAILABLE", previousStock: item!.stock, resultingStock: item!.stock - 1, delta: -1, unitId: input.replacementUnitId ?? null } });
  await tx.inventoryItem.update({ where: { id: claim.itemId }, data: { stock: { decrement: 1 }, damagedStock: { increment: 1 } } });
  if (claim.unitId) {
    const unitEvent = { reason, operationId: input.operationId, saleId: sale.id, actorId: authorIn(ownerId) };
    await moveUnit(tx, ownerId, units.get(claim.unitId)!, "DAMAGED", { ...unitEvent, action: "WARRANTY_RETURN" });
    const given = units.get(input.replacementUnitId!)!;
    await moveUnit(tx, ownerId, given, "SOLD", { ...unitEvent, action: "WARRANTY_EXCHANGE" });
    await tx.saleLineUnit.updateMany({ where: { saleLineId: line.id, unitId: claim.unitId, releasedAt: null }, data: { releasedAt: new Date(), releaseKind: "WARRANTY_EXCHANGED" } });
    await tx.saleLineUnit.create({ data: { ownerId, saleId: sale.id, saleLineId: line.id, itemId: claim.itemId, unitId: given.id, imei1: given.imei1, imei2: given.imei2, serial: given.serial, unitCost: given.purchaseCost } });
    // The phone given inherits the original end of warranty (contract 5.2).
    if (claim.warrantyId) {
      const original = await tx.saleLineWarranty.findUniqueOrThrow({ where: { id: claim.warrantyId } });
      await tx.saleLineWarranty.create({ data: { id: randomUUID(), ownerId, saleId: sale.id, saleLineId: line.id, itemId: claim.itemId, unitId: given.id, days: original.days, startsOn: original.startsOn,
        endsOn: original.endsOn, claimId: claim.id, replacesWarrantyId: original.id } });
    }
  }
  await tx.warrantyClaim.update({ where: { id: claim.id }, data: { status: "EXCHANGED", resolutionReason: input.reason ?? null, replacementUnitId: input.replacementUnitId ?? null, resolvedById: authorIn(ownerId), resolvedAt: new Date() } });
  await claimEvent(tx, ownerId, claim.id, claim.version + 1, "EXCHANGED", "OPEN", "EXCHANGED", reason, input.operationId);
}
export async function rejectClaim(tx: Tx, ownerId: string, claim: WarrantyClaim, input: { operationId: string; reason: string }) {
  await tx.warrantyClaim.update({ where: { id: claim.id }, data: { status: "REJECTED", resolutionReason: input.reason, resolvedById: authorIn(ownerId), resolvedAt: new Date() } });
  await claimEvent(tx, ownerId, claim.id, claim.version + 1, "REJECTED", "OPEN", "REJECTED", input.reason, input.operationId);
}

export function makeWarrantyService(database = prisma) {
  /** One idempotent write with its receipt; replays the stored answer for the same operationId and body. */
  // S-2: the receipt keeps the claim's id, status and version, never the customer's reasons; a repetition reads the claim again.
  async function write<T extends { claim: { id: string; status: string; version: number } }>(ownerId: string, operationId: string, resourceKind: string, resourceId: string, input: unknown, work: (tx: Tx) => Promise<T>) {
    const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind, resourceId, input })).digest("hex");
    return database.$transaction(async tx => {
      await lockAccountForMoney(tx, ownerId);
      const prior = await tx.compatibilityOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId } } });
      if (prior) {
        if (prior.requestHash !== requestHash || prior.resourceKind !== resourceKind || prior.resourceId !== resourceId) fail("IDEMPOTENCY_CONFLICT");
        if (isReceiptRef(prior.responseSnapshot)) return { result: jsonSafe<T>(await result(tx, ownerId, refText(prior.responseSnapshot, "claimId"))), idempotent: true };
        return { result: prior.responseSnapshot as T, idempotent: true };
      }
      const answer = jsonSafe<T>(await work(tx));
      const responseSnapshot = receiptRef({ claimId: answer.claim.id, status: answer.claim.status, version: answer.claim.version }) as Prisma.InputJsonObject;
      await tx.compatibilityOperation.create({ data: { ownerId, operationId, resourceKind, resourceId, requestHash, responseSnapshot } });
      return { result: answer, idempotent: false };
    }, { timeout: 30000 });
  }
  const result = async (tx: Tx, ownerId: string, claimId: string) => ({ claim: claimView(await tx.warrantyClaim.findUniqueOrThrow({ where: { id: claimId }, include: claimInclude })) });

  return {
    /**
     * Opens a claim on a delivered line (QUANTITY) or unit (UNIT). In warranty: just the customer's reason. Out of warranty (expired, or
     * none registered): only with confirmOutOfWarranty and its reason (409 OUT_OF_WARRANTY_CONFIRMATION_REQUIRED with the end date).
     */
    open(ownerId: string, saleId: string, input: z.infer<typeof openClaimSchema>) {
      return write(ownerId, input.operationId, "WARRANTY_CLAIM_OPEN", saleId, input, async tx => {
        const sale = await lockSale(tx, ownerId, saleId);
        if (sale.status !== "DELIVERED") fail("CLAIM_SALE_NOT_DELIVERED");
        const line = sale.lines.find(row => row.id === input.saleLineId);
        // A repair is claimed with another service order (F4-6), not here.
        if (!line?.inventoryItemId) return fail("CLAIM_LINE_NOT_FOUND");
        if (pending(line) <= 0) fail("CLAIM_LINE_RETURNED");
        const unitLine = line.units.length > 0;
        if (unitLine && !input.unitId) fail("CLAIM_UNIT_REQUIRED");
        if (!unitLine && input.unitId) fail("CLAIM_UNIT_NOT_IN_SALE");
        if (unitLine && !line.units.some(unit => unit.unitId === input.unitId)) fail("CLAIM_UNIT_NOT_IN_SALE");
        const warranty = await tx.saleLineWarranty.findFirst({ where: { saleLineId: line.id, unitId: input.unitId ?? null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        const covered = warranty !== null && inWarranty(dayText(warranty.endsOn));
        if (!covered && !(input.confirmOutOfWarranty && input.outOfWarrantyReason)) fail("OUT_OF_WARRANTY_CONFIRMATION_REQUIRED", { endsOn: warranty ? dayText(warranty.endsOn) : null });
        const open = await tx.warrantyClaim.findFirst({ where: { ownerId, saleLineId: line.id, unitId: input.unitId ?? null, status: { in: ["OPEN", "IN_SERVICE"] } }, select: { id: true } });
        if (open) fail("CLAIM_ALREADY_OPEN", { claimId: open.id });
        const id = randomUUID();
        await tx.warrantyClaim.create({ data: { id, ownerId, saleId, saleLineId: line.id, itemId: line.inventoryItemId, unitId: input.unitId ?? null, warrantyId: warranty?.id ?? null,
          customerReason: input.customerReason, outOfWarranty: !covered, outOfWarrantyReason: covered ? null : input.outOfWarrantyReason!, openedById: authorIn(ownerId) } });
        await claimEvent(tx, ownerId, id, 1, "OPENED", null, "OPEN", input.customerReason, input.operationId);
        return result(tx, ownerId, id);
      });
    },
    /**
     * Resolves an open claim with an exchange for another of the same variant, without charging: the returned item IN to the damaged
     * bucket and the one given OUT of the available bucket (origin WARRANTY). A phone: the old one SOLD → DAMAGED and leaves the line; the
     * chosen one AVAILABLE → SOLD, joins the line and inherits the original end of warranty. Without stock: EXCHANGE_NO_STOCK.
     */
    exchange(ownerId: string, saleId: string, claimId: string, input: z.infer<typeof exchangeClaimSchema>) {
      return write(ownerId, input.operationId, "WARRANTY_CLAIM_EXCHANGE", claimId, input, async tx => {
        const sale = await lockSale(tx, ownerId, saleId);
        const claim = await lockClaim(tx, ownerId, saleId, claimId, input.expectedVersion);
        if (claim.status !== "OPEN") fail("CLAIM_NOT_OPEN");
        await exchangeClaim(tx, ownerId, sale, claim, input);
        return result(tx, ownerId, claimId);
      });
    },
    /** Resolves an open claim with a refusal and its reason (e.g. damage by misuse). Nothing moves. */
    reject(ownerId: string, saleId: string, claimId: string, input: z.infer<typeof rejectClaimSchema>) {
      return write(ownerId, input.operationId, "WARRANTY_CLAIM_REJECT", claimId, input, async tx => {
        await lockSale(tx, ownerId, saleId);
        const claim = await lockClaim(tx, ownerId, saleId, claimId, input.expectedVersion);
        if (claim.status !== "OPEN") fail("CLAIM_NOT_OPEN");
        await rejectClaim(tx, ownerId, claim, input);
        return result(tx, ownerId, claimId);
      });
    },
    /** Closes a resolved claim (exchanged or rejected). */
    close(ownerId: string, saleId: string, claimId: string, input: z.infer<typeof closeClaimSchema>) {
      return write(ownerId, input.operationId, "WARRANTY_CLAIM_CLOSE", claimId, input, async tx => {
        await lockSale(tx, ownerId, saleId);
        const claim = await lockClaim(tx, ownerId, saleId, claimId, input.expectedVersion);
        if (claim.status !== "EXCHANGED" && claim.status !== "REJECTED") fail("CLAIM_NOT_RESOLVED");
        await tx.warrantyClaim.update({ where: { id: claimId }, data: { status: "CLOSED", closedAt: new Date() } });
        await claimEvent(tx, ownerId, claimId, claim.version + 1, "CLOSED", claim.status, "CLOSED", input.reason ?? "Reclamo cerrado", input.operationId);
        return result(tx, ownerId, claimId);
      });
    },
  };
}

/** Warranty of a unit (the latest row), for the IMEI lookup: the sale, the end and whether it is still in force (Bogotá day). */
export async function unitWarranty(tx: Tx, ownerId: string, unitId: string) {
  const row = await tx.saleLineWarranty.findFirst({ where: { ownerId, unitId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { saleId: true, endsOn: true, startsOn: true, days: true } });
  if (!row) return null;
  const endsOn = dayText(row.endsOn);
  return { saleId: row.saleId, days: row.days, startsOn: dayText(row.startsOn), endsOn, inWarranty: inWarranty(endsOn), today: bogotaToday(new Date()) };
}
