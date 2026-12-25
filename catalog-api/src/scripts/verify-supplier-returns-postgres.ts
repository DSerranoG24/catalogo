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
 * F2c-7 (docs/purchases-contract.md, 23) on the real HTTP application and PostgreSQL with every migration: returns to the supplier on credit and
 * with a refund, the credit in favour, the average, the reversal, the phones, what was at the supplier, idempotency, two at once, another
 * account, the closure, the fingerprint of B-1, and the own cost of each phone in Ventas (decision 3A).
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-supplier-returns-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("supplier_returns_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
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
    const supplier = async (name: string, who = owner) => (await ok("POST", "/suppliers", { ...op(), name }, who)).supplier.id as string;
    const sur = await supplier("Distribuidora Sur"), norte = await supplier("Ajeno", other);
    const fiado = (total: number, dueDate?: string) => ({ payment: { paidAmount: "0", creditAmount: String(total), ...(dueDate ? { dueDate } : {}) } });
    const phone = (name: string, extra: object = {}) => quick({ price: "700000", initialStock: 0, ...extra }, { kind: "UNIT", name });
    const giveBody = (purchaseId: string, lines: object[], extra: object = {}) => ({ ...op(), purchaseId, lines, settlement: "CREDIT", reason: "Llegó defectuoso", ...extra });
    const cashBack = { settlement: "REFUND", refund: { method: "CASH" } };
    const give = async (purchaseId: string, lines: object[], extra: object = {}) => (await ok("POST", "/supplier-returns", giveBody(purchaseId, lines, extra))).supplierReturn as Json;
    const back = (r: Json, extra: object = {}) => ({ ...op(), expectedVersion: r.version, reason: "Era otro producto", ...extra });
    const reverse = async (r: Json) => (await ok("POST", `/supplier-returns/${r.id}/reverse`, back(r))).supplierReturn as Json;
    const account2 = async (id: string) => { const s = await ok("GET", `/suppliers/${id}/payables`); return [s.debt, s.credit.balance] as [string, string]; };
    const home = (who = owner): Promise<Json> => ok("GET", "/dashboard/summary?days=7", undefined, who);
    const from = async (name: string) => supplier(name);

    await check("On credit with debt: 3 of 10 at their cost with freight lower the debt; the average is undone; nothing changes in what was invested", async () => {
      const item = await quick({ price: "20000", cost: "9000", initialStock: 10 }), who = await from("Con deuda");
      // 10 x 12.000 + 5.000 of freight = 125.000: 12.500 each. Average of 20: (90.000 + 125.000) / 20 = 10.750.
      const p = await buy([line(item, 10, 12000)], { supplierId: who, freight: "5000", ...fiado(125000) }); assert.equal((await state(item)).cost, "10750"); const before = await home();
      const asked = { purchaseId: p.id, lines: [{ itemId: item, available: 3 }], settlement: "CREDIT" }, preview = await ok("POST", "/supplier-returns/preview", asked);
      assert.deepEqual([preview.value, preview.debtBefore, preview.debtAfter, preview.toCredit, preview.lines[0].costBefore, preview.lines[0].costAfter, preview.lines[0].outcome], ["37500", "125000", "87500", "0", "10750", "10441", "AVERAGED"]);
      assert.deepEqual(await account2(who), ["125000", "0"], "the preview writes nothing");
      const r = await give(p.id, [{ itemId: item, available: 3 }], { expectedRevision: preview.revision });
      // (20 x 10.750 - 37.500) / 17 = 10.441,2.
      assert.deepEqual([r.label, r.status, r.value, r.amount, r.applied.total, r.toCredit, r.applied.documents[0].label], ["DP-0001", "REGISTERED", "37500", "37500", "37500", "0", p.label]);
      assert.deepEqual(await state(item), { stock: 17, damaged: 0, away: 0, cost: "10441", price: "20000" }); assert.deepEqual(await account2(who), ["87500", "0"]);
      const detail = await ok("GET", `/purchases/${p.id}`), shown = detail.purchase ?? detail; assert.deepEqual([shown.balance, shown.paidWithCredit, shown.lines[0].returned, shown.returns.map((x: Json) => [x.label, x.units])], ["87500", "37500", 3, [["DP-0001", 3]]]);
      const now = await home(); assert.deepEqual([now.purchases.invested, now.purchases.paid, now.purchases.returned], [before.purchases.invested, before.purchases.paid, { total: "37500", credited: "37500", refunded: "0", returnsCount: 1 }]); assert.deepEqual([now.period, now.month], [before.period, before.month], "not in the profit");
      assert.equal(BigInt(before.payables.balance) - BigInt(now.payables.balance), 37500n);
      const { movements } = await ok("GET", `/inventory/items/${item}/movements`), out = movements[0]; assert.deepEqual([out.origin, out.type, out.quantity, out.costTotal, out.supplierReturnId], ["SUPPLIER_RETURN", "OUT", 3, "37500", r.id]);
      await refused("POST", `/purchases/${p.id}/void`, undo(), 409, "PURCHASE_HAS_PAYMENTS");
    });

    await check("On credit without debt: it stays in favour; it pays an abono and part of the next purchase, never more than there is", async () => {
      const item = await variant(0), who = await from("De contado"), p = await buy([line(item, 5, 10000)], { supplierId: who }), r = await give(p.id, [{ itemId: item, available: 4 }]);
      assert.deepEqual([r.applied.total, r.toCredit], ["0", "40000"]); assert.deepEqual(await account2(who), ["0", "40000"]);
      const list = await ok("GET", "/payables"); assert.ok(list.credit.items.some((x: Json) => x.supplierId === who && x.credit === "40000")); assert.equal((await home()).payables.credit, list.credit.total);
      const next = (extra: object) => ({ ...op(), supplierId: who, purchasedOn: today, lines: [line(item, 1, 50000)], ...extra });
      await refused("POST", "/purchases", next({ payment: { paidAmount: "9999", method: "CASH", creditAmount: "0", supplierCreditAmount: "40001" } }), 409, "CREDIT_EXCEEDED"); await refused("POST", "/purchases", next({ payment: { paidAmount: "10000", method: "CASH", creditAmount: "5000", supplierCreditAmount: "30000" } }), 409, "CREDIT_AMOUNT_MISMATCH");
      const paidBefore = BigInt((await home()).purchases.paid), bought = (await ok("POST", "/purchases", next({ payment: { paidAmount: "10000", method: "CASH", creditAmount: "10000", supplierCreditAmount: "30000" } }))).purchase as Json;
      assert.deepEqual([bought.paidAmount, bought.balance, bought.paidWithCredit], ["10000", "10000", "30000"]); assert.deepEqual(await account2(who), ["10000", "10000"]); assert.equal(BigInt((await home()).purchases.paid) - paidBefore, 10000n, "only the money");
      const abono = (extra: object) => ({ ...op(), amount: "7000", fromCredit: true, ...extra });
      await refused("POST", `/suppliers/${who}/payments`, abono({ amount: "10001" }), 409, "PAYMENT_EXCEEDS_DEBT");
      const older = (await ok("POST", `/suppliers/${who}/opening-debts`, { ...op(), amount: "9000" })).openingDebt; await refused("POST", `/suppliers/${who}/payments`, abono({ amount: "10001" }), 409, "CREDIT_EXCEEDED"); await ok("POST", `/suppliers/${who}/opening-debts/${older.id}/void`, { ...op(), reason: "No era" });
      await refused("POST", `/suppliers/${who}/payments`, abono({ method: "CASH" }), 400, "INVALID_DEBT_INPUT");
      const paid = await ok("POST", `/suppliers/${who}/payments`, abono({})); assert.deepEqual(await account2(who), ["3000", "3000"]); assert.equal(paid.payment.fromCredit, true);
      const used = await refused("POST", `/supplier-returns/${r.id}/reverse`, back(r), 409, "RETURN_CREDIT_USED"); assert.equal(used.details.missing, "37000");
      await ok("POST", `/suppliers/${who}/payments/${paid.payment.id}/reverse`, { ...op(), reason: "No era" }); assert.deepEqual(await account2(who), ["10000", "10000"], "reversing the abono gives the credit back");
      const statement = await ok("GET", `/suppliers/${who}/payables`); assert.deepEqual(statement.credit.entries.map((e: Json) => [e.kind, e.amount]), [["RETURN", "40000"], ["USED", "-30000"], ["USED", "-7000"], ["USE_REVERSED", "7000"]]); assert.deepEqual(statement.returns.map((x: Json) => x.label), [r.label]);
    });

    await check("With part of the debt paid, first its purchase and then the oldest; the rest in favour", async () => {
      const item = await variant(0), who = await from("Mixta"), old = await buy([line(item, 1, 3000)], { supplierId: who, purchasedOn: day(-5), ...fiado(3000) }), p = await buy([line(item, 10, 1000)], { supplierId: who, payment: { method: "CASH", paidAmount: "8000", creditAmount: "2000" } });
      const r = await give(p.id, [{ itemId: item, available: 6 }]); assert.deepEqual([r.applied.documents.map((d: Json) => [d.label, d.amount]), r.toCredit], [[[p.label, "2000"], [old.label, "3000"]], "1000"]); assert.deepEqual(await account2(who), ["0", "1000"]);
      const undone = await reverse(r); assert.equal(undone.status, "REVERSED"); assert.deepEqual(await account2(who), ["5000", "0"]); assert.equal((await ok("GET", `/purchases/${old.id}`).then((d: Json) => d.purchase ?? d)).balance, "3000");
    });

    await check("With a refund: money that came back, apart from the sales and from what was paid; total, and the cost of before comes back", async () => {
      const item = await quick({ price: "20000", cost: "9000", initialStock: 2 }), who = await from("Reembolsa"), p = await buy([line(item, 4, 12000)], { supplierId: who, ...fiado(48000) }), before = await home();
      const r = await give(p.id, [{ itemId: item, available: 4 }], { settlement: "REFUND", refund: { method: "NEQUI", reference: "TRX-1" }, amount: "40000" });
      assert.deepEqual([r.value, r.amount, r.refundMethod, r.refundReference, r.lines[0].outcome, r.toCredit], ["48000", "40000", "NEQUI", "TRX-1", "RESTORED", "0"]); assert.deepEqual([(await state(item)).stock, (await state(item)).cost], [2, "9000"]);
      assert.deepEqual(await account2(who), ["48000", "0"], "a refund does not touch the debt"); const now = await home();
      assert.deepEqual([BigInt(now.purchases.returned.refunded) - BigInt(before.purchases.returned.refunded), now.purchases.paid, now.period.salesTotal], [40000n, before.purchases.paid, before.period.salesTotal]);
      await refused("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, available: 1 }]), 409, "RETURN_EXCEEDS_PURCHASE");
      const voided = await refused("POST", `/purchases/${p.id}/void`, undo(), 409, "PURCHASE_HAS_RETURNS"); assert.equal(voided.details.returns[0].label, r.label); assert.equal((await ok("GET", `/purchases/${p.id}/void-preview`)).canVoid, false);
      await reverse(r); assert.deepEqual([(await state(item)).stock, (await state(item)).cost, (await home()).purchases.returned.refunded], [6, "11000", before.purchases.returned.refunded]); await ok("POST", `/purchases/${p.id}/void`, undo());
    });

    await check("F2c-8: recognised for less than its cost, the difference is a loss of the day of the return, in the gross and the net profit; a reversed one does not count", async () => {
      const figures = async (from = today, to = from) => { const { period } = await ok("GET", `/dashboard/summary?desde=${from}&hasta=${to}`); return [period.costOfSales, period.supplierReturnLoss, period.grossProfit, period.netProfit, period.salesTotal, period.previous.supplierReturnLoss].map(BigInt); };
      const change = async (was: bigint[], range: [string, string?] = [today]) => (await figures(...range)).map((value, index) => String(value - was[index]!));
      const item = await variant(0), p = await buy([line(item, 10, 1000)], { purchasedOn: day(-3), ...fiado(10000) });
      const before = await figures(), all = await give(p.id, [{ itemId: item, available: 1 }]); assert.deepEqual(await change(before), ["0", "0", "0", "0", "0", "0"], "recognised whole: no loss");
      // 3 at 1.000, recognised for 2.200: 800 less.
      const credit = await give(p.id, [{ itemId: item, available: 3 }], { amount: "2200" }); assert.deepEqual([credit.value, credit.amount], ["3000", "2200"]); assert.deepEqual(await change(before), ["800", "800", "-800", "-800", "0", "0"]);
      const refund = await give(p.id, [{ itemId: item, available: 2 }], { ...cashBack, amount: "1500" }), nothing = await give(p.id, [{ itemId: item, available: 1 }], { amount: "0" }); assert.equal(nothing.amount, "0"); assert.deepEqual(await change(before), ["2300", "2300", "-2300", "-2300", "0", "0"], "800 + 500 + 1.000");
      const month = await ok("GET", "/dashboard/summary?periodo=mes"); assert.equal(month.period.supplierReturnLoss, (await figures(`${today.slice(0, 8)}01`, today))[1]!.toString()); assert.equal(month.month.estimatedProfit, month.period.netProfit, "the month of before R2b says the same");
      // On another day: it counts then, and today only as the previous period.
      const yesterday = await figures(day(-1)); await give(p.id, [{ itemId: item, available: 1 }], { amount: "400", returnedOn: day(-1) });
      assert.deepEqual(await change(yesterday, [day(-1)]), ["600", "600", "-600", "-600", "0", "0"]); assert.deepEqual(await change(before), ["2300", "2300", "-2300", "-2300", "0", "600"]);
      await reverse(credit); await reverse(refund); assert.deepEqual(await change(before), ["1000", "1000", "-1000", "-1000", "0", "600"], "reversed: only the one recognised for nothing is left"); assert.equal(all.value, all.amount);
      const theirs = await ok("GET", "/dashboard/summary", undefined, other); assert.equal(theirs.period.supplierReturnLoss, "0");
    });

    await check("F2c-8: the IMEI of a phone given back can be registered again, as another phone; then its return cannot be reversed; one reversed before still takes it", async () => {
      const item = await phone("Vuelve a entrar"), units = [{ imei1: imei(200), imei2: imei(201), serial: "SN-200" }, { imei1: imei(202) }], p = await buy([line(item, 2, 300000, { units })], { purchasedOn: day(-2) }), ids = p.lines[0].units.map((u: Json) => u.unitId) as string[];
      const buying = (list: object[]) => ({ ...op(), supplierId: sur, purchasedOn: today, payment: { method: "CASH" }, lines: [line(item, list.length, 310000, { units: list })] });
      await refused("POST", "/purchases", buying([units[0]!]), 409, "IMEI_TAKEN");
      const first = await give(p.id, [{ itemId: item, unitIds: [ids[0]] }]), second = await give(p.id, [{ itemId: item, unitIds: [ids[1]] }]); assert.deepEqual((await state(item)).stock, 0);
      const lookup = async (q: string) => (await ok("GET", `/inventory/units/lookup?q=${q}`)).unit as Json; let found = await lookup(imei(200)); assert.deepEqual([found.id, found.status, found.supplierReturns], [ids[0], "WRITTEN_OFF", [{ id: first.id, label: first.label }]]);
      // Reversed: the phone is back and takes its IMEI, also after it is written off for another reason.
      await reverse(second); await refused("POST", "/purchases", buying([units[1]!]), 409, "IMEI_TAKEN"); assert.deepEqual((await lookup(imei(202))).supplierReturns, []);
      await ok("POST", `/inventory/variants/${item}/buckets`, { ...op(), action: "DAMAGE", quantity: 1, reason: "Se cayó", unitIds: [ids[1]] }); await ok("POST", `/inventory/variants/${item}/buckets`, { ...op(), action: "WRITE_OFF", quantity: 1, reason: "Se perdió", unitIds: [ids[1]] });
      await refused("POST", "/purchases", buying([units[1]!]), 409, "IMEI_TAKEN");
      // The first one enters again, with its IMEI crossed: another phone, and the old one keeps everything.
      const again = (await ok("POST", "/purchases", buying([{ imei1: imei(201), imei2: imei(200), serial: "SN-200" }]))).purchase as Json, now = again.lines[0].units[0].unitId as string; assert.notEqual(now, ids[0]);
      const old = await db.inventoryUnit.findUniqueOrThrow({ where: { id: ids[0]! }, include: { events: { orderBy: { unitVersion: "asc" } } } }); assert.deepEqual([old.status, old.imei1, old.serial, old.identityReleasedAt !== null, old.events.map(e => e.action)], ["WRITTEN_OFF", imei(200), "SN-200", true, ["RECEIVED", "SUPPLIER_RETURNED"]]);
      for (const q of [imei(200), "SN-200"]) { found = await lookup(q); assert.deepEqual([found.id, found.status, found.supplierReturns], [now, "AVAILABLE", [{ id: first.id, label: first.label }]]); }
      const stuck = await refused("POST", `/supplier-returns/${first.id}/reverse`, back(first), 409, "RETURN_IMEI_REUSED"); assert.equal(stuck.details.imei, imei(200)); assert.deepEqual([(await state(item)).stock, await ledger()], [1, 0], "nothing moved");
      // The new one is given back too, and enters a third time.
      const third = await give(again.id, [{ itemId: item, unitIds: [now] }]); await ok("POST", `/inventory/variants/${item}/units`, { ...op(), units: [{ imei1: imei(200) }] }); found = await lookup(imei(200)); assert.deepEqual([found.status, found.supplierReturns.map((x: Json) => x.label)], ["AVAILABLE", [first.label, third.label]]);
      // Two at once: one gets it. A reversal and a purchase at once: never two phones with one IMEI.
      for (let round = 0; round < 6; round += 1) { const one = [{ imei1: imei(210 + round) }], q = await buy([line(item, 1, 1000, { units: one })]), r = await give(q.id, [{ itemId: item, unitIds: [q.lines[0].units[0].unitId] }]);
        const race = await Promise.all([call("POST", "/purchases", buying(one)), round % 2 ? call("POST", "/purchases", buying(one)) : call("POST", `/supplier-returns/${r.id}/reverse`, back(r))]);
        assert.equal(race.filter(a => a.status < 300).length, 1, race.map(a => a.text.slice(0, 160)).join("\n")); assert.ok(race.every(a => a.status < 500)); assert.equal(await db.inventoryUnit.count({ where: { ownerId: owner.id, imei1: imei(210 + round), identityReleasedAt: null } }), 1); }
      assert.equal(await ledger(), 0);
    });

    await check("Parts add up to the line to the peso: 3 for 10.000, one at a time", async () => {
      const item = await variant(0), p = await buy([line(item, 3, 3333)], { freight: "1" }), values: string[] = [];
      for (let n = 0; n < 3; n++) values.push((await give(p.id, [{ itemId: item, available: 1 }], cashBack)).value);
      assert.deepEqual(values, ["3333", "3333", "3334"]); assert.equal((await state(item)).cost, "3333", "with nothing left, the cost stays");
    });

    await check("The average: a formula below zero keeps the cost and says so; a variant without cost stays blank", async () => {
      const item = await variant(0), p = await buy([line(item, 10, 1000)]); await sell(item, 6); await buy([line(item, 6, 10)]);
      // 10 left at (4 x 1.000 + 60) / 10 = 406: 406 x 10 - 4.000 = 60 over 6 = 10. With the cost edited to 100: 1.000 - 4.000 < 0.
      await db.itemCommercialTerms.update({ where: { itemId: item }, data: { referenceUnitCost: 100n } }); const r = await give(p.id, [{ itemId: item, available: 4 }], cashBack); assert.deepEqual([r.lines[0].outcome, r.lines[0].costAfter, (await state(item)).cost], ["KEPT_NEGATIVE", "100", "100"]);
      const blank = await variant(0), q = await buy([line(blank, 4, 1000)]); await db.itemCommercialTerms.update({ where: { itemId: blank }, data: { referenceUnitCost: null } });
      const s = await give(q.id, [{ itemId: blank, available: 1 }], cashBack); assert.deepEqual([s.value, s.lines[0].outcome, (await state(blank)).cost], ["1000", "KEPT_BLANK", null]);
    });

    await check("Phones: the chosen ones leave at their own cost and are written off; a sold one is refused; reversing brings each one back where it was", async () => {
      const item = await phone("Galaxy A15"), units = [40, 41, 42, 43].map(n => ({ imei1: imei(n), serial: `SN-${n}` })), p = await buy([line(item, 4, 300000, { units })], { freight: "4" }), id = p.lines[0].units.map((u: Json) => u.unitId) as string[];
      await sell(item, 1, { units: [{ inventoryItemId: item, unitIds: [id[3]] }] }); await bucket(item, "DAMAGE", 1, { unitIds: [id[1]] });
      await refused("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, available: 1 }]), 409, "RETURN_UNITS_REQUIRED");
      for (const n of [1, 3]) await refused("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, unitIds: [id[n]] }]), 409, "RETURN_STOCK_GONE");
      await ok("POST", `/inventory/variants/${item}/buckets`, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 1, reason: "Garantía", unitIds: [id[1]], supplierId: sur });
      const options = await ok("GET", `/supplier-returns/options?purchaseId=${p.id}`); assert.deepEqual(options.lines[0].units.map((u: Json) => [u.status, u.returnable]), [["AVAILABLE", true], ["AT_SUPPLIER", true], ["AVAILABLE", true], ["RESERVED", false]]);
      const r = await give(p.id, [{ itemId: item, unitIds: [id[0], id[1]] }]); assert.deepEqual([r.lines[0].available, r.lines[0].atSupplier, r.value], [1, 1, "600002"]);
      const status = async () => (await db.inventoryUnit.findMany({ where: { itemId: item }, orderBy: { imei1: "asc" } })).map(u => u.status); assert.deepEqual(await status(), ["WRITTEN_OFF", "WRITTEN_OFF", "AVAILABLE", "RESERVED"]); assert.deepEqual([(await state(item)).stock, (await state(item)).away], [1, 0]);
      await refused("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, unitIds: [id[0]] }]), 409, "RETURN_STOCK_GONE");
      await reverse(r); assert.deepEqual(await status(), ["AVAILABLE", "AT_SUPPLIER", "AVAILABLE", "RESERVED"]); assert.deepEqual((await db.inventoryUnitEvent.findMany({ where: { unitId: id[1]! }, orderBy: { unitVersion: "asc" } })).slice(-2).map(e => e.action), ["SUPPLIER_RETURNED", "SUPPLIER_RETURN_REVERSED"]);
      const foreign = await buy([line(item, 1, 1, { units: [{ imei1: imei(44) }] })]); await refused("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, unitIds: [foreign.lines[0].units[0].unitId] }]), 404, "RETURN_UNIT_NOT_FOUND");
    });

    await check("From what is at the supplier, without a purchase: by quantity at the reference cost and by phone; one bought goes through its purchase", async () => {
      const item = await variant(5), who = await from("Garantías"); await bucket(item, "DAMAGE", 2); await ok("POST", `/inventory/variants/${item}/buckets`, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 2, reason: "Garantía", supplierId: who });
      const sent = await db.inventoryMovement.findFirstOrThrow({ where: { itemId: item, supplierId: who } }); assert.equal(sent.supplierName, "Garantías", "the name goes with it");
      await bucket(item, "DAMAGE", 1); await refused("POST", `/inventory/variants/${item}/buckets`, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 1, reason: "Garantía", supplierId: norte }, 404, "SUPPLIER_NOT_FOUND");
      const options = await ok("GET", `/supplier-returns/options?itemId=${item}`); assert.deepEqual([options.item.atSupplier, options.lastSupplier.id, options.purchases], [2, who, []]);
      const direct = (lines: object[], extra: object = {}) => ({ ...op(), supplierId: who, lines, settlement: "CREDIT", reason: "No tiene arreglo", ...extra });
      await refused("POST", "/supplier-returns", direct([{ itemId: item, available: 1 }]), 409, "RETURN_NOT_AT_SUPPLIER"); await refused("POST", "/supplier-returns", direct([{ itemId: item, atSupplier: 3 }]), 409, "RETURN_STOCK_GONE");
      const r = (await ok("POST", "/supplier-returns", direct([{ itemId: item, atSupplier: 2 }]))).supplierReturn; assert.deepEqual([r.purchase, r.value, r.toCredit, (await state(item)).away, (await state(item)).cost], [null, "18000", "18000", 0, "9000"]); assert.deepEqual(await account2(who), ["0", "18000"]);
      const unitItem = await phone("Usado", { cost: "250000" }), got = await ok("POST", `/inventory/variants/${unitItem}/units`, { ...op(), units: [{ imei1: imei(50) }] }), unitId = (got.result ?? got).units[0].id as string;
      const bought = await buy([line(unitItem, 1, 300000, { units: [{ imei1: imei(51) }] })]), its = bought.lines[0].units[0].unitId as string; await bucket(unitItem, "DAMAGE", 2, { unitIds: [unitId, its] }); await bucket(unitItem, "SEND_TO_SUPPLIER", 2, { unitIds: [unitId, its] });
      const no = await refused("POST", "/supplier-returns", direct([{ itemId: unitItem, unitIds: [its] }]), 409, "RETURN_HAS_PURCHASE"); assert.equal(no.details.purchaseId, bought.id);
      const s = (await ok("POST", "/supplier-returns", direct([{ itemId: unitItem, unitIds: [unitId] }]))).supplierReturn; assert.equal(s.lines[0].atSupplier, 1); await give(bought.id, [{ itemId: unitItem, unitIds: [its] }]); assert.equal((await state(unitItem)).away, 0);
    });

    await check("What is refused writes nothing: too much stock, more than bought, dates, amounts, forms of settlement and a stale preview", async () => {
      const item = await variant(0), p = await buy([line(item, 5, 1000)], { purchasedOn: day(-2) }); await sell(item, 3); const count = await db.supplierReturn.count(), was = await state(item);
      const no = async (lines: object[], extra: object, status: number, code: string) => refused("POST", "/supplier-returns", giveBody(p.id, lines, extra), status, code), one = [{ itemId: item, available: 1 }];
      assert.deepEqual((await no([{ itemId: item, available: 3 }], {}, 409, "RETURN_STOCK_GONE")).details.available, 2); await no([{ itemId: item, available: 6 }], {}, 409, "RETURN_EXCEEDS_PURCHASE"); await no([{ itemId: await variant(1), available: 1 }], {}, 404, "RETURN_LINE_NOT_FOUND");
      await no(one, { returnedOn: day(-3) }, 400, "INVALID_RETURN_DATE"); await no(one, { returnedOn: day(1) }, 400, "INVALID_RETURN_DATE"); await no(one, { amount: "1001" }, 409, "RETURN_AMOUNT_EXCEEDS");
      for (const extra of [{ reason: "x" }, { settlement: "REFUND" }, { refund: { method: "CASH" } }, { settlement: "REFUND", refund: { method: "OTHER" } }, { supplierId: sur }, { value: "5" }]) await no(one, extra, 400, "INVALID_RETURN_INPUT");
      await no([...one, ...one], {}, 400, "INVALID_RETURN_INPUT"); await no([{ itemId: item }], {}, 400, "INVALID_RETURN_INPUT");
      const { revision } = await ok("POST", "/supplier-returns/preview", { purchaseId: p.id, lines: one, settlement: "CREDIT" }); await sell(item, 1); await no(one, { expectedRevision: revision }, 409, "RETURN_PREVIEW_CHANGED");
      assert.equal(await db.supplierReturn.count(), count); assert.deepEqual(await state(item), { ...was, stock: 1 });
    });

    await check("Repeating the same operation answers the same and does nothing twice; with other data it is refused; a reversal goes once", async () => {
      const item = await variant(0), p = await buy([line(item, 5, 1000)]), body = giveBody(p.id, [{ itemId: item, available: 2 }]), first = await ok("POST", "/supplier-returns", body), again = await ok("POST", "/supplier-returns", body);
      assert.deepEqual(again.supplierReturn, first.supplierReturn); assert.equal((await state(item)).stock, 3); await refused("POST", "/supplier-returns", { ...body, reason: "Otro motivo" }, 409, "IDEMPOTENCY_CONFLICT");
      const undoing = back(first.supplierReturn); await refused("POST", `/supplier-returns/${first.supplierReturn.id}/reverse`, { ...undoing, ...op(), expectedVersion: 9 }, 409, "VERSION_CONFLICT");
      await ok("POST", `/supplier-returns/${first.supplierReturn.id}/reverse`, undoing); await ok("POST", `/supplier-returns/${first.supplierReturn.id}/reverse`, undoing); assert.equal((await state(item)).stock, 5);
      await refused("POST", `/supplier-returns/${first.supplierReturn.id}/reverse`, { ...undoing, ...op(), expectedVersion: 2 }, 409, "RETURN_ALREADY_REVERSED");
      const receipts = JSON.stringify(await db.purchaseOperation.findMany({ where: { ownerId: owner.id, kind: { startsWith: "SUPPLIER_RETURN" } } }), (_k, v) => typeof v === "bigint" ? String(v) : v); for (const text of ["defectuoso", "Era otro producto", "TRX-1"]) assert.ok(!receipts.includes(text), "receipts without texts");
    });

    await check("Another account sees nothing and touches nothing", async () => {
      const { items } = await ok("GET", "/supplier-returns"), r = items[0] as Json, full = await ok("GET", `/supplier-returns/${r.id}`); assert.deepEqual((await ok("GET", "/supplier-returns", undefined, other)).items, []);
      await refused("GET", `/supplier-returns/${r.id}`, undefined, 404, "RETURN_NOT_FOUND", other); await refused("POST", `/supplier-returns/${r.id}/reverse`, back(full), 404, "RETURN_NOT_FOUND", other);
      await refused("POST", "/supplier-returns", giveBody(full.purchase.id, [{ itemId: full.lines[0].itemId, available: 1 }]), 404, "PURCHASE_NOT_FOUND", other); await refused("GET", `/supplier-returns/options?purchaseId=${full.purchase.id}`, undefined, 404, "PURCHASE_NOT_FOUND", other);
      const theirs = await quick({ price: "1", cost: "1", initialStock: 1 }, {}, other); await refused("POST", "/supplier-returns", giveBody(full.purchase.id, [{ itemId: theirs, available: 1 }]), 404, "VARIANT_NOT_FOUND"); assert.equal((await fetch(`${base}/supplier-returns`)).status, 401);
    });

    await check("A return and a sale of the same units at once, and two returns: one wins, stock never negative", async () => {
      for (let round = 0; round < 6; round++) {
        const item = await variant(0), p = await buy([line(item, 3, 1000)]), sale = await draft(item, 2);
        const answers = await Promise.all([confirm(sale), call("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, available: 2 }])), ...(round % 2 ? [call("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, available: 2 }]))] : [])]);
        assert.equal(answers.filter(a => a.status < 300).length, 1, answers.map(a => a.text.slice(0, 120)).join("\n")); assert.ok(answers.every(a => a.status < 500)); assert.equal((await state(item)).stock, 1);
      }
      const item = await phone("Carrera"), p = await buy([line(item, 1, 300000, { units: [{ imei1: imei(60) }] })]), unitIds = [p.lines[0].units[0].unitId], sale = await draft(item);
      const answers = await Promise.all([confirm(sale, { units: [{ inventoryItemId: item, unitIds }] }), call("POST", "/supplier-returns", giveBody(p.id, [{ itemId: item, unitIds }]))]); assert.equal(answers.filter(a => a.status < 300).length, 1); assert.equal((await state(item)).stock, 0); assert.equal(await ledger(), 0);
    });

    await check("Reversing after something else moved: it enters averaged like any entry; an archived variant stops it", async () => {
      const item = await variant(0), p = await buy([line(item, 4, 1000)]), r = await give(p.id, [{ itemId: item, available: 2 }], cashBack); await buy([line(item, 2, 4000)]); assert.equal((await state(item)).cost, "2500");
      // (4 x 2.500 + 2.000) / 6 = 2.000.
      await reverse(r); assert.deepEqual([(await state(item)).stock, (await state(item)).cost], [6, "2000"]);
      const gone = await variant(0), q = await buy([line(gone, 1, 1000)]), s = await give(q.id, [{ itemId: gone, available: 1 }], cashBack); await db.inventoryItem.update({ where: { id: gone }, data: { archivedAt: new Date(), archivedById: owner.id } }); await refused("POST", `/supplier-returns/${s.id}/reverse`, back(s), 409, "VARIANT_ARCHIVED");
    });

    // ---- 3A: the own cost of each phone in Ventas ----
    await check("3A: a phone of 300.000 in a variant that averages 400.000 is sold at 300.000 of cost; two in a line, their average; the profit of R2b follows", async () => {
      const item = await phone("Moto G"), a = await buy([line(item, 1, 300000, { units: [{ imei1: imei(70) }] })]), b = await buy([line(item, 2, 450000, { units: [{ imei1: imei(71) }, { imei1: imei(72) }] })]); assert.equal((await state(item)).cost, "400000");
      const cheap = a.lines[0].units[0].unitId, dear = b.lines[0].units.map((u: Json) => u.unitId), before = await home(), quoted = await draft(item); assert.equal(quoted.lines[0].unitCost, "400000", "the draft has the average: no phone is chosen yet");
      const done = await confirm(quoted, { units: [{ inventoryItemId: item, unitIds: [cheap] }], deliverImmediately: true, payments: [{ method: "CASH", amount: "700000" }] }); assert.equal(done.status, 200, done.text);
      const sold = await ok("GET", `/sales/${quoted.id}`), sale = sold.sale ?? sold; assert.equal(sale.lines[0].unitCost, "300000"); assert.equal(BigInt((await home()).period.grossProfit) - BigInt(before.period.grossProfit), 400000n, "700.000 - 300.000"); assert.equal((await state(item)).cost, "400000", "selling does not move the average");
      const mixedItem = await phone("Moto E"), c = await buy([line(mixedItem, 1, 100000, { units: [{ imei1: imei(73) }] })]), d = await buy([line(mixedItem, 1, 100001, { units: [{ imei1: imei(74) }] })]);
      const two = await sell(mixedItem, 2, { units: [{ inventoryItemId: mixedItem, unitIds: [c.lines[0].units[0].unitId, d.lines[0].units[0].unitId] }] }); assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: two.id } })).unitCost, 100001n, "100.000,5 rounds up");
      const later = await buy([line(item, 1, 900000, { units: [{ imei1: imei(75) }] })]); assert.ok(later.id); const kept = await ok("GET", `/sales/${quoted.id}`); assert.equal((kept.sale ?? kept).lines[0].unitCost, "300000", "a past sale does not change"); assert.equal(dear.length, 2);
    });
    await check("3A: a phone without a cost of its own takes the one of the variant, and what goes by quantity keeps the average", async () => {
      const item = await phone("Sin costo", { cost: "250000" }), got = await ok("POST", `/inventory/variants/${item}/units`, { ...op(), units: [{ imei1: imei(80) }] }), unitId = (got.result ?? got).units[0].id as string; await db.$executeRaw`UPDATE inventory_units SET "purchaseCost" = NULL WHERE id = ${unitId}`;
      const one = await sell(item, 1, { units: [{ inventoryItemId: item, unitIds: [unitId] }] }); assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: one.id } })).unitCost, 250000n);
      const plain = await quick({ price: "20000", cost: "9000", initialStock: 1 }); await buy([line(plain, 1, 12000)]); const s = await sell(plain, 1); assert.equal((await db.saleLine.findFirstOrThrow({ where: { saleId: s.id } })).unitCost, 10500n);
    });

    await check("The fingerprint of B-1 agrees with the returns, the debt and the credit; the stock agrees with its movements", async () => {
      const print = await fingerprint(), [sum] = await db.$queryRaw<{ returned: string; credit: string }[]>`SELECT (SELECT sum(amount)::text FROM supplier_returns WHERE status = 'REGISTERED') AS returned, (SELECT sum(amount)::text FROM supplier_credit_entries) AS credit`;
      assert.deepEqual([print.devueltoProveedores, print.saldoAFavorProveedores], [sum!.returned, sum!.credit]); const list = await ok("GET", "/payables"); assert.deepEqual([print.deudaProveedores, print.saldoAFavorProveedores], [list.total, list.credit.total]); assert.notEqual(list.credit.total, "0"); assert.equal(await ledger(), 0);
    });

    await check("The database says the same without the API: a return does not change, is not deleted, and its credit cannot be invented", async () => {
      const r = await db.supplierReturn.findFirstOrThrow({ where: { status: "REGISTERED", settlement: "CREDIT" } });
      await assert.rejects(db.supplierReturn.update({ where: { id: r.id }, data: { amount: 1n } }), /PURCHASE_HISTORY_IMMUTABLE|23514/); await assert.rejects(db.supplierReturn.delete({ where: { id: r.id } }), /PURCHASE_HISTORY_IMMUTABLE|23503|Foreign/);
      await assert.rejects(db.supplierReturn.update({ where: { id: r.id }, data: { status: "REVERSED", reversedAt: new Date(), reversalReason: "A mano", reversalOperationId: "x" } }), /SUPPLIER_RETURN/);
      await assert.rejects(db.supplierCreditEntry.create({ data: { ownerId: owner.id, supplierId: r.supplierId, kind: "RETURN", amount: 5n, returnId: r.id } })); await assert.rejects(db.supplierCreditEntry.updateMany({ data: { amount: 1n } }), /PURCHASE_HISTORY_IMMUTABLE|23514/);
      await assert.rejects(db.purchase.update({ where: { id: r.purchaseId! }, data: { status: "VOIDED", voidedAt: new Date(), voidReason: "A mano", voidOperationId: "x" } }));
    });

    await check("Closing the account anonymizes the texts and keeps the figures", async () => {
      const { runAccountPrivacyBatch } = await import("../services/privacy-cleanup.js"); const figures = async () => (await db.$queryRaw<{ f: string }[]>`SELECT concat(count(*), '-', sum(amount), '-', sum(value)) AS f FROM supplier_returns WHERE "ownerId" = ${owner.id}`)[0]!.f, was = await figures();
      await db.$executeRaw`UPDATE users SET "closedAt" = now() WHERE id = ${owner.id}`;
      for (let batch = 0; ; batch += 1) { assert.ok(batch < 200, "it ends"); if (await db.$transaction(tx => runAccountPrivacyBatch(tx, owner.id), { timeout: 60000 }) === 0) break; }
      const rows = await db.supplierReturn.findMany({ where: { ownerId: owner.id } }); assert.ok(rows.length > 10); for (const row of rows) for (const text of [row.reason, row.refundReference, row.refundMethodNote, row.reversalReason]) assert.ok(text === null || !/Llegó|TRX|Era otro|arreglo/.test(text), String(text));
      assert.equal(await figures(), was);
    });
    console.log(JSON.stringify({ status: "PASSED", passed }, null, 2));
  } finally { await disconnect(); api?.closeAllConnections(); await new Promise<void>(resolve => api ? api.close(() => resolve()) : resolve()); storage.server.close(); await close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
