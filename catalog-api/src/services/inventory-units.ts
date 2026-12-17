// Inventario v2, I-5a (docs/inventory-v2-contract.md 3.4, 4 and 9.5): pure rules of units with IMEI, shared by the repository, the
// sale service and the tests.
import type { BucketAction, Bucket } from "./inventory-v2";

export type UnitStatus = "AVAILABLE" | "RESERVED" | "SOLD" | "DAMAGED" | "IN_REPAIR" | "AT_SUPPLIER" | "WRITTEN_OFF" | "IN_SERVICE";
export const UNIT_STATUSES: UnitStatus[] = ["AVAILABLE", "RESERVED", "SOLD", "DAMAGED", "IN_REPAIR", "AT_SUPPLIER", "WRITTEN_OFF", "IN_SERVICE"];

/** An IMEI as the database accepts it: 14 to 16 digits (15 = IMEI with its check digit, 16 = IMEISV, 14 = without the digit). */
export const IMEI_PATTERN = /^[0-9]{14,16}$/;

/** Luhn check of a 15-digit IMEI. Other lengths carry no check digit and are not checked (null). */
export function imeiCheckDigitValid(imei: string): boolean | null {
  if (!/^[0-9]{15}$/.test(imei)) return null;
  let sum = 0;
  for (let index = 0; index < 15; index++) {
    let digit = Number(imei[14 - index]);
    if (index % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Warnings of a list of IMEIs: a 15-digit IMEI whose Luhn digit fails is reported, never blocked (contract 3.4). */
export function imeiWarnings(units: { imei1: string; imei2?: string | null }[]) {
  const warnings: { imei: string; code: "IMEI_CHECK_DIGIT" }[] = [];
  for (const unit of units) for (const imei of [unit.imei1, unit.imei2]) if (imei && imeiCheckDigitValid(imei) === false) warnings.push({ imei, code: "IMEI_CHECK_DIGIT" });
  return warnings;
}

/** The first IMEI or serial repeated inside one request, or null. IMEI 1 and 2 share one namespace. */
export function repeatedIdentifier(units: { imei1: string; imei2?: string | null; serial?: string | null }[]) {
  const imeis = new Set<string>(), serials = new Set<string>();
  for (const unit of units) {
    for (const imei of [unit.imei1, unit.imei2]) { if (!imei) continue; if (imeis.has(imei)) return { kind: "IMEI" as const, value: imei }; imeis.add(imei); }
    if (unit.serial) { if (serials.has(unit.serial)) return { kind: "SERIAL" as const, value: unit.serial }; serials.add(unit.serial); }
  }
  return null;
}

/** The bucket a unit counts in: AVAILABLE, DAMAGED (also IN_REPAIR) or AT_SUPPLIER; reserved, sold, in service (F4-6: sold, in the workshop for its warranty) and written-off units count in none. */
export function bucketOf(status: UnitStatus): Bucket | null {
  if (status === "AVAILABLE") return "AVAILABLE";
  if (status === "DAMAGED" || status === "IN_REPAIR") return "DAMAGED";
  if (status === "AT_SUPPLIER") return "AT_SUPPLIER";
  return null;
}

/** The «Unidad» column of the table of section 4: from which statuses each action takes a unit, and to which status. */
export const UNIT_ACTIONS: Record<BucketAction, { from: UnitStatus[]; to: UnitStatus }> = {
  DAMAGE: { from: ["AVAILABLE"], to: "DAMAGED" },
  REPAIR: { from: ["DAMAGED", "IN_REPAIR"], to: "AVAILABLE" },
  SEND_TO_SUPPLIER: { from: ["DAMAGED", "IN_REPAIR"], to: "AT_SUPPLIER" },
  RETURN_FROM_SUPPLIER: { from: ["AT_SUPPLIER"], to: "AVAILABLE" },
  SUPPLIER_WRITE_OFF: { from: ["AT_SUPPLIER"], to: "WRITTEN_OFF" },
  WRITE_OFF: { from: ["DAMAGED", "IN_REPAIR"], to: "WRITTEN_OFF" },
};

/** Reason of the unit that the supplier replaces (contract 4). */
export const REPLACED_BY_SUPPLIER_REASON = "Reemplazada por el proveedor";

/** Counts of units per status, every status present (0 when none). */
export function unitCounts(rows: { status: UnitStatus; count: number }[]) {
  const counts = Object.fromEntries(UNIT_STATUSES.map(status => [status, 0])) as Record<UnitStatus, number>;
  for (const row of rows) counts[row.status] += row.count;
  return { available: counts.AVAILABLE, reserved: counts.RESERVED, sold: counts.SOLD, damaged: counts.DAMAGED, inRepair: counts.IN_REPAIR,
    atSupplier: counts.AT_SUPPLIER, writtenOff: counts.WRITTEN_OFF, inService: counts.IN_SERVICE };
}
