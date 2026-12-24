import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";
import { pay, seedPurchases } from "./purchase-fixture";

/**
 * F2c-7 (docs/purchases-contract.md, 23; runbook docs/despliegue-f2c-7.md): the migration of the returns to suppliers, over what the published
 * API (F2c-6) leaves: the preflight before and after, no row changes, and the new rules with their invalid cases.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f2c-7-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261224100000_supplier_returns", VOLUME = 20000;
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("supplier_returns_migration", { holdBack: [MIGRATION, ...later] });
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const text = await readFile(path.resolve("../docs/sql/verify-f2c-7-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new tables.
    const preflight = async () => {
      const sql = text.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of sql.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("saldo_a_favor") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // In SQL: the client of this branch already knows the new columns.
    const [owner, product, item, many] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product}, ${owner}, 'Forro', now())`,
      ...[item, many].map(id => db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${id}, ${owner}, ${product}, 'Forro', ${id.slice(0, 8)}, 0, now())`),
      db.$executeRaw`INSERT INTO item_commercial_terms ("itemId", "userId", "unitSalePrice", "referenceUnitCost", "updatedAt") VALUES (${item}, ${owner}, 15000, 9000, now())`,
    ]);
    const seeded = await seedPurchases(db, owner, item, { supplier: "Distribuidora Sur", phone: "3001234567", note: "Nota", invoice: "FV-1", methodNote: "Banco", reference: "R-1", reason: "Errado", debtNote: "Antes", voidReason: "Repetida" }); assert.equal(seeded.debt, 32000n);
    // Volume, to time the wider rules: movements without the triggers (only this local database).
    await db.$transaction(async tx => { await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin) SELECT 'v-' || n, ${many}, 'v-' || n, 'IN', 1, n - 1, n, 1, 'Prueba', ${owner}, 'MANUAL' FROM generate_series(1, ${VOLUME}::int) n`;
      await tx.$executeRaw`UPDATE inventory_items SET stock = ${VOLUME}::int WHERE id = ${many}`; }, { timeout: 60000 });
    const TABLES = ["inventory_movements", "supplier_payments", "supplier_payment_allocations", "purchases", "purchase_lines", "inventory_items", "inventory_unit_events", "item_commercial_terms", "suppliers"];
    const digest = async () => { const out: Record<string, string> = {}; for (const table of TABLES) out[table] = (await db.$queryRawUnsafe<{ hash: string }[]>(`SELECT md5(string_agg((to_jsonb(t) - '{supplierId,supplierReturnId,supplierReturnLineId,fromCredit}'::text[])::text || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM "${table}" t`))[0]!.hash; return out; };
    /** Every rule and trigger there was: only the five of the preflight change. */
    const rules = async () => json(await db.$queryRaw`SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal ORDER BY 1, 2`) as { name: string; def: string }[];
    const before = await preflight(), rowsBefore = await digest(), rulesBefore = await rules();
    const history = [["20261222100000_purchases", true, false], ["20261223100000_entry_average_cost", true, false], ["20261223200000_release_voided_identity", true, false]], applied = (rows: any[]) => rows.map(row => [row.migracion, row.aplicada, row.revertida]); // eslint-disable-line @typescript-eslint/no-explicit-any

    await check("Preflight before: nothing of F2c-7, the 5 rules as they are, and the migrations it needs", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []); assert.deepEqual(before[1]!.map(row => [row.validada, row.con_devoluciones]), Array(5).fill([true, false]));
      assert.deepEqual(before[2], [{ movimientos: String(VOLUME + 3), eventos_de_equipos: "0", abonos: "3" }]); assert.deepEqual(applied(before[4]!), history);
    });
    const started = Date.now(); assert.equal((await release([MIGRATION])).status, 0, "the migration applies"); migrated = true; observations.migrarMs = Date.now() - started; observations.movimientos = VOLUME + 3;
    await check("Preflight after: 4 tables, 3 types and 5 columns, empty; the same figures; no row changed nor was rewritten; no other rule nor trigger changes; a second deploy does nothing", async () => {
      const after = await preflight(); assert.deepEqual(["columna", "tabla", "tipo"].map(kind => after[0]!.filter(row => row.tipo === kind).length), [5, 4, 3]); assert.deepEqual(after[1]!.map(row => [row.validada, row.con_devoluciones]), Array(5).fill([true, true]));
      assert.deepEqual([after[2], after[3]], [before[2], before[3]]); assert.deepEqual(applied(after[4]!), [...history, [MIGRATION, true, false]]); assert.deepEqual(after[6], [{ devoluciones: "0", devuelto: "0", saldo_a_favor: "0", saldos_negativos: "0" }]);
      assert.deepEqual(await digest(), rowsBefore); const now = new Map((await rules()).map(rule => [rule.name, rule.def])), changed = rulesBefore.filter(rule => now.get(rule.name) !== rule.def).map(rule => rule.name.split(".").at(-1));
      assert.deepEqual(changed.sort(), before[1]!.map(row => row.regla)); assert.equal((await release([])).status, 0); assert.deepEqual(await digest(), rowsBefore);
    });
    await check("What was there keeps working: an abono with money needs no credit entry", async () => { await db.$transaction(tx => pay(tx, { owner, supplierId: seeded.supplierId, amount: 1000n, parts: [{ openingDebtId: seeded.debtId, amount: 1000n }] })); });
    await check("Invalid by hand: credit without its return, an abono with credit that spends nothing, a return without lines, a movement that lies about its origin or its supplier", async () => {
      const s = seeded.supplierId, no = (run: () => Promise<unknown>, rule: RegExp) => assert.rejects(run(), rule);
      await no(() => db.$executeRaw`INSERT INTO supplier_credit_entries (id, "ownerId", "supplierId", kind, amount) VALUES ('a', ${owner}, ${s}, 'RETURN', 5)`, /supplier_credit_entries_valid_check/);
      await no(() => db.$executeRaw`INSERT INTO supplier_payments (id, "ownerId", "supplierId", amount, method, "paidOn", "operationId", "fromCredit") VALUES ('p', ${owner}, ${s}, 5, 'CASH', current_date, 'op', true)`, /supplier_payments_credit_check/);
      await no(() => db.$transaction(async tx => { const id = await pay(tx, { owner, supplierId: s, amount: 5n, parts: [{ openingDebtId: seeded.debtId, amount: 5n }] }); await tx.$executeRaw`INSERT INTO supplier_credit_entries (id, "ownerId", "supplierId", kind, amount, "paymentId") VALUES ('u', ${owner}, ${s}, 'USED', -5, ${id})`; }), /SUPPLIER_CREDIT_NEGATIVE|SUPPLIER_PAYMENT_CREDIT/);
      const header = (settlement: string, refund: string | null) => db.$executeRaw`INSERT INTO supplier_returns (id, "ownerId", number, "supplierId", "purchaseId", "returnedOn", reason, settlement, value, amount, "refundMethod", "operationId", "actorUserId")
        VALUES (${randomUUID()}, ${owner}, 1, ${s}, ${seeded.purchaseId}, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date, 'Prueba', ${settlement}::"SupplierReturnSettlement", 5, 5, ${refund}::"SalePaymentMethod", 'op', ${owner})`;
      await no(() => header("CREDIT", null), /SUPPLIER_RETURN_TOTALS/); await no(() => header("REFUND", null), /supplier_returns_/); await no(() => header("CREDIT", "CASH"), /supplier_returns_/);
      const move = (columns: string, values: string) => db.$executeRawUnsafe(`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin${columns}) VALUES ('m', '${item}', 'm', 'OUT', 1, 5, 4, -1, 'Prueba', '${owner}', ${values})`);
      await no(() => move("", "'SUPPLIER_RETURN'"), /inventory_movements_supplier_return_check/); await no(() => move(`, "supplierReturnId"`, "'MANUAL', 'x'"), /inventory_movements_supplier_return_check/); await no(() => move(`, "supplierId"`, `'MANUAL', '${s}'`), /inventory_movements_supplier_id_check/);
    });
    await check("The model of Prisma is the one of the database: a return on credit is written and reversed through the API code", async () => {
      // The API of today works on the database of today: since A-1b it reads the business.
      assert.equal((await release(later)).status, 0);
      const { makeSupplierReturnRepository } = await import("../repositories/supplier-returns.repository.js"), returns = makeSupplierReturnRepository(db as never), op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
      const saved = json(await returns.register(owner, { ...op(), purchaseId: seeded.purchaseId, lines: [{ itemId: item, available: 1 }], settlement: "CREDIT", reason: "Prueba" })), r = (saved.result ?? saved).supplierReturn; assert.equal(r.amount, "9400");
      assert.deepEqual((await preflight())[6], [{ devoluciones: "1", devuelto: "9400", saldo_a_favor: "0", saldos_negativos: "0" }]); await returns.reverse(owner, r.id, { ...op(), expectedVersion: 1, reason: "Prueba" }); assert.equal((await preflight())[6]![0].devuelto, "0");
    });
    console.log(JSON.stringify({ migration: MIGRATION, passed, observations }, null, 2));
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
