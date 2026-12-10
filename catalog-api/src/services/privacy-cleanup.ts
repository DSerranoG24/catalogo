import { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/**
 * S-3 (docs/s-1-diagnostico.md, secciones 9 y 11): limpieza de privacidad de una cuenta cerrada, por lotes.
 *
 * Cada llamada trabaja en la transacción del trabajo de cierre: toma el bloqueo de la cuenta, fija el ámbito de privacidad de la
 * cuenta (los triggers de inmutabilidad solo dejan pasar, dentro de él, el DELETE de recibos y el UPDATE de las columnas personales
 * a su valor anónimo) y procesa como mucho `limit` filas por paso. Devuelve cuántas filas cambió: 0 = no queda nada. Cada paso
 * elige solo filas que aún no tienen el valor anónimo, así que repetirla, cortarla a la mitad o correrla sobre una cuenta cerrada
 * antes de S-3 da el mismo resultado final.
 *
 * Una tabla nueva con datos personales (por ejemplo Servicio técnico, F4) debe añadirse aquí, en privacy_update_ok (migración) y en
 * «Anonimizar cliente» (customer-privacy.service.ts). Ver Agents.md.
 */
export const PRIVACY_BATCH = 200;

const q = (name: string) => `"${name}"`;
/** Keeps NULL; any other value becomes its anonymous one. */
const anon = (column: string, value = "privacy_text(id)") => `${q(column)} = CASE WHEN ${q(column)} IS NULL THEN NULL ELSE ${value} END`;
const dirty = (column: string, value = "privacy_text(id)") => `(${q(column)} IS NOT NULL AND ${q(column)} IS DISTINCT FROM ${value})`;
const any = (columns: string[]) => columns.map(c => dirty(c)).join(" OR ");
const sets = (columns: string[]) => columns.map(c => anon(c)).join(", ");

/** One step: a statement with $1 = owner and $2 = limit, returning how many rows it touched. */
type Step = { name: string; sql: string };

const update = (table: string, owner: string, columns: string[], extra = ""): Step => ({ name: `${table}`,
  sql: `UPDATE ${q(table)} SET ${sets(columns)} WHERE id IN (SELECT id FROM ${q(table)} WHERE ${owner} ${extra} AND (${any(columns)}) ORDER BY id LIMIT $2 FOR UPDATE)` });
const remove = (table: string, key: string, owner: string): Step => ({ name: `${table}`,
  sql: `DELETE FROM ${q(table)} WHERE (${key}) IN (SELECT ${key} FROM ${q(table)} WHERE ${owner} LIMIT $2 FOR UPDATE)` });

export const ACCOUNT_PRIVACY_STEPS: Step[] = [
  // 1. Receipts of idempotency, with their hashes (the events of Compatibilidades and Gastos hang from them: first).
  remove("compatibility_events", "id", `"ownerId" = $1`),
  // A receipt goes once its events are gone (a batch may have deleted only some of them).
  remove("compatibility_operations", `"ownerId", "operationId"`, `"ownerId" = $1 AND NOT EXISTS (SELECT 1 FROM compatibility_events e WHERE e."ownerId" = compatibility_operations."ownerId" AND e."operationId" = compatibility_operations."operationId")`),
  remove("expense_events", "id", `"ownerId" = $1`),
  remove("expense_operations", `"ownerId", "operationId"`, `"ownerId" = $1 AND NOT EXISTS (SELECT 1 FROM expense_events e WHERE e."ownerId" = expense_operations."ownerId" AND e."operationId" = expense_operations."operationId")`),
  remove("sale_money_operations", `"ownerId", "operationId"`, `"ownerId" = $1`),
  remove("SaleOperation", "id", `"userId" = $1`),
  remove("order_customer_operations", `"ownerId", "operationId"`, `"ownerId" = $1`),
  remove("inventory_batch_chunk_receipts", `"batchId", "chunkId"`, `"batchId" IN (SELECT id FROM inventory_batches WHERE "userId" = $1)`),
  remove("inventory_workbook_saves", `"userId", "operationId"`, `"userId" = $1`),
  remove("inventory_workbooks", `"userId"`, `"userId" = $1 AND NOT EXISTS (SELECT 1 FROM inventory_workbook_saves s WHERE s."userId" = inventory_workbooks."userId")`),
  // 2. Customers and their copies, in the lock order: customer -> sale -> claim -> expenses -> batch -> items -> units.
  { name: "customers", sql: `UPDATE customers SET "fullName" = privacy_name(), phone = privacy_text(id), email = NULL, address = NULL, notes = NULL,
      "archivedAt" = COALESCE("archivedAt", CURRENT_TIMESTAMP), "anonymizedAt" = CURRENT_TIMESTAMP
    WHERE id IN (SELECT id FROM customers WHERE "ownerId" = $1 AND "anonymizedAt" IS NULL ORDER BY id LIMIT $2 FOR UPDATE)` },
  { name: "Sale", sql: `UPDATE "Sale" SET ${anon("customerName", "privacy_name()")}, "customerPhone" = NULL, ${anon("customerNameSnapshot", "privacy_name()")},
      "customerPhoneSnapshot" = NULL, "customerEmailSnapshot" = NULL
    WHERE id IN (SELECT id FROM "Sale" WHERE "userId" = $1 AND (${dirty("customerName", "privacy_name()")} OR ${dirty("customerNameSnapshot", "privacy_name()")}
      OR "customerPhone" IS NOT NULL OR "customerPhoneSnapshot" IS NOT NULL OR "customerEmailSnapshot" IS NOT NULL) ORDER BY id LIMIT $2 FOR UPDATE)` },
  update("SaleLine", `"saleId" IN (SELECT id FROM "Sale" WHERE "userId" = $1)`, ["discountReason"]),
  update("SaleReturn", `"userId" = $1`, ["reason"]),
  update("sale_payment_entries", `"ownerId" = $1`, ["methodNote", "reference", "reason"]),
  update("customer_credit_entries", `"ownerId" = $1`, ["methodNote", "reference", "reason"]),
  update("customer_receipts", `"ownerId" = $1`, ["methodNote", "reference"]),
  update("customer_opening_debts", `"ownerId" = $1`, ["note", "voidReason"]),
  update("receivable_due_date_changes", `"ownerId" = $1`, ["reason"]),
  update("warranty_claims", `"ownerId" = $1`, ["customerReason", "outOfWarrantyReason", "resolutionReason"]),
  update("warranty_claim_events", `"ownerId" = $1`, ["reason"]),
  update("expenses", `"ownerId" = $1`, ["supplierName", "paymentReference", "paymentMethodNote"]),
  update("scheduled_expense_payments", `"ownerId" = $1`, ["supplierName", "paymentMethodNote"]),
  update("recurring_expense_templates", `"ownerId" = $1`, ["supplierName", "paymentMethodNote"]),
  // Imported sheets may carry suppliers: the rows keep their ids and the movements that point at them, without their values.
  { name: "inventory_batches", sql: `UPDATE inventory_batches SET plan = NULL, receipt = CASE WHEN receipt IS NULL THEN NULL ELSE '{}'::jsonb END, reason = NULL,
      "inputHash" = NULL, "planHash" = NULL
    WHERE id IN (SELECT id FROM inventory_batches WHERE "userId" = $1 AND (plan IS NOT NULL OR receipt <> '{}'::jsonb OR reason IS NOT NULL OR "inputHash" IS NOT NULL
      OR "planHash" IS NOT NULL) ORDER BY id LIMIT $2 FOR UPDATE)` },
  { name: "inventory_batch_rows", sql: `UPDATE inventory_batch_rows SET "values" = '{}'::jsonb WHERE ("batchId", "rowId") IN (SELECT r."batchId", r."rowId" FROM inventory_batch_rows r
      JOIN inventory_batches b ON b.id = r."batchId" WHERE b."userId" = $1 AND r."values" <> '{}'::jsonb ORDER BY r."batchId", r."rowId" LIMIT $2 FOR UPDATE OF r)` },
  // The reason of a movement of a sale (cancellation, return) or of a warranty exchange is the customer's; the supplier of a unit at
  // the supplier is a third party. The owner's own movements (purchases, adjustments, sheets) keep their reason.
  { name: "inventory_movements", sql: `UPDATE inventory_movements SET reason = CASE WHEN origin IN ('SALE', 'WARRANTY') THEN privacy_text(id) ELSE reason END,
      ${sets(["supplierName", "supplierNote"])}
    WHERE id IN (SELECT m.id FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" WHERE i."userId" = $1
      AND ((m.origin IN ('SALE', 'WARRANTY') AND m.reason <> privacy_text(m.id)) OR ${dirty("supplierName", "privacy_text(m.id)")} OR ${dirty("supplierNote", "privacy_text(m.id)")})
      ORDER BY m.id LIMIT $2 FOR UPDATE OF m)` },
  { name: "inventory_units", sql: `UPDATE inventory_units SET imei1 = privacy_imei(id, 1), ${anon("imei2", "privacy_imei(id, 2)")}, ${anon("serial", "privacy_serial(id)")}, ${anon("note")}
    WHERE id IN (SELECT id FROM inventory_units WHERE "ownerId" = $1 AND (imei1 <> privacy_imei(id, 1) OR ${dirty("imei2", "privacy_imei(id, 2)")}
      OR ${dirty("serial", "privacy_serial(id)")} OR ${dirty("note")}) ORDER BY id LIMIT $2 FOR UPDATE)` },
  { name: "sale_line_units", sql: `UPDATE sale_line_units SET imei1 = privacy_imei("unitId", 1), ${anon("imei2", `privacy_imei("unitId", 2)`)}, ${anon("serial", `privacy_serial("unitId")`)}
    WHERE id IN (SELECT id FROM sale_line_units WHERE "ownerId" = $1 AND (imei1 <> privacy_imei("unitId", 1) OR ${dirty("imei2", `privacy_imei("unitId", 2)`)}
      OR ${dirty("serial", `privacy_serial("unitId")`)}) ORDER BY id LIMIT $2 FOR UPDATE)` },
  update("inventory_unit_events", `"ownerId" = $1`, ["reason"]),
];

/**
 * One batch of the privacy phase of a closed account. Every step runs, each over at most `limit` rows; the sum is what changed.
 * The account must be closed: the database refuses the privacy scope of an open one.
 */
export async function runAccountPrivacyBatch(tx: Tx, ownerId: string, limit = PRIVACY_BATCH) {
  // The account's lock first (Agents.md); not lockAccountForMoney, which refuses a closed account.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(${ownerId}))`;
  await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${`account:${ownerId}`}, true)`;
  let changed = 0;
  for (const step of ACCOUNT_PRIVACY_STEPS) changed += await tx.$executeRawUnsafe(step.sql, ownerId, limit);
  await tx.$executeRaw`SELECT set_config('app.privacy_scope', '', true)`;
  return changed;
}
