import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * F2c-5b (docs/purchases-contract.md, 21) on the real HTTP application and PostgreSQL with every migration: the IMEI and the serial of a voided
 * purchase can be registered again by every path, as a new unit; a unit in any other state still takes them; two at once, the search, the closure
 * of the account, another account and the fingerprint of B-1.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-release-imei-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("release_imei_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    const { FINGERPRINT_SQL } = await import(pathToFileURL(path.resolve("../scripts/respaldo/comun.mjs")).href) as { FINGERPRINT_SQL: string };
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      return { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, url: string, body?: object, who = owner): Promise<{ status: number; body: Json; text: string }> => {
      const response = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
    };
    const ok = async (method: string, url: string, body?: object, who = owner) => {
      const answer = await call(method, url, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${method} ${url} ${answer.status} ${answer.text}`);
      return answer.body?.result ?? answer.body;
    };
    const refused = async (method: string, url: string, body: object | undefined, status: number, code: string, who = owner) => {
      const answer = await call(method, url, body, who); assert.deepEqual([answer.status, answer.body?.error], [status, code], `${url} ${answer.text}`);
      assert.ok(/ /.test(answer.body.message) && !/[A-Z]{2,}_[A-Z]/.test(answer.body.message), `a sentence in Spanish: ${answer.text}`); return answer.body;
    };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const day = (offset = 0) => new Date(Date.now() - 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10), today = day();
    const quick = async (data: object, product: object = {}, who = owner) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name: "Cargador", ...product }, variants: [{ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [], ...data }] }, who)).result.variantIds[0] as string;
    const variant = (stock = 10) => quick({ price: "20000", cost: "9000", initialStock: stock });
    const line = (itemId: string, quantity: number, unitCost: number, extra: object = {}) => ({ itemId, quantity, unitCost: String(unitCost), ...extra });
    const buy = async (lines: object[], extra: object = {}, who = owner) => (await ok("POST", "/purchases", { ...op(), supplierId: who === owner ? sur : norte, purchasedOn: today, payment: { method: "CASH" }, lines, ...extra }, who)).purchase as Json;
    const undo = (extra: object = {}) => ({ ...op(), expectedVersion: 1, reason: "La registré dos veces", ...extra });
    /** Stock by bucket, cost and price of a variant, as the database has them. */
    const state = async (itemId: string) => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: { commercialTerms: true } });
      return { stock: i.stock, damaged: i.damagedStock, away: i.atSupplierStock, cost: i.commercialTerms?.referenceUnitCost?.toString() ?? null, price: i.commercialTerms?.unitSalePrice.toString() ?? null }; };
    const draft = async (itemId: string, quantity = 1) => { const created = await ok("POST", "/sales", op());
      return ok("PATCH", `/sales/${created.id}`, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity, unitDiscount: "0" }] }); };
    const confirm = (sale: Json, extra: object = {}) => call("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: sale.version, deliverImmediately: false, payments: [], ...extra });
    const sell = async (itemId: string, quantity = 1, extra: object = {}) => { const r = await confirm(await draft(itemId, quantity), extra); assert.equal(r.status, 200, r.text); return r.body.result ?? r.body; };
    const bucket = (itemId: string, action: string, quantity: number, extra: object = {}) => ok("POST", `/inventory/variants/${itemId}/buckets`, { ...op(), action, quantity, reason: "Llegó golpeado", ...extra });
    /** The three buckets of every variant are what their movements say. */
    const ledger = async () => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM inventory_items i WHERE i.stock < 0 OR i."damagedStock" < 0 OR i."atSupplierStock" < 0
      OR i.stock <> COALESCE((SELECT sum(m.delta) FROM inventory_movements m WHERE m."itemId" = i.id AND m.bucket = 'AVAILABLE'), 0)`)[0]!.n;
    const debtTotal = async (who = owner) => (await ok("GET", "/payables", undefined, who)).total as string;
    const fingerprint = async () => {
      const [{ schema }] = await db.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
      const sql = FINGERPRINT_SQL.replaceAll("public.", `"${schema}".`).replaceAll("'public'::regnamespace", `'"${schema}"'::regnamespace`);
      const [row] = await db.$queryRawUnsafe<{ json_build_object: string }[]>(sql);
      return JSON.parse(row!.json_build_object) as Record<string, string>;
    };
    const imei = (n: number) => { const base = `35693803${String(n).padStart(6, "0")}`; let sum = 0; for (const [i, c] of [...base].entries()) { let d = Number(c); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; } return base + String((10 - sum % 10) % 10); };
    const sur = (await ok("POST", "/suppliers", { ...op(), name: "Distribuidora Sur" })).supplier.id as string;
    const norte = (await ok("POST", "/suppliers", { ...op(), name: "Ajeno" }, other)).supplier.id as string;

    const phone = (name: string, who = owner) => quick({ price: "700000", initialStock: 0 }, { kind: "UNIT", name }, who);
    const body = (item: string, units: object[]) => ({ ...op(), supplierId: sur, purchasedOn: today, payment: { method: "CASH" }, lines: [line(item, units.length, 300000, { units })] });
    const voided = async (item: string, units: object[]) => { const p = await buy([line(item, units.length, 330000, { units })]); return (await ok("POST", `/purchases/${p.id}/void`, undo())).purchase as Json; };
    const unitsOf = (value: string) => db.inventoryUnit.findMany({ where: { ownerId: owner.id, OR: [{ imei1: value }, { imei2: value }] }, orderBy: { createdAt: "asc" }, include: { events: { orderBy: { unitVersion: "asc" } } } });
    const lookup = async (value: string, who = owner) => (await ok("GET", `/inventory/units/lookup?q=${value}`, undefined, who)).unit as Json;

    await check("A purchase of 2 phones is voided and the same IMEI enter in a new one: new units, and the voided ones keep their IMEI, events and purchase", async () => {
      const item = await phone("Galaxy A15"), units = [{ imei1: imei(1), imei2: imei(2), serial: "SN-1" }, { imei1: imei(3) }], old = await voided(item, units);
      const before = await unitsOf(imei(1)), detailBefore = await ok("GET", `/purchases/${old.id}`); assert.equal((await lookup(imei(1))).status, "WRITTEN_OFF"); assert.equal(before[0]!.identityReleasedAt, null);
      const again = await buy([line(item, 2, 300000, { units })]); assert.deepEqual(again.lines[0].units.map((u: Json) => [u.imei1, u.imei2, u.serial, u.status]), [[imei(1), imei(2), "SN-1", "AVAILABLE"], [imei(3), null, null, "AVAILABLE"]]);
      const rows = await unitsOf(imei(1)); assert.deepEqual(rows.map(u => [u.status, u.imei2, u.serial, u.version, u.identityReleasedAt !== null]), [["WRITTEN_OFF", imei(2), "SN-1", 2, true], ["AVAILABLE", imei(2), "SN-1", 1, false]]);
      assert.deepEqual(rows[0]!.events, before[0]!.events, "its history does not change"); assert.deepEqual(rows[0]!.events.map(e => e.action), ["RECEIVED", "PURCHASE_VOIDED"]);
      assert.deepEqual(await ok("GET", `/purchases/${old.id}`), detailBefore, "the voided purchase looks the same"); assert.deepEqual([(await state(item)).stock, await ledger()], [2, 0]);
    });

    await check("The search by IMEI or serial goes to the phone of today, and says which voided purchases it was in", async () => {
      const other = await phone("Galaxy A25"), units = [{ imei1: imei(10), serial: "SN-10" }], first = await voided(await phone("Galaxy A15 azul"), units), only = await lookup(imei(10));
      assert.deepEqual([only.status, only.voidedPurchases], ["WRITTEN_OFF", [{ id: first.id, label: first.label }]]);
      const second = await voided(other, units), live = await buy([line(other, 1, 300000, { units })]), id = live.lines[0].units[0].unitId;
      for (const q of [imei(10), "SN-10"]) { const found = await lookup(q); assert.deepEqual([found.id, found.status, found.voidedPurchases.map((p: Json) => p.label)], [id, "AVAILABLE", [first.label, second.label]]);
        const { exact } = await ok("GET", `/inventory/search?q=${q}&limit=5`); assert.deepEqual([exact.unitId, exact.variantId, exact.unitStatus], [id, other, "AVAILABLE"]); }
      assert.deepEqual((await lookup(imei(1))).voidedPurchases.length, 1); const plain = await buy([line(other, 1, 1, { units: [{ imei1: imei(11) }] })]); assert.deepEqual([(await lookup(imei(11))).voidedPurchases, plain.status], [[], "REGISTERED"]);
    });

    await check("By every path: «Registrar equipos», «Convertir a por unidad», the return of an old sale and an abandoned phone of the workshop", async () => {
      const units = [20, 21, 22, 23].map(n => ({ imei1: imei(n), serial: `SN-${n}` })), source = await phone("Moto G"); await voided(source, units);
      const received = await ok("POST", `/inventory/variants/${source}/units`, { ...op(), units: [units[0]] }); assert.equal((received.result ?? received).units[0].status, "AVAILABLE");
      const wrong = imei(24).slice(0, 14) + String((Number(imei(24)[14]) + 1) % 10); await voided(source, [{ imei1: wrong }]); const again = { ...op(), units: [{ imei1: wrong }] };
      const warned = [await ok("POST", `/inventory/variants/${source}/units`, again), await ok("POST", `/inventory/variants/${source}/units`, again)]; for (const r of warned) { const answer = r.result ?? r; assert.deepEqual([answer.warnings, answer.units[0].status], [[{ imei: wrong, code: "IMEI_CHECK_DIGIT" }], "AVAILABLE"], "the receipt points to the new phone"); }
      const boxed = await variant(2), sale = await sell(boxed, 1); await ok("POST", `/sales/${sale.id}/deliver`, { ...op(), expectedVersion: sale.version, payments: [{ method: "CASH", amount: "20000" }] });
      const reference = await db.inventoryItem.findUniqueOrThrow({ where: { id: boxed }, include: { product: true } });
      await ok("POST", `/inventory/products/${reference.productId}/convert`, { ...op(), expectedVersion: reference.product.version, kind: "UNIT", variants: [{ itemId: boxed, expectedStockVersion: reference.stockVersion, units: [units[1]] }] });
      const sold = await ok("GET", `/sales/${sale.id}`), saved = sold.sale ?? sold;
      await ok("POST", `/sales/${sale.id}/returns`, { ...op(), expectedVersion: saved.version, reason: "No le gustó", refundNow: { method: "CASH" }, lines: [{ saleLineId: saved.lines[0].id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0, units: [{ newUnit: { ...units[2] }, disposition: "RESELLABLE" }] }] });
      const { stockOptions } = await import("../services/service-order-stock.js"), device = (n: number) => db.$transaction(tx => stockOptions(tx, { ownerId: owner.id, warrantyClaimId: null, deviceImei: imei(n), deviceSerial: `SN-${n}` } as never, { q: "", kind: "UNIT" }));
      assert.equal((await device(23)).known, null, "the workshop does not take the voided one for its own"); assert.ok((await device(20)).known, "but the live one, yes");
      for (const n of [20, 21, 22]) assert.deepEqual((await unitsOf(imei(n))).map(u => u.status), ["WRITTEN_OFF", "AVAILABLE"], String(n)); assert.equal(await ledger(), 0);
    });

    await check("In any other state it is still taken: available, reserved, sold, damaged, at the supplier and written off for another reason, also in the other slot and by serial", async () => {
      const item = await phone("Redmi 13"), p = await buy([line(item, 6, 300000, { units: [30, 31, 32, 33, 34, 35].map(n => ({ imei1: imei(n), serial: `SN-${n}` })) })]), id = p.lines[0].units.map((u: Json) => u.unitId);
      await sell(item, 1, { units: [{ inventoryItemId: item, unitIds: [id[1]] }] }); const sold = await sell(item, 1, { units: [{ inventoryItemId: item, unitIds: [id[2]] }] }); await ok("POST", `/sales/${sold.id}/deliver`, { ...op(), expectedVersion: sold.version, payments: [{ method: "CASH", amount: "700000" }] });
      await bucket(item, "DAMAGE", 3, { unitIds: [id[3], id[4], id[5]] }); await bucket(item, "SEND_TO_SUPPLIER", 1, { unitIds: [id[4]] }); await bucket(item, "WRITE_OFF", 1, { unitIds: [id[5]] });
      assert.deepEqual((await db.inventoryUnit.findMany({ where: { itemId: item }, orderBy: { imei1: "asc" } })).map(u => u.status), ["AVAILABLE", "RESERVED", "SOLD", "DAMAGED", "AT_SUPPLIER", "WRITTEN_OFF"]);
      const count = await db.inventoryUnit.count(); for (const n of [30, 31, 32, 33, 34, 35]) {
        for (const units of [[{ imei1: imei(n) }], [{ imei1: imei(900 + n), imei2: imei(n) }]]) { const r = await refused("POST", "/purchases", body(item, units), 409, "IMEI_TAKEN"); assert.equal(r.details.imei, imei(n)); }
        await refused("POST", "/purchases", body(item, [{ imei1: imei(900 + n), serial: `SN-${n}` }]), 409, "SERIAL_TAKEN"); await refused("POST", `/inventory/variants/${item}/units`, { ...op(), units: [{ imei1: imei(n) }] }, 409, "IMEI_TAKEN"); }
      // Voided and registered again: the new one takes it. A mix of a free one and a taken one frees nothing.
      await refused("POST", "/purchases", body(item, [{ imei1: imei(1) }]), 409, "IMEI_TAKEN"); await refused("POST", "/purchases", body(item, [{ imei1: imei(23) }, { imei1: imei(30) }]), 409, "IMEI_TAKEN");
      assert.deepEqual([await db.inventoryUnit.count(), (await unitsOf(imei(23)))[0]!.identityReleasedAt], [count, null]);
      // The database says the same without the check of the API.
      const raw = (columns: { imei1: string; imei2?: string; serial?: string }) => db.inventoryUnit.create({ data: { ownerId: owner.id, itemId: item, condition: "NEW", ...columns } });
      await assert.rejects(raw({ imei1: imei(35) }), /IMEI_TAKEN|Unique/); await assert.rejects(raw({ imei1: imei(940), imei2: imei(32) }), /IMEI_TAKEN|Unique/); await assert.rejects(raw({ imei1: imei(941), serial: "SN-33" }), /Unique/);
    });

    await check("Two purchases at once with the same freed IMEI: only one gets it, 8 rounds without a deadlock", async () => {
      const item = await phone("Honor X6"), started = Date.now();
      for (let round = 0; round < 8; round += 1) { const units = [{ imei1: imei(100 + round) }]; await voided(item, units);
        const race = await Promise.all([call("POST", "/purchases", body(item, units)), call("POST", "/purchases", body(item, units))]); assert.deepEqual(race.map(r => r.body.error ?? r.status).sort(), [201, "IMEI_TAKEN"], race.map(r => r.text).join(" "));
        assert.equal((await unitsOf(imei(100 + round))).filter(u => u.identityReleasedAt === null).length, 1); }
      assert.deepEqual([(await state(item)).stock, await ledger()], [8, 0]); observations.carreraMs = Date.now() - started;
    });

    await check("Another account registers the same IMEI, as today, and sees nothing of this one", async () => {
      const theirs = await phone("Galaxy A15", other); assert.equal(await lookup(imei(1), other), null); await buy([line(theirs, 1, 300000, { units: [{ imei1: imei(1) }, ] })], {}, other);
      const found = await lookup(imei(1), other); assert.deepEqual([found.status, found.voidedPurchases], ["AVAILABLE", []]); assert.equal((await lookup(imei(1))).voidedPurchases.length, 1);
      await voided(await phone("Libre"), [{ imei1: imei(60) }]); await buy([line(theirs, 1, 300000, { units: [{ imei1: imei(60) }] })], {}, other); assert.equal((await unitsOf(imei(60)))[0]!.identityReleasedAt, null, "another account frees nothing here");
    });

    await check("The fingerprint of B-1 agrees, and the closure makes both units anonymous, each with its own code", async () => {
      const pair = (await unitsOf(imei(1))).map(u => u.id), figures = await fingerprint(), units = await db.inventoryUnit.count(); assert.equal(await ledger(), 0);
      assert.deepEqual([figures.compras, figures.deudaProveedores], [String(await db.purchase.count()), "0"], "a voided purchase counts as one, and owes nothing");
      await db.$executeRaw`UPDATE users SET "closedAt" = now() WHERE id = ${owner.id}`; const { runAccountPrivacyBatch } = await import("../services/privacy-cleanup.js");
      for (let batch = 0; ; batch += 1) { assert.ok(batch < 200, "it ends"); if (await db.$transaction(tx => runAccountPrivacyBatch(tx, owner.id), { timeout: 60000 }) === 0) break; }
      const after = await db.inventoryUnit.findMany({ where: { id: { in: pair } }, orderBy: { createdAt: "asc" } }); assert.equal(after.length, 2);
      assert.ok(after.every(u => /^00\d{14}$/.test(u.imei1) && /^00\d{14}$/.test(u.imei2!) && u.serial!.startsWith("ANON-"))); assert.equal(new Set(after.flatMap(u => [u.imei1, u.imei2])).size, 4); assert.deepEqual(after.map(u => u.identityReleasedAt !== null), [true, false]);
      assert.equal(await db.inventoryUnit.count({ where: { ownerId: owner.id, imei1: { startsWith: "3569" } } }), 0); assert.equal(await db.inventoryUnit.count({ where: { ownerId: other.id, imei1: imei(1) } }), 1); assert.equal(await db.inventoryUnit.count(), units);
      // The closure deletes the receipts of idempotency (S-3); nothing else changes.
      const kept = (value: unknown) => JSON.stringify(value, (key, v) => /operations?$|receipts?$/i.test(key) ? undefined : v); assert.equal(kept(await fingerprint()), kept(figures), "the closure does not change a figure");
    });

    for (const name of passed) console.log(`PASS ${name}`);
    console.log(JSON.stringify({ observations }));
    console.log(`${passed.length} passed, 0 failed`);
  } finally {
    api?.close(); storage.server.close(); await disconnect(); await close();
  }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
