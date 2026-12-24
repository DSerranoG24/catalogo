import { Prisma } from "@prisma/client";
import { identifierTaken, insertUnit, lockUnits, moveUnit, unitMovement, UnitOperationError, type LockedUnit, type NewUnit } from "../repositories/inventory-units";
import { repeatedIdentifier } from "./inventory-units";
import { unitLineCost } from "./supplier-returns";
import { authorIn } from "../config/business-context";

/**
 * Inventario v2, I-5a (docs/inventory-v2-contract.md 1.2 #2 and 5.1): the units of the UNIT lines of a sale. The unit is chosen on
 * confirming (or converting an order): «confirmar, entregar después» reserves that exact phone (RESERVED) and delivering sells it
 * (SOLD); confirming and delivering in one step sells it at once. Cancelling frees it (AVAILABLE); a return says per unit whether it
 * is resellable (AVAILABLE) or damaged (DAMAGED, into the damaged bucket as in I-4).
 *
 * Every function runs inside the sale transaction, after the account money lock, the sale and the items: units are the last rows
 * locked (by id). Each unit moves with its own movement of quantity 1 (key «<operationId>:<unitId>») and its event.
 */
type Tx = Prisma.TransactionClient;
export type UnitPick = { inventoryItemId: string; unitIds: string[] };
export type OpenLineUnit = { unitId: string; releasedAt: Date | string | null };

/** A line of a UNIT variant needs exactly one chosen unit per item sold; other lines take none (UNITS_REQUIRED, UNITS_NOT_ALLOWED). */
export function planUnitPicks(lines: { inventoryItemId: string; quantity: number; kind: string | undefined }[], picks: UnitPick[] | undefined) {
  const byItem = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const pick of picks ?? []) {
    const line = lines.find(row => row.inventoryItemId === pick.inventoryItemId);
    if (!line || line.kind !== "UNIT" || byItem.has(pick.inventoryItemId)) throw new UnitOperationError("UNITS_NOT_ALLOWED", { inventoryItemId: pick.inventoryItemId });
    for (const id of pick.unitIds) { if (seen.has(id)) throw new UnitOperationError("UNIT_REPEATED", { unitIds: [id] }); seen.add(id); }
    byItem.set(pick.inventoryItemId, pick.unitIds);
  }
  const missing = lines.filter(line => line.kind === "UNIT" && (byItem.get(line.inventoryItemId)?.length ?? 0) !== line.quantity)
    .map(line => ({ inventoryItemId: line.inventoryItemId, quantity: line.quantity, chosen: byItem.get(line.inventoryItemId)?.length ?? 0 }));
  if (missing.length) throw new UnitOperationError("UNITS_REQUIRED", { lines: missing });
  return byItem;
}

/** Locks the chosen units (after the items) and requires each one to be the owner's, of its line's variant and AVAILABLE. */
export async function takeUnits(tx: Tx, userId: string, picks: Map<string, string[]>) {
  const ids = [...picks.values()].flat();
  const units = await lockUnits(tx, userId, ids);
  const notFound = [...picks.entries()].flatMap(([itemId, unitIds]) => unitIds.filter(id => units.get(id)?.itemId !== itemId)).sort();
  if (notFound.length) throw new UnitOperationError("UNIT_NOT_FOUND", { unitIds: notFound });
  const taken = ids.filter(id => units.get(id)!.status !== "AVAILABLE").sort();
  if (taken.length) throw new UnitOperationError("UNIT_NOT_AVAILABLE", { unitIds: taken });
  return units;
}

/**
 * Sells the chosen units of one line: an OUT of 1 per unit from the available bucket, the item's stock lowered once, each unit to
 * RESERVED (deliver later) or SOLD (delivered now) with its event, and its sale_line_units row with a copy of IMEI, serial and cost.
 * F2c-7 (decision 3A, docs/sales-contract.md): the line takes the cost of its own phones instead of the average of the variant, while the
 * sale is still in draft; when one of them has no cost of its own, the line keeps the one of the variant.
 * Returns the item's stock after the line.
 */
export async function sellLineUnits(tx: Tx, userId: string, input: { saleId: string; saleLineId: string; operationId: string; item: { id: string; stock: number }; units: LockedUnit[]; deliver: boolean; reason: string }) {
  let stock = input.item.stock;
  for (const unit of [...input.units].sort((a, b) => a.id < b.id ? -1 : 1)) {
    await tx.inventoryMovement.create({ data: unitMovement(input.item.id, unit.id, `${input.operationId}:${unit.id}`, { type: "OUT", previousStock: stock, resultingStock: stock - 1,
      reason: input.reason, actorUserId: authorIn(userId), origin: "SALE", saleId: input.saleId, saleLineId: input.saleLineId, saleMovementRole: "SALE_CONFIRMATION" }) });
    stock -= 1;
    await moveUnit(tx, userId, unit, input.deliver ? "SOLD" : "RESERVED", { action: input.deliver ? "SALE_SOLD" : "SALE_RESERVED", reason: input.reason, operationId: input.operationId, saleId: input.saleId, actorId: authorIn(userId) });
    await tx.saleLineUnit.create({ data: { ownerId: userId, saleId: input.saleId, saleLineId: input.saleLineId, itemId: input.item.id, unitId: unit.id,
      imei1: unit.imei1, imei2: unit.imei2, serial: unit.serial, unitCost: unit.purchaseCost } });
  }
  const ownCost = unitLineCost(input.units.map(unit => unit.purchaseCost));
  if (ownCost !== null) await tx.saleLine.update({ where: { id: input.saleLineId }, data: { unitCost: ownCost } });
  await tx.inventoryItem.update({ where: { id: input.item.id }, data: { stock: { decrement: input.units.length }, stockVersion: { increment: 1 } } });
  return stock;
}

/** The open units of a sale's lines (read with the sale), as unit ids. */
export function openUnitIds(lines: { units?: OpenLineUnit[] }[]) {
  return lines.flatMap(line => (line.units ?? []).filter(unit => unit.releasedAt === null).map(unit => unit.unitId));
}

/** Delivery: every reserved unit of the sale becomes SOLD (no stock moves: it left the available bucket on confirming). */
export async function deliverSaleUnits(tx: Tx, userId: string, saleId: string, operationId: string, lines: { units?: OpenLineUnit[] }[]) {
  const units = await lockUnits(tx, userId, openUnitIds(lines));
  for (const unit of [...units.values()]) {
    if (unit.status !== "RESERVED") throw new UnitOperationError("UNIT_NOT_AVAILABLE", { unitIds: [unit.id] });
    await moveUnit(tx, userId, unit, "SOLD", { action: "SALE_DELIVERED", reason: "Entrega de venta", operationId, saleId, actorId: authorIn(userId) });
  }
}

/**
 * Cancellation of one UNIT line: each reserved unit back to AVAILABLE with an IN of 1 (SALE_CANCELLATION) and its sale line unit
 * released. Returns the item's stock after the line.
 */
export async function cancelLineUnits(tx: Tx, userId: string, input: { saleId: string; saleLineId: string; operationId: string; reason: string; item: { id: string; stock: number }; unitIds: string[]; units: Map<string, LockedUnit> }) {
  let stock = input.item.stock;
  for (const id of [...input.unitIds].sort()) {
    const unit = input.units.get(id);
    if (!unit || unit.status !== "RESERVED") throw new UnitOperationError("UNIT_NOT_AVAILABLE", { unitIds: [id] });
    await tx.inventoryMovement.create({ data: unitMovement(input.item.id, id, `${input.operationId}:${id}`, { type: "IN", previousStock: stock, resultingStock: stock + 1,
      reason: input.reason, actorUserId: authorIn(userId), origin: "SALE", saleId: input.saleId, saleLineId: input.saleLineId, saleMovementRole: "SALE_CANCELLATION" }) });
    stock += 1;
    await moveUnit(tx, userId, unit, "AVAILABLE", { action: "SALE_CANCELLED", reason: input.reason, operationId: input.operationId, saleId: input.saleId, actorId: authorIn(userId) });
    await tx.saleLineUnit.updateMany({ where: { saleLineId: input.saleLineId, unitId: id, releasedAt: null }, data: { releasedAt: new Date(), releaseKind: "CANCELLED" } });
  }
  await tx.inventoryItem.update({ where: { id: input.item.id }, data: { stock: { increment: input.unitIds.length }, stockVersion: { increment: 1 } } });
}

type NewUnitInput = Omit<NewUnit, "condition"> & { condition?: string };
export type ReturnedUnit = { unitId: string; disposition: "RESELLABLE" | "DAMAGED" } | { newUnit: NewUnitInput; disposition: "RESELLABLE" | "DAMAGED" };
const unitIdOf = (unit: ReturnedUnit) => "unitId" in unit ? unit.unitId : null;
/**
 * The units of a return line must be open units of that line, as many as received, and as many resellable and damaged as the line
 * says (RETURN_UNITS_MISMATCH). Without them on a UNIT line: UNITS_REQUIRED.
 */
export function checkReturnUnits(line: { saleLineId: string; receivedQuantity: number; resellableQuantity: number; damagedQuantity: number; units?: ReturnedUnit[] }, open: string[], legacy = false) {
  if (!line.units?.length) throw new UnitOperationError("UNITS_REQUIRED", { lines: [{ saleLineId: line.saleLineId, quantity: line.receivedQuantity, chosen: 0 }], legacy });
  const resellable = line.units.filter(unit => unit.disposition === "RESELLABLE").length;
  if (line.units.length !== line.receivedQuantity || resellable !== line.resellableQuantity || line.units.length - resellable !== line.damagedQuantity)
    throw new UnitOperationError("RETURN_UNITS_MISMATCH", { saleLineId: line.saleLineId });
  // I-5b: a line sold before its variant had units takes only new units (their IMEI); any other line, only its own open units.
  if (legacy !== line.units.every(unit => !("unitId" in unit))) throw new UnitOperationError("RETURN_UNITS_MISMATCH", { saleLineId: line.saleLineId, legacy });
  if (legacy) {
    const repeated = repeatedIdentifier(line.units.map(unit => (unit as { newUnit: NewUnitInput }).newUnit));
    if (repeated) throw new UnitOperationError(repeated.kind === "IMEI" ? "IMEI_REPEATED" : "SERIAL_REPEATED", repeated.kind === "IMEI" ? { imei: repeated.value } : { serial: repeated.value });
    return;
  }
  const ids = line.units.map(unit => unitIdOf(unit)!);
  if (new Set(ids).size !== ids.length) throw new UnitOperationError("RETURN_UNITS_MISMATCH", { saleLineId: line.saleLineId });
  const foreign = ids.filter(id => !open.includes(id)).sort();
  if (foreign.length) throw new UnitOperationError("UNIT_NOT_FOUND", { unitIds: foreign });
}

/** The IMEIs and serials of the new units of a return must be free in the account (IMEI_TAKEN / SERIAL_TAKEN, with the product). */
export async function newReturnUnitsFree(tx: Tx, userId: string, units: NewUnitInput[]) {
  const all = repeatedIdentifier(units);
  if (all) throw new UnitOperationError(all.kind === "IMEI" ? "IMEI_REPEATED" : "SERIAL_REPEATED", all.kind === "IMEI" ? { imei: all.value } : { serial: all.value });
  const taken = await identifierTaken(tx, userId, units);
  if (taken) throw taken;
}

/**
 * Return of the units of one line: a resellable unit SOLD → AVAILABLE with an IN of 1 to the available bucket; a damaged one SOLD →
 * DAMAGED with an IN of 1 to the damaged bucket (SALE_RETURN_DAMAGED, as in I-4). Each sale line unit is released with the return.
 * Updates the item's counters in place.
 */
export async function returnLineUnits(tx: Tx, userId: string, input: { saleId: string; saleLineId: string; returnId: string; operationId: string; reason: string;
  item: { id: string; stock: number; damagedStock: number; condition?: string }; returned: ReturnedUnit[]; units: Map<string, LockedUnit> }) {
  let resellable = 0, damaged = 0;
  const existing = input.returned.filter((entry): entry is Extract<ReturnedUnit, { unitId: string }> => "unitId" in entry).sort((a, b) => a.unitId < b.unitId ? -1 : 1);
  // I-5b: a phone returned on a line sold before the variant had units is registered now (AVAILABLE, «RECEIVED» in this sale), joins
  // the line with its IMEI and comes back like any other: resellable stays AVAILABLE, damaged goes to DAMAGED.
  const created: { unitId: string; disposition: "RESELLABLE" | "DAMAGED" }[] = [];
  for (const entry of input.returned) {
    if (!("newUnit" in entry)) continue;
    const unit = await insertUnit(tx, userId, input.item.id, { ...entry.newUnit, condition: entry.newUnit.condition ?? input.item.condition ?? "USED" },
      { action: "RECEIVED", reason: input.reason, operationId: input.operationId, saleId: input.saleId, actorId: authorIn(userId) });
    await tx.saleLineUnit.create({ data: { ownerId: userId, saleId: input.saleId, saleLineId: input.saleLineId, itemId: input.item.id, unitId: unit.id, imei1: unit.imei1, imei2: unit.imei2, serial: unit.serial, unitCost: unit.purchaseCost } });
    input.units.set(unit.id, { ...unit, status: "SOLD", fresh: true } as LockedUnit);
    created.push({ unitId: unit.id, disposition: entry.disposition });
  }
  for (const entry of [...existing, ...created]) {
    const unit = input.units.get(entry.unitId);
    if (unit?.status === "IN_SERVICE") throw new UnitOperationError("UNIT_IN_SERVICE", { unitIds: [entry.unitId] });
    if (!unit || unit.status !== "SOLD") throw new UnitOperationError("UNIT_NOT_AVAILABLE", { unitIds: [entry.unitId] });
    const fresh = (unit as LockedUnit & { fresh?: boolean }).fresh === true;
    if (fresh) unit.status = "AVAILABLE";
    const toDamaged = entry.disposition === "DAMAGED";
    const previous = toDamaged ? input.item.damagedStock : input.item.stock;
    await tx.inventoryMovement.create({ data: unitMovement(input.item.id, unit.id, `${input.operationId}:${unit.id}`, { type: "IN", bucket: toDamaged ? "DAMAGED" : "AVAILABLE",
      previousStock: previous, resultingStock: previous + 1, reason: input.reason, actorUserId: authorIn(userId), origin: "SALE", saleId: input.saleId, saleLineId: input.saleLineId,
      saleMovementRole: toDamaged ? "SALE_RETURN_DAMAGED" : "SALE_RETURN_RESELLABLE" }) });
    if (toDamaged) { input.item.damagedStock += 1; damaged += 1; } else { input.item.stock += 1; resellable += 1; }
    // A unit registered in this return already is AVAILABLE: only a damaged one changes status.
    if (!fresh || toDamaged) await moveUnit(tx, userId, unit, toDamaged ? "DAMAGED" : "AVAILABLE", { action: toDamaged ? "SALE_RETURN_DAMAGED" : "SALE_RETURN_RESELLABLE", reason: input.reason,
      operationId: input.operationId, saleId: input.saleId, actorId: authorIn(userId) });
    await tx.saleLineUnit.updateMany({ where: { saleLineId: input.saleLineId, unitId: unit.id, releasedAt: null },
      data: { releasedAt: new Date(), releaseKind: toDamaged ? "RETURNED_DAMAGED" : "RETURNED_RESELLABLE", returnId: input.returnId } });
  }
  await tx.inventoryItem.update({ where: { id: input.item.id }, data: { stock: { increment: resellable }, damagedStock: { increment: damaged }, stockVersion: { increment: 1 } } });
}

/** What a sale read shows of each line's units: IMEI, serial and whether it is still in the sale. Never the unit's cost. */
export const saleLineUnitsInclude = {
  select: { unitId: true, imei1: true, imei2: true, serial: true, releasedAt: true, releaseKind: true, returnId: true },
  orderBy: [{ createdAt: "asc" as const }, { unitId: "asc" as const }],
} satisfies Prisma.SaleLine$unitsArgs;

/** Unit errors of a sale or an order conversion, each with its Spanish message (no code reaches the screen raw). */
export const SALE_UNIT_ERRORS: Record<string, [number, string]> = {
  UNITS_REQUIRED: [409, "Elige el equipo (IMEI) de cada celular de la venta: uno por cada unidad vendida."],
  UNITS_NOT_ALLOWED: [400, "Solo los productos por unidad llevan equipos con IMEI."],
  UNIT_REPEATED: [400, "Elegiste el mismo equipo dos veces."],
  UNIT_NOT_FOUND: [404, "No encontramos uno de los equipos elegidos en ese producto."],
  UNIT_NOT_AVAILABLE: [409, "Ese equipo ya no está disponible: otra venta lo tomó o cambió de estado. Elige otro."],
  RETURN_UNITS_MISMATCH: [400, "Indica por cada equipo devuelto si se puede revender o está dañado; deben coincidir con las cantidades de la devolución."],
  UNIT_IN_SERVICE: [409, "Ese equipo está en Servicio técnico por un reclamo de garantía. Termina su orden antes de devolverlo."],
  UNIT_RETURN_UNSUPPORTED: [409, "Esta línea se vendió antes de registrar los equipos por IMEI: indica el IMEI de cada equipo devuelto."],
  IMEI_TAKEN: [409, "Ese IMEI ya está registrado en tu inventario."],
  SERIAL_TAKEN: [409, "Ese serial ya está registrado en tu inventario."],
  IMEI_REPEATED: [400, "Repetiste un IMEI en la devolución."],
  SERIAL_REPEATED: [400, "Repetiste un serial en la devolución."],
};

/** I-6: the warranties of each line (per unit for phones), as Bogotá days; a phone given in exchange has the original end. */
export const saleLineWarrantiesInclude = {
  select: { unitId: true, days: true, startsOn: true, endsOn: true, claimId: true },
  orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
} satisfies Prisma.SaleLine$warrantiesArgs;
