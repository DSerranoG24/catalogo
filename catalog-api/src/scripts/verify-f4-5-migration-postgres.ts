import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { findValues, json, markedValues, privacyServices, seedPrivacyAccount, type Marked } from "./privacy-fixture";
import { serviceWriter } from "./service-fixture";

/**
 * F4-5 (docs/service-contract.md, 21; runbook docs/despliegue-f4-5.md): the line of a sale that charges an order, the advances and the corrected
 * device, on real PostgreSQL with every migration: the preflight before and after over sales and orders that already existed, the rules of the
 * database, and the privacy of what is new (A closes its account, B anonymizes its customer, C is not touched).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f4-5-migration-postgres.js. Never production.
 */
const codeOf = (error: unknown) => {
  const text = `${error instanceof Error ? error.message : String(error)} ${JSON.stringify((error as { meta?: unknown })?.meta ?? "")}`.split("\n").filter(line => !/^\s*(→\s*)?\d+ /.test(line)).join(" ");
  return text.match(/[«"\\]([a-zA-Z_]+_check)\b/)?.[1] ?? text.match(/\b(SERVICE_[A-Z_]+|CUSTOMER_[A-Z_]+)\b/)?.[1] ?? ((error as { code?: string })?.code === "P2002" ? "UNIQUE" : `ERROR ${text.replace(/\s+/g, " ").slice(0, 400)}`);
};
const failure = async (work: Promise<unknown>) => { try { await work; return "OK"; } catch (error) { return codeOf(error); } };

async function main() {
  const MIGRATION = "20261217100000_service_charges";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("f_four_five", { holdBack: [MIGRATION, ...LATER] });
  let disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const preflightText = await readFile(path.resolve("../docs/sql/verify-f4-5-preflight.sql"), "utf8");
    let migrated = false; // Query 7 reads the new columns: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = [];
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(!migrated && statement.includes("entregadas_sin_venta") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // What the published API (F4-4) leaves: a delivered sale with its payment, credit of a customer and an open order. In SQL: the Prisma client of this branch already knows the new columns.
    const [owner, customer, product, item, sale, line, order, operation] = Array.from({ length: 8 }, () => randomUUID());
    await db.$transaction([
      db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${owner}, ${`${owner}@catalogo-test.invalid`}, now())`,
      db.$executeRaw`INSERT INTO customers (id, "ownerId", "fullName", phone, "updatedAt") VALUES (${customer}, ${owner}, 'Antes', '3000000000', now())`,
      db.$executeRaw`INSERT INTO inventory_products (id, "ownerId", name, "updatedAt") VALUES (${product}, ${owner}, 'Forro', now())`,
      db.$executeRaw`INSERT INTO inventory_items (id, "userId", "productId", name, sku, stock, "updatedAt") VALUES (${item}, ${owner}, ${product}, 'Forro', 'F-1', 0, now())`,
      db.$executeRaw`INSERT INTO "Sale" (id, "userId", "customerId", status, version, subtotal, "discountTotal", total, "paymentMode", "confirmedAt", "deliveredAt", "updatedAt") VALUES (${sale}, ${owner}, ${customer}, 'DELIVERED', 2, 1000, 0, 1000, 'LEGACY', now(), now(), now())`,
      db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "unitCost", "unitDiscount", "lineTotal", "commercialTermsVersion") VALUES (${line}, ${sale}, ${item}, 1, 'Forro', 'F-1', 1000, 400, 0, 1000, 1)`,
      db.$executeRaw`INSERT INTO service_settings ("ownerId", "lastOrderNumber", "updatedAt") VALUES (${owner}, 1, now())`,
      db.$executeRaw`INSERT INTO service_orders (id, "ownerId", number, type, "customerId", "customerNameSnapshot", "reportedFault", "createdById", "updatedAt") VALUES (${order}, ${owner}, 1, 'REPAIR', ${customer}, 'Antes', 'No enciende', ${owner}, now())`,
      db.$executeRaw`INSERT INTO service_order_events (id, "ownerId", "orderId", action, "statusVersion", "toStatus", "operationId", "actorId") VALUES (${randomUUID()}, ${owner}, ${order}, 'STATUS', 1, 'RECEIVED', ${operation}, ${owner})`,
    ]);
    const digest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT concat((SELECT string_agg((to_jsonb(l) - 'serviceOrderId')::text, ',' ORDER BY id) FROM "SaleLine" l), (SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY id) FROM "Sale" s),
      (SELECT string_agg(to_jsonb(e)::text, ',' ORDER BY id) FROM service_order_events e), (SELECT string_agg(to_jsonb(o)::text, ',' ORDER BY id) FROM service_orders o)) AS rows`)[0]!.rows;
    const before = await preflight(), rowsBefore = await digest();
    await check("Preflight before: no object of F4-5, the 6 replaced rules as they were, F4-2b applied and no F4-5", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []);
      assert.equal(before[1]!.length, 6); assert.ok(before[1]!.every(row => row.con_f4_5 === false), JSON.stringify(before[1]));
      assert.deepEqual(before[2], [{ lineas_de_venta: "1", movimientos_de_saldo: "0", eventos_de_ordenes: "1", costos_de_ordenes: "0" }]);
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261216200000_service_intake_changes", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the F4-5 migration applies"); migrated = true;
    await check("Preflight after: 18 objects, the 6 rules with F4-5, the same figures and the same rows; a second deploy does nothing", async () => {
      const after = await preflight(), kinds = (type: string) => after[0]!.filter(row => row.tipo === type).length;
      assert.deepEqual([after[0]!.length, ...["columna", "enum", "indice", "regla", "funcion", "trigger"].map(kinds)], [18, 4, 1, 2, 4, 5, 2], JSON.stringify(after[0]));
      assert.equal(after[1]!.length, 6); assert.ok(after[1]!.every(row => row.con_f4_5 === true), JSON.stringify(after[1]));
      assert.deepEqual([after[2], after[3]], [before[2], before[3]]); assert.equal(await digest(), rowsBefore);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261216200000_service_intake_changes", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[6], [{ entregadas_sin_venta: "0", lineas_mal_enlazadas: "0", saldos_bajo_lo_reservado: "0" }]);
      assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");

    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const s = await privacyServices(db), marks: Record<string, Marked> = {}, w = serviceWriter(db, owner!);
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js");

    // ---- 1. Rules of the database ----
    const saleOf = (tx: Prisma.TransactionClient, serviceOrderId: string | null, { total = 10000n, cost = 0n, customerId = null as string | null, status = "DELIVERED" as "DELIVERED" | "CONFIRMED", line: extra = {} as object } = {}) => {
      const now = new Date();
      return tx.sale.create({ data: { userId: owner!, status, version: 1, subtotal: total, discountTotal: 0n, total, confirmedAt: now, ...(status === "DELIVERED" ? { deliveredAt: now, paymentDueDate: new Date("2026-12-31T00:00:00Z") } : {}), paymentMode: "TRACKED", paymentTermDays: 0, customerId,
        lines: { create: { serviceOrderId, quantity: 1, itemName: "Servicio técnico OS-0002", sku: "OS-0002", unitPrice: total, unitCost: cost, unitDiscount: 0n, lineTotal: total, commercialTermsVersion: 0, ...extra } } } as never });
    };
    const quick = (price: bigint) => w.create({ type: "QUICK", workDescription: "Pasar música", repairPrice: price });
    await check("A line without an item belongs to an order, and the one of an item stays as it was", async () => {
      const id = await quick(10000n); await w.move(id, "DELIVERED", { total: 10000n });
      for (const [why, extra] of Object.entries({ neither: { serviceOrderId: null }, both: { inventoryItemId: item }, two: { quantity: 2, lineTotal: 20000n }, discount: { unitDiscount: 1n, lineTotal: 9999n }, list: { listPrice: 12000n }, noCost: { unitCost: null } }))
        assert.notEqual(await failure(db.$transaction(tx => saleOf(tx, id, { line: extra }))), "OK", why);
      assert.equal(await failure(db.$transaction(tx => saleOf(tx, id))), "OK"); assert.equal(await failure(db.$transaction(tx => saleOf(tx, id))), "UNIQUE", "one sale for each order");
      assert.deepEqual(await db.saleLine.findUniqueOrThrow({ where: { id: line! }, select: { inventoryItemId: true, serviceOrderId: true, lineTotal: true } }), { inventoryItemId: item, serviceOrderId: null, lineTotal: 1000n });
    });
    await check("The sale says what the order says: delivered, its total, its customer, its account and its costs", async () => {
      const open = await quick(10000n), done = await quick(10000n); await w.move(done, "DELIVERED", { total: 10000n });
      assert.equal(await failure(db.$transaction(tx => saleOf(tx, open))), "SERVICE_ORDER_SALE_MISMATCH", "open order");
      for (const [why, data] of Object.entries({ total: { total: 9000n }, customer: { customerId: customer! }, cost: { cost: 500n }, status: { status: "CONFIRMED" as const } })) assert.equal(await failure(db.$transaction(tx => saleOf(tx, done, data))), "SERVICE_ORDER_SALE_MISMATCH", why);
      assert.equal(await failure(db.$transaction(tx => saleOf(tx, done))), "OK");
    });
    const advance = (amount: bigint, data: object = {}) => db.customerCreditEntry.create({ data: { ownerId: owner!, customerId: customer!, operationId: randomUUID(), position: 1, kind: "SERVICE_ADVANCE", amount, method: "CASH", serviceOrderId: order!, ...data } as never });
    await check("An advance has a means of payment and an open order of its customer; the balance never goes below what is reserved", async () => {
      assert.equal(await failure(advance(1000n, { method: null })), "customer_credit_entries_kind_check"); assert.equal(await failure(advance(1000n, { serviceOrderId: null })), "customer_credit_entries_kind_check");
      assert.equal(await failure(advance(1000n, { serviceOrderId: await quick(1n) })), "SERVICE_ADVANCE_ORDER", "an order without this customer");
      const { id } = await advance(5000n) as { id: string }; const reserved = async () => Number((await db.$queryRaw<{ r: unknown }[]>`SELECT customer_credit_reserved(${customer}) AS r`)[0]!.r); assert.equal(await reserved(), 5000);
      const take = (amount: bigint) => db.customerCreditEntry.create({ data: { ownerId: owner!, customerId: customer!, operationId: randomUUID(), position: 1, kind: "REFUND", amount, method: "CASH" } as never });
      assert.equal(await failure(take(1n)), "CUSTOMER_CREDIT_RESERVED");
      const undo = (data: object = {}) => db.customerCreditEntry.create({ data: { ownerId: owner!, customerId: customer!, operationId: randomUUID(), position: 1, kind: "REVERSAL", amount: 5000n, reversesEntryId: id, reason: "Por error", serviceOrderId: order!, ...data } as never });
      assert.equal(await failure(undo({ serviceOrderId: null })), "CUSTOMER_CREDIT_REVERSAL_INVALID"); assert.equal(await failure(undo()), "OK"); assert.equal(await reserved(), 0);
      await advance(7000n); await w.move(order!, "CANCELLED", { cancelReason: "Se arrepintió" }, "Se arrepintió"); assert.equal(await reserved(), 0, "a cancelled order frees it"); assert.equal(await failure(take(7000n)), "OK"); assert.equal(await failure(advance(1n)), "SERVICE_ADVANCE_ORDER");
    });
    await check("The brand and the model change only with their event, with both values; «quedó instalado» is written once", async () => {
      const who = { ownerId: owner!, createdById: owner!, updatedById: owner! }, named = (label: string) => ({ ownerId: owner!, label, normalizedKey: label.toLowerCase(), isCanonical: true });
      const { brand, models } = await db.$transaction(async tx => {
        const { id: brand } = await tx.deviceBrand.create({ data: who }), models: string[] = []; await tx.deviceBrandName.create({ data: { ...named("Samsung"), brandId: brand } });
        for (const label of ["A35", "A36"]) { const model = await tx.deviceModel.create({ data: { ...who, brandId: brand } }); await tx.deviceModelName.create({ data: { ...named(label), brandId: brand, modelId: model.id } }); models.push(model.id); }
        return { brand, models };
      });
      const id = await w.create({ type: "REPAIR", customerId: customer, customerNameSnapshot: "Antes", deviceBrandId: brand, deviceBrandLabel: "Samsung", deviceModelId: models[0], deviceModelLabel: "A35", reportedFault: "No enciende" });
      const data = { deviceModelId: models[1]!, deviceModelLabel: "A36" }, right = { deviceModelId: { from: models[0], to: models[1] }, deviceModelLabel: { from: "A35", to: "A36" } };
      const edit = (changes?: object) => failure(db.$transaction(async tx => { await tx.serviceOrder.update({ where: { id }, data }); if (changes) await tx.serviceOrderEvent.create({ data: { ownerId: owner!, orderId: id, action: "DEVICE_CORRECTED", changes, operationId: randomUUID(), actorId: owner! } }); }));
      assert.equal(await edit(), "SERVICE_ORDER_DEVICE_HISTORY_MISSING"); assert.equal(await edit({ deviceModelLabel: right.deviceModelLabel }), "SERVICE_ORDER_DEVICE_HISTORY_MISSING", "half of it"); assert.equal(await edit({ ...right, deviceColor: { from: "Azul", to: null } }), "service_order_events_valid_check"); assert.equal(await edit(right), "OK");
      const said = (action: string, reason: string | null, tx: Prisma.TransactionClient = db) => tx.serviceOrderEvent.create({ data: { ownerId: owner!, orderId: id, action, reason, operationId: randomUUID(), actorId: owner! } });
      assert.equal(await failure(said("PART_INSTALLED", "1 × Forro")), "SERVICE_ORDER_PART_NOT_INSTALLED"); await db.inventoryItem.update({ where: { id: item! }, data: { stock: 5 } });
      const cost = await w.usePart(id, item!, 1, 1000n), at = new Date(); await db.serviceOrderCost.update({ where: { id: cost }, data: { installedAt: at } }); await said("PART_INSTALLED", "1 × Forro");
      assert.equal(await failure(db.serviceOrderCost.update({ where: { id: cost }, data: { installedAt: null } })), "SERVICE_ORDER_COST_IMMUTABLE"); assert.equal(await failure(said("PART_INSTALLED", null)), "service_order_events_valid_check");
      assert.equal(await failure(said("SALE_RETURNED", "Devolución")), "SERVICE_ORDER_SALE_NOT_RETURNED"); await w.restock(cost, "No hizo falta");
    });

    // ---- 2. Privacy ----
    const seed = async (label: string) => { marks[label] = markedValues(label, s.imeiCheckDigitValid); return seedPrivacyAccount(db, s, marks[label]!); };
    const A = await seed("A"), B = await seed("B"), C = await seed("C");
    const fresh = async (seeded: typeof A) => JSON.stringify(json({ credit: await db.customerCreditEntry.findMany({ where: { ownerId: seeded.owner, serviceOrderId: seeded.service.charged }, orderBy: { id: "asc" } }),
      events: await db.serviceOrderEvent.findMany({ where: { orderId: { in: [seeded.service.charged, seeded.service.returned] } }, orderBy: { id: "asc" } }), lines: await db.saleLine.findMany({ where: { serviceOrderId: { not: null }, sale: { userId: seeded.owner } }, orderBy: { id: "asc" } }) }));
    const personal = (label: string) => { const m = marks[label]!; return [m.methodNote, m.reference, m.reason, m.fault]; };
    await check("Before: the advances, their voids and the history of the three accounts carry the marked data (the search has teeth)", async () => {
      for (const [label, seeded] of [["A", A], ["B", B], ["C", C]] as const) { const text = await fresh(seeded); for (const value of personal(label)) assert.ok(text.includes(value), `${label} ${value}`); assert.ok(text.includes(marks[label]!.ownerText)); }
    });
    await check("«Anonimizar cliente»: the advance, its note, its reference, its void and the history without data; amounts, the order and its sale stay", async () => {
      const secret = "Nota de Zoila 77"; const zoila = (await db.customer.create({ data: { ownerId: B.owner, fullName: "Zoila Prueba", phone: "3009998877" } })).id;
      const { makeServiceOrderService } = await import("../services/service-order.service.js"), service = makeServiceOrderService(db), op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
      const { order: made } = await service.create(B.owner, { ...op(), type: "QUICK", customerId: zoila, workDescription: secret, price: 9000n });
      const paid = await service.addAdvance(B.owner, made.id, { ...op(), expectedVersion: made.version, advance: { method: "OTHER", methodNote: secret, reference: secret, amount: "4000" } });
      const twice = await service.addAdvance(B.owner, made.id, { ...op(), expectedVersion: paid.order.version, advance: { method: "CASH", amount: "1000" } }), undone = await service.voidAdvance(B.owner, made.id, twice.entryId, { ...op(), expectedVersion: twice.order.version, reason: secret });
      await assert.rejects(makeCustomerPrivacyService(db).anonymize(B.owner, zoila, { confirmation: "ANONIMIZAR" }), /CUSTOMER_HAS/);
      await service.deliver(B.owner, made.id, { ...op(), expectedVersion: undone.order.version, payments: [{ method: "CASH", amount: "5000" }], warrantyDays: 5, warrantyNote: secret });
      await makeCustomerPrivacyService(db).anonymize(B.owner, zoila, { confirmation: "ANONIMIZAR" }); assert.deepEqual(await findValues(db, ["Zoila", secret, "3009998877"]), []);
      const after = await service.detail(B.owner, made.id); assert.deepEqual([after.advances.total, after.charge!.total, after.charge!.paid, after.status], ["4000", "9000", "9000", "DELIVERED"]);
      assert.ok((await fresh(B)).includes(marks.B!.methodNote), "the other customers of the account stay");
    });
    await check("Closing the account: nothing personal in what is new, the same figures, and the other accounts untouched", async () => {
      const others = [await fresh(B), await fresh(C)], figures = async () => json(await db.$queryRaw`SELECT (SELECT sum(amount) FROM customer_credit_entries WHERE "ownerId" = ${A.owner})::text AS credit, (SELECT sum("lineTotal") FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE s."userId" = ${A.owner})::text AS lines`), was = await figures();
      await requestAccountClosure(A.owner, { confirmOpenBalances: true } as never, db as never, async () => {});
      let turns = 0; while (turns < 300 && await runAccountClosureBatch({ list: async () => [], remove: async () => {} } as never, db as never)) turns++;
      assert.equal((await db.accountClosureJob.findUniqueOrThrow({ where: { userId: A.owner } })).phase, "COMPLETE"); const text = await fresh(A);
      for (const value of [...personal("A"), marks.A!.ownerText]) assert.ok(!text.includes(value), value); assert.deepEqual(await findValues(db, [...personal("A"), marks.A!.name, marks.A!.serviceImei]), []);
      assert.deepEqual(await figures(), was); assert.deepEqual([await fresh(B), await fresh(C)], others);
      assert.equal((await preflight())[6]![0]!.saldos_bajo_lo_reservado, "0"); assert.equal((await preflight())[6]![0]!.lineas_mal_enlazadas, "0");
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
