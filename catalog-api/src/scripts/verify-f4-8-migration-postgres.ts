import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json, markedValues, op, privacyServices, seedPrivacyAccount } from "./privacy-fixture";
import { serviceWriter, testSecret } from "./service-fixture";

/**
 * F4-8 (docs/service-contract.md, 24; runbook docs/despliegue-f4-8.md): the estimated value and who takes the device, over an account with movement
 * in every module: the preflight before and after; the connection cut and the retry; not one row changed nor rewritten; the way back and again; and
 * the rules of the database. The privacy of the new texts is in test:s-3-migration-postgres.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f4-8-migration-postgres.js. Never production.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of the preflight, checked field by field.
type Any = any;
const STEP = "20261228100000_service_estimates", BACK = "../docs/sql/f4-8-vuelta.sql";

async function main() {
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > STEP).sort();
  const schema = await createMigratedSchema("service_estimates", { holdBack: later }), { db } = schema;
  let disconnect = async () => {};
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    // Written with this API, that needs the migration; the way back leaves the database as the API of before did.
    const s = await privacyServices(db), seeded = await seedPrivacyAccount(db, s, markedValues("EST", s.imeiCheckDigitValid)), owner = seeded.owner;
    const tables = (await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name NOT IN ('_prisma_migrations', 'service_order_estimates') ORDER BY 1`).map(row => row.name);
    /** Content and place of each row: a rewrite, even with the same values, changes ctid and xmin. */
    const digest = async () => { const out: Record<string, string> = {}; for (const table of tables) out[table] = JSON.stringify((await db.$queryRawUnsafe(`SELECT count(*)::int AS n, md5(string_agg((to_jsonb(t) - 'pickupName')::text || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM "${table}" t`) as Any[])[0]); return out; };
    const rules = async () => Object.fromEntries((json<Any[]>(await db.$queryRaw`SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal
      UNION ALL SELECT 'función.' || proname || '(' || pg_get_function_identity_arguments(oid) || ')', md5(regexp_replace(prosrc, '\\s+', ' ', 'g')) FROM pg_proc WHERE pronamespace = current_schema()::regnamespace`)).map(row => [row.name, row.def]));
    const text = (await readFile(path.resolve("../docs/sql/verify-f4-8-preflight.sql"), "utf8")).split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n");
    const preflight = async (migrated: boolean) => { const out: Any[] = []; for (const statement of text.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("con_quien_recoge") ? [] : json(await db.$queryRawUnsafe(statement))); return out; };
    const state = async () => (json<Any[]>(await db.$queryRaw`SELECT CASE WHEN rolled_back_at IS NOT NULL THEN 'revertida' WHEN finished_at IS NULL THEN 'fallida' ELSE 'aplicada' END AS state FROM _prisma_migrations WHERE migration_name = ${STEP} ORDER BY started_at DESC LIMIT 1`))[0]?.state;
    const rulesFull = await rules(), changed = (a: Record<string, string>, b: Record<string, string>) => Object.keys({ ...a, ...b }).filter(name => a[name] !== b[name]).sort();
    const goBack = async () => { assert.equal(schema.runSql(BACK).status, 0, schema.output().text); assert.equal(await state(), "revertida"); };
    await goBack();
    const rulesBefore = await rules(), before = await preflight(false), rowsBefore = await digest();

    await check("Preflight before: nothing of F4-8, what it needs and the last migration", async () => {
      assert.equal(before.length, 6); assert.deepEqual(before[0], []); assert.deepEqual(before[1], [{ tablas: "3", autores: "46", regla_privacidad: true, con_f4_8: false, sin_validar: "0" }]);
      assert.ok(Number(before[2][0].ordenes) >= 6); assert.deepEqual(before[3].map((row: Any) => [row.migracion, row.aplicada, row.revertida]), [["20261227100000_business_author", true, false], [STEP, true, true]]);
      // The rule of privacy that the way back leaves is the one of the last migration before this one.
      const original = await readFile(path.resolve("prisma/migrations/20261224100000_supplier_returns/migration.sql"), "utf8"), body = original.slice(original.indexOf("CREATE OR REPLACE FUNCTION privacy_update_ok")).split("AS $$")[1]!.split("$$;")[0]!;
      const [row] = await db.$queryRaw<{ prosrc: string }[]>`SELECT prosrc FROM pg_proc WHERE proname = 'privacy_update_ok' AND pronamespace = current_schema()::regnamespace`, flat = (value: string) => value.replace(/\s+/g, " ").trim();
      assert.equal(flat(row!.prosrc), flat(body));
    });
    // Somebody reads the orders for a long time: it cannot take the table. There the connection is cut.
    await check("The connection cut in the middle leaves nothing, Prisma asks to resolve it, and the retry finishes", async () => {
      let free = () => {}; const busy = new Promise<void>(resolve => { free = resolve; });
      const reader = db.$transaction(async tx => { await tx.$executeRaw`LOCK TABLE service_orders IN ACCESS SHARE MODE`; await busy; }, { timeout: 60000 });
      const deploy = schema.releaseMeanwhile([STEP]); let cut = 0;
      for (let i = 0; i < 300 && !cut; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        cut = Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(pg_terminate_backend(pid)) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '-- F4-8: valor estimado%' AND query_start < now() - interval '1 second'`)[0]!.n);
      }
      assert.ok(cut >= 1, "the connection was cut"); assert.notEqual((await deploy).status, 0); free(); await reader;
      assert.equal(await state(), "fallida"); assert.deepEqual(await rules(), rulesBefore); assert.deepEqual(await digest(), rowsBefore);
      assert.notEqual(schema.deploy().status, 0); assert.equal(schema.output().code, "P3009");
      assert.equal(schema.rolledBack(STEP).status, 0); const started = Date.now(); assert.equal(schema.deploy().status, 0, schema.output().text); observations.retryMs = Date.now() - started;
    });
    await check(`Preflight after: 8 objects, the same figures, nobody with an estimate; not one row of the ${tables.length} tables changed nor was rewritten; only its own rules are new`, async () => {
      const after = await preflight(true); assert.equal(after[0].length, 8, JSON.stringify(after[0])); assert.deepEqual(after[1], [{ tablas: "3", autores: "47", regla_privacidad: true, con_f4_8: true, sin_validar: "0" }]);
      assert.deepEqual(after[2], before[2]); assert.deepEqual(after[5], [{ estimados: "0", con_quien_recoge: "0" }]); assert.deepEqual(await digest(), rowsBefore);
      const now = await rules(); assert.deepEqual(now, rulesFull); assert.deepEqual(changed(rulesBefore, now).filter(name => rulesBefore[name]), ["función.privacy_update_ok(tbl text, o jsonb, n jsonb)"]);
      assert.equal(schema.deploy().status, 0, "a second deploy does nothing");
    });
    await check("The way back leaves the rules of before with the same rows, and it applies again", async () => {
      await goBack(); assert.deepEqual(await rules(), rulesBefore); assert.deepEqual(await digest(), rowsBefore);
      assert.equal(schema.deploy().status, 0); assert.deepEqual(await rules(), rulesFull); assert.deepEqual(await digest(), rowsBefore);
    });

    // ---- Rules of the database ----
    const { makeServiceOrderService } = await import("../services/service-order.service.js"), service = makeServiceOrderService(db, testSecret), w = serviceWriter(db, owner);
    const refuses = (run: Promise<unknown>, code: RegExp, why?: string) => assert.rejects(run, code, why);
    const row = (orderId: string, position: number, data: object = {}, tx: Pick<typeof db, "serviceOrderEstimate"> = db) => tx.serviceOrderEstimate.create({ data: { ownerId: owner, orderId, position, kind: "ESTIMATE", amount: 1000n, operationId: randomUUID(), actorId: owner, ...(position > 1 ? { reason: "Subió el repuesto" } : {}), ...data } });
    const repair = await w.create({ type: "REPAIR", customerId: seeded.customer, customerNameSnapshot: "Ana", reportedFault: "No enciende" });
    await check("Each value once, in its order: the first without a reason, the others with it; more than 0; only of an open repair; of a member of its own business", async () => {
      await refuses(row(repair, 2), /SERVICE_ESTIMATE_POSITION/); await refuses(row(repair, 1, { reason: "Sin otro antes" }), /kind_check/); await refuses(row(repair, 1, { amount: 0n }), /amount_check/); await refuses(row(repair, 1, { note: " " }), /texts_check/); await refuses(row(repair, 1, { kind: "OTRO" }), /SERVICE_ESTIMATE_APPROVED|kind_check/);
      const other = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id;
      await refuses(row(repair, 1, { actorId: other }), /actorId_fkey|Foreign key/i); await refuses(row(repair, 1, { ownerId: other, actorId: other }), /SERVICE_ESTIMATE_CLOSED|orderId_ownerId_fkey|Foreign key/i);
      await row(repair, 1, { note: "Según la placa" }); await refuses(row(repair, 2, { reason: null }), /kind_check/); await refuses(row(repair, 2, { reason: "  a " }), /texts_check/); await refuses(row(repair, 2, { note: "Según la placa" }), /SERVICE_ESTIMATE_UNCHANGED/);
      await row(repair, 2, { amount: 2000n }); const quick = await w.create({ type: "QUICK", workDescription: "Vidrio", repairPrice: 5000n }); await refuses(row(quick, 1), /SERVICE_ESTIMATE_CLOSED/);
      const gone = await w.create({ type: "REPAIR", customerId: seeded.customer, customerNameSnapshot: "Ana", reportedFault: "No enciende" }); await w.move(gone, "CANCELLED", { cancelReason: "Prueba" }, "Prueba"); await refuses(row(gone, 1), /SERVICE_ESTIMATE_CLOSED/);
    });
    await check("Nobody changes nor deletes one, not even while a customer is being anonymized with other texts", async () => {
      const first = await db.serviceOrderEstimate.findFirstOrThrow({ where: { orderId: repair, position: 1 } });
      for (const data of [{ amount: 5n }, { note: "Otra" }, { createdAt: new Date() }]) await refuses(db.serviceOrderEstimate.update({ where: { id: first.id }, data }), /SERVICE_ESTIMATE_IMMUTABLE/);
      await refuses(db.serviceOrderEstimate.delete({ where: { id: first.id } }), /SERVICE_ESTIMATE_IMMUTABLE/); await refuses(db.$executeRaw`TRUNCATE service_order_estimates`, /SERVICE_ESTIMATE_IMMUTABLE/);
      await refuses(db.$transaction(async tx => { await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${`customer:${owner}:${seeded.customer}`}, true)`; await tx.serviceOrderEstimate.update({ where: { id: first.id }, data: { note: "Otra" } }); }), /SERVICE_ESTIMATE_IMMUTABLE/);
    });
    await check("The approval of the final value: only in a delivered order and above the last estimate, once; who takes the device, only in a delivered one", async () => {
      const approved = (position: number, amount: bigint) => row(repair, position, { kind: "FINAL_APPROVED", amount, reason: null });
      await refuses(approved(3, 9000n), /SERVICE_ESTIMATE_APPROVED/); await refuses(db.serviceOrder.update({ where: { id: repair }, data: { pickupName: "Ana" } }), /service_orders_pickup_check|SERVICE_ORDER/);
      await w.move(repair, "DIAGNOSING"); await w.move(repair, "QUOTED", { repairPrice: 0n }); await w.move(repair, "APPROVED", { approvalMethod: "CALL", approvedAt: new Date() }); await w.move(repair, "IN_REPAIR"); await w.move(repair, "READY", { total: 0n });
      await refuses(w.move(repair, "DELIVERED", { pickupName: "  " }), /service_orders_pickup_check/); await w.move(repair, "DELIVERED", { pickupName: "Ana" });
      await refuses(approved(3, 2000n), /SERVICE_ESTIMATE_APPROVED/); await approved(3, 2001n); await refuses(approved(4, 9000n), /SERVICE_ESTIMATE_APPROVED/); await refuses(row(repair, 4), /SERVICE_ESTIMATE_CLOSED/);
    });
    await check("The delivery of the API and its approval are one transaction: without the yes, nothing is written", async () => {
      const made = (await service.create(owner, { ...op(), type: "REPAIR", customerId: seeded.customer, device: { brandName: "Marca", modelName: "Modelo" }, reportedFault: "No carga", accessories: [], checklist: {}, estimate: { amount: 5000n } } as never)).order; let version = made.version;
      const then = async (work: Promise<{ order: { version: number } }>) => { version = (await work).order.version; }, body = () => ({ ...op(), expectedVersion: version });
      await then(service.diagnose(owner, made.id, body())); await then(service.quote(owner, made.id, { ...body(), repairPrice: 9000n })); await then(service.approve(owner, made.id, { ...body(), method: "CALL" })); await then(service.start(owner, made.id, body())); await then(service.ready(owner, made.id, body()));
      const was = await digest(), pay = { payments: [{ method: "CASH", amount: "9000" }], pickupName: "Ana" };
      await assert.rejects(service.deliver(owner, made.id, { ...body(), ...pay } as never), (error: { code?: string }) => error.code === "SERVICE_ESTIMATE_APPROVAL"); assert.deepEqual(await digest(), was);
      await service.deliver(owner, made.id, { ...body(), ...pay, confirmFinalValue: true } as never);
      assert.deepEqual((await db.serviceOrderEstimate.findMany({ where: { orderId: made.id }, orderBy: { position: "asc" } })).map(item => [item.kind, item.amount, item.actorId]), [["ESTIMATE", 5000n, owner], ["FINAL_APPROVED", 9000n, owner]]);
    });
    console.log(JSON.stringify({ migration: STEP, passed, observations }, null, 2));
  } finally { await disconnect(); await schema.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
