import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { findValues, json, markedValues, privacyServices, seedPrivacyAccount, type Marked } from "./privacy-fixture";
import { serviceWriter, testSecret } from "./service-fixture";

/**
 * F4-6 (docs/service-contract.md, 22; runbook docs/despliegue-f4-6.md): products of an order, the colleague, the phone in the workshop and the
 * abandoned device, on real PostgreSQL with every migration: the preflight before and after over sales and orders that already existed, the rules of the
 * database, and the privacy of what is new (A closes its account, B anonymizes its customer, C is not touched).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-f4-6-migration-postgres.js. Never production.
 */
const codeOf = (error: unknown) => {
  const text = `${error instanceof Error ? error.message : String(error)} ${JSON.stringify((error as { meta?: unknown })?.meta ?? "")}`.split("\n").filter(line => !/^\s*(→\s*)?\d+ /.test(line)).join(" ");
  return text.match(/[«"\\]([a-zA-Z_]+_check)\b/)?.[1] ?? text.match(/\b(SERVICE_[A-Z_]+|CUSTOMER_[A-Z_]+)\b/)?.[1] ?? ((error as { code?: string })?.code === "P2002" ? "UNIQUE" : `ERROR ${text.replace(/\s+/g, " ").slice(0, 400)}`);
};
const failure = async (work: Promise<unknown>) => { try { await work; return "OK"; } catch (error) { return codeOf(error); } };

async function main() {
  const MIGRATION = "20261218100000_service_products_colleague";
  const LATER = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > MIGRATION).sort();
  const { db, close, release } = await createMigratedSchema("f_four_six", { holdBack: [MIGRATION, ...LATER] });
  let disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const preflightText = await readFile(path.resolve("../docs/sql/verify-f4-6-preflight.sql"), "utf8");
    const clean = { productos_sin_cobrar: "0", reclamos_sin_orden: "0", equipos_sin_reclamo: "0", abandonados_sin_entrada: "0" };
    let migrated = false; // Query 7 reads the new columns: only after the migration.
    const preflight = async () => {
      const sql = preflightText.split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n"), out: any[][] = [];
      for (const statement of sql.split(";").map(text => text.trim()).filter(text => text.startsWith("SELECT"))) out.push(!migrated && statement.includes("productos_sin_cobrar") ? [] : json(await db.$queryRawUnsafe(statement)));
      return out;
    };
    // What the published API (F4-5) leaves: a delivered sale with its payment, credit of a customer and an open order. In SQL: the Prisma client of this branch already knows the new columns.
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
    const digest = async () => (await db.$queryRaw<{ rows: string }[]>`SELECT concat((SELECT string_agg((to_jsonb(l) - 'serviceCostId')::text, ',' ORDER BY id) FROM "SaleLine" l), (SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY id) FROM "Sale" s),
      (SELECT string_agg(to_jsonb(e)::text, ',' ORDER BY id) FROM service_order_events e), (SELECT string_agg(to_jsonb(o)::text, ',' ORDER BY id) FROM service_orders o)) AS rows`)[0]!.rows;
    const before = await preflight(), rowsBefore = await digest();
    await check("Preflight before: no object of F4-6, the 9 replaced rules as they were, F4-5 applied and no F4-6", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []);
      assert.equal(before[1]!.length, 9); assert.ok(before[1]!.every(row => row.con_f4_6 === false), JSON.stringify(before[1]));
      assert.deepEqual(before[2], [{ garantias_repetidas: "0", colegas_repetidos: "0", lineas_de_venta: "1", eventos_de_ordenes: "1", costos_de_ordenes: "0" }]);
      assert.deepEqual(before[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261217100000_service_charges", true, false]]);
    });
    assert.equal((await release([MIGRATION])).status, 0, "the F4-6 migration applies"); migrated = true;
    await check("Preflight after: 22 objects, the 9 rules with F4-6, the same figures and the same rows; a second deploy does nothing", async () => {
      const after = await preflight(), kinds = (type: string) => after[0]!.filter(row => row.tipo === type).length;
      assert.deepEqual([after[0]!.length, ...["columna", "enum", "indice", "regla", "funcion", "trigger"].map(kinds)], [22, 9, 4, 3, 2, 2, 2], JSON.stringify(after[0]));
      assert.equal(after[1]!.length, 9); assert.ok(after[1]!.every(row => row.con_f4_6 === true), JSON.stringify(after[1]));
      assert.deepEqual([after[2], after[3]], [before[2], before[3]]); assert.equal(await digest(), rowsBefore);
      assert.deepEqual(after[4]!.map(row => [row.migracion, row.aplicada, row.revertida]), [["20261217100000_service_charges", true, false], [MIGRATION, true, false]]);
      assert.deepEqual(after[6], [clean]); assert.equal((await release([])).status, 0);
    });
    assert.equal((await release(LATER)).status, 0, "the later migrations apply");

    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const s = await privacyServices(db), marks: Record<string, Marked> = {}, w = serviceWriter(db, owner!);
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js");

    // ---- 1. Rules of the database ----
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const { makeServiceOrderService } = await import("../services/service-order.service.js"), service = makeServiceOrderService(db, testSecret);
    await db.inventoryItem.update({ where: { id: item! }, data: { stock: 50 } });
    const repair = () => w.create({ type: "REPAIR", customerId: customer, customerNameSnapshot: "Antes", reportedFault: "No enciende" });
    /** A product as the API writes it: its row and its movement in one transaction. */
    const product1 = (orderId: string, data: object = {}, moved = 1) => db.$transaction(async tx => {
      const cost = await tx.serviceOrderCost.create({ data: { ownerId: owner!, orderId, kind: "PRODUCT", billing: "INCLUDED", itemId: item!, quantity: 1, unitCost: 400n, amount: 400n, createdById: owner!, ...data } as never });
      if (moved) await w.stock(tx, item!, "OUT", moved, "Producto", { serviceOrderId: orderId, serviceOrderCostId: cost.id });
      return cost.id;
    });
    const charged = { billing: "CHARGED", unitPrice: 1000n, termsVersion: 1 };
    await check("A product: included has no price; charged has it, and a cut only with its reason; it moves its stock once and what was agreed does not change", async () => {
      const id = await repair();
      for (const [why, data] of Object.entries({ billing: { billing: null }, price: { unitPrice: 1000n }, reason: { discountReason: "Amigo" }, noPrice: { billing: "CHARGED", termsVersion: 1 }, noVersion: { billing: "CHARGED", unitPrice: 1000n }, cut: { ...charged, unitDiscount: 100n }, above: { ...charged, unitDiscount: 1001n, discountReason: "Amigo" },
        idle: { ...charged, discountReason: "Sin rebaja" }, code: { ...charged, unitDiscount: 1n, discountReason: "Amigo", discountReasonCode: "BOGUS" }, note: { colleagueNote: "No es un colega" }, amount: { amount: 1n } })) assert.equal(await failure(product1(id, data)), "service_order_costs_valid_check", why);
      assert.equal(await failure(product1(id, {}, 0)), "SERVICE_ORDER_PART_MOVEMENT"); assert.equal(await failure(product1(id, {}, 2)), "SERVICE_ORDER_PART_MOVEMENT");
      const cost = await product1(id, { ...charged, unitDiscount: 100n, discountReason: "Amigo" });
      for (const data of [{ billing: "INCLUDED" }, { unitPrice: 2000n }, { unitDiscount: 0n, discountReason: null }, { discountReason: "Otro" }]) assert.notEqual(await failure(db.serviceOrderCost.update({ where: { id: cost }, data: data as never })), "OK");
      const piece = await db.inventoryProduct.create({ data: { ownerId: owner!, name: "Pantalla", internalUse: true } }), part = await db.inventoryItem.create({ data: { userId: owner!, productId: piece.id, name: "Pantalla", sku: "R-1" } });
      assert.equal(await failure(product1(id, { itemId: part.id }, 0)), "SERVICE_ORDER_PRODUCT_KIND", "a spare part is not a product");
      const free = await w.create({ type: "WARRANTY", originOrderId: await (async () => { const done = await w.create({ type: "REPAIR", customerId: customer, customerNameSnapshot: "Antes", reportedFault: "No enciende", repairPrice: 0n }); await w.move(done, "DIAGNOSING"); await w.move(done, "NOT_REPAIRABLE"); await w.move(done, "READY", { total: 0n }); await w.move(done, "DELIVERED"); return done; })(), customerId: customer, customerNameSnapshot: "Antes", reportedFault: "Volvió", outOfWarranty: true, outOfWarrantyReason: "Cliente fiel" });
      assert.equal(await failure(product1(free, charged)), "SERVICE_ORDER_PRODUCT_WARRANTY"); await w.restock(cost, "No lo quiso"); await w.move(free, "CANCELLED", { cancelReason: "Prueba" }, "Prueba");
    });
    await check("A delivery charges all its products, with what was agreed; the previous API, which does not know them, is refused", async () => {
      const id = await w.create({ type: "QUICK", workDescription: "Vidrio", repairPrice: 5000n }), cost = await product1(id, charged);
      assert.equal(await failure(w.move(id, "DELIVERED", { total: 5000n })), "SERVICE_ORDER_PRODUCT_UNCHARGED");
      const sell = (line: object = {}, total = 6000n) => db.$transaction(async tx => {
        await w.move(id, "DELIVERED", { total: 5000n }, undefined, tx); const now = new Date(), base = { quantity: 1, unitDiscount: 0n, itemName: "x", sku: "x" };
        await tx.sale.create({ data: { userId: owner!, status: "DELIVERED", version: 1, subtotal: total, discountTotal: 0n, total, confirmedAt: now, deliveredAt: now, paymentDueDate: new Date("2026-12-31T00:00:00Z"), paymentMode: "TRACKED", paymentTermDays: 0,
          lines: { create: [{ ...base, serviceOrderId: id, unitPrice: 5000n, lineTotal: 5000n, unitCost: 0n, commercialTermsVersion: 0 }, { ...base, inventoryItemId: item!, serviceCostId: cost, unitPrice: 1000n, lineTotal: 1000n, unitCost: 400n, commercialTermsVersion: 1, ...line }] } } as never });
      });
      for (const [why, line] of Object.entries({ price: { unitPrice: 900n, lineTotal: 900n }, quantity: { quantity: 2, lineTotal: 2000n }, cost: { unitCost: 0n } })) assert.equal(await failure(sell(line)), "SERVICE_ORDER_SALE_MISMATCH", why);
      assert.equal(await failure(sell({}, 5000n)), "SERVICE_ORDER_SALE_MISMATCH", "the total of the sale"); assert.equal(await failure(sell({ inventoryItemId: null })), "SaleLine_service_cost_check"); assert.equal(await failure(sell()), "OK");
    });
    await check("One open warranty for each repair, one colleague at a time, and the events of F4-6 only when they happened", async () => {
      const id = await repair(), said = (action: string, reason: string | null) => db.serviceOrderEvent.create({ data: { ownerId: owner!, orderId: id, action, reason, operationId: randomUUID(), actorId: owner! } });
      assert.equal(await failure(said("PRODUCT_KEPT", "1 × Forro")), "SERVICE_ORDER_PART_NOT_INSTALLED"); assert.equal(await failure(said("REMINDER_SENT", null)), "SERVICE_ORDER_NO_REMINDER"); assert.equal(await failure(said("PASSED_TO_STOCK", "Forro")), "SERVICE_ORDER_NOT_IN_STOCK"); assert.equal(await failure(said("COLLEAGUE_COST", null)), "service_order_events_valid_check");
      assert.equal(await failure(w.colleague(id, "Carlos", null)), "OK"); assert.equal(await failure(w.colleague(id, "Diana", null)), "UNIQUE"); await db.serviceOrderCost.updateMany({ where: { orderId: id }, data: { returnedAt: new Date() } }); assert.equal(await failure(w.colleague(id, "Diana", null)), "OK");
      await w.move(id, "DIAGNOSING"); await w.move(id, "QUOTED", { repairPrice: 0n }); await w.move(id, "APPROVED", { approvalMethod: "CALL", approvedAt: new Date() }); await w.move(id, "IN_REPAIR"); await w.move(id, "READY", { total: 0n }); await w.move(id, "DELIVERED");
      const claim = () => w.create({ type: "WARRANTY", originOrderId: id, customerId: customer, customerNameSnapshot: "Antes", reportedFault: "Volvió", outOfWarranty: true, outOfWarrantyReason: "Cliente fiel" }), first = await claim(); assert.equal(await failure(claim()), "UNIQUE"); await w.move(first, "CANCELLED", { cancelReason: "Prueba" }, "Prueba"); assert.equal(await failure(claim()), "OK");
    });

    // ---- 2. Privacy ----
    const seed = async (label: string) => { marks[label] = markedValues(label, s.imeiCheckDigitValid); return seedPrivacyAccount(db, s, marks[label]!); };
    const A = await seed("A"), B = await seed("B"), C = await seed("C");
    const fresh = async (seeded: typeof A) => JSON.stringify(json({ costs: await db.serviceOrderCost.findMany({ where: { orderId: seeded.service.helped }, orderBy: { id: "asc" } }), lines: await db.saleLine.findMany({ where: { serviceCostId: { not: null }, sale: { userId: seeded.owner } }, orderBy: { id: "asc" } }) }));
    const personal = (label: string) => { const m = marks[label]!; return [m.fault, m.discount]; };
    /** An abandoned device that is now a used phone of the business. */
    const abandon = async (account: string, customerId: string | null, imei: string, fault: string) => {
      const made = (await service.create(account, { ...op(), type: "REPAIR", ...(customerId ? { customerId } : {}), device: { brandName: "Marca", modelName: "Modelo", imei }, reportedFault: fault, accessories: [], checklist: {}, unlock: { kind: "PIN", value: "739104" } } as never)).order; let version = made.version;
      const then = async (work: Promise<{ order: { version: number } }>) => { version = (await work).order.version; }, body = () => ({ ...op(), expectedVersion: version });
      await then(service.diagnose(account, made.id, body())); await then(service.quote(account, made.id, { ...body(), repairPrice: 5000n })); await then(service.approve(account, made.id, { ...body(), method: "CALL" })); await then(service.start(account, made.id, body())); await then(service.ready(account, made.id, body()));
      await db.$transaction(async tx => { await tx.$executeRaw`SET LOCAL session_replication_role = replica`; await tx.$executeRaw`UPDATE service_orders SET "createdAt" = "createdAt" - interval '91 days', "readyAt" = "readyAt" - interval '91 days' WHERE id = ${made.id}`; });
      await then(service.abandon(account, made.id, body())); await then(service.toStock(account, made.id, { ...body(), mode: "UNIT", newProduct: { name: "Equipo usado", price: 100000n } })); return made.id;
    };
    const rows = async (id: string) => { const order = await db.serviceOrder.findUniqueOrThrow({ where: { id } }), unit = await db.inventoryUnit.findUniqueOrThrow({ where: { id: order.stockUnitId! } }); return { order, unit }; };
    await check("Before: the note for the colleague, their name and the reason of the cut carry the marked data (the search has teeth)", async () => {
      for (const [label, seeded] of [["A", A], ["B", B], ["C", C]] as const) { const text = await fresh(seeded); for (const value of [...personal(label), marks[label]!.colleague]) assert.ok(text.includes(value), `${label} ${value}`); }
    });
    await check("«Anonimizar cliente»: the note and the reason go; the IMEI of an abandoned device stays, because it is stock of the business", async () => {
      const secret = "Nota de Zoila 77", imei = marks.B!.replacementImei.slice(0, 8) + "7777777", zoila = (await db.customer.create({ data: { ownerId: B.owner, fullName: "Zoila Prueba", phone: "3009998877" } })).id, gone = await abandon(B.owner, zoila, imei, secret);
      await makeCustomerPrivacyService(db).anonymize(B.owner, zoila, { confirmation: "ANONIMIZAR" }); assert.deepEqual(await findValues(db, ["Zoila", secret, "3009998877"]), []);
      const { order, unit } = await rows(gone); assert.deepEqual([order.deviceImei, unit.imei1, unit.status, order.status, order.unlockSecret], [imei, imei, "AVAILABLE", "ABANDONED", null]); assert.ok((await fresh(B)).includes(marks.B!.fault), "the other customers of the account stay");
    });
    await check("Closing the account: nothing personal in what is new, also the IMEI of the abandoned device; the same figures and the other accounts untouched", async () => {
      const imei = marks.A!.replacementImei.slice(0, 8) + "6666666", gone = await abandon(A.owner, A.customer, imei, marks.A!.fault), others = [await fresh(B), await fresh(C)];
      const figures = async () => json(await db.$queryRaw`SELECT (SELECT sum(amount) FROM service_order_costs WHERE "ownerId" = ${A.owner})::text AS costs, (SELECT sum("lineTotal") FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE s."userId" = ${A.owner})::text AS lines, (SELECT sum(stock) FROM inventory_items WHERE "userId" = ${A.owner})::text AS stock`), was = await figures();
      await requestAccountClosure(A.owner, { confirmOpenBalances: true } as never, db as never, async () => {});
      let turns = 0; while (turns < 300 && await runAccountClosureBatch({ list: async () => [], remove: async () => {} } as never, db as never)) turns++;
      assert.equal((await db.accountClosureJob.findUniqueOrThrow({ where: { userId: A.owner } })).phase, "COMPLETE"); const text = await fresh(A);
      for (const value of [...personal("A"), marks.A!.colleague]) assert.ok(!text.includes(value), value); assert.deepEqual(await findValues(db, [...personal("A"), marks.A!.name, marks.A!.colleague, imei]), []);
      const { order, unit } = await rows(gone); assert.notEqual(order.deviceImei, imei); assert.notEqual(unit.imei1, imei); assert.deepEqual(await figures(), was); assert.deepEqual([await fresh(B), await fresh(C)], others);
      assert.deepEqual((await preflight())[6], [clean]);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
