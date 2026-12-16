import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { findValues, json, markedValues, privacyServices, seedPrivacyAccount, type Marked } from "./privacy-fixture";
import { serviceWriter, testSecret } from "./service-fixture";

/**
 * F4-2b (docs/service-contract.md, 18; runbook docs/despliegue-f4-2b.md): the corrections of the reception and the deleted password in the history,
 * on real PostgreSQL with every migration: the preflight before and after over orders that already existed, the rules of the database, and the
 * privacy of the new column (A closes its account, B anonymizes its customer, C is not touched).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f4-2b-migration-postgres.js. Never production.
 */
const codeOf = (error: unknown) => {
  const text = `${error instanceof Error ? error.message : String(error)} ${JSON.stringify((error as { meta?: unknown })?.meta ?? "")}`.split("\n").filter(line => !/^\s*(→\s*)?\d+ /.test(line)).join(" ");
  return text.match(/\b(SERVICE_ORDER_[A-Z_]+|CUSTOMER_[A-Z_]+)\b/)?.[1] ?? text.match(/[«"\\]([a-zA-Z_]+_check)\b/)?.[1] ?? ((error as { code?: string })?.code === "P2002" ? "UNIQUE" : `ERROR ${text.replace(/\s+/g, " ").slice(0, 400)}`);
};
const failure = async (work: Promise<unknown>) => { try { await work; return "OK"; } catch (error) { return codeOf(error); } };

async function main() {
  const MIGRATION = "20261216200000_service_intake_changes";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("f_four_two_b", { holdBack: [MIGRATION, ...LATER] });
  let disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const preflightText = await readFile(path.resolve("../docs/sql/verify-f4-2b-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new column: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = [];
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(!migrated && statement.includes("correcciones_con_valores") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // An order of the published API (F4-2), with its events and its password. In SQL: the Prisma client of this branch already knows the new column.
    const [owner0, customer0, order0] = [randomUUID(), randomUUID(), randomUUID()], secret0 = testSecret.encrypt(owner0, order0, "x");
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner0}, ${`${owner0}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO customers (id, "ownerId", "fullName", phone, "updatedAt") VALUES (${customer0}, ${owner0}, 'Antes', '3000000000', now())`,
      db.$executeRaw`INSERT INTO service_settings ("ownerId", "lastOrderNumber", "updatedAt") VALUES (${owner0}, 1, now())`,
      db.$executeRaw`INSERT INTO service_orders (id, "ownerId", number, type, "customerId", "customerNameSnapshot", "reportedFault", "unlockSecret", "createdById", "updatedAt") VALUES (${order0}, ${owner0}, 1, 'REPAIR', ${customer0}, 'Antes', 'No enciende', ${secret0}, ${owner0}, now())`,
      db.$executeRaw`INSERT INTO service_order_events (id, "ownerId", "orderId", action, "statusVersion", "toStatus", "operationId", "actorId") VALUES (${randomUUID()}, ${owner0}, ${order0}, 'STATUS', 1, 'RECEIVED', 'x', ${owner0})`,
      db.$executeRaw`INSERT INTO service_order_events (id, "ownerId", "orderId", action, "operationId", "actorId") VALUES (${randomUUID()}, ${owner0}, ${order0}, 'UNLOCK_SAVED', 'x', ${owner0})`,
    ]);
    const eventsDigest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT string_agg((to_jsonb(e) - 'changes')::text, ',' ORDER BY id) AS rows FROM service_order_events e`)[0]!.rows;
    const before = await preflight(), eventsBefore = await eventsDigest();
    await check("Preflight before: no object of F4-2b, the 3 replaced rules as they were, F4-1 applied and no F4-2b", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []);
      assert.equal(before[1]!.length, 3); assert.ok(before[1]!.every(row => row.con_f4_2b === false), JSON.stringify(before[1]));
      assert.deepEqual(before[2], [{ ordenes: "1", eventos: "2", ordenes_con_contrasena: "1" }]);
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261215100000_service_orders", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the F4-2b migration applies"); migrated = true;
    await check("Preflight after: 8 objects, the 3 rules with F4-2b, the same figures and the same events; a second deploy does nothing", async () => {
      const after = await preflight();
      assert.deepEqual(after[0]!.map(row => row.tipo), ["columna", ...Array(5).fill("funcion"), "trigger", "trigger"]);
      assert.equal(after[1]!.length, 3); assert.ok(after[1]!.every(row => row.con_f4_2b === true), JSON.stringify(after[1]));
      assert.deepEqual([after[2], after[3]], [before[2], before[3]]); assert.equal(await eventsDigest(), eventsBefore);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261215100000_service_orders", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[6], [{ correcciones_con_valores: "0" }]);
      assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");

    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const s = await privacyServices(db), marks: Record<string, Marked> = {};
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js");
    const w0 = serviceWriter(db, owner0);

    // ---- 1. Rules of the database ----
    const update = (tx: Prisma.TransactionClient, id: string, data: object) => tx.serviceOrder.update({ where: { id }, data });
    const event = (tx: Prisma.TransactionClient, orderId: string, action: string, data: object = {}) => tx.serviceOrderEvent.create({ data: { ownerId: owner0, orderId, action, operationId: randomUUID(), actorId: owner0, ...data } });
    const edit = (data: object, changes?: object, id = order0) => failure(db.$transaction(async tx => { await update(tx, id, data); if (changes) await event(tx, id, "INTAKE_EDITED", { changes }); }));
    const order = (id = order0) => db.serviceOrder.findUniqueOrThrow({ where: { id } });

    await check("A correction over an order from before the migration: with its event, its version and both values; the other columns stay", async () => {
      const was = await order();
      await w0.editIntake(order0, { deviceColor: "Azul", deviceImei: "356938035643809", deviceSerial: "SN-1", reportedFault: "No carga", intakeNotes: "Rayón", accessories: ["SIM"], accessoriesNote: "Cable", intakeChecklist: { powersOn: "OK" } });
      const row = await db.serviceOrderEvent.findFirstOrThrow({ where: { orderId: order0, action: "INTAKE_EDITED" } }), changes = row.changes as Record<string, unknown>;
      assert.equal(Object.keys(changes).length, 8); assert.deepEqual([changes.reportedFault, changes.deviceImei, changes.accessories], [{ from: "No enciende", to: "No carga" }, { from: null, to: "356938035643809" }, { from: [], to: ["SIM"] }]);
      const now = await order(); assert.deepEqual([row.orderVersion, row.statusVersion, row.diagnosticPrice, now.version, now.status, now.unlockSecret], [was.version + 1, null, null, was.version + 1, "RECEIVED", secret0]);
    });
    await check("Nothing of the reception changes without its event, nor with values that are not the ones before and after", async () => {
      const was = await order();
      for (const data of [{ deviceColor: "Rojo" }, { deviceImei: null }, { deviceSerial: "X" }, { reportedFault: "Otra falla" }, { intakeNotes: null }, { accessories: [] }, { accessoriesNote: null }, { intakeChecklist: {} }]) assert.equal(await edit(data), "SERVICE_ORDER_INTAKE_HISTORY_MISSING", JSON.stringify(data));
      assert.equal(await edit({ deviceColor: "Rojo" }, { deviceColor: { from: "Verde", to: "Rojo" } }), "SERVICE_ORDER_INTAKE_HISTORY_MISSING", "another value before");
      assert.equal(await edit({ deviceColor: "Rojo", deviceSerial: "X" }, { deviceColor: { from: "Azul", to: "Rojo" } }), "SERVICE_ORDER_INTAKE_HISTORY_MISSING", "one field is not said");
      assert.equal(await edit({ deviceColor: "Rojo" }, { deviceColor: { from: "Azul", to: "Verde" } }), "SERVICE_ORDER_INTAKE_CHANGES", "another value after");
      assert.equal(await edit({ workDescription: "Nada de la recepción" }, { deviceColor: { from: "Azul", to: "Azul" } }), "SERVICE_ORDER_INTAKE_CHANGES", "nothing changed");
      for (const changes of [{}, [], "Azul", { deviceColor: "Rojo" }, { deviceColor: { to: "Rojo" } }, { deviceColor: { from: "Azul", to: "Rojo", extra: 1 } }, { customerNameSnapshot: { from: "a", to: "Antes" } }])
        assert.match(await edit({ deviceColor: "Rojo" }, changes as object), /^service_order_events_valid_check$|^SERVICE_ORDER_INTAKE_CHANGES$|^ERROR .*jsonb_each|^ERROR .*non-object/, JSON.stringify(changes));
      assert.deepEqual(await order(), was);
    });
    await check("The other actions carry no values, and a correction is not mixed with a change of status", async () => {
      for (const action of ["UNLOCK_VIEWED", "UNLOCK_SAVED"]) assert.equal(await failure(event(db, order0, action, { changes: { deviceColor: { from: null, to: "Azul" } } })), "service_order_events_valid_check", action);
      assert.equal(await failure(event(db, order0, "INTAKE_EDITED")), "service_order_events_valid_check");
      const mixed = await failure(db.$transaction(async tx => { const after = await update(tx, order0, { status: "DIAGNOSING", deviceColor: "Rojo" });
        await event(tx, order0, "STATUS", { statusVersion: after.statusVersion, fromStatus: "RECEIVED", toStatus: "DIAGNOSING" }); await event(tx, order0, "INTAKE_EDITED", { changes: { deviceColor: { from: "Azul", to: "Rojo" } } }); }));
      assert.equal(mixed, "UNIQUE"); assert.equal((await order()).status, "RECEIVED");
    });
    await check("A deleted password: only with its event, which carries neither reason nor value; a new password needs none of this", async () => {
      assert.equal(await failure(update(db, order0, { unlockSecret: null })), "SERVICE_ORDER_UNLOCK_HISTORY_MISSING");
      for (const data of [{ reason: "Era 1234" }, { changes: { deviceColor: { from: null, to: "Azul" } } }]) assert.equal(await failure(db.$transaction(async tx => { await update(tx, order0, { unlockSecret: null }); await event(tx, order0, "UNLOCK_DELETED", data); })), "service_order_events_valid_check");
      assert.equal((await order()).unlockSecret, secret0);
      await w0.deleteUnlock(order0); const [row] = await db.serviceOrderEvent.findMany({ where: { orderId: order0, action: "UNLOCK_DELETED" } });
      assert.deepEqual([(await order()).unlockSecret, row!.orderVersion, row!.reason, row!.changes, row!.actorId], [null, (await order()).version, null, null, owner0]);
      await update(db, order0, { unlockSecret: testSecret.encrypt(owner0, order0, "y") });
    });
    await check("The price still goes down against the last event with a price, also with a correction in between; history stays immutable; a finished order takes none", async () => {
      await w0.move(order0, "DIAGNOSING"); await w0.move(order0, "QUOTED", { repairPrice: 100000n }); await w0.move(order0, "APPROVED", { approvalMethod: "CALL", approvedAt: new Date() });
      await w0.editIntake(order0, { deviceColor: "Negro" }); await w0.lowerPrice(order0, { repairPrice: 90000n });
      assert.equal(await failure(event(db, order0, "PRICE_LOWERED")), "UNIQUE");
      await w0.editIntake(order0, { deviceColor: "Gris" }); assert.equal(await failure(event(db, order0, "PRICE_LOWERED")), "SERVICE_ORDER_PRICE_NOT_LOWERED", "a correction is not a cut");
      const { id } = await db.serviceOrderEvent.findFirstOrThrow({ where: { orderId: order0, action: "INTAKE_EDITED" } });
      assert.equal(await failure(db.serviceOrderEvent.update({ where: { id }, data: { changes: { deviceColor: { from: null, to: null } } } })), "SERVICE_ORDER_HISTORY_IMMUTABLE"); assert.equal(await failure(db.serviceOrderEvent.delete({ where: { id } })), "SERVICE_ORDER_HISTORY_IMMUTABLE");
      await w0.move(order0, "CANCELLED", { cancelReason: "Se arrepintió" }, "Se arrepintió"); assert.equal((await order()).unlockSecret, null, "cancelling clears the password without UNLOCK_DELETED");
      assert.equal(await failure(w0.editIntake(order0, { deviceColor: "Rojo" })), "SERVICE_ORDER_FINAL"); assert.equal(await failure(event(db, order0, "INTAKE_EDITED", { changes: { deviceColor: { from: "Rojo", to: "Gris" } } })), "SERVICE_ORDER_FINAL");
    });

    // ---- 2. Privacy ----
    const seed = async (label: string) => { marks[label] = markedValues(label, s.imeiCheckDigitValid); return seedPrivacyAccount(db, s, marks[label]!); };
    const A = await seed("A"), B = await seed("B"), C = await seed("C");
    const corrections = (ownerId: string) => db.serviceOrderEvent.findMany({ where: { ownerId, action: "INTAKE_EDITED" } });
    const personal = (label: string) => [marks[label]!.serviceImei, marks[label]!.serviceSerial, marks[label]!.fault];
    const empty = { deviceImei: { from: null, to: null }, deviceSerial: { from: null, to: null }, reportedFault: { from: null, to: null } };
    const scoped = (scope: string | null, id: string, value: string) => failure(db.$transaction(async tx => { if (scope) await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${scope}, true)`;
      await tx.$executeRawUnsafe(`UPDATE service_order_events SET changes = ${value} WHERE id = $1`, id); throw new Error("CUSTOMER_ROLLED_BACK"); }));
    await check("Before: the corrections of the three accounts really carry IMEI, serial and fault (the search has teeth)", async () => {
      for (const [label, ownerId] of [["A", A.owner], ["B", B.owner], ["C", C.owner]] as const) { const text = JSON.stringify(await corrections(ownerId)); for (const value of personal(label)) assert.ok(text.includes(value), `${label} ${value}`); }
    });
    await check("«Anonimizar cliente»: the correction keeps its fields without values; nothing of the customer is left in the history", async () => {
      const [row] = await corrections(B.owner), open = `customer:${B.owner}:${B.customer}`;
      assert.equal(await scoped(open, row!.id, "privacy_service_changes(changes)"), "SERVICE_ORDER_HISTORY_IMMUTABLE", "the customer is not anonymized yet");
      const work = db.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${open}, true)`;
        await tx.$executeRaw`UPDATE customers SET "fullName" = privacy_name(), phone = privacy_text(id), email = NULL, address = NULL, notes = NULL, "archivedAt" = CURRENT_TIMESTAMP, "anonymizedAt" = CURRENT_TIMESTAMP WHERE id = ${B.customer}`;
        for (const value of [`'{"deviceImei": {"from": null, "to": "1"}}'::jsonb`, `jsonb_set(changes, '{deviceImei,to}', '"356938035643809"')`]) {
          await tx.$executeRaw`SAVEPOINT s`; assert.equal(await failure(tx.$executeRawUnsafe(`UPDATE service_order_events SET changes = ${value} WHERE id = $1`, row!.id)), "SERVICE_ORDER_HISTORY_IMMUTABLE"); await tx.$executeRaw`ROLLBACK TO SAVEPOINT s`;
        }
        await tx.$executeRaw`UPDATE service_order_events SET changes = privacy_service_changes(changes) WHERE id = ${row!.id}`;
        throw new Error("CUSTOMER_ROLLED_BACK");
      });
      assert.equal(await failure(work), "CUSTOMER_ROLLED_BACK");
      // The real action, on a customer without debts: an order corrected and then cancelled.
      const w = serviceWriter(db, B.owner), secret = "Falla de Zoila 77", customer = (await db.customer.create({ data: { ownerId: B.owner, fullName: "Zoila Prueba", phone: "3009998877" } })).id;
      const id = await w.create({ type: "REPAIR", customerId: customer, customerNameSnapshot: "Zoila Prueba", reportedFault: secret, deviceImei: "490154203237518" });
      await w.editIntake(id, { reportedFault: `${secret} corregida`, deviceImei: null }); await w.move(id, "CANCELLED", { cancelReason: "Se arrepintió" }, "Se arrepintió");
      await makeCustomerPrivacyService(db).anonymize(B.owner, customer, { confirmation: "ANONIMIZAR" });
      const after = await db.serviceOrderEvent.findFirstOrThrow({ where: { orderId: id, action: "INTAKE_EDITED" } });
      assert.deepEqual(after.changes, { deviceImei: { from: null, to: null }, reportedFault: { from: null, to: null } });
      assert.deepEqual(await findValues(db, ["Zoila", secret, "490154203237518"]), []);
      assert.ok(JSON.stringify(await corrections(B.owner)).includes(marks.B!.fault), "the other customers of the account stay");
    });
    await check("Closing the account: every correction without values, in batches and repeatable; the other accounts stay; the preflight says 0", async () => {
      const others = JSON.stringify([await corrections(B.owner), await corrections(C.owner)]), [row] = await corrections(A.owner);
      assert.equal(await scoped(`account:${A.owner}`, row!.id, "privacy_service_changes(changes)"), "SERVICE_ORDER_HISTORY_IMMUTABLE", "the account is open");
      await requestAccountClosure(A.owner, { confirmOpenBalances: true } as never, db as never, async () => {});
      let turns = 0; while (turns < 300 && await runAccountClosureBatch({ list: async () => [], remove: async () => {} } as never, db as never)) turns++;
      assert.equal((await db.accountClosureJob.findUniqueOrThrow({ where: { userId: A.owner } })).phase, "COMPLETE");
      assert.deepEqual((await corrections(A.owner)).map(event => event.changes), [empty]); assert.deepEqual(await findValues(db, personal("A")), []);
      assert.equal(JSON.stringify([await corrections(B.owner), await corrections(C.owner)]), others);
      assert.equal(await scoped(`account:${A.owner}`, row!.id, `'{"deviceImei": {"from": null, "to": "1"}}'::jsonb`), "SERVICE_ORDER_HISTORY_IMMUTABLE", "only to its empty value");
      assert.deepEqual((await preflight())[6], [{ correcciones_con_valores: "0" }]);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
