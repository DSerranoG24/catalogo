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
 * Una tabla nueva con datos personales debe añadirse aquí, en privacy_update_ok (migración) y en
 * «Anonimizar cliente» (customer-privacy.service.ts). Ver Agents.md.
 */
export const PRIVACY_BATCH = 200;

const q = (name: string) => `"${name}"`;
/** Keeps NULL; any other value becomes its anonymous one. */
const anon = (column: string, value = "privacy_text(id)") => `${q(column)} = CASE WHEN ${q(column)} IS NULL THEN NULL ELSE ${value} END`;
const dirty = (column: string, value = "privacy_text(id)") => `(${q(column)} IS NOT NULL AND ${q(column)} IS DISTINCT FROM ${value})`;
const any = (columns: string[]) => columns.map(c => dirty(c)).join(" OR ");
const sets = (columns: string[]) => columns.map(c => anon(c)).join(", ");

/** Free text of a service order about the customer or their device; «Anonimizar cliente» uses the same list. */
export const SERVICE_ORDER_TEXTS = ["reportedFault", "intakeNotes", "accessoriesNote", "workDescription", "approvalNote", "cancelReason", "warrantyNote", "outOfWarrantyReason", "pickupName"];
/** Texts of a purchase (F2c-1): the supplier's name copied in it, the invoice, the notes and the reason to void it. */
export const PURCHASE_TEXTS = ["supplierNameSnapshot", "invoiceReference", "note", "paidMethodNote", "voidReason"];
const SERVICE_ORDER_SELLER = ["sellerNameSnapshot", "sellerPhoneSnapshot", "sellerAddressSnapshot", "sellerNitSnapshot", "termsSnapshot"];

/**
 * One step: a statement with $1 = owner and $2 = limit, returning how many rows it touched. With `each`, `sql` selects the ids
 * (as `id`) and `each` runs once per id ($1 = owner, $2 = id), so a row sees what the rows before it wrote (the IMEI codes).
 */
type Step = { name: string; sql: string; each?: string };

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
  remove("business_activity", "id", `"businessId" = $1`),
  remove("purchase_operations", `"ownerId", "operationId"`, `"ownerId" = $1`),
  remove("SaleOperation", "id", `"userId" = $1`),
  remove("order_customer_operations", `"ownerId", "operationId"`, `"ownerId" = $1`),
  remove("inventory_batch_chunk_receipts", `"batchId", "chunkId"`, `"batchId" IN (SELECT id FROM inventory_batches WHERE "userId" = $1)`),
  remove("inventory_workbook_saves", `"userId", "operationId"`, `"userId" = $1`),
  remove("inventory_workbooks", `"userId"`, `"userId" = $1 AND NOT EXISTS (SELECT 1 FROM inventory_workbook_saves s WHERE s."userId" = inventory_workbooks."userId")`),
  // 2. Customers and their copies, in the lock order: customer -> sale -> claim -> service order -> supplier -> purchase -> supplier's opening
  // debt -> expenses -> batch -> items -> units.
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
  // Servicio técnico (F4-1). The IMEI and serial of a customer's device take the same anonymous codes as a unit's; they are not unique, so there
  // is no code to skip. The photos' files are already gone (folder `<account>/service`, closureFolders).
  { name: "service_orders", sql: `UPDATE service_orders SET ${anon("customerNameSnapshot", "privacy_name()")}, "customerPhoneSnapshot" = NULL, "unlockSecret" = NULL,
      ${anon("deviceImei", "privacy_imei(id, 1)")}, ${anon("deviceSerial", "privacy_serial(id)")}, ${sets(SERVICE_ORDER_TEXTS)}, ${SERVICE_ORDER_SELLER.map(c => `${q(c)} = NULL`).join(", ")}
    WHERE id IN (SELECT id FROM service_orders WHERE "ownerId" = $1 AND (${dirty("customerNameSnapshot", "privacy_name()")} OR "customerPhoneSnapshot" IS NOT NULL OR "unlockSecret" IS NOT NULL
      OR ${dirty("deviceImei", "privacy_imei(id, 1)")} OR ${dirty("deviceSerial", "privacy_serial(id)")} OR ${any(SERVICE_ORDER_TEXTS)}
      OR ${SERVICE_ORDER_SELLER.map(c => `${q(c)} IS NOT NULL`).join(" OR ")}) ORDER BY id LIMIT $2 FOR UPDATE)` },
  // F4-2b: the corrections of the reception keep which fields changed, without their values.
  { name: "service_order_events", sql: `UPDATE service_order_events SET ${anon("reason")}, changes = privacy_service_changes(changes)
    WHERE id IN (SELECT id FROM service_order_events WHERE "ownerId" = $1 AND (${dirty("reason")} OR changes IS DISTINCT FROM privacy_service_changes(changes)) ORDER BY id LIMIT $2 FOR UPDATE)` },
  update("service_order_notes", `"ownerId" = $1`, ["body"]),
  update("service_order_costs", `"ownerId" = $1`, ["restockReason", "colleagueName", "colleagueNote", "discountReason"]),
  update("service_order_estimates", `"ownerId" = $1`, ["note", "reason"]),
  remove("service_order_photos", "id", `"ownerId" = $1`),
  remove("service_settings", `"ownerId"`, `"ownerId" = $1`),
  // Compras (F2c-1). A supplier may be a person: its name and the copy of it in each purchase, its phone, notes, invoices and references.
  // The name keeps the unique key of the account (privacy_serial is unique per row); the purchases and payments stay, with their figures.
  { name: "suppliers", sql: `UPDATE suppliers SET name = privacy_serial(id), "normalizedKey" = lower(privacy_serial(id)), phone = NULL, note = NULL
    WHERE id IN (SELECT id FROM suppliers WHERE "ownerId" = $1 AND (name <> privacy_serial(id) OR "normalizedKey" <> lower(privacy_serial(id)) OR phone IS NOT NULL OR note IS NOT NULL)
      ORDER BY id LIMIT $2 FOR UPDATE)` },
  update("purchases", `"ownerId" = $1`, PURCHASE_TEXTS),
  update("supplier_opening_debts", `"ownerId" = $1`, ["note", "voidReason"]),
  // F2c-7: the reason of a return, the method and reference of a refund and the reason to reverse it. Its lines and the credit have no texts.
  update("supplier_returns", `"ownerId" = $1`, ["reason", "refundMethodNote", "refundReference", "reversalReason"]),
  update("supplier_payments", `"ownerId" = $1`, ["methodNote", "reference", "reason"]),
  // The owner's own text goes too (decision of 10/12/2026): descriptions of expenses, reasons to skip, void or cancel them.
  update("expenses", `"ownerId" = $1`, ["supplierName", "paymentReference", "paymentMethodNote", "description", "skipReason", "voidReason"]),
  update("scheduled_expense_payments", `"ownerId" = $1`, ["supplierName", "paymentMethodNote", "description", "cancelReason"]),
  update("recurring_expense_templates", `"ownerId" = $1`, ["supplierName", "paymentMethodNote", "description"]),
  update("item_compatibilities", `"ownerId" = $1`, ["note", "reviewReason", "evidenceReference"]),
  // Imported sheets may carry suppliers: the rows keep their ids and the movements that point at them, without their values.
  { name: "inventory_batches", sql: `UPDATE inventory_batches SET plan = NULL, receipt = CASE WHEN receipt IS NULL THEN NULL ELSE '{}'::jsonb END, reason = NULL,
      "inputHash" = NULL, "planHash" = NULL
    WHERE id IN (SELECT id FROM inventory_batches WHERE "userId" = $1 AND (plan IS NOT NULL OR receipt <> '{}'::jsonb OR reason IS NOT NULL OR "inputHash" IS NOT NULL
      OR "planHash" IS NOT NULL) ORDER BY id LIMIT $2 FOR UPDATE)` },
  { name: "inventory_batch_rows", sql: `UPDATE inventory_batch_rows SET "values" = '{}'::jsonb WHERE ("batchId", "rowId") IN (SELECT r."batchId", r."rowId" FROM inventory_batch_rows r
      JOIN inventory_batches b ON b.id = r."batchId" WHERE b."userId" = $1 AND r."values" <> '{}'::jsonb ORDER BY r."batchId", r."rowId" LIMIT $2 FOR UPDATE OF r)` },
  // Every reason of a movement (the customer's in a sale or warranty, the owner's own in the rest) and the supplier of a unit.
  { name: "inventory_movements", sql: `UPDATE inventory_movements SET ${sets(["reason", "supplierName", "supplierNote"])}
    WHERE id IN (SELECT m.id FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" WHERE i."userId" = $1
      AND (${dirty("reason", "privacy_text(m.id)")} OR ${dirty("supplierName", "privacy_text(m.id)")} OR ${dirty("supplierNote", "privacy_text(m.id)")})
      ORDER BY m.id LIMIT $2 FOR UPDATE OF m)` },
  // IMEI: the first free anonymous code of the unit and slot (privacy_imei_free), one row per statement, so two units never take the
  // same code and a code already taken by another unit is skipped: the closure never stops on the unique indexes.
  { name: "inventory_units", sql: `SELECT id FROM inventory_units WHERE "ownerId" = $1 AND (NOT privacy_imei_ok(id, 1, imei1)
      OR (imei2 IS NOT NULL AND NOT privacy_imei_ok(id, 2, imei2)) OR ${dirty("serial", "privacy_serial(id)")} OR ${dirty("note")}) ORDER BY id LIMIT $2 FOR UPDATE`,
    each: `UPDATE inventory_units SET imei1 = privacy_imei_free("ownerId", id, 1, imei1), imei2 = privacy_imei_free("ownerId", id, 2, imei2),
      ${anon("serial", "privacy_serial(id)")}, ${anon("note")} WHERE "ownerId" = $1 AND id = $2` },
  // The copy in a sale line takes the code of its unit, once the unit has it.
  { name: "sale_line_units", sql: `UPDATE sale_line_units l SET imei1 = u.imei1, imei2 = CASE WHEN l.imei2 IS NULL THEN NULL ELSE u.imei2 END,
      serial = CASE WHEN l.serial IS NULL THEN NULL ELSE privacy_serial(l."unitId") END
    FROM inventory_units u WHERE u.id = l."unitId" AND l.id IN (SELECT x.id FROM sale_line_units x JOIN inventory_units y ON y.id = x."unitId"
      WHERE x."ownerId" = $1 AND privacy_imei_ok(y.id, 1, y.imei1) AND (NOT privacy_imei_ok(x."unitId", 1, x.imei1)
        OR (x.imei2 IS NOT NULL AND NOT privacy_imei_ok(x."unitId", 2, x.imei2)) OR (x.serial IS NOT NULL AND x.serial <> privacy_serial(x."unitId")))
      ORDER BY x.id LIMIT $2 FOR UPDATE OF x)` },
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
  for (const step of ACCOUNT_PRIVACY_STEPS) {
    if (!step.each) { changed += await tx.$executeRawUnsafe(step.sql, ownerId, limit); continue; }
    for (const { id } of await tx.$queryRawUnsafe<{ id: string }[]>(step.sql, ownerId, limit)) changed += await tx.$executeRawUnsafe(step.each, ownerId, id);
  }
  await tx.$executeRaw`SELECT set_config('app.privacy_scope', '', true)`;
  return changed;
}
