import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json } from "./privacy-fixture";

/**
 * F2c-8 (docs/purchases-contract.md, 24; runbook docs/despliegue-f2c-8.md): the migration that frees the IMEI of a phone given back to its
 * supplier, over phones in every state written with the API code: the preflight before and after, nothing but one function changes, the rules with
 * their invalid cases, and the way back.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f2c-8-migration-postgres.js. Never production.
 */
async function main() {
  const MIGRATION = "20261229100000_release_returned_identity";
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("release_returned_migration", { holdBack: [MIGRATION, ...later] });
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const statements = async (file: string) => (await readFile(path.resolve("../docs/sql", file), "utf8")).split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n");
    const preflight = async () => { const out: any[][] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const statement of (await statements("verify-f2c-8-preflight.sql")).split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(json(await db.$queryRawUnsafe(statement)));
      return out; };
    const user = async () => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id, owner = await user(), other = await user();
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js"), { makePurchaseRepository } = await import("../repositories/purchase.repository.js"), { makeSupplierReturnRepository } = await import("../repositories/supplier-returns.repository.js");
    const inventory = makeInventoryV2Repository(db as never), purchases = makePurchaseRepository(db as never), returns = makeSupplierReturnRepository(db as never);
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() }), inner = (value: unknown) => { let out = json(value) as any; while (out?.result) out = out.result; return out; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const imei = (n: number) => `35693803${String(n).padStart(7, "0")}`, today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const shop = async (who: string) => { const item = inner(await inventory.quickCreateProduct(who, { ...op(), product: { name: "Galaxy A15", kind: "UNIT" }, variants: [{ sku: "A15", attributes: [], price: "700000", initialStock: 0 }] } as never)).variantIds[0] as string;
      const supplierId = (await db.supplier.create({ data: { ownerId: who, name: "Distribuidora Sur", normalizedKey: "distribuidora sur" } })).id; return { item, supplierId }; };
    const mine = await shop(owner), theirs = await shop(other);
    const buy = async (who: string, at: typeof mine, units: object[]) => inner(await purchases.registerPurchase(who, { ...op(), supplierId: at.supplierId, purchasedOn: today, payment: { method: "CASH" }, lines: [{ itemId: at.item, quantity: units.length, unitCost: "300000", units }] } as never)).purchase;
    const give = async (purchaseId: string, unitId: string) => inner(await returns.register(owner, { ...op(), purchaseId, lines: [{ itemId: mine.item, unitIds: [unitId] }], settlement: "CREDIT", reason: "Prueba" })).supplierReturn;
    const reverse = (r: { id: string }) => returns.reverse(owner, r.id, { ...op(), expectedVersion: 1, reason: "Prueba" });
    // Written straight, so that it is the database and not the API who answers.
    const enter = (who: string, itemId: string, columns: { imei1: string; imei2?: string; serial?: string }) => db.$transaction(async tx => {
      const unit = await tx.inventoryUnit.create({ data: { ownerId: who, itemId, condition: "NEW", ...columns } });
      await tx.inventoryUnitEvent.create({ data: { ownerId: who, unitId: unit.id, unitVersion: 1, action: "RECEIVED", toStatus: "AVAILABLE", reason: "Prueba", operationId: randomUUID(), actorId: who } });
      const item = await tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
      await tx.inventoryMovement.create({ data: { itemId, unitId: unit.id, key: randomUUID(), type: "IN", quantity: 1, previousStock: item.stock, resultingStock: item.stock + 1, delta: 1, reason: "Prueba", actorUserId: who, origin: "MANUAL", bucket: "AVAILABLE" } });
      await tx.inventoryItem.update({ where: { id: itemId }, data: { stock: { increment: 1 } } }); return unit.id; });
    const bought = await buy(owner, mine, [{ imei1: imei(1), imei2: imei(2), serial: "SN-1" }, { imei1: imei(3) }, { imei1: imei(4) }, { imei1: imei(5) }]), [gone, back, live, spare] = bought.lines[0].units.map((u: { unitId: string }) => u.unitId) as string[];
    const returned = await give(bought.id, gone!), undone = await give(bought.id, back!); await reverse(undone);
    const row = async (id: string) => json(await db.inventoryUnit.findUniqueOrThrow({ where: { id } }));
    const TABLES = ["inventory_units", "inventory_unit_events", "inventory_items", "inventory_movements", "purchases", "supplier_returns", "supplier_return_lines", "supplier_return_units"];
    const digest = async () => { const out: string[] = []; for (const table of TABLES) out.push((await db.$queryRawUnsafe<{ hash: string }[]>(`SELECT md5(string_agg(to_jsonb(t)::text || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM "${table}" t`))[0]!.hash); return out; };
    /** Every rule, trigger, index and function of the schema. */
    const objects = async () => json(await db.$queryRaw`SELECT 'r:' || conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT 't:' || tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal
      UNION ALL SELECT 'i:' || indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()
      UNION ALL SELECT 'f:' || proname || pronargs, pg_get_functiondef(p.oid) FROM pg_proc p WHERE pronamespace = current_schema()::regnamespace AND prokind = 'f' ORDER BY 1, 2`).map((row: { name: string; def: string }) => ({ ...row, def: row.def.replace(/\r/g, "") })) as { name: string; def: string }[];
    const changed = (a: { name: string; def: string }[], b: { name: string; def: string }[]) => { const now = new Map(b.map(o => [o.name, o.def])); assert.equal(a.length, b.length); return a.filter(o => now.get(o.name) !== o.def).map(o => o.name); };
    await assert.rejects(enter(owner, mine.item, { imei1: imei(1) }), /INVENTORY_UNIT_IMEI_TAKEN|Unique|23505/, "today, one given back blocks its IMEI");
    const before = await preflight(), rowsBefore = await digest(), objectsBefore = await objects(), history = ["20261223200000_release_voided_identity", "20261224100000_supplier_returns", "20261228100000_service_estimates"].map(name => [name, true, false]);
    const applied = (rows: any[]) => rows.map(r => [r.migracion, r.aplicada, r.revertida]); // eslint-disable-line @typescript-eslint/no-explicit-any
    const clean = [{ imei1_repetidos: "0", imei2_repetidos: "0", seriales_repetidos: "0", liberados_sin_causa: "0" }];

    await check("Preflight before: the rule of F2c-5b and not the one of F2c-8, one phone given back in force, no repeated identity", async () => {
      assert.equal(before.length, 6); assert.deepEqual(before[0], [{ con_f2c_5b: true, con_f2c_8: false }]); assert.deepEqual(before[1], [{ equipos: "4", devueltos: "1", liberados: "0" }]); assert.deepEqual(before[2], clean); assert.deepEqual(applied(before[4]!), history);
    });
    const started = Date.now(); assert.equal((await release([MIGRATION])).status, 0, "the migration applies"); observations.migrarMs = Date.now() - started;
    await check("Preflight after: the same figures; only that function changes; no row changed nor was rewritten; a second deploy does nothing", async () => {
      const after = await preflight(); assert.deepEqual(after[0], [{ con_f2c_5b: true, con_f2c_8: true }]); assert.deepEqual([after[1], after[2], after[3]], [before[1], before[2], before[3]]); assert.deepEqual(applied(after[4]!), [...history, [MIGRATION, true, false]]);
      assert.deepEqual(changed(objectsBefore, await objects()), ["f:inventory_unit_guard0"]); assert.deepEqual(await digest(), rowsBefore); assert.equal((await release([])).status, 0); assert.deepEqual(await digest(), rowsBefore);
    });
    assert.equal((await release(later)).status, 0);
    await check("Still taken: in the business, back after a reversal (also written off later), and nothing is freed from another account", async () => {
      for (const n of [3, 4, 5]) for (const identity of [{ imei1: imei(n) }, { imei1: imei(70), imei2: imei(n) }]) await assert.rejects(enter(owner, mine.item, identity), /IMEI_TAKEN|23505|Unique/, String(n));
      const bucket = (action: string) => inventory.bucketAction(owner, mine.item, { ...op(), action, quantity: 1, reason: "Prueba", unitIds: [back] } as never); await bucket("DAMAGE"); await bucket("WRITE_OFF"); assert.equal((await row(back!)).status, "WRITTEN_OFF");
      await assert.rejects(enter(owner, mine.item, { imei1: imei(3) }), /IMEI_TAKEN|23505|Unique/, "lost after its return was reversed");
      await enter(other, theirs.item, { imei1: imei(1), serial: "SN-1" }); assert.equal((await row(gone!)).identityReleasedAt, null);
    });
    await check("By hand: a phone that was not given back cannot be freed", async () => {
      for (const id of [live, spare, back]) await assert.rejects(db.$executeRaw`UPDATE inventory_units SET "identityReleasedAt" = now() WHERE id = ${id}`, /INVENTORY_UNIT_IDENTITY|identity_released_check/);
    });
    await check("A phone given back before the migration is freed when its IMEI enters again, crossed; it keeps everything, and does not come back", async () => {
      const was = await row(gone!), now = await enter(owner, mine.item, { imei1: imei(2), imei2: imei(1), serial: "SN-1" }), { identityReleasedAt, updatedAt: _u, ...left } = await row(gone!), { identityReleasedAt: _r, updatedAt: _v, ...had } = was;
      assert.ok(identityReleasedAt); assert.deepEqual(left, had); assert.equal((await row(now)).identityReleasedAt, null); assert.deepEqual((await preflight())[2], clean); assert.equal((await preflight())[1]![0].liberados, "1");
      await assert.rejects(reverse(returned), /RETURN_IMEI_REUSED/); await assert.rejects(db.$executeRaw`UPDATE inventory_units SET status = 'AVAILABLE' WHERE id = ${gone}`, /identity_released_check|23514/); await assert.rejects(db.$executeRaw`UPDATE inventory_units SET "identityReleasedAt" = NULL WHERE id = ${gone}`, /INVENTORY_UNIT_IDENTITY/);
    });
    await check("The way back leaves the rule of F2c-5b word for word, and what was freed stays so", async () => {
      const kept = await digest(); for (const part of (await statements("f2c-8-vuelta.sql")).split(/;\s*\n(?=SET|CREATE|COMMIT|$)/).map(p => p.trim()).filter(p => p && !/^(BEGIN|COMMIT)/.test(p) && !p.startsWith("SET"))) await db.$executeRawUnsafe(part.replace(/^BEGIN;\s*/, ""));
      const name = "f:inventory_unit_guard0", def = (list: { name: string; def: string }[]) => list.find(o => o.name === name)!.def; assert.equal(def(await objects()), def(objectsBefore)); assert.deepEqual(await digest(), kept);
      const third = await buy(owner, mine, [{ imei1: imei(90) }]); await give(third.id, third.lines[0].units[0].unitId); await assert.rejects(enter(owner, mine.item, { imei1: imei(90) }), /IMEI_TAKEN|23505|Unique/);
    });
    console.log(JSON.stringify({ migration: MIGRATION, passed, observations }, null, 2));
  } finally { await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
