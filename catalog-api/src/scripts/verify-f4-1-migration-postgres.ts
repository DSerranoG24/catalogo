import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { findValues, json, markedValues, op, privacyServices, seedPrivacyAccount, type Marked } from "./privacy-fixture";
import { claimToService, moveClaim, serviceWriter, testSecret } from "./service-fixture";

/**
 * F4-1 (docs/service-contract.md, docs/f4-diagnostico.md; runbook docs/despliegue-f4-1.md): esquema de Servicio técnico y su privacidad,
 * sobre PostgreSQL real con todas las migraciones.
 *   V  reglas de la base: transiciones, importes, numeración, garantías, equipos, repuestos, fotos, contraseña e historial;
 *   A  se cierra con órdenes (una abierta, con contraseña);  B  «Anonimizar cliente»;  C  sin tocar.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f4-1-migration-postgres.js. Never production.
 */
class Rollback extends Error {}
const codeOf = (error: unknown) => {
  if (error instanceof Rollback) return "OK";
  const own = (error as { code?: string })?.code;
  // Without the lines of source code that Prisma puts in its messages.
  const message = (error instanceof Error ? error.message : String(error)).split("\n").filter(line => !/^\s*(→\s*)?\d+ /.test(line)).join(" ");
  const text = `${message} ${JSON.stringify((error as { meta?: unknown })?.meta ?? "")}`;
  return text.match(/\b(SERVICE_(?:ORDER|SETTINGS)_[A-Z_]+|WARRANTY_CLAIM_[A-Z_]+|CUSTOMER_[A-Z_]+|ROWS_\d+)\b(?! check)/)?.[1]
    ?? text.match(/[«"\\]([a-zA-Z_]+_check)\b/)?.[1] // the server may answer in Spanish or in English
    ?? (own === "P2002" || /23505/.test(text) ? "UNIQUE" : own === "P2003" || /23503/.test(text) ? "FOREIGN_KEY" : `ERROR ${text.replace(/\s+/g, " ").slice(0, 500)}`);
};
const failure = async (work: Promise<unknown>) => { try { await work; return "OK"; } catch (error) { return codeOf(error); } };

async function main() {
  const MIGRATION = "20261215100000_service_orders";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("f_four_one", { holdBack: [MIGRATION, ...LATER] });
  let disconnect = async () => {};
  const passed: string[] = [], failures: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? (error.message.split("\n").filter(Boolean).slice(0, 5).join(" | ") || "ERROR").replace(/\w+:\/\/\S+/g, "[url]").slice(0, 600) : "ERROR"}`); }
  };
  try {
    // ---- 0. The runbook's preflight, before and after, over an account with stock from before the migration ----
    const preflightText = await readFile(path.resolve("../docs/sql/verify-f4-1-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new tables: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = [];
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT")))
        out.push(!migrated && statement.includes("ordenes_con_cliente") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    const [owner0, product0, item0] = [randomUUID(), randomUUID(), randomUUID()];
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner0}, ${`${owner0}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product0}, ${owner0}, 'Antes de F4-1', now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item0}, ${owner0}, ${product0}, 'Antes de F4-1', 'ANTES-1', 3, now())`,
      db.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", reason, "actorUserId") VALUES (${randomUUID()}, ${item0}, 'k', 'IN', 3, 0, 3, 'Compra', ${owner0})`,
    ]);
    const before = await preflight();
    await check("Preflight before: no object of F4-1, the 7 replaced rules as they were, S-3 applied and no F4-1", async () => {
      assert.equal(before.length, 7);
      assert.deepEqual(before[0], []);
      assert.equal(before[1]!.length, 7); assert.ok(before[1]!.every(row => row.con_f4_1 === false), JSON.stringify(before[1]));
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261211100000_privacy_cleanup", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the F4-1 migration applies"); migrated = true;
    await check("Preflight after: every object, the 7 rules with F4-1, the same figures; a second deploy does nothing", async () => {
      const after = await preflight();
      const counts = Object.fromEntries(["columna", "enum", "funcion", "tabla", "trigger"].map(kind => [kind, after[0]!.filter(row => row.tipo === kind).length]));
      assert.deepEqual(counts, { columna: 3, enum: 5, funcion: 15, tabla: 6, trigger: 23 });
      assert.ok(after[1]!.every(row => row.con_f4_1 === true), JSON.stringify(after[1]));
      assert.deepEqual(after[2], before[2]); assert.deepEqual(after[3], before[3]);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261211100000_privacy_cleanup", true, false], [MIGRATION, true, false]]);
      assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");
    await check("Migration: earlier references are not spare parts, earlier movements carry no order, and the new tables are empty", async () => {
      assert.equal((await db.inventoryProduct.findUniqueOrThrow({ where: { id: product0 } })).internalUse, false);
      const movement = await db.inventoryMovement.findFirstOrThrow({ where: { itemId: item0 } });
      assert.deepEqual([movement.origin, movement.serviceOrderId, movement.serviceOrderCostId, movement.resultingStock], ["MANUAL", null, null, 3]);
      assert.deepEqual(await Promise.all([db.serviceSettings.count(), db.serviceOrder.count(), db.serviceOrderEvent.count(), db.serviceOrderNote.count(), db.serviceOrderPhoto.count(), db.serviceOrderCost.count()]), [0, 0, 0, 0, 0, 0]);
    });

    const { prisma } = await import("../config/prisma.js");
    disconnect = () => prisma.$disconnect();
    const s = await privacyServices(db);
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js");
    const { readStorageReferences } = await import("../repositories/storage-orphans.repository.js");
    const { isPrivateFilePath, isR2FilePath, isStoredFilePath, r2FileId } = await import("../services/storage-path.js");
    const privacy = makeCustomerPrivacyService(db);
    const marks: Record<string, Marked> = {};
    const seed = async (label: string) => { marks[label] = markedValues(label, s.imeiCheckDigitValid); return seedPrivacyAccount(db, s, marks[label]!); };
    const V = await seed("V"), A = await seed("A"), B = await seed("B"), C = await seed("C");

    // ---- 1. Rules of the database ----
    const w = serviceWriter(db, V.owner);
    const about = { customerId: V.customer, customerNameSnapshot: marks.V!.name, reportedFault: "No enciende" };
    const repair = (data: Record<string, unknown> = {}) => w.create({ type: "REPAIR", ...about, ...data });
    const approval = { approvalMethod: "IN_PERSON", approvedAt: new Date() };
    const walk = async (id: string, steps: [string, Record<string, unknown>?, string?][]) => { for (const [status, data, reason] of steps) await w.move(id, status as never, data, reason); return id; };
    const toApproved = (price: bigint): [string, Record<string, unknown>?][] => [["DIAGNOSING"], ["QUOTED", { repairPrice: price }], ["APPROVED", approval]];
    const inRepair = async (diagnosticPrice: bigint | null, price: bigint) => walk(await repair({ diagnosticPrice }), [...toApproved(price), ["IN_REPAIR"]]);
    const cancel: [string, Record<string, unknown>, string] = ["CANCELLED", { cancelReason: "Se arrepintió" }, "Se arrepintió"];
    /** A repair of its own for each warranty: since F4-6 one of them has a single warranty open. */
    const covered = async () => walk(await repair({ warrantyDays: 30 }), [...toApproved(0n), ["IN_REPAIR"], ["READY", { total: 0n }], ["DELIVERED"]]);
    /** A new order taken to a status through valid steps: diagnosis 20.000 and repair 100.000; quick service 5.000. */
    const orderAt = async (type: "REPAIR" | "QUICK" | "WARRANTY", status: string): Promise<string> => {
      const id = type === "REPAIR" ? await repair({ diagnosticPrice: 20000n }) : type === "QUICK" ? await w.create({ type, workDescription: "Pasar música", repairPrice: 5000n })
        : await w.create({ type, ...about, originOrderId: await covered() });
      const working = type === "WARRANTY" ? [["DIAGNOSING"], ["IN_REPAIR"]] : [...toApproved(100000n), ["IN_REPAIR"]];
      const ready = type === "QUICK" ? [["READY", { total: 5000n }]] : [["NOT_REPAIRABLE"], ["READY", { total: type === "REPAIR" ? 20000n : 0n }]];
      const steps: Record<string, unknown[]> = { RECEIVED: [], DIAGNOSING: [["DIAGNOSING"]], QUOTED: toApproved(100000n).slice(0, 2), APPROVED: toApproved(100000n), REJECTED: [...toApproved(100000n).slice(0, 2), ["REJECTED"]],
        IN_REPAIR: working, AT_COLLEAGUE: [...working, ["AT_COLLEAGUE"]], NOT_REPAIRABLE: [["NOT_REPAIRABLE"]], READY: ready, DELIVERED: [...ready, ["DELIVERED"]], CANCELLED: [cancel] };
      return walk(id, steps[status] as never);
    };
    const ALL = ["RECEIVED", "DIAGNOSING", "QUOTED", "APPROVED", "REJECTED", "IN_REPAIR", "AT_COLLEAGUE", "NOT_REPAIRABLE", "READY", "DELIVERED", "ABANDONED", "CANCELLED"];
    const out = ["NOT_REPAIRABLE", "CANCELLED"], end = { READY: ["DELIVERED", "ABANDONED", "CANCELLED"], DELIVERED: [], CANCELLED: [] };
    const VALID: Record<string, Record<string, string[]>> = {
      REPAIR: { RECEIVED: ["DIAGNOSING", ...out], DIAGNOSING: ["QUOTED", ...out], QUOTED: ["APPROVED", "REJECTED", ...out], APPROVED: ["IN_REPAIR", "QUOTED", ...out], REJECTED: ["READY", ...out],
        IN_REPAIR: ["AT_COLLEAGUE", "READY", "QUOTED", ...out], AT_COLLEAGUE: ["IN_REPAIR", "READY", "QUOTED", ...out], NOT_REPAIRABLE: ["READY", "CANCELLED"], ...end },
      QUICK: { RECEIVED: ["READY", "DELIVERED", "CANCELLED"], ...end },
      WARRANTY: { RECEIVED: ["DIAGNOSING", ...out], DIAGNOSING: ["IN_REPAIR", ...out], IN_REPAIR: ["AT_COLLEAGUE", "READY", ...out], AT_COLLEAGUE: ["IN_REPAIR", "READY", ...out], NOT_REPAIRABLE: ["READY", "CANCELLED"], ...end },
    };
    for (const type of ["REPAIR", "QUICK", "WARRANTY"] as const) {
      await check(`Transitions ${type}: exactly those of the contract, from every status to every other one`, async () => {
        for (const [from, allowed] of Object.entries(VALID[type]!)) {
          const id = await orderAt(type, from);
          assert.equal((await db.serviceOrder.findUniqueOrThrow({ where: { id } })).status, from);
          for (const to of ALL.filter(status => status !== from)) {
            const total = type === "WARRANTY" ? 0n : type === "QUICK" ? 5000n : ["IN_REPAIR", "AT_COLLEAGUE"].includes(from) ? 100000n : 20000n;
            const data = { ...(["READY", "DELIVERED", "ABANDONED"].includes(to) ? { total } : {}), ...(to === "QUOTED" ? { repairPrice: 100000n } : {}), ...(to === "APPROVED" ? approval : {}), ...(to === "CANCELLED" ? cancel[1] : {}) };
            const result = await failure(db.$transaction(async tx => { await tx.serviceOrder.update({ where: { id }, data: { status: to, ...data } as never }); throw new Rollback(); }));
            const expected = allowed.includes(to) ? (to === "ABANDONED" ? "SERVICE_ORDER_ABANDON_EARLY" : "OK") : ["DELIVERED", "CANCELLED"].includes(from) ? "SERVICE_ORDER_FINAL" : "SERVICE_ORDER_TRANSITION";
            assert.equal(result, expected, `${type} ${from} → ${to}`);
          }
        }
      });
    }
    await check("Transitions: an order enters in RECEIVED only; a cancellation has its reason; abandoning needs the days agreed at the reception", async () => {
      assert.equal(await failure(repair({ status: "READY", total: 0n })), "SERVICE_ORDER_TRANSITION");
      const id = await orderAt("REPAIR", "DIAGNOSING");
      assert.equal(await failure(w.move(id, "CANCELLED")), "service_orders_valid_check");
      assert.equal(await failure(w.move(id, "CANCELLED", { cancelReason: "Se arrepintió" })), "service_order_events_valid_check");
      const ready = await orderAt("REPAIR", "READY");
      await db.serviceSettings.update({ where: { ownerId: V.owner }, data: { abandonDays: 1 } });
      // Only the rehearsal's superuser can move the date back (no trigger runs): 89 days, then 91.
      const back = (days: number) => db.$transaction(async tx => { await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE service_orders SET "readyAt" = (now() AT TIME ZONE 'UTC') - make_interval(days => ${days}::int) WHERE id = ${ready}`; });
      await back(89); assert.equal(await failure(w.move(ready, "ABANDONED")), "SERVICE_ORDER_ABANDON_EARLY", "a later change of the settings does not shorten the term of this order");
      await back(91); const gone = await w.move(ready, "ABANDONED"); assert.ok(gone.abandonedAt); assert.equal(gone.total, 20000n);
      await db.serviceSettings.update({ where: { ownerId: V.owner }, data: { abandonDays: 90 } });
    });
    await check("Approval: needs how and when, with a quoted price; the price goes up only by going back to QUOTED, which clears the approval", async () => {
      const id = await orderAt("REPAIR", "QUOTED");
      assert.equal(await failure(w.move(id, "APPROVED")), "service_orders_price_check");
      assert.equal(await failure(w.move(id, "APPROVED", { approvalMethod: "EMAIL", approvedAt: new Date() })), "service_orders_price_check");
      assert.equal(await failure(w.move(id, "APPROVED", { ...approval, repairPrice: 1n })), "SERVICE_ORDER_PRICE_APPROVED");
      const edit = (data: Record<string, unknown>) => failure(db.serviceOrder.update({ where: { id }, data: data as never }));
      assert.equal(await edit({ repairPrice: 110000n }), "OK", "a quote not approved yet can be corrected");
      await w.move(id, "APPROVED", approval);
      for (const data of [{ repairPrice: 120000n }, { diagnosticPrice: 30000n }, { repairPrice: null }, { repairPrice: 90000n, diagnosticPrice: 30000n }]) assert.equal(await edit(data), "SERVICE_ORDER_PRICE_APPROVED");
      assert.equal(await edit({ approvedAt: new Date(0) }), "SERVICE_ORDER_APPROVAL");
      await w.move(id, "IN_REPAIR");
      const back = await w.move(id, "QUOTED", { repairPrice: 130000n });
      assert.deepEqual([back.approvalMethod, back.approvedAt, back.repairPrice], [null, null, 130000n]);
      assert.equal(await failure(w.move(id, "IN_REPAIR")), "SERVICE_ORDER_TRANSITION", "it has to be approved again");
      const events = await db.serviceOrderEvent.findMany({ where: { orderId: id }, orderBy: { statusVersion: "asc" } });
      assert.deepEqual(events.map(e => [e.toStatus, e.repairPrice]), [["RECEIVED", null], ["DIAGNOSING", null], ["QUOTED", 100000n], ["APPROVED", 110000n], ["IN_REPAIR", 110000n], ["QUOTED", 130000n]]);
    });
    await check("Price cut after the approval: no new approval, from every approved status, always with its event and only if it is real", async () => {
      const edit = (id: string, data: Record<string, unknown>) => failure(db.serviceOrder.update({ where: { id }, data: data as never }));
      const cut = (id: string, data: Record<string, unknown>) => failure(w.lowerPrice(id, data));
      const id = await orderAt("REPAIR", "APPROVED"), before = await db.serviceOrder.findUniqueOrThrow({ where: { id } });
      assert.equal(await edit(id, { repairPrice: 90000n }), "SERVICE_ORDER_PRICE_HISTORY_MISSING", "a cut without its event is not saved");
      const after = await w.lowerPrice(id, { repairPrice: 90000n }, "Descuento");
      assert.deepEqual([after.status, after.repairPrice, after.approvalMethod, after.approvedAt, after.statusVersion], ["APPROVED", 90000n, before.approvalMethod, before.approvedAt, before.statusVersion], "still approved");
      assert.equal(await cut(id, { repairPrice: 95000n }), "SERVICE_ORDER_PRICE_APPROVED", "up again, also below the first price: back to QUOTED");
      assert.equal(await cut(id, { deviceColor: "Azul" }), "SERVICE_ORDER_PRICE_NOT_LOWERED", "no event without a cut");
      await w.move(id, "IN_REPAIR"); await w.lowerPrice(id, { repairPrice: 85000n });
      await w.move(id, "AT_COLLEAGUE"); await w.lowerPrice(id, { repairPrice: 80000n, diagnosticPrice: 10000n });
      assert.equal(await failure(w.move(id, "READY", { repairPrice: 70000n, total: 70000n })), "SERVICE_ORDER_PRICE_APPROVED", "a cut goes in a change of its own");
      await w.move(id, "READY", { total: 80000n });
      assert.equal(await cut(id, { repairPrice: 70000n }), "service_orders_total_check", "the total follows the price");
      await w.lowerPrice(id, { repairPrice: 70000n, total: 70000n });
      // Two cuts in one transaction need two events: the one of the last version does not cover the first.
      assert.equal(await failure(db.$transaction(async tx => { for (const price of [60000n, 50000n]) await tx.serviceOrder.update({ where: { id }, data: { repairPrice: price, total: price } });
        await tx.serviceOrderEvent.create({ data: { ownerId: V.owner, orderId: id, action: "PRICE_LOWERED", operationId: randomUUID(), actorId: V.owner } }); })), "SERVICE_ORDER_PRICE_HISTORY_MISSING");
      await w.move(id, "DELIVERED");
      assert.equal(await cut(id, { repairPrice: 1n, total: 1n }), "SERVICE_ORDER_FINAL");
      const events = await db.serviceOrderEvent.findMany({ where: { orderId: id, orderVersion: { not: null } }, orderBy: { orderVersion: "asc" } });
      assert.deepEqual(events.filter(e => e.action === "PRICE_LOWERED").map(e => [e.repairPrice, e.diagnosticPrice, e.actorId]), [[90000n, 20000n, V.owner], [85000n, 20000n, V.owner], [80000n, 10000n, V.owner], [70000n, 10000n, V.owner]]);
      assert.deepEqual(events.map(e => e.toStatus ?? e.action), ["RECEIVED", "DIAGNOSING", "QUOTED", "APPROVED", "PRICE_LOWERED", "IN_REPAIR", "PRICE_LOWERED", "AT_COLLEAGUE", "PRICE_LOWERED", "READY", "PRICE_LOWERED", "DELIVERED"]);
      assert.equal(await failure(db.$executeRaw`UPDATE service_order_events SET "repairPrice" = 1 WHERE "orderId" = ${id} AND action = 'PRICE_LOWERED'`), "SERVICE_ORDER_HISTORY_IMMUTABLE");
      // Quoted and approved again, the same lower price needs its event again; a rejected quote keeps its repair price.
      const again = await orderAt("REPAIR", "APPROVED"); await w.lowerPrice(again, { repairPrice: 90000n });
      await w.move(again, "QUOTED", { repairPrice: 130000n }); await w.move(again, "APPROVED", approval);
      assert.equal(await edit(again, { repairPrice: 90000n }), "SERVICE_ORDER_PRICE_HISTORY_MISSING"); assert.equal(await cut(again, { repairPrice: 90000n }), "OK");
      assert.equal(await cut(await orderAt("REPAIR", "REJECTED"), { repairPrice: 1n }), "SERVICE_ORDER_PRICE_APPROVED");
    });
    await check("Warranty: from the diagnosis straight to the repair, never quoted nor approved, with a total of 0", async () => {
      const id = await orderAt("WARRANTY", "DIAGNOSING");
      assert.equal(await failure(w.move(id, "QUOTED")), "SERVICE_ORDER_TRANSITION");
      await w.move(id, "IN_REPAIR");
      assert.equal(await failure(w.move(id, "READY", { total: 1000n })), "service_orders_total_check");
      const ready = await w.move(id, "READY", { total: 0n });
      assert.deepEqual([ready.total, ready.repairPrice, ready.approvedAt, ready.outcome], [0n, null, null, "REPAIRED"]);
    });
    await check("Amounts: never negative nor over 1e12; the total is the larger one, the diagnosis, the written price or 0", async () => {
      for (const data of [{ diagnosticPrice: -1n }, { repairPrice: -1n }, { diagnosticPrice: 1000000000001n }]) assert.equal(await failure(repair(data)), "service_orders_price_check");
      assert.equal(await failure(repair({ total: 0n })), "service_orders_total_check", "no total before READY");
      assert.equal(await failure(w.create({ type: "QUICK", workDescription: "Sin precio" })), "service_orders_price_check");
      assert.equal(await failure(w.create({ type: "QUICK", workDescription: "Con diagnóstico", repairPrice: 1n, diagnosticPrice: 1n })), "service_orders_price_check");
      for (const [diagnostic, price, total] of [[20000n, 100000n, 100000n], [50000n, 30000n, 50000n], [null, 80000n, 80000n]] as const) {
        const id = await inRepair(diagnostic, price);
        for (const wrong of [undefined, total + 1n, price + (diagnostic ?? 1n)]) assert.equal(await failure(w.move(id, "READY", { total: wrong })), "service_orders_total_check", `${wrong}`);
        assert.equal((await w.move(id, "READY", { total })).outcome, "REPAIRED");
      }
      for (const diagnostic of [20000n, null]) {
        const id = await walk(await repair({ diagnosticPrice: diagnostic }), [...toApproved(100000n).slice(0, 2), ["REJECTED"]]);
        assert.equal(await failure(w.move(id, "READY", { total: 100000n })), "service_orders_total_check", "a rejected repair is not charged");
        assert.equal((await w.move(id, "READY", { total: diagnostic ?? 0n })).outcome, "NOT_REPAIRED");
        const courtesy = (value: bigint) => failure(w.lowerPrice(id, { diagnosticPrice: value, total: value }));
        if (diagnostic) { assert.equal(await courtesy(25000n), "SERVICE_ORDER_PRICE_APPROVED"); assert.equal(await courtesy(0n), "OK", "the diagnosis may go down, never up"); }
        const cancelled = await w.move(id, "CANCELLED", { cancelReason: "Se fue" }, "Se fue"); assert.deepEqual([cancelled.total, cancelled.outcome], [null, null]);
      }
    });
    await check("Identity: number, type, origin, term and the seller's copy never change; a final order changes nothing; nothing is deleted", async () => {
      const id = await orderAt("REPAIR", "RECEIVED");
      const edit = (order: string, data: Record<string, unknown>) => failure(db.serviceOrder.update({ where: { id: order }, data: data as never }));
      for (const data of [{ number: 99999 }, { type: "QUICK" }, { createdAt: new Date(0) }, { abandonDays: 5 }, { sellerNameSnapshot: "Otro" }, { originOrderId: V.service.repair }])
        assert.equal(await edit(id, data), "SERVICE_ORDER_IMMUTABLE", Object.keys(data)[0]);
      const edited = await db.serviceOrder.update({ where: { id }, data: { workDescription: "Cambiar el flex", version: 77, statusVersion: 9, readyAt: new Date(), outcome: "REPAIRED" } });
      assert.deepEqual([edited.version, edited.statusVersion, edited.readyAt, edited.outcome], [2, 1, null, null], "the trigger keeps what it owns");
      for (const data of [{ deviceColor: "Azul" }, { total: 0n }, { customerNameSnapshot: "Otra" }, { warrantyDays: 3650 }, { status: "READY" }])
        assert.equal(await edit(V.service.repair, data), "SERVICE_ORDER_FINAL", Object.keys(data)[0]);
      for (const table of ["service_orders", "service_order_events", "service_order_notes", "service_order_costs"])
        assert.match(await failure(db.$executeRawUnsafe(`DELETE FROM ${table} WHERE "ownerId" = '${V.owner}'`)), /IMMUTABLE/, table);
      assert.equal(await failure(db.$executeRaw`DELETE FROM service_settings WHERE "ownerId" = ${V.owner}`), "SERVICE_SETTINGS_IMMUTABLE", "an open account keeps its counter");
    });
    await check("History: immutable, gapless, one event per status change (checked at commit); no note on a final order", async () => {
      const id = await orderAt("REPAIR", "DIAGNOSING");
      assert.equal(await failure(db.$transaction(tx => tx.serviceOrder.update({ where: { id }, data: { status: "NOT_REPAIRABLE" } }))), "SERVICE_ORDER_HISTORY_MISSING");
      const event = (data: Record<string, unknown>) => failure(db.serviceOrderEvent.create({ data: { ownerId: V.owner, orderId: id, action: "STATUS", operationId: randomUUID(), actorId: V.owner, ...data } as never }));
      assert.equal(await event({ statusVersion: 4, fromStatus: "DIAGNOSING", toStatus: "READY" }), "SERVICE_ORDER_HISTORY_GAP");
      assert.equal(await event({ statusVersion: 3, fromStatus: "READY", toStatus: "DELIVERED" }), "SERVICE_ORDER_HISTORY_GAP");
      assert.equal(await event({ statusVersion: 2, fromStatus: "RECEIVED", toStatus: "DIAGNOSING" }), "UNIQUE");
      for (const set of [`"toStatus" = 'READY'`, `reason = privacy_text(id)`]) assert.equal(await failure(db.$executeRawUnsafe(`UPDATE service_order_events SET ${set} WHERE "orderId" = '${id}' AND "statusVersion" = 2`)), "SERVICE_ORDER_HISTORY_IMMUTABLE", set);
      assert.equal(await failure(db.$executeRaw`UPDATE service_order_notes SET body = 'Otra' WHERE "orderId" = ${V.service.repair}`), "SERVICE_ORDER_NOTE_IMMUTABLE");
      assert.equal(await failure(db.$executeRawUnsafe("TRUNCATE service_order_events")), "SERVICE_ORDER_HISTORY_IMMUTABLE");
      assert.equal(await failure(w.note(V.service.repair, "INTERNAL", "Después de entregar")), "SERVICE_ORDER_FINAL");
    });
    await check("Numbers: one counter per account, a failed order gives its number back, 12 orders at once repeat none", async () => {
      const last = async () => (await db.serviceSettings.findUniqueOrThrow({ where: { ownerId: V.owner } })).lastOrderNumber;
      const start = await last();
      assert.equal(await failure(repair({ diagnosticPrice: -5n })), "service_orders_price_check"); assert.equal(await last(), start);
      await Promise.all(Array.from({ length: 12 }, () => repair()));
      assert.equal(await last(), start + 12);
      const numbers = (await db.serviceOrder.findMany({ where: { ownerId: V.owner }, select: { number: true } })).map(o => o.number).sort((a, b) => a - b);
      assert.deepEqual(numbers, numbers.map((_, index) => index + 1), "1 to n without gaps, across types and cancelled ones");
      assert.equal((await db.serviceOrder.findFirstOrThrow({ where: { ownerId: C.owner }, orderBy: { number: "asc" } })).number, 1, "another account has its own");
      assert.equal(await failure(db.serviceOrder.create({ data: { ownerId: V.owner, createdById: V.owner, number: 1, type: "REPAIR", ...about } as never })), "SERVICE_ORDER_NUMBER");
      assert.equal(await failure(db.serviceSettings.update({ where: { ownerId: V.owner }, data: { lastOrderNumber: 0 } })), "SERVICE_ORDER_NUMBER");
    });
    await check("Ownership: customer, dictionary, origin, claim, notes and parts of another account are refused", async () => {
      const brand = { deviceBrandId: V.brand, deviceBrandLabel: "Marca" };
      assert.equal(await failure(repair({ customerId: C.customer })), "FOREIGN_KEY");
      assert.equal(await failure(repair({ ...brand, deviceBrandId: C.brand })), "FOREIGN_KEY");
      assert.equal(await failure(repair({ ...brand, deviceModelId: C.model, deviceModelLabel: "Modelo" })), "FOREIGN_KEY");
      assert.equal(await failure(repair({ ...brand, deviceModelId: V.model, deviceModelLabel: "Modelo" })), "OK");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: C.service.repair, outOfWarranty: true, outOfWarrantyReason: "Otra cuenta" })), "SERVICE_ORDER_ORIGIN");
      assert.equal(await failure(w.create({ type: "WARRANTY", warrantyClaimId: C.claimId })), "FOREIGN_KEY");
      const id = await orderAt("REPAIR", "RECEIVED");
      assert.equal(await failure(w.usePart(id, C.charger, 1, 1n)), "SERVICE_ORDER_PART_KIND");
      assert.equal(await failure(db.serviceOrderNote.create({ data: { ownerId: C.owner, orderId: id, body: "Ajena", authorId: C.owner } })), "FOREIGN_KEY");
    });
    await check("Customer: required in a repair, optional in a quick service; its copy only with it; list and accessories take no free text", async () => {
      assert.equal(await failure(w.create({ type: "REPAIR", reportedFault: "No enciende" })), "service_orders_valid_check");
      assert.equal(await failure(w.create({ type: "QUICK", workDescription: "Pasar música", repairPrice: 1n, customerNameSnapshot: "Sin ficha" })), "service_orders_valid_check");
      assert.equal(await failure(repair({ intakeChecklist: { screen: "Rota, la dejó Ana" } })), "service_orders_valid_check");
      assert.equal(await failure(repair({ intakeChecklist: { nombre: "OK" } })), "service_orders_valid_check");
      assert.equal(await failure(repair({ accessories: ["CARGADOR DE ANA"] })), "service_orders_valid_check");
    });

    // ---- 2. Warranty orders ----
    await check("Warranty: exactly one origin; from an order, within its term (or with a reason); never charged", async () => {
      const origin = await db.serviceOrder.findUniqueOrThrow({ where: { id: V.service.repair } });
      assert.equal(origin.warrantyEndsOn!.toISOString().slice(0, 10), s.addDays(s.today, 30), "Bogotá day of the delivery + 30");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about })), "service_orders_warranty_check");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: V.service.repair, warrantyClaimId: V.claimId })), "service_orders_warranty_check");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: V.service.repair, repairPrice: 1000n })), "service_orders_price_check");
      const id = await orderAt("WARRANTY", "IN_REPAIR");
      await w.usePart(id, V.charger, 1, 1000n, "Repuesto de garantía");
      assert.equal(await failure(w.move(id, "READY", { total: 1000n })), "service_orders_total_check");
      await walk(id, [["READY", { total: 0n }], ["DELIVERED"]]);
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: await orderAt("REPAIR", "RECEIVED") })), "SERVICE_ORDER_ORIGIN");
      const plain = await walk(await inRepair(null, 100000n), [["READY", { total: 100000n }], ["DELIVERED"]]);
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: plain })), "SERVICE_ORDER_OUT_OF_WARRANTY", "0 days");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: plain, outOfWarranty: true })), "service_orders_warranty_check", "the reason is missing");
      assert.equal(await failure(w.create({ type: "WARRANTY", ...about, originOrderId: plain, outOfWarranty: true, outOfWarrantyReason: "Cortesía" })), "OK");
    });
    await check("Warranty of a sold product (I-6): the claim is IN_SERVICE only with its open order, one per claim; it leaves as CLOSED, or OPEN to be resolved as before", async () => {
      const line = (await db.saleLineUnit.findFirstOrThrow({ where: { saleId: V.sale1 } })).saleLineId;
      const claim = async () => json(await s.claims.open(V.owner, V.sale1, { operationId: randomUUID(), saleLineId: line, unitId: V.unit, customerReason: "Se apaga" } as never)).result.claim.id as string;
      const id = await claim();
      assert.equal(await failure(db.$transaction(tx => moveClaim(tx, V.owner, id, "IN_SERVICE", "SENT_TO_SERVICE", "Sin orden"))), "SERVICE_ORDER_CLAIM");
      assert.equal(await failure(w.create({ type: "WARRANTY", warrantyClaimId: id })), "SERVICE_ORDER_CLAIM", "the order without moving the claim");
      const unit = await db.inventoryUnit.findUniqueOrThrow({ where: { id: V.unit } });
      const first = await claimToService(db, V.owner, id, { deviceImei: unit.imei1, deviceSerial: unit.serial });
      assert.equal((await db.inventoryUnit.findUniqueOrThrow({ where: { id: V.unit } })).status, "SOLD", "the phone is the customer's: the stock does not move");
      assert.equal(await failure(w.create({ type: "WARRANTY", warrantyClaimId: id })), "UNIQUE");
      assert.equal(await failure(w.move(first, "CANCELLED", { cancelReason: "No es" }, "No es")), "SERVICE_ORDER_CLAIM", "the claim has to leave IN_SERVICE with it");
      await db.$transaction(async tx => { await w.move(first, "CANCELLED", { cancelReason: "Sin arreglo" }, "Sin arreglo", tx); await moveClaim(tx, V.owner, id, "OPEN", "RETURNED_FROM_SERVICE", "Sin arreglo"); });
      const rejected = json(await s.claims.reject(V.owner, V.sale1, id, { operationId: randomUUID(), expectedVersion: 3, reason: "Golpe" } as never));
      assert.equal(rejected.result.claim.status, "REJECTED");
      const other = await claim(), second = await claimToService(db, V.owner, other, {});
      await walk(second, [["DIAGNOSING"], ["IN_REPAIR"], ["READY", { total: 0n }]]);
      await db.$transaction(async tx => { await w.move(second, "DELIVERED", {}, undefined, tx); await moveClaim(tx, V.owner, other, "CLOSED", "CLOSED", "Reparado"); });
      const closed = await db.warrantyClaim.findUniqueOrThrow({ where: { id: other } });
      assert.equal(closed.status, "CLOSED"); assert.equal(closed.resolutionReason, "Reparado"); assert.ok(closed.resolvedAt && closed.closedAt);
      assert.match(await failure(db.$transaction(tx => moveClaim(tx, V.owner, other, "OPEN", "RETURNED_FROM_SERVICE", "Otra vez"))), /^WARRANTY_CLAIM_/);
    });

    // ---- 3. Device, photos, parts and stock ----
    await check("Device: the IMEI and serial of a customer's device may repeat and never clash with inventory_units, in either direction", async () => {
      const unit = await db.inventoryUnit.findUniqueOrThrow({ where: { id: V.unit } }), units = await db.inventoryUnit.count({ where: { ownerId: V.owner } });
      for (let i = 0; i < 2; i++) assert.equal(await failure(repair({ deviceImei: unit.imei1, deviceSerial: unit.serial })), "OK");
      assert.equal(await db.inventoryUnit.count({ where: { ownerId: V.owner } }), units, "no unit of inventory is created");
      assert.ok(await db.serviceOrder.count({ where: { ownerId: V.owner, deviceImei: marks.V!.serviceImei } }) > 1);
      const received = json(await s.v2.receiveUnits(V.owner, V.phone, { ...op(), units: [{ imei1: marks.V!.serviceImei, serial: marks.V!.serviceSerial }] } as never));
      assert.equal(received.result.units.length, 1, "the same IMEI can enter the inventory afterwards");
      assert.equal(await failure(repair({ deviceImei: "12ab" })), "service_orders_valid_check");
    });
    await check("Photos: 8 at most even with 12 uploads at once, only in the private folder of their order; known to the cleanup and to the orphans review", async () => {
      const id = await orderAt("REPAIR", "RECEIVED");
      const results = await Promise.all(Array.from({ length: 12 }, (_, index) => failure(w.photo(id, index % 9))));
      assert.equal(results.filter(result => result === "OK").length, 8, results.join());
      const inFolder = (storagePath: string) => failure(db.$transaction(async tx => { await tx.serviceOrderPhoto.deleteMany({ where: { orderId: id, position: 0 } });
        await tx.serviceOrderPhoto.create({ data: { ownerId: V.owner, orderId: id, position: 0, storagePath, createdById: V.owner } }); throw new Rollback(); }));
      assert.equal(await inFolder(`${V.owner}/service/${id}/${randomUUID()}.jpg`), "OK");
      // P-2: the name of a file in R2 (UUID of version 8) fits too, and it belongs to the private bucket.
      const inR2 = `${V.owner}/service/${id}/${r2FileId(randomUUID())}.webp`;
      assert.equal(await inFolder(inR2), "OK"); assert.ok(isR2FilePath(inR2) && isPrivateFilePath(inR2));
      for (const name of [`${V.owner}/inventory/${id}/${randomUUID()}.jpg`, `${C.owner}/service/${id}/${randomUUID()}.jpg`, `${V.owner}/service/${C.service.repair}/${randomUUID()}.jpg`, "https://publica.example/foto.jpg"])
        assert.equal(await inFolder(name), "service_order_photos_valid_check", name);
      const photos = await db.serviceOrderPhoto.findMany(), references = await readStorageReferences(db);
      for (const photo of photos) { assert.ok(isStoredFilePath(photo.storagePath)); assert.ok(references.used.includes(photo.storagePath), "a photo in use is never offered as an orphan"); }
      assert.equal(await failure(w.photo(V.service.repair, 5)), "SERVICE_ORDER_FINAL");
    });
    await check("Parts: one exit per use and one entry when put back, of that item and quantity; only QUANTITY; frozen once delivered; spare part mark", async () => {
      const stockOf = async () => (await db.inventoryItem.findUniqueOrThrow({ where: { id: V.charger } })).stock;
      const start = await stockOf(), id = await inRepair(null, 100000n);
      const cost = await w.usePart(id, V.charger, 2, 1500n); assert.equal(await stockOf(), start - 2);
      assert.equal((await db.serviceOrderCost.findUniqueOrThrow({ where: { id: cost } })).amount, 3000n);
      const part = (data: Record<string, unknown>) => failure(db.serviceOrderCost.create({ data: { ownerId: V.owner, orderId: id, kind: "PART", itemId: V.charger, quantity: 1, unitCost: 1000n, amount: 1000n, createdById: V.owner, ...data } as never }));
      assert.equal(await part({}), "SERVICE_ORDER_PART_MOVEMENT", "a part without its movement");
      for (const data of [{ amount: 999n }, { unitCost: -1n, amount: -1n }, { quantity: 0, amount: 0n }, { colleagueName: "Ambos" }]) assert.equal(await part(data), "service_order_costs_valid_check");
      const loose = (type: "IN" | "OUT", quantity: number, links: Record<string, unknown>) => failure(db.$transaction(tx => w.stock(tx, V.charger, type, quantity, "Suelto", { serviceOrderId: id, ...links })));
      assert.equal(await loose("OUT", 1, {}), "inventory_movements_service_check");
      assert.equal(await loose("IN", 1, {}), "SERVICE_ORDER_STOCK_MOVEMENT", "only an abandoned device enters without a cost");
      assert.equal(await loose("IN", 2, { serviceOrderCostId: cost }), "SERVICE_ORDER_PART_MOVEMENT", "an entry without putting the part back");
      assert.equal(await loose("OUT", 2, { serviceOrderCostId: cost }), "UNIQUE");
      assert.equal(await loose("IN", 1, { origin: "MANUAL" }), "inventory_movements_service_check");
      await w.restock(cost, "No se instaló"); assert.equal(await stockOf(), start);
      assert.equal(await failure(w.restock(cost, "Otra vez")), "SERVICE_ORDER_COST_IMMUTABLE");
      assert.equal(await failure(w.colleague(id, "Colega", -1n)), "service_order_costs_valid_check");
      const repairedBy = (await w.colleague(id, "Colega", null)).id;
      await db.serviceOrderCost.update({ where: { id: repairedBy }, data: { amount: 40000n, returnedAt: new Date(Date.now() + 1000) } });
      assert.equal(await failure(w.usePart(id, V.phone, 1, 1n)), "SERVICE_ORDER_PART_KIND");
      await walk(id, [["READY", { total: 100000n }], ["DELIVERED"]]);
      assert.equal(await failure(db.serviceOrderCost.update({ where: { id: repairedBy }, data: { amount: 1n } })), "SERVICE_ORDER_FINAL");
      assert.equal(await failure(w.usePart(id, V.charger, 1, 1n)), "SERVICE_ORDER_FINAL");
      const mark = async (item: string) => { const { productId } = await db.inventoryItem.findUniqueOrThrow({ where: { id: item } });
        return failure(db.$transaction(async tx => { await tx.inventoryProduct.update({ where: { id: productId! }, data: { internalUse: true } }); throw new Rollback(); })); };
      assert.equal(await mark(V.charger), "OK"); assert.equal(await mark(V.phone), "inventory_products_internal_use_check");
    });
    await check("Abandoned device: enters the stock once, with its movement, only from ABANDONED", async () => {
      const link = (id: string, stockItemId: string | null) => failure(db.serviceOrder.update({ where: { id }, data: { stockItemId } }));
      assert.equal(await link(V.service.repair, V.charger), "SERVICE_ORDER_FINAL");
      const gone = (await db.serviceOrder.findFirstOrThrow({ where: { ownerId: V.owner, status: "ABANDONED" } })).id;
      assert.equal(await link(gone, V.charger), "SERVICE_ORDER_STOCK_MOVEMENT");
      await db.$transaction(async tx => { await tx.serviceOrder.update({ where: { id: gone }, data: { stockItemId: V.charger } }); await w.stock(tx, V.charger, "IN", 1, "Equipo abandonado", { serviceOrderId: gone }); });
      assert.equal(await failure(db.$transaction(tx => w.stock(tx, V.charger, "IN", 1, "Otra vez", { serviceOrderId: gone }))), "UNIQUE");
      assert.equal(await link(gone, null), "SERVICE_ORDER_FINAL");
    });

    // ---- 4. The device's password ----
    await check("Password: only a ciphertext is accepted, its value is nowhere in the database, and it disappears when the order ends", async () => {
      const value = marks.V!.unlock, id = randomUUID();
      for (const plain of ["1234", value, `v1.k1.${value}`]) assert.equal(await failure(repair({ unlockSecret: plain })), "service_orders_unlock_secret_check", "plain text");
      await repair({ id, unlockSecret: testSecret.encrypt(V.owner, id, value) });
      const stored = (await db.serviceOrder.findUniqueOrThrow({ where: { id } })).unlockSecret!;
      assert.equal(testSecret.decrypt(V.owner, id, stored), value);
      assert.deepEqual(await findValues(db, [value, Buffer.from(value).toString("base64url"), Buffer.from(value).toString("hex")]), []);
      for (const status of ["CANCELLED", "DELIVERED"] as const) {
        const other = randomUUID();
        await w.create({ id: other, type: "QUICK", workDescription: "Quitar cuenta", repairPrice: 5000n, unlockSecret: testSecret.encrypt(V.owner, other, value) });
        const ended = await w.move(other, status, status === "CANCELLED" ? cancel[1] : { total: 5000n }, status === "CANCELLED" ? cancel[2] : undefined);
        assert.equal(ended.unlockSecret, null, status);
      }
    });

    // ---- 5. Privacy triggers: A, closed with its final orders and an open one with a password ----
    const wa = serviceWriter(db, A.owner), openId = randomUUID();
    await wa.create({ id: openId, type: "REPAIR", customerId: A.customer, customerNameSnapshot: marks.A!.name, customerPhoneSnapshot: marks.A!.phone, reportedFault: marks.A!.fault, deviceImei: marks.A!.serviceImei,
      unlockSecret: testSecret.encrypt(A.owner, openId, marks.A!.unlock) });
    const secretOfA = (await db.serviceOrder.findUniqueOrThrow({ where: { id: openId } })).unlockSecret!;
    await wa.photo(openId, 0);
    const photosOfA = (await db.serviceOrderPhoto.findMany({ where: { ownerId: A.owner } })).map(photo => photo.storagePath);
    await requestAccountClosure(A.owner, { confirmOpenBalances: true } as never, db as never, async () => {});
    const attempt = async (scope: string | null, sql: string, owner: string) => failure(db.$transaction(async tx => {
      if (scope) await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${scope}, true)`;
      const rows = await tx.$executeRawUnsafe(sql, owner);
      if (rows !== 1) throw new Error(`ROWS_${rows}`);
      throw new Rollback();
    }));
    const texts = ["reportedFault", "intakeNotes", "accessoriesNote", "workDescription", "approvalNote", "warrantyNote"].map(column => `"${column}" = privacy_text(id)`);
    const cases: { table: string; where: string; personal: string[]; wrong: string; other: string }[] = [
      { table: "service_orders", where: `type = 'REPAIR' AND status = 'DELIVERED' AND "approvedAt" IS NOT NULL`, wrong: `"deviceImei" = '350000000000000'`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'`,
        personal: [`"customerNameSnapshot" = privacy_name()`, `"customerPhoneSnapshot" = NULL`, `"deviceImei" = privacy_imei(id, 1)`, `"deviceImei" = NULL`, `"deviceSerial" = privacy_serial(id)`, `"deviceSerial" = NULL`, ...texts,
          `"sellerNameSnapshot" = NULL, "sellerPhoneSnapshot" = NULL, "sellerAddressSnapshot" = NULL, "sellerNitSnapshot" = NULL, "termsSnapshot" = NULL`] },
      { table: "service_orders", where: `type = 'WARRANTY' AND status = 'CANCELLED'`, wrong: `"cancelReason" = 'Otro motivo'`, other: `version = version + 1`, personal: [`"cancelReason" = privacy_text(id)`, `"outOfWarrantyReason" = privacy_text(id)`] },
      { table: "service_order_events", where: "reason IS NOT NULL", personal: [`reason = privacy_text(id)`], wrong: `reason = 'Otro'`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'` },
      { table: "service_order_events", where: "changes IS NOT NULL", personal: [`changes = privacy_service_changes(changes)`], wrong: `changes = '{"deviceImei": {"from": null, "to": "1"}}'::jsonb`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'` },
      { table: "service_order_notes", where: "true", personal: [`body = privacy_text(id)`], wrong: `body = 'Otra'`, other: `"createdAt" = "createdAt" + INTERVAL '1 day'` },
      { table: "service_order_costs", where: `kind = 'COLLEAGUE'`, personal: [`"colleagueName" = privacy_text(id)`], wrong: `"colleagueName" = 'Otro'`, other: `amount = amount + 1` },
      { table: "service_order_costs", where: `"restockReason" IS NOT NULL`, personal: [`"restockReason" = privacy_text(id)`], wrong: `"restockReason" = 'Otro'`, other: `"restockedAt" = "restockedAt" + INTERVAL '1 day'` },
    ];
    for (const c of cases) await check(`Trigger ${c.table} (${c.where}): in the closure only the personal columns, to their anonymous value; amounts, dates and states never`, async () => {
      const update = (set: string) => `UPDATE ${c.table} SET ${set} WHERE id = (SELECT id FROM ${c.table} WHERE "ownerId" = $1 AND ${c.where} ORDER BY id LIMIT 1)`;
      const closed = `account:${A.owner}`;
      for (const personal of c.personal) {
        assert.equal(await attempt(closed, update(personal), A.owner), "OK", personal);
        assert.notEqual(await attempt(null, update(personal), A.owner), "OK", `outside: ${personal}`);
        assert.notEqual(await attempt(`account:${C.owner}`, update(personal), C.owner), "OK", `an open account: ${personal}`);
        assert.notEqual(await attempt(closed, update(personal), C.owner), "OK", `the scope of another account: ${personal}`);
        assert.notEqual(await attempt(`customer:${C.owner}:${C.customer}`, update(personal), C.owner), "OK", `a customer not anonymized: ${personal}`);
      }
      for (const set of [c.wrong, c.other, `${c.personal[0]}, ${c.other}`]) assert.match(await attempt(closed, update(set), A.owner), /^SERVICE_ORDER_/, set);
    });

    // ---- 6. Closure ----
    const PERSONAL: Record<string, string[]> = {
      service_orders: ["customerNameSnapshot", "customerPhoneSnapshot", "deviceImei", "deviceSerial", "unlockSecret", "reportedFault", "intakeNotes", "accessoriesNote", "workDescription", "approvalNote", "cancelReason",
        "warrantyNote", "outOfWarrantyReason", "pickupName", "sellerNameSnapshot", "sellerPhoneSnapshot", "sellerAddressSnapshot", "sellerNitSnapshot", "termsSnapshot"],
      service_order_events: ["reason", "changes"], service_order_notes: ["body"], service_order_estimates: ["note", "reason"], service_order_costs: ["restockReason", "colleagueName", "colleagueNote", "discountReason"], inventory_movements: ["reason", "supplierName", "supplierNote"],
    };
    /** Every other column (amounts, dates, quantities, states, versions, ids) of the orders and movements of an account. */
    const figures = async (owner: string) => {
      const out: Record<string, string> = {};
      for (const [table, columns] of Object.entries(PERSONAL)) {
        const where = table === "inventory_movements" ? `"itemId" IN (SELECT id FROM inventory_items WHERE "userId" = $2)` : `"ownerId" = $2`;
        out[table] = (await db.$queryRawUnsafe<{ digest: string }[]>(`SELECT count(*) || ':' || md5(string_agg((to_jsonb(t) - $1::text[])::text, ',' ORDER BY (to_jsonb(t) - $1::text[])::text)) AS digest FROM ${table} t WHERE ${where}`, columns, owner))[0]!.digest;
      }
      return out;
    };
    const all = (label: string) => Object.values(marks[label]!) as string[];
    const figuresA = await figures(A.owner), figuresC = await figures(C.owner), valuesC = await findValues(db, all("C"));
    await check("Closure: photos leave Storage, 0 personal data of the orders in any column, the open order's password gone, figures and states kept", async () => {
      const found = await findValues(db, all("A"));
      for (const table of ["service_settings", ...Object.keys(PERSONAL)]) assert.ok(found.some(f => f.startsWith(`${table}:`)), `A had marked data in ${table} (the search has teeth)`);
      assert.ok(photosOfA.length >= 4);
      const files = new Set(photosOfA);
      const storage = {
        list: async (prefix: string, offset: number) => {
          const names = new Map<string, boolean>();
          for (const file of files) if (file.startsWith(`${prefix}/`)) { const [name, ...rest] = file.slice(prefix.length + 1).split("/"); names.set(name!, rest.length > 0); }
          return [...names].map(([name, folder]) => ({ name, folder })).slice(offset, offset + 100);
        },
        remove: async (paths: string[]) => { paths.forEach(file => files.delete(file)); },
      };
      let ticks = 0; while (ticks < 200 && await runAccountClosureBatch(storage, db as never)) ticks++;
      assert.equal((await db.accountClosureJob.findFirstOrThrow({ where: { userId: A.owner } })).phase, "COMPLETE");
      assert.equal(files.size, 0, "no photo of a customer stays in Storage");
      const left = await findValues(db, [...all("A"), secretOfA, ...photosOfA]); assert.deepEqual(left, [], JSON.stringify(left));
      assert.equal(await db.serviceSettings.count({ where: { ownerId: A.owner } }), 0); assert.equal(await db.serviceOrderPhoto.count({ where: { ownerId: A.owner } }), 0);
      assert.equal(await db.compatibilityOperation.count({ where: { ownerId: A.owner } }), 0, "no receipt");
      assert.deepEqual(await figures(A.owner), figuresA);
      const orders = await db.serviceOrder.findMany({ where: { ownerId: A.owner } });
      for (const order of orders) {
        assert.equal(order.unlockSecret, null); if (order.deviceImei) assert.match(order.deviceImei, /^00[0-9]{14}$/); if (order.deviceSerial) assert.match(order.deviceSerial, /^ANON-/);
        if (order.customerId) assert.equal(order.customerNameSnapshot, "Cliente anónimo");
      }
      assert.ok(orders.some(order => order.total === 140000n && order.status === "DELIVERED"), "the amounts stay"); assert.equal(orders.find(order => order.id === openId)!.status, "RECEIVED");
    });
    await check("Closure: the runbook's query 7 shows nothing left in the closed account; another account is untouched", async () => {
      const [row] = (await preflight())[6]!;
      assert.equal(row.cuentas_cerradas, "1");
      for (const [key, value] of Object.entries(row)) if (key !== "cuentas_cerradas") assert.equal(value, "0", key);
      assert.deepEqual(await figures(C.owner), figuresC); assert.deepEqual(await findValues(db, all("C")), valuesC);
    });

    // ---- 7. «Anonimizar cliente» ----
    const owed = (await privacy.preview(B.owner, B.customer)).debt;
    if (owed !== "0") await s.cartera.receipt(B.owner, B.customer, { ...op(), amount: owed, method: "CASH" } as never);
    const wb = serviceWriter(db, B.owner);
    await check("Anonimizar: blocked while an order is open; warns of a repair still under warranty, without blocking", async () => {
      const open = await wb.create({ type: "REPAIR", customerId: B.customer, customerNameSnapshot: marks.B!.name, reportedFault: marks.B!.fault });
      const preview = await privacy.preview(B.owner, B.customer);
      assert.deepEqual([preview.canAnonymize, preview.openServiceOrders, preview.blockers], [false, 1, ["CUSTOMER_HAS_OPEN_DOCUMENTS"]]);
      assert.equal(await failure(privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" })), "CUSTOMER_HAS_OPEN_DOCUMENTS");
      await wb.move(open, "CANCELLED", { cancelReason: marks.B!.fault }, marks.B!.fault);
      const ready = await privacy.preview(B.owner, B.customer);
      assert.deepEqual([ready.canAnonymize, ready.blockers], [true, []]);
      assert.deepEqual(ready.activeServiceWarranties, [{ orderId: B.service.repair, number: 1, endsOn: s.addDays(s.today, 30) }]);
    });
    const figuresB = await figures(B.owner), photosOfB = (await db.serviceOrderPhoto.findMany({ where: { ownerId: B.owner } })).map(photo => photo.storagePath);
    const kept = async () => (await findValues(db, [marks.B!.colleague, marks.B!.ownerText, marks.B!.sellerPhone, marks.B!.imei])).filter(found => !/operations/.test(found));
    const keptBefore = await kept();
    await check("Anonimizar: deletes the IMEI and serial of the devices, texts, notes and photos (files queued); keeps amounts, the colleague, the business's copy and the sold phone's IMEI", async () => {
      await privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" });
      const customerKeys: (keyof Marked)[] = ["name", "phone", "email", "address", "notes", "fault", "serviceImei", "serviceSerial", "unlock"];
      const left = await findValues(db, customerKeys.map(key => marks.B![key])); assert.deepEqual(left, [], JSON.stringify(left));
      for (const order of await db.serviceOrder.findMany({ where: { ownerId: B.owner } }))
        assert.deepEqual([order.deviceImei, order.deviceSerial, order.unlockSecret, order.customerPhoneSnapshot], [null, null, null, null], `${order.type} ${order.number}`);
      assert.deepEqual(await figures(B.owner), figuresB);
      assert.deepEqual(await kept(), keptBefore); assert.ok(keptBefore.some(found => found.startsWith("service_order_costs:")));
      assert.equal(await db.serviceOrderPhoto.count({ where: { ownerId: B.owner } }), 0);
      assert.ok(photosOfB.length >= 3); assert.deepEqual((await db.productImageCleanupTask.findMany({ where: { path: { in: photosOfB } } })).map(task => task.path).sort(), [...photosOfB].sort());
      assert.deepEqual((await privacy.preview(B.owner, B.customer)).activeServiceWarranties, []);
    });
    await check("Anonimizar: nothing comes back (a new order, a note or an edit for that customer is refused); idempotent", async () => {
      assert.equal(await failure(wb.create({ type: "REPAIR", customerId: B.customer, customerNameSnapshot: marks.B!.name, reportedFault: "No enciende" })), "CUSTOMER_ANONYMIZED");
      assert.equal(await failure(wb.note(B.service.repair, "INTERNAL", "Llamó Ana")), "SERVICE_ORDER_FINAL");
      assert.equal(await failure(db.serviceOrder.update({ where: { id: B.service.repair }, data: { deviceImei: marks.B!.serviceImei } })), "SERVICE_ORDER_FINAL");
      assert.equal((await privacy.anonymize(B.owner, B.customer, { confirmation: "ANONIMIZAR" })).idempotent, true);
    });
    await check("Sales and stock: a sale after the migration is charged and discounts as before", async () => {
      const draft = json(await s.sales.create(V.owner, { ...op() } as never));
      const saved = json(await s.sales.updateDraft(V.owner, draft.id, { operationId: randomUUID(), expectedVersion: draft.version, lines: [{ inventoryItemId: V.charger, quantity: 1, unitDiscount: "0" }] } as never));
      const stock = (await db.inventoryItem.findUniqueOrThrow({ where: { id: V.charger } })).stock;
      const confirmed = json(await s.sales.confirm(V.owner, draft.id, { ...op(), expectedVersion: saved.version, payments: [{ method: "CASH", amount: "45000" }] } as never));
      await s.sales.transition(V.owner, draft.id, { ...op(), expectedVersion: confirmed.version } as never);
      assert.equal(confirmed.total, "45000"); assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: V.charger } })).stock, stock - 1);
    });
  } catch (error) {
    failures.push(`SETUP: ${error instanceof Error ? (error.message.split("\n").filter(Boolean).slice(0, 5).join(" | ") || error.name).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 600) : "ERROR"}`);
  } finally {
    await disconnect().catch(() => undefined);
    await close();
  }
  for (const name of passed) console.log(`PASS ${name}`);
  for (const failed of failures) console.log(`FAIL ${failed}`);
  console.log(`${passed.length} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

void main();
