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
 * Voiding purchases and opening debts, F2c-5 (docs/purchases-contract.md, 6.5 and 19) on the real HTTP application and PostgreSQL with every
 * migration: an intact purchase goes back to what was before, every refusal of decision 1A, the cost rules, phones, idempotency, another
 * account, the race against a sale and the fingerprint of B-1.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-purchase-void-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("purchase_void_api").catch(error => { storage.server.close(); throw error; });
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
    const preview = (id: string) => ok("GET", `/purchases/${id}/void-preview`);
    /** Stock by bucket, cost and price of a variant, as the database has them. */
    const state = async (itemId: string) => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, include: { commercialTerms: true } });
      return { stock: i.stock, damaged: i.damagedStock, away: i.atSupplierStock, cost: i.commercialTerms?.referenceUnitCost?.toString() ?? null, price: i.commercialTerms?.unitSalePrice.toString() ?? null }; };
    const sellers = async (itemId: string) => (await ok("GET", `/inventory/variants/${itemId}/suppliers`)).suppliers.map((s: Json) => [s.purchases, s.last?.label ?? null, s.last?.unitCost ?? null]);
    const draft = async (itemId: string, quantity = 1) => { const created = await ok("POST", "/sales", op());
      return ok("PATCH", `/sales/${created.id}`, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity, unitDiscount: "0" }] }); };
    const confirm = (sale: Json, extra: object = {}) => call("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: sale.version, deliverImmediately: false, payments: [], ...extra });
    const sell = async (itemId: string, quantity = 1, extra: object = {}) => { const r = await confirm(await draft(itemId, quantity), extra); assert.equal(r.status, 200, r.text); return r.body.result ?? r.body; };
    const setCost = async (itemId: string, cost: string | null) => db.itemCommercialTerms.update({ where: { itemId }, data: { referenceUnitCost: cost === null ? null : BigInt(cost) } });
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

    await check("An intact purchase on credit: the preview tells it, and voiding it leaves stock, cost, «A quién le compro esto» and «Lo que debo» as before", async () => {
      const a = await variant(), b = await variant(4); await buy([line(a, 1, 9000)]);
      const before = [await state(a), await state(b), await sellers(a), await sellers(b), await debtTotal()], print = await fingerprint();
      const purchase = await buy([line(a, 5, 9500), line(b, 2, 12001)], { freight: "1001", payment: { paidAmount: "0", creditAmount: "72503" } });
      assert.notDeepEqual([await state(a), await sellers(a), await debtTotal()], [before[0], before[2], before[4]]);
      const p = await preview(purchase.id);
      assert.deepEqual([p.canVoid, p.version, p.blockers, p.appliedPayments, p.creditAmount], [true, 1, [], "0", "72503"]);
      assert.deepEqual(p.lines.map((l: Json) => [l.stockBefore, l.stockAfter, l.costAfter, l.outcome]), [[16, 11, "9000", "RESTORED"], [6, 4, "9000", "RESTORED"]]);
      assert.deepEqual((await ok("GET", `/purchases/${purchase.id}`)).status, "REGISTERED", "the preview changes nothing");
      const done = await ok("POST", `/purchases/${purchase.id}/void`, undo({ expectedRevision: p.revision }));
      assert.deepEqual([done.idempotent, done.purchase.status, done.purchase.voidReason, done.purchase.version, done.purchase.balance, typeof done.purchase.voidedAt], [false, "VOIDED", "La registré dos veces", 2, "0", "string"]);
      assert.deepEqual(done.purchase.lines.map((l: Json) => l.voided), p.lines.map((l: Json) => ({ stockBefore: l.stockBefore, stockAfter: l.stockAfter, costBefore: l.costBefore, costAfter: l.costAfter, outcome: l.outcome })), "done as shown");
      assert.deepEqual([await state(a), await state(b), await debtTotal()], [before[0], before[1], before[4]]);
      assert.deepEqual(await sellers(a), before[2]); assert.deepEqual(await sellers(b), [[0, null, null]], "still linked, with no purchase nor cost");
      assert.equal((await fingerprint()).deudaProveedores, print.deudaProveedores); assert.equal(await ledger(), 0);
      const out = await db.inventoryMovement.findMany({ where: { purchaseId: purchase.id, type: "OUT" } }); assert.equal(out.length, 2);
      assert.equal(out.reduce((t, m) => t + m.costTotal!, 0n), 72503n); assert.ok(out.every(m => m.reason === `Anulación de la compra ${purchase.label}`));
      // The history of the variant (Movimientos in its ficha) reads the entry and the exit of the purchase, with their cost as text.
      const history = (await ok("GET", `/inventory/items/${a}/movements`)).movements.filter((m: Json) => m.purchaseId === purchase.id);
      assert.deepEqual(history.map((m: Json) => [m.type, m.quantity, typeof m.costTotal, m.reason]), [["OUT", 5, "string", `Anulación de la compra ${purchase.label}`], ["IN", 5, "string", `Compra ${purchase.label}`]]);
      const list = async (status: string) => (await ok("GET", `/purchases?status=${status}`)).items.map((x: Json) => x.id);
      assert.deepEqual(await list("VOIDED"), [purchase.id]); assert.ok(!(await list("REGISTERED")).includes(purchase.id)); assert.ok((await list("all")).includes(purchase.id));
      await refused("POST", `/purchases/${purchase.id}/void`, undo(), 409, "PURCHASE_ALREADY_VOIDED"); assert.equal((await preview(purchase.id)).canVoid, false);
      const account_ = await ok("GET", `/suppliers/${sur}/payables`); assert.deepEqual(account_.movements.map((m: Json) => [m.kind, m.amount]), [["PURCHASE", "72503"], ["PURCHASE_VOIDED", "-72503"]]);
    });

    await check("A new product goes back to no cost and keeps its price; a purchase that entered at $0 is voided too", async () => {
      const item = await quick({ initialStock: 0 }), first = await buy([line(item, 3, 5000, { newSalePrice: "9000" })]);
      assert.deepEqual((await preview(first.id)).lines.map((l: Json) => [l.costBefore, l.costAfter]), [["5000", null]]);
      const done = await ok("POST", `/purchases/${first.id}/void`, undo()); assert.deepEqual([done.purchase.lines[0].voided.costAfter, await state(item)], [null, { stock: 0, damaged: 0, away: 0, cost: null, price: "9000" }]);
      const gift = await buy([line(item, 2, 0)]); assert.equal((await ok("POST", `/purchases/${gift.id}/void`, undo())).purchase.lines[0].voided.costAfter, null); assert.equal((await state(item)).cost, null);
    });

    await check("The rules of the cost: units of before sold, another purchase after, a cost edited (negative result) and a blank cost", async () => {
      const run = async (after: (item: string) => Promise<unknown>) => { const item = await variant(), p = await buy([line(item, 5, 9500)]); assert.equal((await state(item)).cost, "9167"); await after(item);
        const shown = (await preview(p.id)).lines[0], done = (await ok("POST", `/purchases/${p.id}/void`, undo())).purchase.lines[0].voided, s = await state(item);
        assert.deepEqual([shown.costAfter, shown.outcome, shown.stockAfter], [done.costAfter, done.outcome, done.stockAfter]); assert.equal(s.cost, done.costAfter); return [s.stock, s.cost, done.outcome]; };
      assert.deepEqual(await run(item => sell(item, 2)), [8, "8959", "AVERAGED"], "(13 × 9.167 − 47.500) ÷ 8");
      assert.deepEqual(await run(item => buy([line(item, 5, 10000)])), [15, "9333", "AVERAGED"], "as if only the later purchase had entered: 10 at 9.000 and 5 at 10.000");
      assert.deepEqual(await run(item => setCost(item, "1000")), [10, "1000", "KEPT_NEGATIVE"]);
      assert.deepEqual(await run(item => setCost(item, null)), [10, null, "KEPT_BLANK"]);
    });

    await check("Damaged units and units at the supplier are still in stock: the exits take the available ones first", async () => {
      const item = await variant(0), p = await buy([line(item, 6, 1000)]); await bucket(item, "DAMAGE", 4); await bucket(item, "SEND_TO_SUPPLIER", 1);
      const mixed = await state(item); assert.deepEqual([mixed.stock, mixed.damaged, mixed.away], [2, 3, 1]);
      await ok("POST", `/purchases/${p.id}/void`, undo()); assert.deepEqual(await state(item), { stock: 0, damaged: 0, away: 0, cost: "9000", price: "20000" });
      assert.deepEqual((await db.inventoryMovement.findMany({ where: { purchaseId: p.id, type: "OUT" } })).map(m => [m.bucket, m.quantity, m.previousStock, m.resultingStock]).sort(), [["AT_SUPPLIER", 1, 1, 0], ["AVAILABLE", 2, 2, 0], ["DAMAGED", 3, 3, 0]]);
    });

    await check("Refused with units sold: it says how many and of which line, and nothing moves, not even the other line; a written-off unit is told apart", async () => {
      const item = await variant(0), whole = await variant(), p = await buy([line(whole, 2, 9000), line(item, 10, 9500)]); await sell(item, 3);
      const before = [await state(item), await state(whole)], shown = await preview(p.id);
      assert.deepEqual([shown.canVoid, shown.blockers.map((x: Json) => x.message)], [false, ["Ya vendiste 3 de las 10 unidades de Cargador."]]);
      const answer = await refused("POST", `/purchases/${p.id}/void`, undo(), 409, "PURCHASE_STOCK_GONE");
      assert.deepEqual(answer.details.lines.map((l: Json) => [l.itemId, l.missing, l.message]), [[item, 3, "Ya vendiste 3 de las 10 unidades de Cargador."]]);
      assert.deepEqual([await state(item), await state(whole)], before); assert.equal((await ok("GET", `/purchases/${p.id}`)).status, "REGISTERED");
      const lost = await variant(0), q = await buy([line(lost, 2, 9500)]); await bucket(lost, "DAMAGE", 1); await bucket(lost, "WRITE_OFF", 1);
      assert.deepEqual((await preview(q.id)).blockers.map((x: Json) => x.message), ["Ya no está en existencias 1 de las 2 unidades de Cargador."]);
    });

    await check("Phones with IMEI: intact they leave the inventory, each with its exit and its event; sold, reserved, damaged or sent, it is refused", async () => {
      const phone = await quick({ price: "700000", initialStock: 0 }, { kind: "UNIT", name: "Galaxy A15" }), units = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ imei1: imei(from + i) }));
      const p = await buy([line(phone, 3, 330000, { units: units(1, 3) })], { freight: "10000" });
      const done = (await ok("POST", `/purchases/${p.id}/void`, undo())).purchase; assert.deepEqual(done.lines[0].units.map((u: Json) => u.status), ["WRITTEN_OFF", "WRITTEN_OFF", "WRITTEN_OFF"]);
      assert.deepEqual([(await state(phone)).stock, (await state(phone)).cost], [0, null]);
      const ids = done.lines[0].units.map((u: Json) => u.unitId);
      assert.deepEqual((await db.inventoryUnitEvent.findMany({ where: { unitId: { in: ids }, action: "PURCHASE_VOIDED" } })).map(e => [e.fromStatus, e.toStatus]), Array(3).fill(["AVAILABLE", "WRITTEN_OFF"]));
      assert.deepEqual((await db.inventoryMovement.findMany({ where: { purchaseId: p.id, type: "OUT" } })).map(m => m.costTotal).sort(), [333333n, 333333n, 333334n]);
      await refused("POST", "/purchases", { ...op(), supplierId: sur, purchasedOn: today, payment: { method: "CASH" }, lines: [line(phone, 1, 1, { units: units(1, 1) })] }, 409, "IMEI_TAKEN");
      const q = await buy([line(phone, 3, 300000, { units: units(10, 3) })]), [u1, u2] = q.lines[0].units.map((u: Json) => u.unitId);
      const sale = await sell(phone, 1, { units: [{ inventoryItemId: phone, unitIds: [u1] }] });
      const taken = (await preview(q.id)).blockers; assert.equal(taken.length, 1); assert.match(taken[0].message, new RegExp(`^Galaxy A15: el ${imei(10)} `)); observations.apartado = taken[0].message;
      await ok("POST", `/sales/${sale.id}/deliver`, { ...op(), expectedVersion: sale.version, payments: [{ method: "CASH", amount: "700000" }] });
      const answer = await refused("POST", `/purchases/${q.id}/void`, undo(), 409, "PURCHASE_STOCK_GONE"); assert.equal(answer.details.lines[0].message, `Galaxy A15: el ${imei(10)} ya se vendió.`);
      await bucket(phone, "DAMAGE", 1, { unitIds: [u2] }); assert.match((await preview(q.id)).blockers[0].message, /ya se vendió; el \d+ está averiado\.$/);
      await bucket(phone, "SEND_TO_SUPPLIER", 1, { unitIds: [u2] }); assert.match((await preview(q.id)).blockers[0].message, /está donde el proveedor\.$/);
      const rest = await buy([line(phone, 1, 300000, { units: units(20, 1) })]); await ok("POST", `/purchases/${rest.id}/void`, undo()); assert.equal((await state(phone)).stock, 1, "only its own phone leaves");
      assert.equal(await ledger(), 0);
    });

    await check("With abonos it is refused until they are reversed, also with an inactive supplier; the panel's old preview and an old version are refused", async () => {
      const item = await variant(), p = await buy([line(item, 1, 50000)], { payment: { paidAmount: "0", creditAmount: "50000" } });
      const paid = (await ok("POST", `/suppliers/${sur}/payments`, { ...op(), amount: "20000", method: "CASH", purchaseId: p.id })).payment.id;
      const shown = await preview(p.id); assert.deepEqual([shown.canVoid, shown.appliedPayments], [false, "20000"]);
      assert.deepEqual((await refused("POST", `/purchases/${p.id}/void`, undo(), 409, "PURCHASE_HAS_PAYMENTS")).details, { supplierId: sur, appliedPayments: "20000" });
      await ok("POST", `/suppliers/${sur}/payments/${paid}/reverse`, { ...op(), reason: "Era de otra compra" });
      const revision = (await preview(p.id)).revision; await buy([line(item, 1, 9000)]);
      await refused("POST", `/purchases/${p.id}/void`, undo({ expectedRevision: revision }), 409, "VOID_PREVIEW_CHANGED");
      await refused("POST", `/purchases/${p.id}/void`, undo({ expectedVersion: 7 }), 409, "VERSION_CONFLICT");
      for (const reason of ["", "  x ", "x".repeat(301)]) await refused("POST", `/purchases/${p.id}/void`, undo({ reason }), 400, "INVALID_VOID_INPUT");
      const { version } = await ok("GET", `/suppliers/${sur}`).then(r => r.supplier ?? r); await ok("POST", `/suppliers/${sur}/deactivate`, { ...op(), expectedVersion: version });
      await ok("POST", `/purchases/${p.id}/void`, undo()); assert.equal(await debtTotal(), "0"); await ok("POST", `/suppliers/${sur}/reactivate`, { ...op(), expectedVersion: version + 1 });
    });

    await check("Idempotency: the same key voids once, also at the same time; with another reason it is a conflict; the receipts carry no personal text", async () => {
      const item = await variant(), p = await buy([line(item, 4, 9500)]), url = `/purchases/${p.id}/void`, body = undo({ reason: "Motivo personal" });
      const both = await Promise.all([ok("POST", url, body), ok("POST", url, { ...body, requestId: randomUUID() })]);
      assert.deepEqual([both.map(r => r.idempotent).sort(), both.map(r => r.purchase.status), (await state(item)).stock], [[false, true], ["VOIDED", "VOIDED"], 10]);
      await refused("POST", url, { ...body, reason: "Otro motivo" }, 409, "IDEMPOTENCY_CONFLICT");
      const q = await buy([line(item, 1, 1)]), race = await Promise.all([call("POST", `/purchases/${q.id}/void`, undo()), call("POST", `/purchases/${q.id}/void`, undo())]);
      assert.deepEqual(race.map(r => r.body.error ?? r.status).sort(), [201, "PURCHASE_ALREADY_VOIDED"]);
      const receipts = JSON.stringify(await db.purchaseOperation.findMany()); for (const text of ["personal", "Distribuidora", "dos veces"]) assert.ok(!receipts.includes(text), text);
    });

    await check("A sale in draft keeps its price and is confirmed with the cost that the void leaves", async () => {
      const item = await variant(), p = await buy([line(item, 5, 9500)]), sale = await draft(item); await ok("POST", `/purchases/${p.id}/void`, undo());
      const r = await confirm(sale); assert.equal(r.status, 200, r.text); assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: sale.id } })).unitCost, 9000n);
    });

    await check("Voiding while the same variant is sold: one or the other, never negative stock nor a deadlock", async () => {
      const started = Date.now(), won = { anuladas: 0, vendidas: 0 };
      for (let round = 0; round < 12; round += 1) {
        const item = await variant(0), p = await buy([line(item, 2, 9500)]), sale = await draft(item, 1);
        const [voided, sold] = await Promise.all(round % 2 ? [call("POST", `/purchases/${p.id}/void`, undo()), confirm(sale)] : [confirm(sale), call("POST", `/purchases/${p.id}/void`, undo())].reverse() as [ReturnType<typeof call>, ReturnType<typeof call>]);
        const s = await state(item), sellsWon = sold!.status === 200;
        assert.deepEqual([voided!.status, sellsWon ? voided!.body.error : sold!.status], sellsWon ? [409, "PURCHASE_STOCK_GONE"] : [201, 409], `${voided!.text} ${sold!.text}`);
        assert.equal(s.stock, sellsWon ? 1 : 0); won[sellsWon ? "vendidas" : "anuladas"] += 1;
      }
      assert.equal(await ledger(), 0); observations.carrera = { ...won, ms: Date.now() - started };
    });

    await check("An opening debt: voided with a reason and out of «Lo que debo»; with abonos it is refused until they are reversed; twice and idempotent", async () => {
      const before = await debtTotal(), create = async (amount: string) => (await ok("POST", `/suppliers/${sur}/opening-debts`, { ...op(), amount })).openingDebt, url = (id: string) => `/suppliers/${sur}/opening-debts/${id}/void`;
      const free = await create("40000"), body = { ...op(), reason: "Escribí un cero de más" }; await refused("POST", url(free.id), { ...op(), reason: "x" }, 400, "INVALID_VOID_INPUT");
      const done = await ok("POST", url(free.id), body); assert.deepEqual([done.openingDebt.status, done.openingDebt.voidReason, done.openingDebt.balance, done.supplier.debt, await debtTotal()], ["VOIDED", "Escribí un cero de más", "0", before, before]);
      assert.equal((await ok("POST", url(free.id), body)).idempotent, true); await refused("POST", url(free.id), { ...op(), reason: "Otra vez" }, 409, "OPENING_DEBT_ALREADY_VOIDED");
      const paid = await create("30000"), abono = (await ok("POST", `/suppliers/${sur}/payments`, { ...op(), amount: "10000", method: "CASH", openingDebtId: paid.id })).payment.id;
      assert.equal((await refused("POST", url(paid.id), { ...op(), reason: "Con abonos" }, 409, "OPENING_DEBT_HAS_PAYMENTS")).details.appliedPayments, "10000");
      await ok("POST", `/suppliers/${sur}/payments/${abono}/reverse`, { ...op(), reason: "Para anular" }); await ok("POST", url(paid.id), { ...op(), reason: "Ahora sí" });
      const a = await ok("GET", `/suppliers/${sur}/payables`); assert.deepEqual([a.debt, a.openingDebts.map((d: Json) => d.status)], [before, ["VOIDED", "VOIDED"]]);
      await refused("POST", url(randomUUID()), { ...op(), reason: "No existe" }, 404, "OPENING_DEBT_NOT_FOUND");
    });

    await check("Another account sees nothing and voids nothing", async () => {
      const item = await variant(), p = await buy([line(item, 1, 9000)]), debt = (await ok("POST", `/suppliers/${sur}/opening-debts`, { ...op(), amount: "5000" })).openingDebt.id;
      await refused("GET", `/purchases/${p.id}/void-preview`, undefined, 404, "PURCHASE_NOT_FOUND", other); await refused("POST", `/purchases/${p.id}/void`, undo(), 404, "PURCHASE_NOT_FOUND", other);
      await refused("POST", `/suppliers/${sur}/opening-debts/${debt}/void`, { ...op(), reason: "Ajeno" }, 404, "SUPPLIER_NOT_FOUND", other); await refused("POST", `/suppliers/${norte}/opening-debts/${debt}/void`, { ...op(), reason: "Ajeno" }, 404, "OPENING_DEBT_NOT_FOUND", other);
      assert.deepEqual([(await ok("GET", `/purchases/${p.id}`)).status, await debtTotal()], ["REGISTERED", "5000"]);
    });

    await check("The fingerprint of B-1 agrees with «Lo que debo», and every ledger adds up", async () => {
      await buy([line(await variant(), 1, 8000)], { payment: { paidAmount: "0", creditAmount: "8000" } });
      const total = BigInt(await debtTotal()); assert.equal(total, 13000n); assert.equal((await fingerprint()).deudaProveedores, String(total)); assert.equal(await ledger(), 0);
    });

    for (const name of passed) console.log(`PASS ${name}`);
    console.log(JSON.stringify({ observations }));
    console.log(`${passed.length} passed, 0 failed`);
  } finally {
    api?.close(); storage.server.close(); await disconnect(); await close();
  }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
