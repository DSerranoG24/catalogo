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
 * «Lo que debo» F2c-4 (docs/purchases-contract.md, 18) on the real HTTP application and PostgreSQL with every migration: purchases on credit
 * and part and part, opening debts, abonos and reversals, idempotency, two accounts, concurrency, the fingerprint of B-1 and the closure.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-payables-postgres.js
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("payables_api").catch(error => { storage.server.close(); throw error; });
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    const { requestAccountClosure } = await import("../services/account-closure.service.js");
    const { runAccountPrivacyBatch } = await import("../services/privacy-cleanup.js");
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
    const variant = async (who = owner) => (await ok("POST", "/inventory/products/quick", { ...op(), product: { name: "Cargador" }, variants: [{ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [], price: "20000", cost: "9000", initialStock: 10 }] }, who)).result.variantIds[0] as string;
    const supplier = async (name: string, who = owner) => (await ok("POST", "/suppliers", { ...op(), name }, who)).supplier as Json;
    const item = await variant();
    const buy = (supplierId: string, total: number, payment: object, extra: object = {}) => ({ ...op(), supplierId, purchasedOn: today, payment, lines: [{ itemId: item, quantity: 1, unitCost: String(total) }], ...extra });
    const credit = (amount: number) => ({ paidAmount: "0", creditAmount: String(amount) });
    const pay = (amount: number | string, extra: object = {}) => ({ ...op(), amount: String(amount), method: "CASH", ...extra });
    const account_ = (id: string, who = owner) => ok("GET", `/suppliers/${id}/payables`, undefined, who);
    /** The debt of an account, independent of the API's queries: B-1's fingerprint of this schema. */
    const fingerprint = async () => {
      const [{ schema }] = await db.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
      const sql = FINGERPRINT_SQL.replaceAll("public.", `"${schema}".`).replaceAll("'public'::regnamespace", `'"${schema}"'::regnamespace`);
      const [row] = await db.$queryRawUnsafe<{ json_build_object: string }[]>(sql);
      return JSON.parse(row!.json_build_object) as Record<string, string>;
    };

    let sur: Json, first: Json, second: Json;
    await check("Purchases on credit and part and part: the split must be the total, the debt is right, stock and cost move as in cash, cash still works as the published panel sends it", async () => {
      sur = await supplier("Distribuidora Sur");
      first = (await ok("POST", "/purchases", buy(sur.id, 100000, credit(100000), { purchasedOn: day(-20), expectedTotal: "100000" }))).purchase;
      assert.deepEqual([first.paidAmount, first.paidMethod, first.creditAmount, first.dueDate, first.balance], ["0", null, "100000", null, "100000"]);
      second = (await ok("POST", "/purchases", buy(sur.id, 80000, { method: "NEQUI", paidAmount: "30000", creditAmount: "50000", dueDate: day(10) }, { purchasedOn: day(-5) }))).purchase;
      assert.deepEqual([second.paidAmount, second.paidMethod, second.creditAmount, second.dueDate, second.balance], ["30000", "NEQUI", "50000", day(10), "50000"]);
      const cash = (await ok("POST", "/purchases", buy(sur.id, 5000, { method: "CASH" }))).purchase;
      assert.deepEqual([cash.paidAmount, cash.creditAmount, cash.balance], ["5000", "0", "0"]);
      assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: item } })).stock, 13);
      const count = await db.purchase.count();
      assert.equal((await refused("POST", "/purchases", buy(sur.id, 1000, { method: "CASH", paidAmount: "2000", creditAmount: "0" }), 409, "PAYMENT_EXCEEDS_TOTAL")).details.total, "1000");
      await refused("POST", "/purchases", buy(sur.id, 1000, { method: "CASH", paidAmount: "400", creditAmount: "500" }), 409, "CREDIT_AMOUNT_MISMATCH");
      await refused("POST", "/purchases", buy(sur.id, 1000, credit(1000), { expectedTotal: "900" }), 409, "TOTAL_CHANGED");
      await refused("POST", "/purchases", buy(sur.id, 1000, { ...credit(1000), dueDate: day(-1) }), 400, "INVALID_DUE_DATE");
      await refused("POST", "/purchases", buy(sur.id, 1000, { creditAmount: "1000" }), 400, "INVALID_PURCHASE_INPUT");
      assert.equal(await db.purchase.count(), count, "nothing registered");
      const gift = (await ok("POST", "/purchases", buy(sur.id, 0, credit(0)))).purchase; assert.deepEqual([gift.total, gift.creditAmount], ["0", "0"]);
      const list = await ok("GET", "/payables");
      assert.deepEqual([list.total, list.suppliers, list.items.length, list.items[0].debt, list.items[0].documents, list.items[0].lastPayment], ["150000", 1, 1, "150000", 2, null]);
      assert.deepEqual([list.items[0].oldestPurchase.label, list.items[0].oldestPurchase.since, list.items[0].oldest.id], [first.label, day(-20), first.id]);
      assert.deepEqual((await ok("GET", "/purchases")).items.filter((p: Json) => p.balance !== "0").map((p: Json) => p.balance), ["50000", "100000"]);
    });

    let debt: Json;
    await check("An opening debt adds up and is read back; an amount of 0 or with decimals is refused", async () => {
      debt = (await ok("POST", `/suppliers/${sur.id}/opening-debts`, { ...op(), amount: "40000", dueDate: day(-30), note: "Del cuaderno" })).openingDebt;
      assert.deepEqual([debt.amount, debt.balance, debt.dueDate, debt.note, debt.status], ["40000", "40000", day(-30), "Del cuaderno", "ACTIVE"]);
      for (const amount of ["0", "10.5", "-3"]) await refused("POST", `/suppliers/${sur.id}/opening-debts`, { ...op(), amount }, 400, "INVALID_DEBT_INPUT");
      const a = await account_(sur.id);
      assert.deepEqual([a.debt, a.overdue, a.openingDebts.map((d: Json) => d.note)], ["190000", "40000", ["Del cuaderno"]]);
      assert.deepEqual(a.documents.map((d: Json) => [d.label, d.status]), [["Deuda inicial", "OVERDUE"], [first.label, "NO_DUE_DATE"], [second.label, "CURRENT"]], "the order in which an abono pays");
    });

    let partial: Json;
    await check("Abonos: a partial one pays the oldest first, a chosen one only its document, above the debt or with an old balance is refused, and the last one leaves 0", async () => {
      partial = await ok("POST", `/suppliers/${sur.id}/payments`, pay(60000, { method: "NEQUI", reference: "Entregado al mensajero", paidOn: day(-1) }));
      assert.deepEqual(partial.payment.allocations.map((a: Json) => [a.label, a.amount]), [["Deuda inicial", "40000"], [first.label, "20000"]]);
      assert.deepEqual([partial.supplier.debt, partial.payment.reference, partial.payment.paidOn], ["130000", "Entregado al mensajero", day(-1)]);
      const chosen = await ok("POST", `/suppliers/${sur.id}/payments`, pay(10000, { purchaseId: second.id }));
      assert.deepEqual([chosen.payment.allocations.map((a: Json) => a.label), chosen.supplier.debt], [[second.label], "120000"]);
      assert.equal((await refused("POST", `/suppliers/${sur.id}/payments`, pay(120001), 409, "PAYMENT_EXCEEDS_DEBT")).details.debt, "120000");
      assert.equal((await refused("POST", `/suppliers/${sur.id}/payments`, pay(40001, { purchaseId: second.id }), 409, "PAYMENT_EXCEEDS_DEBT")).details.debt, "40000", "the balance of the chosen purchase");
      assert.equal((await refused("POST", `/suppliers/${sur.id}/payments`, pay(1000, { expectedDebt: "130000" }), 409, "BALANCE_CHANGED")).details.debt, "120000");
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1, { openingDebtId: debt.id }), 409, "NO_OPEN_DEBT");
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1, { purchaseId: randomUUID() }), 404, "PURCHASE_NOT_FOUND");
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1, { paidOn: day(1) }), 400, "INVALID_PAYMENT_DATE");
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1, { method: "OTHER" }), 400, "INVALID_DEBT_INPUT");
      const total = await ok("POST", `/suppliers/${sur.id}/payments`, pay(120000, { expectedDebt: "120000" })); assert.equal(total.supplier.debt, "0");
      assert.equal((await ok("GET", `/purchases/${first.id}`)).balance, "0");
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1), 409, "NO_OPEN_DEBT");
      const list = await ok("GET", "/payables"); assert.deepEqual([list.total, list.suppliers, list.items], ["0", 0, []]);
      const a = await account_(sur.id);
      assert.deepEqual(a.movements.map((m: Json) => [m.kind, m.amount, m.balance]), [["PURCHASE", "100000", "100000"], ["PURCHASE", "50000", "150000"], ["OPENING_DEBT", "40000", "190000"], ["PAYMENT", "-60000", "130000"], ["PAYMENT", "-10000", "120000"], ["PAYMENT", "-120000", "0"]]);
      assert.equal(await db.expense.count(), 0, "an abono is not an expense");
    });

    await check("A reversal gives back every part, once and with a reason; the reversal itself is not reversed", async () => {
      const url = `/suppliers/${sur.id}/payments/${partial.payment.id}/reverse`;
      await refused("POST", url, { ...op(), reason: "x" }, 400, "INVALID_REVERSAL_INPUT");
      const body = { ...op(), reason: "Lo anoté al proveedor equivocado" }, one = await ok("POST", url, body);
      assert.deepEqual([one.supplier.debt, one.payment.reversal.reason], ["60000", "Lo anoté al proveedor equivocado"]);
      assert.deepEqual([(await ok("POST", url, body)).idempotent, (await db.supplierPayment.count({ where: { reversesPaymentId: partial.payment.id } }))], [true, 1]);
      await refused("POST", url, { ...op(), reason: "Otra vez" }, 409, "ALREADY_REVERSED");
      await refused("POST", `/suppliers/${sur.id}/payments/${one.payment.reversal.id}/reverse`, { ...op(), reason: "Al revés" }, 409, "PAYMENT_NOT_REVERSIBLE");
      await refused("POST", `/suppliers/${sur.id}/payments/${randomUUID()}/reverse`, { ...op(), reason: "No existe" }, 404, "PAYMENT_NOT_FOUND");
      const a = await account_(sur.id);
      assert.deepEqual([a.documents.map((d: Json) => [d.label, d.balance]), a.movements.at(-1).kind, a.movements.at(-1).balance], [[["Deuda inicial", "40000"], [first.label, "20000"]], "REVERSAL", "60000"]);
      const twice = await ok("POST", `/suppliers/${sur.id}/payments`, pay(5000)), again = `/suppliers/${sur.id}/payments/${twice.payment.id}/reverse`;
      const both = await Promise.all([call("POST", again, { ...op(), reason: "Primera" }), call("POST", again, { ...op(), reason: "Segunda" })]);
      assert.deepEqual(both.map(r => r.status).sort(), [201, 409]); assert.equal((await account_(sur.id)).debt, "60000");
    });

    await check("An inactive supplier gets no purchases, but stays in «Lo que debo» and takes abonos and opening debts", async () => {
      const norte = await supplier("Importadora Norte");
      await ok("POST", "/purchases", buy(norte.id, 30000, credit(30000), { purchasedOn: day(-60) }));
      await ok("POST", `/suppliers/${norte.id}/deactivate`, { ...op(), expectedVersion: norte.version });
      await refused("POST", "/purchases", buy(norte.id, 1000, credit(1000)), 409, "SUPPLIER_INACTIVE");
      assert.equal((await ok("POST", `/suppliers/${norte.id}/payments`, pay(10000))).supplier.debt, "20000");
      assert.equal((await ok("POST", `/suppliers/${norte.id}/opening-debts`, { ...op(), amount: "5000" })).supplier.debt, "25000");
      const list = await ok("GET", "/payables");
      assert.deepEqual([list.total, list.items.map((i: Json) => [i.supplier.name, i.supplier.active, i.debt])], ["85000", [["Importadora Norte", false, "25000"], ["Distribuidora Sur", true, "60000"]]], "from the oldest debt");
      assert.equal(list.items[0].lastPayment.amount, "10000");
    });

    await check("Idempotency: the same key does not pay twice; with other content it is a conflict; the receipts carry no personal text", async () => {
      const body = pay(1000, { reference: "Recibo personal 77" }), url = `/suppliers/${sur.id}/payments`;
      const [one, two] = await Promise.all([ok("POST", url, body), ok("POST", url, { ...body, requestId: randomUUID() })]);
      assert.deepEqual([[one.idempotent, two.idempotent].sort(), one.payment.id === two.payment.id, one.supplier.debt, two.supplier.debt], [[false, true], true, "59000", "59000"]);
      await refused("POST", url, { ...body, amount: "2000" }, 409, "IDEMPOTENCY_CONFLICT");
      const opening = { ...op(), amount: "7000", note: "Cuaderno personal" }, debts = `/suppliers/${sur.id}/opening-debts`;
      const d1 = await ok("POST", debts, opening), d2 = await ok("POST", debts, opening); assert.deepEqual([d1.openingDebt.id, d2.idempotent], [d2.openingDebt.id, true]);
      await refused("POST", debts, { ...opening, amount: "7001" }, 409, "IDEMPOTENCY_CONFLICT");
      const bought = buy(sur.id, 3000, credit(3000)); await ok("POST", "/purchases", bought); assert.equal((await ok("POST", "/purchases", bought)).idempotent, true);
      await refused("POST", "/purchases", { ...bought, payment: { method: "CASH" } }, 409, "IDEMPOTENCY_CONFLICT");
      assert.equal((await account_(sur.id)).debt, "69000");
      const receipts = JSON.stringify(await db.purchaseOperation.findMany()); for (const text of ["personal", "Distribuidora", "equivocado", "mensajero"]) assert.ok(!receipts.includes(text), text);
    });

    await check("Another account sees nothing and touches nothing", async () => {
      assert.equal((await ok("GET", "/payables", undefined, other)).total, "0");
      await refused("GET", `/suppliers/${sur.id}/payables`, undefined, 404, "SUPPLIER_NOT_FOUND", other);
      await refused("POST", `/suppliers/${sur.id}/payments`, pay(1), 404, "SUPPLIER_NOT_FOUND", other);
      await refused("POST", `/suppliers/${sur.id}/opening-debts`, { ...op(), amount: "1" }, 404, "SUPPLIER_NOT_FOUND", other);
      const theirs = await supplier("Distribuidora Sur", other);
      await ok("POST", `/suppliers/${theirs.id}/opening-debts`, { ...op(), amount: "500" }, other);
      await refused("POST", `/suppliers/${theirs.id}/payments`, pay(1, { purchaseId: first.id }), 404, "PURCHASE_NOT_FOUND", other);
      await refused("POST", `/suppliers/${theirs.id}/payments`, pay(1, { openingDebtId: debt.id }), 404, "OPENING_DEBT_NOT_FOUND", other);
      await refused("POST", `/suppliers/${theirs.id}/payments/${partial.payment.id}/reverse`, { ...op(), reason: "Ajeno" }, 404, "PAYMENT_NOT_FOUND", other);
      assert.equal((await account_(sur.id)).debt, "69000");
    });

    await check("Abonos, purchases, opening debts and reversals at once: no deadlock, no negative balance, and what is owed is what the ledger says", async () => {
      const started = Date.now(), este = await supplier("Comercial Este"), url = `/suppliers/${este.id}`;
      await ok("POST", `${url}/opening-debts`, { ...op(), amount: "50000" });
      const undo = (await ok("POST", `${url}/payments`, pay(10000))).payment.id;
      // 40.000 owed and 12 abonos of 9.000 at once with 6 purchases of 5.000 on credit and one reversal: some abonos do not fit.
      const results = await Promise.all([...Array.from({ length: 12 }, () => call("POST", `${url}/payments`, pay(9000))),
        ...Array.from({ length: 6 }, () => call("POST", "/purchases", buy(este.id, 5000, credit(5000)))), call("POST", `${url}/payments/${undo}/reverse`, { ...op(), reason: "Ensayo" })]);
      assert.ok(results.every(r => r.status === 201 || (r.status === 409 && ["PAYMENT_EXCEEDS_DEBT", "NO_OPEN_DEBT"].includes(r.body.error))), results.map(r => r.text.slice(0, 160)).join("\n"));
      assert.ok(results.slice(12).every(r => r.status === 201), "purchases and the reversal always enter");
      const paid = results.slice(0, 12).filter(r => r.status === 201).length, a = await account_(este.id);
      assert.equal(a.debt, String(50000 + 30000 - paid * 9000)); assert.equal(a.movements.at(-1).balance, a.debt);
      assert.ok(a.movements.every((m: Json) => BigInt(m.balance) >= 0n) && a.documents.every((d: Json) => BigInt(d.balance) > 0n));
      observations.concurrency = { abonosQueEntraron: paid, ms: Date.now() - started };
    });

    await check("The fingerprint of B-1 agrees with «Lo que debo» of every account", async () => {
      const mine = BigInt((await ok("GET", "/payables")).total), theirs = BigInt((await ok("GET", "/payables", undefined, other)).total);
      assert.ok(mine > 0n && theirs > 0n); assert.equal((await fingerprint()).deudaProveedores, String(mine + theirs));
    });

    await check("Closing the account: the preview tells the debt without asking for a confirmation, and every new text is anonymized while the figures stay", async () => {
      const last = await account("Cierra"), who = last, seller = (await ok("POST", "/suppliers", { ...op(), name: "Marta SECRETO", phone: "3001112233", note: "SECRETO casa" }, who)).supplier, url = `/suppliers/${seller.id}`;
      const own = await variant(who);
      await ok("POST", "/purchases", { ...op(), supplierId: seller.id, purchasedOn: today, invoiceReference: "SECRETO-1", note: "SECRETO nota", payment: { method: "OTHER", methodNote: "SECRETO bono", paidAmount: "400", creditAmount: "600" }, lines: [{ itemId: own, quantity: 1, unitCost: "1000" }] }, who);
      await ok("POST", `${url}/opening-debts`, { ...op(), amount: "900", note: "SECRETO cuaderno" }, who);
      const abono = await ok("POST", `${url}/payments`, pay(700, { method: "OTHER", methodNote: "SECRETO medio", reference: "SECRETO recibo" }), who);
      await ok("POST", `${url}/payments/${abono.payment.id}/reverse`, { ...op(), reason: "SECRETO motivo" }, who);
      const preview = (await ok("GET", "/auth/close/preview", undefined, who)).preview;
      assert.deepEqual([preview.supplierDebts, preview.requiresConfirmation], [{ total: "1500", suppliers: 1 }, false]);
      await requestAccountClosure(who.id, {} as never, db as never, async () => {});
      for (let i = 0; i < 50 && await db.$transaction(tx => runAccountPrivacyBatch(tx, who.id)) > 0; i += 1);
      const where = { where: { ownerId: who.id } };
      const left = JSON.stringify([await db.supplier.findMany(where), await db.purchase.findMany(where), await db.supplierOpeningDebt.findMany(where), await db.supplierPayment.findMany(where), await db.purchaseOperation.findMany(where)], (_k, v) => typeof v === "bigint" ? v.toString() : v);
      assert.ok(!left.includes("SECRETO") && !left.includes("3001112233"), "no personal text stays");
      assert.deepEqual([await db.supplierPayment.count(where), await db.supplierPaymentAllocation.count(where), await db.purchaseOperation.count(where)], [2, 4, 0], "the figures stay, the receipts go");
      assert.equal((await call("GET", "/payables", undefined, who)).status, 401);
    });

    for (const name of passed) console.log(`PASS ${name}`);
    console.log(JSON.stringify({ observations }));
    console.log(`${passed.length} passed, 0 failed`);
  } finally {
    api?.close(); storage.server.close(); await disconnect(); await close();
  }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).replace(/\w+:\/\/\S+/g, "[url]").slice(0, 2500) : "ERROR"); process.exitCode = 1; });
