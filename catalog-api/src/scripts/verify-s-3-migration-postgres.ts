import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { findValues, json, markedValues, op, privacyServices, seedPrivacyAccount, type Marked } from "./privacy-fixture";

/**
 * S-3 (docs/s-1-diagnostico.md, sección 11; runbook docs/despliegue-s-3.md): limpieza de privacidad al cerrar una cuenta y
 * «Anonimizar cliente», sobre PostgreSQL real con todas las migraciones. Cuatro cuentas con datos personales marcados en todos los
 * módulos (privacy-fixture.ts):
 *   A  se cierra ahora y el trabajo de cierre la limpia, cortado a la mitad una vez;
 *   P  se cerró «antes de S-3» (trabajo COMPLETE de hace más de 5 minutos, datos intactos): sirve para probar los triggers y después
 *      la reconciliación la limpia;
 *   B  abierta: «Anonimizar cliente»;
 *   C  abierta, sin tocar: nada suyo cambia.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-s-3-migration-postgres.js. Never production.
 */
class Rollback extends Error {}
const codeOf = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return text.match(/\b(CUSTOMER_[A-Z_]+|[A-Z]+(?:_[A-Z]+)*_(?:IMMUTABLE|FORBIDDEN|TRANSITION|IDENTITY|SCOPE|VALUES|ANONYMIZED)|INVALID_[A-Z_]+|ROWS_\d+)\b/)?.[1]
    ?? (/violates (check|foreign key) constraint/.test(text) ? "CONSTRAINT" : "ERROR");
};

async function main() {
  const MIGRATION = "20261211100000_privacy_cleanup";
  // Later migrations build on S-3 (F4-1 replaces privacy_update_ok): held back too, and applied right after its preflight. The accounts
  // carry service orders, so the closure and «Anonimizar cliente» are also checked with them (its own rules: test:f4-1-migration-postgres).
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("s_three", { holdBack: [MIGRATION, ...LATER] });
  let disconnect = async () => {};
  const passed: string[] = [], failures: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? (error.message.split("\n").filter(Boolean).slice(0, 3).join(" | ") || "ERROR").replace(/\w+:\/\/\S+/g, "[url]").slice(0, 400) : "ERROR"}`); }
  };
  try {
    // ---- 0. The runbook's read-only preflight, before and after the migration ----
    const preflightText = await readFile(path.resolve("../docs/sql/verify-s-3-preflight.sql"), "utf8");
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n");
      const out: any[][] = [];
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    const before = await preflight();
    await check("Preflight before: 18 immutability triggers without exception, no new object, no IMEI shaped like an anonymous code, C-8b applied and no S-3", async () => {
      assert.equal(before.length, 7);
      assert.equal(before[0]!.length, 18); assert.ok(before[0]!.every(row => row.con_excepcion === false));
      assert.ok(before[0]!.filter(row => row.trigger_nombre !== "scheduled_expense_payments_transition_guard").every(row => row.operaciones.includes("UPDATE") && row.operaciones.includes("DELETE") || row.operaciones === "INSERT, UPDATE"));
      assert.deepEqual(before[1], []); assert.deepEqual(before[2], [{ imei_como_anonimo: "0", serial_como_anonimo: "0" }]);
      assert.deepEqual(before[5]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261210200000_drop_legacy_catalog", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the S-3 migration applies");
    await check("Preflight after: every trigger only for UPDATE (13 with the exception, the 5 of receipts in their _delete), 24 new objects, S-3 applied", async () => {
      const after = await preflight();
      assert.equal(after[0]!.length, 18); assert.ok(after[0]!.every(row => row.operaciones === "UPDATE"));
      assert.equal(after[0]!.filter(row => row.con_excepcion).length, 13);
      assert.equal(after[1]!.length, 24); assert.deepEqual(after[2], before[2]); assert.deepEqual(after[4], before[4]);
      assert.deepEqual(after[5]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261210200000_drop_legacy_catalog", true, false], [MIGRATION, true, false]]);
      assert.equal((await release([])).status, 0, "a second deploy does nothing");
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");

    const { prisma } = await import("../config/prisma.js");
    disconnect = () => prisma.$disconnect();
    const s = await privacyServices(db);
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { runAccountPrivacyBatch } = await import("../services/privacy-cleanup.js");
    const { makeCustomerPrivacyService, CustomerPrivacyError } = await import("../services/customer-privacy.service.js");
    const { makeCustomerService } = await import("../services/customer.service.js");
    const { makeCustomerRepository } = await import("../repositories/customer.repository.js");
    const { customerFigures } = await import("../services/receivables.service.js");
    const privacy = makeCustomerPrivacyService(db), customers = makeCustomerService(makeCustomerRepository(db));

    const marks: Record<string, Marked> = {};
    const seed = async (label: string) => { marks[label] = markedValues(label, s.imeiCheckDigitValid); return seedPrivacyAccount(db, s, marks[label]!); };
    const A = await seed("A"), P = await seed("P"), B = await seed("B"), C = await seed("C");
    const values = (label: string, keys?: (keyof Marked)[]) => (keys ?? Object.keys(marks[label]!) as (keyof Marked)[]).map(k => marks[label]![k]);
    // Two more phones of A take the anonymous codes of A's first phone (probe 0 in slot 1, probe 1 in slot 2 of another unit): its
    // closure must skip them instead of stopping on the unique indexes.
    const [codes] = await db.$queryRaw<{ c0: string; c1: string; c2: string }[]>`SELECT privacy_imei(${A.unit}, 1, 0) AS c0, privacy_imei(${A.unit}, 1, 1) AS c1, privacy_imei(${A.unit}, 1, 2) AS c2`;
    await s.v2.receiveUnits(A.owner, A.phone, { ...op(), units: [{ imei1: codes!.c0 }, { imei1: `35${String(Date.now()).slice(-12)}1`, imei2: codes!.c1 }] } as never);
    const closeAccount = async (owner: string) => requestAccountClosure(owner, { confirmOpenBalances: true } as never, db as never, async () => {});
    await closeAccount(A.owner); await closeAccount(P.owner);
    // P: closed before S-3. Its job finished with the C-8b worker (no privacy phase) more than 5 minutes ago; its data is intact.
    await db.$executeRaw`UPDATE account_closure_jobs SET phase = 'COMPLETE', "scanQueue" = '{}', "updatedAt" = CURRENT_TIMESTAMP - INTERVAL '10 minutes' WHERE "userId" = ${P.owner}`;

    // ---- 1. Triggers: exactly the listed columns, to their anonymous value, inside the privacy operation ----
    const attempt = async (scope: string | null, sql: string, owner: string) => {
      try {
        await db.$transaction(async tx => {
          if (scope) await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${scope}, true)`;
          const rows = await tx.$executeRawUnsafe(sql, owner);
          if (rows !== 1) throw new Error(`ROWS_${rows}`);
          throw new Rollback();
        });
        return "COMMITTED";
      } catch (error) { return error instanceof Rollback ? "OK" : codeOf(error); }
    };
    const one = (table: string, where: string) => `(SELECT id FROM "${table}" WHERE ${where} ORDER BY id LIMIT 1)`;
    const cases: { table: string; where: string; personal: string; wrong: string; other: string }[] = [
      { table: "sale_payment_entries", where: `"ownerId" = $1 AND reference IS NOT NULL`, personal: `reference = privacy_text(id)`, wrong: `reference = 'Otro texto'`, other: `amount = amount + 1` },
      { table: "customer_credit_entries", where: `"ownerId" = $1 AND reason IS NOT NULL`, personal: `reason = privacy_text(id)`, wrong: `reason = 'Otro motivo'`, other: `amount = amount + 1` },
      { table: "customer_receipts", where: `"ownerId" = $1 AND reference IS NOT NULL`, personal: `reference = privacy_text(id)`, wrong: `reference = 'Otra'`, other: `"receivedOn" = "receivedOn" - 1` },
      { table: "receivable_due_date_changes", where: `"ownerId" = $1`, personal: `reason = privacy_text(id)`, wrong: `reason = 'Otro motivo'`, other: `"newDueDate" = "newDueDate" + 1` },
      { table: "customer_opening_debts", where: `"ownerId" = $1 AND note IS NOT NULL`, personal: `note = privacy_text(id)`, wrong: `note = 'Otra nota'`, other: `amount = amount + 1` },
      { table: "warranty_claims", where: `"ownerId" = $1`, personal: `"customerReason" = privacy_text(id)`, wrong: `"customerReason" = 'Otro motivo'`, other: `status = 'OPEN'` },
      { table: "warranty_claim_events", where: `"ownerId" = $1`, personal: `reason = privacy_text(id)`, wrong: `reason = 'Otro motivo'`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'` },
      { table: "inventory_unit_events", where: `"ownerId" = $1`, personal: `reason = privacy_text(id)`, wrong: `reason = 'Otro motivo'`, other: `"unitVersion" = "unitVersion" + 100` },
      { table: "inventory_movements", where: `"supplierName" IS NOT NULL AND "itemId" IN (SELECT id FROM inventory_items WHERE "userId" = $1)`, personal: `"supplierName" = privacy_text(id)`,
        wrong: `"supplierName" = 'Otro proveedor'`, other: `quantity = quantity + 1` },
      { table: "inventory_units", where: `"ownerId" = $1 AND serial IS NOT NULL`, personal: `imei1 = privacy_imei(id, 1)`, wrong: `imei1 = '00000000000000'`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'` },
      { table: "sale_line_units", where: `"ownerId" = $1`, personal: `imei1 = privacy_imei("unitId", 1)`, wrong: `imei1 = '00000000000001'`, other: `"unitCost" = 1` },
      { table: "expenses", where: `"ownerId" = $1 AND "supplierName" IS NOT NULL`, personal: `"supplierName" = privacy_text(id)`, wrong: `"supplierName" = 'Otro'`, other: `amount = amount + 1` },
      { table: "scheduled_expense_payments", where: `"ownerId" = $1 AND "supplierName" IS NOT NULL AND status = 'PAID'`, personal: `"supplierName" = privacy_text(id)`,
        wrong: `"supplierName" = 'Otro'`, other: `"plannedAmount" = 1` },
      // Compras (F2c-1): only the closure, never «Anonimizar cliente».
      { table: "purchases", where: `"ownerId" = $1 AND "invoiceReference" IS NOT NULL`, personal: `"invoiceReference" = privacy_text(id)`, wrong: `"invoiceReference" = 'Otra'`, other: `"dueDate" = "dueDate" + 1` },
      { table: "supplier_payments", where: `"ownerId" = $1 AND reference IS NOT NULL`, personal: `reference = privacy_text(id)`, wrong: `reference = 'Otra'`, other: `"paidOn" = "paidOn" - 1` },
      { table: "supplier_opening_debts", where: `"ownerId" = $1 AND note IS NOT NULL`, personal: `note = privacy_text(id)`, wrong: `note = 'Otra nota'`, other: `amount = amount + 1` },
      { table: "supplier_returns", where: `"ownerId" = $1 AND "refundReference" IS NOT NULL`, personal: `"refundReference" = privacy_text(id)`, wrong: `"refundReference" = 'Otra'`, other: `amount = amount - 1` },
    ];
    const account = (owner: string) => `account:${owner}`;
    for (const c of cases) {
      await check(`Trigger ${c.table}: inside the closure only the personal column, to its anonymous value; amounts, dates and states never`, async () => {
        const update = (set: string) => `UPDATE "${c.table}" SET ${set} WHERE id = ${one(c.table, c.where)}`;
        assert.equal(await attempt(account(P.owner), update(c.personal), P.owner), "OK", "anonymous value in the closure of a closed account");
        assert.notEqual(await attempt(account(P.owner), update(c.other), P.owner), "OK", "amount, date or state in the privacy operation");
        assert.notEqual(await attempt(account(P.owner), update(`${c.personal}, ${c.other}`), P.owner), "OK", "anonymous value together with an amount, date or state");
        assert.notEqual(await attempt(account(P.owner), update(c.wrong), P.owner), "OK", "another value than the anonymous one");
        assert.notEqual(await attempt(null, update(c.personal), P.owner), "OK", "outside a privacy operation");
        assert.notEqual(await attempt(account(A.owner), update(c.personal), P.owner), "OK", "the scope of another closed account");
        assert.notEqual(await attempt(account(C.owner), update(c.personal), C.owner), "OK", "the scope of an open account");
        assert.notEqual(await attempt(`customer:${P.owner}:${P.customer}`, update(c.personal), P.owner), "OK", "a customer not anonymized");
      });
    }
    const deletes: { table: string; where: string; key: string }[] = [
      { table: "sale_money_operations", where: `"ownerId" = $1`, key: `"operationId"` },
      { table: "expense_operations", where: `"ownerId" = $1 AND NOT EXISTS (SELECT 1 FROM expense_events e WHERE e."ownerId" = expense_operations."ownerId" AND e."operationId" = expense_operations."operationId")`, key: `"operationId"` },
      { table: "expense_events", where: `"ownerId" = $1`, key: "id" },
      { table: "compatibility_operations", where: `"ownerId" = $1 AND NOT EXISTS (SELECT 1 FROM compatibility_events e WHERE e."ownerId" = compatibility_operations."ownerId" AND e."operationId" = compatibility_operations."operationId")`, key: `"operationId"` },
      { table: "compatibility_events", where: `"ownerId" = $1`, key: "id" },
      { table: "purchase_operations", where: `"ownerId" = $1`, key: `"operationId"` },
    ];
    for (const d of deletes) {
      await check(`Trigger ${d.table}: the receipt (or its event) is deleted only in the closure of its closed account`, async () => {
        const sql = `DELETE FROM "${d.table}" WHERE "ownerId" = $1 AND ${d.key} = (SELECT ${d.key} FROM "${d.table}" WHERE ${d.where} ORDER BY ${d.key} LIMIT 1)`;
        assert.equal(await attempt(account(P.owner), sql, P.owner), "OK");
        assert.notEqual(await attempt(null, sql, P.owner), "OK");
        assert.notEqual(await attempt(account(C.owner), sql, C.owner), "OK");
        assert.notEqual(await attempt(account(A.owner), sql, P.owner), "OK");
      });
    }
    await check("Trigger: documents with money, claims, expenses and movements are never deleted, not even in the closure", async () => {
      for (const table of ["sale_payment_entries", "customer_receipts", "warranty_claims", "warranty_claim_events", "inventory_unit_events", "sale_line_units", "expenses", "customer_opening_debts",
        "purchases", "purchase_lines", "supplier_payments", "supplier_payment_allocations", "supplier_opening_debts", "supplier_returns", "supplier_return_lines", "supplier_credit_entries"])
        assert.notEqual(await attempt(account(P.owner), `DELETE FROM "${table}" WHERE id = ${one(table, `"ownerId" = $1`)}`, P.owner), "OK", table);
      assert.notEqual(await attempt(account(P.owner), `DELETE FROM inventory_movements WHERE id = ${one("inventory_movements", `"itemId" IN (SELECT id FROM inventory_items WHERE "userId" = $1)`)}`, P.owner), "OK");
    });
    await check("Trigger customers: anonymizedAt only inside the scope of that customer, with anonymous values; afterwards the row never changes", async () => {
      const set = `"fullName" = privacy_name(), phone = privacy_text(id), email = NULL, address = NULL, notes = NULL, "archivedAt" = CURRENT_TIMESTAMP, "anonymizedAt" = CURRENT_TIMESTAMP`;
      const sql = (s: string) => `UPDATE customers SET ${s} WHERE "ownerId" = $1 AND id = '${C.customer}'`;
      assert.equal(await attempt(`customer:${C.owner}:${C.customer}`, sql(set), C.owner), "OK");
      assert.equal(await attempt(null, sql(set), C.owner), "CUSTOMER_PRIVACY_SCOPE");
      assert.equal(await attempt(`customer:${C.owner}:${randomUUID()}`, sql(set), C.owner), "CUSTOMER_PRIVACY_SCOPE");
      assert.equal(await attempt(`customer:${C.owner}:${C.customer}`, sql(`"anonymizedAt" = CURRENT_TIMESTAMP, "archivedAt" = CURRENT_TIMESTAMP`), C.owner), "CUSTOMER_PRIVACY_VALUES");
      assert.equal(await attempt(`customer:${C.owner}:${C.customer}`, sql(`${set}, "creditLimit" = 5`), C.owner), "CUSTOMER_PRIVACY_VALUES");
      assert.equal(await attempt(account(C.owner), sql(set), C.owner), "CUSTOMER_PRIVACY_SCOPE", "the scope of an open account");
    });

    // ---- 2. Closure end to end ----
    const PERSONAL: Record<string, string[]> = {
      customers: ["fullName", "phone", "email", "address", "notes", "archivedAt", "anonymizedAt", "updatedAt"],
      Sale: ["customerName", "customerPhone", "customerNameSnapshot", "customerPhoneSnapshot", "customerEmailSnapshot"], SaleLine: ["discountReason"], SaleReturn: ["reason"],
      sale_payment_entries: ["methodNote", "reference", "reason"], customer_credit_entries: ["methodNote", "reference", "reason"], customer_receipts: ["methodNote", "reference"],
      customer_opening_debts: ["note", "voidReason"], receivable_due_date_changes: ["reason"], warranty_claims: ["customerReason", "outOfWarrantyReason", "resolutionReason"],
      warranty_claim_events: ["reason"], inventory_unit_events: ["reason"], inventory_movements: ["reason", "supplierName", "supplierNote"],
      inventory_units: ["imei1", "imei2", "serial", "note"], sale_line_units: ["imei1", "imei2", "serial"], expenses: ["supplierName", "paymentReference", "paymentMethodNote", "description", "skipReason", "voidReason"],
      scheduled_expense_payments: ["supplierName", "paymentMethodNote", "description", "cancelReason"], recurring_expense_templates: ["supplierName", "paymentMethodNote", "description"],
      item_compatibilities: ["note", "reviewReason", "evidenceReference"],
      service_orders: ["customerNameSnapshot", "customerPhoneSnapshot", "deviceImei", "deviceSerial", "unlockSecret", "reportedFault", "intakeNotes", "accessoriesNote", "workDescription",
        "approvalNote", "cancelReason", "warrantyNote", "outOfWarrantyReason", "pickupName", "sellerNameSnapshot", "sellerPhoneSnapshot", "sellerAddressSnapshot", "sellerNitSnapshot", "termsSnapshot"],
      service_order_events: ["reason", "changes"], service_order_notes: ["body"], service_order_estimates: ["note", "reason"], service_order_costs: ["restockReason", "colleagueName", "colleagueNote", "discountReason"],
      suppliers: ["name", "normalizedKey", "phone", "note"], purchases: ["supplierNameSnapshot", "invoiceReference", "note", "paidMethodNote", "voidReason"],
      supplier_payments: ["methodNote", "reference", "reason"], supplier_opening_debts: ["note", "voidReason"],
      purchase_lines: [], purchase_line_units: [], supplier_payment_allocations: [], supplier_items: [],
      supplier_returns: ["reason", "refundMethodNote", "refundReference", "reversalReason"], supplier_return_lines: [], supplier_return_units: [], supplier_credit_entries: [],
      SaleReturnLine: [], sale_line_warranties: [], inventory_items: [], item_commercial_terms: [], customer_privacy_events: [],
    };
    /** Every other column of these tables, for every account: amounts, dates, quantities, states, versions and ids. */
    const figures = async () => {
      const out: Record<string, string> = {};
      for (const [table, columns] of Object.entries(PERSONAL)) {
        const [row] = await db.$queryRawUnsafe<{ digest: string | null; rows: number }[]>(
          `SELECT md5(string_agg((to_jsonb(t) - $1::text[])::text, ',' ORDER BY (to_jsonb(t) - $1::text[])::text)) AS digest, COUNT(*)::int AS rows FROM "${table}" t`, columns);
        out[table] = `${row!.rows}:${row!.digest}`;
      }
      return out;
    };
    const totals = async (owner: string) => json((await db.$queryRaw<Record<string, bigint>[]>`SELECT
      (SELECT COALESCE(SUM(total), 0) FROM "Sale" WHERE "userId" = ${owner}) AS sales,
      (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE "ownerId" = ${owner} AND status = 'CONFIRMED') AS expenses,
      (SELECT COALESCE(SUM(amount), 0) FROM sale_payment_entries WHERE "ownerId" = ${owner}) AS ledger,
      (SELECT COALESCE(SUM(amount), 0) FROM customer_credit_entries WHERE "ownerId" = ${owner}) AS credit,
      (SELECT COUNT(*) FROM inventory_units WHERE "ownerId" = ${owner}) AS units,
      (SELECT COALESCE(SUM(total), 0) FROM purchases WHERE "ownerId" = ${owner} AND status = 'REGISTERED') AS purchases,
      (SELECT COALESCE(SUM(amount), 0) FROM supplier_payment_allocations WHERE "ownerId" = ${owner}) AS supplier_paid`)[0]);
    const receipts = async (owner: string) => json((await db.$queryRaw<Record<string, bigint>[]>`SELECT
      (SELECT COUNT(*) FROM "SaleOperation" WHERE "userId" = ${owner}) AS sale_operations,
      (SELECT COUNT(*) FROM sale_money_operations WHERE "ownerId" = ${owner}) AS money,
      (SELECT COUNT(*) FROM expense_operations WHERE "ownerId" = ${owner}) AS expense_operations,
      (SELECT COUNT(*) FROM expense_events WHERE "ownerId" = ${owner}) AS expense_events,
      (SELECT COUNT(*) FROM compatibility_operations WHERE "ownerId" = ${owner}) AS compatibility_operations,
      (SELECT COUNT(*) FROM compatibility_events WHERE "ownerId" = ${owner}) AS compatibility_events,
      (SELECT COUNT(*) FROM order_customer_operations WHERE "ownerId" = ${owner}) AS order_customer,
      (SELECT COUNT(*) FROM store_operations WHERE "ownerId" = ${owner}) AS store,
      (SELECT COUNT(*) FROM inventory_batch_chunk_receipts r JOIN inventory_batches b ON b.id = r."batchId" WHERE b."userId" = ${owner}) AS batch_chunks,
      (SELECT COUNT(*) FROM inventory_workbook_saves WHERE "userId" = ${owner}) AS workbook_saves,
      (SELECT COUNT(*) FROM inventory_workbooks WHERE "userId" = ${owner}) AS workbooks,
      (SELECT COUNT(*) FROM purchase_operations WHERE "ownerId" = ${owner}) AS purchase_operations,
      (SELECT COUNT(*) FROM business_activity WHERE "businessId" = ${owner}) AS activity`)[0]);
    const zero = { sale_operations: "0", money: "0", expense_operations: "0", expense_events: "0", compatibility_operations: "0", compatibility_events: "0",
      order_customer: "0", store: "0", batch_chunks: "0", workbook_saves: "0", workbooks: "0", purchase_operations: "0", activity: "0" };
    const figuresBefore = await figures();
    const preflightFiguresBefore = (await preflight())[4];
    const totalsBefore = { A: await totals(A.owner), P: await totals(P.owner), C: await totals(C.owner) };
    const cValuesBefore = await findValues(db, values("C"));
    // Who did what in the business (A-1c): the seed writes through the services, so A already has some; one more for each makes it certain.
    for (const { owner } of [A, P, C]) await db.businessActivity.create({ data: { businessId: owner, actorId: owner, action: "CUSTOMER_UPDATED", entityKind: "CUSTOMER", entityId: randomUUID(), operationId: randomUUID() } });
    const receiptsBeforeA = await receipts(A.owner);

    await check("Closure, before: the accounts really carry receipts and personal data everywhere (the search has teeth)", async () => {
      for (const [key, count] of Object.entries(receiptsBeforeA)) if (key !== "store" && key !== "order_customer") assert.ok(Number(count) > 0, `A has ${key}`);
      const found = await findValues(db, values("A"));
      for (const table of ["customers", "Sale", "SaleLine", "SaleReturn", "sale_payment_entries", "customer_credit_entries", "customer_receipts", "customer_opening_debts",
        "receivable_due_date_changes", "warranty_claims", "warranty_claim_events", "inventory_units", "sale_line_units", "inventory_movements", "expenses",
        "scheduled_expense_payments", "recurring_expense_templates", "SaleOperation", "sale_money_operations", "compatibility_operations", "expense_operations",
        "expense_events", "inventory_batches", "inventory_batch_rows", "inventory_batch_chunk_receipts", "inventory_workbooks", "item_compatibilities", "service_settings", "service_orders", "service_order_events",
        "service_order_notes", "service_order_estimates", "service_order_costs", "suppliers", "purchases", "supplier_payments", "supplier_opening_debts", "supplier_returns"])
        assert.ok(found.some(f => f.startsWith(`${table}:`)), `A has personal data in ${table}`);
    });

    await check("Closure: an anonymous IMEI already taken by another unit of the owner (in either slot) is skipped: the next code, never a stop", async () => {
      const outcome = await db.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${`account:${A.owner}`}, true)`;
        const [row] = await tx.$queryRaw<{ imei1: string; ok: boolean }[]>`UPDATE inventory_units SET imei1 = privacy_imei_free("ownerId", id, 1, imei1)
          WHERE id = ${A.unit} RETURNING imei1, privacy_imei_ok(id, 1, imei1) AS ok`;
        throw Object.assign(new Rollback(), { row });
      }).catch(error => { if (error instanceof Rollback) return (error as Rollback & { row: { imei1: string; ok: boolean } }).row; throw error; });
      assert.equal(outcome.imei1, codes!.c2, "probes 0 and 1 are taken (slot 1 of one unit, slot 2 of another)"); assert.equal(outcome.ok, true);
      assert.equal(await attempt(account(A.owner), `UPDATE inventory_units SET imei1 = '${codes!.c2}' WHERE id = '${A.unit}' AND "ownerId" = $1`, A.owner), "OK", "the database accepts a later probe");
      assert.notEqual(await attempt(account(A.owner), `UPDATE inventory_units SET imei1 = '00${"9".repeat(14)}' WHERE id = '${A.unit}' AND "ownerId" = $1`, A.owner), "OK", "but not any 00 code");
    });

    const storage = { list: async () => [], remove: async () => {} };
    await check("Closure is resumable: a batch cut halfway leaves nothing half done, and a committed partial batch is continued", async () => {
      await db.$transaction(async tx => { assert.ok(await runAccountPrivacyBatch(tx, A.owner, 1) > 0); });
      const partial = await findValues(db, values("A"));
      assert.ok(partial.length > 0, "a batch of 1 row per table leaves work");
      await assert.rejects(db.$transaction(async tx => { await runAccountPrivacyBatch(tx, A.owner, 1); throw new Error("CUT"); }));
      assert.deepEqual(await findValues(db, values("A")), partial, "the cut batch rolled back entirely");
    });
    let ticks = 0;
    while (ticks < 200 && await runAccountClosureBatch(storage as never, db as never)) ticks++;

    await check(`Closure: the worker finished A (closed now) and P (closed before S-3, through the reconciliation) in ${ticks} ticks`, async () => {
      assert.ok(ticks < 200);
      // A-1a: the closed account closed its business, at the same instant; nobody else's.
      const businesses = await db.business.findMany({ select: { id: true, closedAt: true } }), accounts = await db.user.findMany({ select: { id: true, closedAt: true } });
      for (const user of accounts) assert.equal(businesses.find(business => business.id === user.id)?.closedAt?.getTime(), user.closedAt?.getTime());
      assert.ok([A.owner, P.owner].every(id => businesses.some(business => business.id === id && business.closedAt)) && businesses.some(business => !business.closedAt));
      const jobs = await db.accountClosureJob.findMany({ where: { userId: { in: [A.owner, P.owner] } } });
      assert.deepEqual(jobs.map(j => j.phase), ["COMPLETE", "COMPLETE"]);
    });
    for (const [label, owner] of [["A", A.owner], ["P", P.owner]] as const) {
      await check(`Closure ${label}: 0 receipts of idempotency and 0 events hanging from them`, async () => assert.deepEqual(await receipts(owner), zero));
      await check(`Closure ${label}: 0 personal data, searching every original value in every table`, async () => { const left = await findValues(db, values(label)); assert.deepEqual(left, [], JSON.stringify(left)); });
      await check(`Closure ${label}: the same figures (sales, expenses, ledger, credit, units)`, async () => assert.deepEqual(await totals(owner), totalsBefore[label]));
    }
    await check("Closure: the runbook's preflight (query 4) shows nothing left in the closed accounts, and the same figures (query 5)", async () => {
      const after = await preflight();
      assert.equal(after[3]!.length, 2);
      for (const row of after[3]!) {
        assert.equal(row.fase, "COMPLETE");
        for (const key of ["recibos", "eventos_de_recibos", "clientes_con_datos", "ventas_con_cliente", "unidades_con_imei", "gastos_con_proveedor", "textos_del_vendedor", "hojas_con_datos"]) assert.equal(row[key], "0", key);
      }
      assert.deepEqual(after[4], preflightFiguresBefore);
    });
    await check("Closure: amounts, dates, quantities, states, versions and ids identical in every table, for every account", async () => {
      assert.deepEqual(await figures(), figuresBefore);
    });
    await check("Closure: the open account C is untouched (its personal data where it was, its figures the same)", async () => {
      assert.deepEqual(await findValues(db, values("C")), cValuesBefore);
      assert.deepEqual(await totals(C.owner), totalsBefore.C);
    });
    await check("Closure: IMEI and serials are unique anonymous codes per row, within the CHECK (14 to 16 digits) and the unique indexes", async () => {
      const rows = await db.inventoryUnit.findMany({ where: { ownerId: { in: [A.owner, P.owner] } } });
      for (const unit of rows) {
        assert.match(unit.imei1, /^00[0-9]{14}$/); assert.ok(unit.imei2 === null || /^00[0-9]{14}$/.test(unit.imei2));
        assert.ok(unit.serial === null || unit.serial.startsWith("ANON-"));
      }
      assert.equal(new Set(rows.map(u => `${u.ownerId}:${u.imei1}`)).size, rows.length);
      const codesOfA = rows.filter(u => u.ownerId === A.owner).flatMap(u => [u.imei1, u.imei2].filter(Boolean));
      assert.equal(new Set(codesOfA).size, codesOfA.length, "no code twice in A, across slots");
      assert.ok(rows.filter(u => u.ownerId === A.owner).length >= 5, "A's two colliding phones were cleaned too");
      const [valid] = await db.$queryRaw<{ bad: number }[]>`SELECT COUNT(*)::int AS bad FROM inventory_units WHERE "ownerId" IN (${A.owner}, ${P.owner})
        AND (NOT privacy_imei_ok(id, 1, imei1) OR (imei2 IS NOT NULL AND NOT privacy_imei_ok(id, 2, imei2)))`;
      assert.equal(valid!.bad, 0, "every code is the unit's own (some probe)");
      const lines = await db.saleLineUnit.findMany({ where: { ownerId: { in: [A.owner, P.owner] } }, include: { unit: true } });
      assert.ok(lines.length > 0);
      for (const line of lines) assert.deepEqual([line.imei1, line.imei2, line.serial], [line.unit.imei1, line.unit.imei2, line.unit.serial], "the copy matches its unit");
    });
    await check("Closure: running the worker again changes nothing (idempotent)", async () => {
      const before = await figures();
      await db.$executeRaw`UPDATE account_closure_jobs SET "updatedAt" = CURRENT_TIMESTAMP - INTERVAL '10 minutes' WHERE "userId" IN (${A.owner}, ${P.owner})`;
      let again = 0; while (again < 50 && await runAccountClosureBatch(storage as never, db as never)) again++;
      assert.deepEqual(await figures(), before);
      assert.equal(await db.$transaction(tx => runAccountPrivacyBatch(tx, A.owner)), 0);
    });

    // ---- 3. «Anonimizar cliente» ----
    const failure = async (work: Promise<unknown>) => { try { await work; return "OK"; } catch (error) { return error instanceof CustomerPrivacyError ? error.code : error instanceof Error ? error.message : "ERROR"; } };
    const customerRow = async (id: string) => json(await db.customer.findUniqueOrThrow({ where: { id } }));
    await check("Anonimizar: blocked while the customer has a balance in Cartera, with the balance in the answer; without the typed word, refused", async () => {
      assert.equal(await failure(privacy.anonymize(B.owner, B.customer, { confirmation: "anonimizar" })), "ANONYMIZE_CONFIRMATION_REQUIRED");
      const preview = await privacy.preview(B.owner, B.customer);
      assert.equal(preview.canAnonymize, false); assert.ok(preview.blockers.includes("CUSTOMER_HAS_BALANCE")); assert.notEqual(preview.debt, "0");
      try { await privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" }); assert.fail("anonymized with a balance"); }
      catch (error) { assert.ok(error instanceof CustomerPrivacyError); assert.equal(error.code, "CUSTOMER_HAS_BALANCE"); assert.equal(error.details?.debt, preview.debt); }
      assert.equal((await customerRow(B.customer)).anonymizedAt, null);
    });
    // B pays what it owes: nothing owed, nothing in favour.
    const owed = await db.$transaction(tx => customerFigures(tx, B.owner, B.customer, s.today));
    await s.cartera.receipt(B.owner, B.customer, { ...op(), amount: owed.debt.toString(), method: "CASH" } as never);
    // Another customer of B with a draft sale, and an order of the customer (completed) with its link receipt.
    const other = (await db.customer.create({ data: { ownerId: B.owner, fullName: "Otra Persona", phone: "3009998877" } })).id;
    const otherDraft = json(await s.sales.create(B.owner, { ...op(), customerId: other } as never));
    const catalog = await db.catalog.create({ data: { userId: B.owner, name: "Tienda B", slug: `tienda-${randomUUID().slice(0, 8)}` } });
    const order = await db.order.create({ data: { catalogId: catalog.id, customerName: marks.B!.name, customerPhone: marks.B!.phone, customerEmail: marks.B!.email,
      customerAddress: marks.B!.address, notes: marks.B!.notes, customerId: B.customer, status: "COMPLETED", total: 1000n } });
    await db.orderCustomerOperation.create({ data: { ownerId: B.owner, operationId: randomUUID(), orderId: order.id, customerId: B.customer, requestHash: "x".repeat(64) } });
    const otherBefore = await customerRow(other), cBefore = await customerRow(C.customer);
    const s2Receipts = async () => (await db.saleMoneyOperation.findMany({ where: { ownerId: B.owner } })).filter(r => (r.responseSnapshot as { receiptFormat?: number }).receiptFormat === 2).length;
    const newFormatBefore = await s2Receipts();
    // Values of the customer (not of the business: suppliers, sheets, the owner's own text, nor IMEI and serials, kept by the owner's decision).
    const customerKeys: (keyof Marked)[] = ["name", "phone", "email", "address", "notes", "manualName", "manualPhone", "methodNote", "reference", "reason", "claimReason", "debtNote", "discount", "fault", "serviceImei", "serviceSerial"];

    await check("Anonimizar: blocked while the customer has open documents (a draft sale)", async () => {
      const preview = await privacy.preview(B.owner, other);
      assert.deepEqual(preview.blockers, ["CUSTOMER_HAS_OPEN_DOCUMENTS"]); assert.equal(preview.openSales, 1);
      assert.equal(await failure(privacy.anonymize(B.owner, other, { confirmation: "ANONIMIZAR" })), "CUSTOMER_HAS_OPEN_DOCUMENTS");
      void otherDraft;
    });
    await check("Anonimizar: another owner gets 404 (preview and action), and nothing changes", async () => {
      assert.equal(await failure(privacy.preview(C.owner, B.customer)), "CUSTOMER_NOT_FOUND");
      assert.equal(await failure(privacy.anonymize(C.owner, B.customer, { confirmation: "ANONIMIZAR" })), "CUSTOMER_NOT_FOUND");
      assert.equal((await customerRow(B.customer)).anonymizedAt, null);
    });
    const figuresBeforeB = await figures();
    const totalsBeforeB = await totals(B.owner);
    let result: any;
    await check("Anonimizar: with the balance at zero it anonymizes the customer and its copies in sales, orders, abonos, debts and warranties", async () => {
      assert.equal((await privacy.preview(B.owner, B.customer)).canAnonymize, true);
      result = json(await privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" }));
      assert.equal(result.idempotent, false);
      assert.equal(result.customer.fullName, "Cliente anónimo"); assert.match(result.customer.phone, /^ANON-/);
      assert.equal(result.customer.email, null); assert.ok(result.customer.archivedAt); assert.ok(result.customer.anonymizedAt);
      const left = await findValues(db, customerKeys.map(k => marks.B![k]));
      assert.deepEqual(left, [], JSON.stringify(left));
      const anonymousOrder = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(anonymousOrder.customerName, "Cliente anónimo"); assert.ok(anonymousOrder.anonymizedAt);
    });
    await check("Anonimizar: one event without personal data (customer, date, actor); figures identical", async () => {
      const events = await db.customerPrivacyEvent.findMany({ where: { ownerId: B.owner } });
      assert.equal(events.length, 1); assert.deepEqual(Object.keys(events[0]!).sort(), ["actorId", "createdAt", "customerId", "id", "ownerId"]);
      assert.equal(events[0]!.customerId, B.customer); assert.equal(events[0]!.actorId, B.owner);
      const after = await figures();
      for (const table of Object.keys(PERSONAL).filter(t => t !== "customer_privacy_events")) assert.equal(after[table], figuresBeforeB[table], table);
      assert.deepEqual(await totals(B.owner), totalsBeforeB);
    });
    await check("Anonimizar: the old receipts of the customer (before S-2) are gone; the S-2 ones (ids only) stay for retries", async () => {
      assert.equal(await s2Receipts(), newFormatBefore);
      const legacy = (await db.saleMoneyOperation.findMany({ where: { ownerId: B.owner } })).filter(r => (r.responseSnapshot as { receiptFormat?: number }).receiptFormat !== 2);
      assert.deepEqual(legacy, []);
      assert.equal(await db.compatibilityOperation.count({ where: { ownerId: B.owner, operationId: B.legacyClaim } }), 0);
      assert.equal(await db.orderCustomerOperation.count({ where: { ownerId: B.owner } }), 0);
    });
    await check("Anonimizar: the IMEI and serials of its phones are kept until the owner decides (S-3 report)", async () => {
      assert.ok((await findValues(db, [marks.B!.imei, marks.B!.serial])).some(f => f.startsWith("sale_line_units:")));
      assert.notEqual(await attempt(`customer:${B.owner}:${B.customer}`, `UPDATE inventory_units SET imei1 = privacy_imei(id, 1) WHERE id = '${B.unit}'`, B.owner), "OK",
        "the customer's scope does not reach the IMEI");
    });
    await check("Anonimizar: the owner's own text (descriptions of expenses, reasons, notes) is kept; the customer's scope cannot reach it", async () => {
      const kept = await findValues(db, [marks.B!.ownerText]);
      for (const table of ["expenses", "scheduled_expense_payments", "recurring_expense_templates", "inventory_movements", "inventory_unit_events", "item_compatibilities"])
        assert.ok(kept.some(f => f.startsWith(`${table}:`)), `kept in ${table}`);
      // A movement of the owner (not of a sale or warranty) is immutable: the customer's scope does not open it.
      assert.notEqual(await attempt(`customer:${B.owner}:${B.customer}`, `UPDATE inventory_movements SET reason = privacy_text(id)
        WHERE id = ${one("inventory_movements", `"itemId" IN (SELECT id FROM inventory_items WHERE "userId" = $1) AND "saleId" IS NULL AND "warrantyClaimId" IS NULL AND reason LIKE '%propio%'`)}`, B.owner), "OK");
    });
    await check("Anonimizar: idempotent (a repetition answers the same customer, writes nothing, no second event)", async () => {
      const again = json(await privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" }));
      assert.equal(again.idempotent, true); assert.deepEqual(again.customer, result.customer);
      assert.equal(await db.customerPrivacyEvent.count({ where: { ownerId: B.owner } }), 1);
    });
    await check("Anonimizar: the anonymized customer is never edited, reactivated nor written back (API and database)", async () => {
      assert.equal(await failure(customers.update(B.owner, B.customer, { fullName: marks.B!.name } as never)), "CUSTOMER_ANONYMIZED");
      assert.equal(await failure(customers.reactivate(B.owner, B.customer)), "CUSTOMER_ANONYMIZED");
      assert.equal(await attempt(null, `UPDATE customers SET "fullName" = 'Vuelve' WHERE "ownerId" = $1 AND id = '${B.customer}'`, B.owner), "CUSTOMER_ANONYMIZED");
      assert.equal(await attempt(`customer:${B.owner}:${B.customer}`, `UPDATE customers SET notes = 'x' WHERE "ownerId" = $1 AND id = '${B.customer}'`, B.owner), "CUSTOMER_ANONYMIZED");
      assert.equal(await attempt(null, `UPDATE "Sale" SET "customerNameSnapshot" = 'Vuelve' WHERE "userId" = $1 AND id = '${B.sale1}'`, B.owner), "CUSTOMER_ANONYMIZED");
    });
    await check("Anonimizar: other customers untouched (of the same account and of another)", async () => {
      assert.deepEqual(await customerRow(other), otherBefore); assert.deepEqual(await customerRow(C.customer), cBefore);
    });
    await check("Anonimizar: a new purchase creates another customer (the anonymized one is refused in a sale; its old phone matches nobody)", async () => {
      assert.equal(await failure(s.sales.create(B.owner, { ...op(), customerId: B.customer } as never)), "CUSTOMER_ARCHIVED");
      const created = json(await customers.create(B.owner, { fullName: "Ana nueva", phone: marks.B!.phone } as never));
      assert.notEqual(created.customer.id, B.customer); assert.deepEqual(created.warnings, []);
      const sale = json(await s.sales.create(B.owner, { ...op(), customerId: created.customer.id } as never));
      assert.equal(sale.customerId, created.customer.id);
    });
  } catch (error) {
    failures.push(`SETUP: ${error instanceof Error ? (error.message.split("\n").filter(Boolean).slice(0, 3).join(" | ") || (error as { code?: string }).code || error.name).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 400) : "ERROR"}`);
  } finally {
    await disconnect().catch(() => undefined);
    await close();
  }
  for (const name of passed) console.log(`PASS ${name}`);
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log(`${passed.length} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

void main();
