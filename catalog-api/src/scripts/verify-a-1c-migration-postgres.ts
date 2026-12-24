import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { json, markedValues, op, privacyServices } from "./privacy-fixture";
import { seedPurchases } from "./purchase-fixture";

/**
 * A-1c (docs/business-contract.md, 8 and 13; runbook docs/despliegue-a-1c.md): the author in 22 tables and the activity of the business. The
 * preflight before and after; the connection cut in the middle and the retry; not one row changed, rewritten nor signed; the same figures; the way
 * back and again; sales in progress while it is applied; and the rules of the database.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-a-1c-migration-postgres.js. Never production.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of the preflight and JSON answers, checked field by field.
type Any = any;
const STEP = "20261227100000_business_author", BACK = "../docs/sql/a-1c-vuelta.sql";

async function main() {
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > STEP).sort();
  const schema = await createMigratedSchema("business_author", { holdBack: [STEP, ...later] }), { db } = schema;
  process.env.SUPABASE_URL = "http://127.0.0.1:9"; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  process.env.SERVICE_SECRET_KEYS = `k1:${Buffer.alloc(32, 7).toString("base64")}`;
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js"), { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening"); const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    let calls = 0;
    const call = async (who: { token: string }, method: string, url: string, body?: object) => {
      calls += 1; const answer = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, "x-forwarded-for": `10.2.${calls >> 8}.${calls & 255}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await answer.text(); return { status: answer.status, text, body: (text.startsWith("{") ? JSON.parse(text) : null) as Any };
    };
    const ok = async (who: { token: string }, method: string, url: string, body?: object) => { const answer = await call(who, method, url, body); assert.ok(answer.status < 300, `${method} ${url} ${answer.status} ${answer.text.slice(0, 300)}`); return answer.body?.result ?? answer.body; };

    const tables = (await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`).map(row => row.name);
    /** Content and place of each row: a rewrite, even with the same values, changes ctid and xmin. */
    const digest = async () => { const out: Record<string, string> = {}; for (const table of tables) out[table] = JSON.stringify((await db.$queryRawUnsafe(`SELECT count(*)::int AS n, md5(string_agg((to_jsonb(t) - 'actorId')::text || coalesce(to_jsonb(t) ->> 'actorId', '-') || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM "${table}" t`) as Any[])[0]); return out; };
    const rules = async () => Object.fromEntries((json<Any[]>(await db.$queryRaw`SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal
      UNION ALL SELECT 'función.' || proname || '(' || pg_get_function_identity_arguments(oid) || ')', md5(regexp_replace(prosrc, '\\s+', ' ', 'g')) FROM pg_proc WHERE pronamespace = current_schema()::regnamespace`)).map(row => [row.name, row.def]));
    const text = (await readFile(path.resolve("../docs/sql/verify-a-1c-preflight.sql"), "utf8")).split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n");
    const preflight = async (migrated: boolean) => { const out: Any[] = []; for (const statement of text.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("con_autor") ? [] : json(await db.$queryRawUnsafe(statement))); return out; };
    const log = async () => Object.fromEntries(json<Any[]>(await db.$queryRaw`SELECT migration_name AS name, CASE WHEN rolled_back_at IS NOT NULL THEN 'revertida' WHEN finished_at IS NULL THEN 'fallida' ELSE 'aplicada' END AS state FROM _prisma_migrations WHERE migration_name = ${STEP} ORDER BY started_at`).map(row => [row.name, row.state]));
    // Two accounts with movement in every module, written with this API before the migration: it only signs what the database already can.
    const s = await privacyServices(prisma);
    const account = async (label: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: `Dueña ${label}` } }), marks = markedValues(label, s.imeiCheckDigitValid);
      const who = { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
      const created = await ok(who, "POST", "/inventory/products/quick", { ...op(), product: { name: "Forro" }, variants: ["Rojo", "Azul"].map((value, n) => ({ sku: `F-${n}`, attributes: [{ name: "Color", value }], price: "20000", cost: "9000", initialStock: 50 })) });
      const items = ((created.result ?? created).variantIds ?? (await db.inventoryItem.findMany({ where: { userId: user.id } })).map(item => item.id)) as string[];
      const customer = (await db.customer.create({ data: { ownerId: user.id, fullName: marks.name, phone: marks.phone } })).id;
      const sell = async (credit: boolean) => {
        const draft = json<Any>(await s.sales.create(user.id, { ...op(), customerId: customer } as never)), lined = json<Any>(await s.sales.updateDraft(user.id, draft.id, { operationId: randomUUID(), expectedVersion: draft.version, lines: [{ inventoryItemId: items[0], quantity: 2, unitDiscount: "0" }] } as never));
        const confirmed = json<Any>(await s.sales.confirm(user.id, draft.id, { ...op(), expectedVersion: lined.version, payments: credit ? [] : [{ method: "CASH", amount: "40000" }] } as never));
        return json<Any>(await s.sales.transition(user.id, draft.id, { ...op(), expectedVersion: confirmed.version, ...(credit ? { creditAmount: "40000" } : {}) } as never));
      };
      await sell(false); const credit = await sell(true);
      await s.cartera.receipt(user.id, customer, { ...op(), amount: "15000", method: "CASH", saleId: credit.id } as never);
      await seedPurchases(prisma, user.id, items[1]!, { supplier: marks.purchaseSupplier, phone: marks.purchasePhone, note: marks.purchaseNote, invoice: marks.invoice, methodNote: marks.supplierMethodNote, reference: marks.supplierReference, reason: marks.supplierReason, debtNote: marks.supplierDebtNote, voidReason: marks.purchaseVoid });
      const categories = json<Any>(await s.expenses.seedCategories(user.id, op())).categories;
      await s.expenses.createExpense(user.id, { ...op(), expenseDate: s.today, amount: "30000", categoryId: categories[0].id, paymentMethod: "CASH", description: "Internet" } as never);
      return { ...who, items, customer, sell };
    };
    const A = await account("ANTA"), B = await account("ANTB");

    const SCREENS = ["/dashboard/summary?periodo=hoy", "/dashboard/summary?days=30", "/dashboard/summary?days=90", "/inventory/summary", "/inventory/products", "/inventory/items", "/receivables/summary", "/receivables", "/sales", "/customers",
      "/payables", "/purchases", "/suppliers", "/supplier-returns", "/service-orders/summary", "/service-orders", `/expenses/overview?month=${s.today.slice(0, 7)}`, `/expenses?from=${s.addDays(s.today, -30)}&to=${s.today}`];
    const screens = async () => { const out: Record<string, Any> = {}; for (const [name, who] of Object.entries({ A, B })) for (const url of SCREENS) { const answer = await call(who, "GET", url); out[`${name} ${url}`] = [answer.status, answer.text.replace(/"(generatedAt|asOf|now|updatedAt)":"[^"]+"/g, "")]; } return out; };
    const screensBefore = await screens();
    const goBack = async () => { assert.equal(schema.runSql(BACK).status, 0, schema.output().text); assert.deepEqual([...new Set(Object.values(await log()))], ["revertida"]); };
    const [rulesBefore, before, rowsBefore] = [await rules(), await preflight(false), await digest()];
    await check("Preflight before: nothing of A-1c, the 22 tables, the members and their 23 keys", async () => {
      assert.equal(before.length, 6); assert.deepEqual(before[0], []); assert.deepEqual(before[1], [{ tablas: "22", miembros: true, autores: "23", sin_validar: "0" }]);
      assert.equal(before[3].length, 5); assert.ok(before[3].every((row: Any) => row.aplicada && !row.revertida));
      for (const [url, [status]] of Object.entries(screensBefore)) assert.equal(status, 200, url);
    });

    // Somebody reads "Sale" for a long time: it cannot take its tables. There the connection is cut.
    await check("The connection cut in the middle leaves nothing, the application goes on, Prisma asks to resolve it, and the retry finishes", async () => {
      let free = () => {}; const busy = new Promise<void>(resolve => { free = resolve; });
      const reader = db.$transaction(async tx => { await tx.$executeRaw`LOCK TABLE "Sale" IN ACCESS SHARE MODE`; await busy; }, { timeout: 60000 });
      const deploy = schema.releaseMeanwhile([STEP]); let cut = 0;
      for (let i = 0; i < 300 && !cut; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        // Only the connection of this deploy: another suite that migrates its own schema at the same time spends here less than 0.1 s.
        cut = Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(pg_terminate_backend(pid)) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '-- A-1c: quién hizo cada cosa%' AND query_start < now() - interval '1 second'`)[0]!.n);
      }
      assert.ok(cut >= 1, "the connection was cut"); assert.notEqual((await deploy).status, 0); free(); await reader;
      assert.deepEqual(await log(), { [STEP]: "fallida" }); assert.deepEqual(await rules(), rulesBefore); assert.deepEqual(await digest(), rowsBefore); assert.deepEqual(await screens(), screensBefore);
      assert.notEqual(schema.deploy().status, 0); assert.equal(schema.output().code, "P3009", "Prisma refuses to go on until it is resolved");
      assert.equal(schema.rolledBack(STEP).status, 0); const started = Date.now(); assert.equal(schema.deploy().status, 0); observations.retryMs = Date.now() - started;
    });
    await check("Preflight after: 27 objects, 46 keys of author, the same figures and nobody signs what was there", async () => {
      const after = await preflight(true); assert.equal(after[0].length, 27); assert.deepEqual(after[1], [{ tablas: "22", miembros: true, autores: "46", sin_validar: "0" }]); assert.deepEqual(after[2], before[2]);
      assert.deepEqual(after[5], [{ con_autor: "0", actividad: "0" }]);
    });
    await check(`Not one row of the ${tables.length} tables changed nor was rewritten, and the ${SCREENS.length} screens of the two accounts answer the same, byte by byte`, async () => { assert.deepEqual(await digest(), rowsBefore); assert.deepEqual(await screens(), screensBefore); });
    const rulesAfter = await rules();
    await check("The way back: the rules of the database are the ones from before, with the same rows; and it applies again", async () => {
      await goBack(); assert.deepEqual(await rules(), rulesBefore); assert.deepEqual(await digest(), rowsBefore);
      assert.equal(schema.deploy().status, 0); assert.deepEqual(await rules(), rulesAfter); assert.deepEqual(await digest(), rowsBefore); assert.deepEqual(await screens(), screensBefore);
      await goBack();
    });
    await check("With sales in progress: it is applied, not one sale fails, and the ones of before stay without an author", async () => {
      const old = new Set((await prisma.sale.findMany({ select: { id: true } })).map(row => row.id)); let end = false, sold = 0; const wrong: string[] = [];
      const seller = async (who: typeof A) => { while (!end) { try { await who.sell(false); sold += 1; } catch (error) { wrong.push(String(error).slice(0, 200)); } await new Promise(resolve => setTimeout(resolve, 150)); } };
      const sellers = [seller(A), seller(B)]; await new Promise(resolve => setTimeout(resolve, 500));
      const { status } = await schema.releaseMeanwhile([STEP]); await new Promise(resolve => setTimeout(resolve, 700)); end = true; await Promise.all(sellers);
      assert.equal(status, 0); assert.deepEqual(wrong, []); assert.ok(sold > 4, String(sold)); observations.soldMeanwhile = sold;
      const sales = await db.sale.findMany({ select: { id: true, userId: true, actorId: true } }); assert.ok(sales.filter(row => old.has(row.id)).every(row => row.actorId === null));
      assert.ok(sales.every(row => row.actorId === null || row.actorId === row.userId)); assert.ok(sales.some(row => row.actorId !== null), "the last ones are signed");
    });

    const refuses = (run: Promise<unknown>, code: RegExp) => assert.rejects(run, code), category = async (ownerId: string) => (await db.expenseCategory.findFirstOrThrow({ where: { ownerId } })).id;
    const stranger = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id;
    const debt = (tx: Pick<typeof db, "customerOpeningDebt">) => tx.customerOpeningDebt.create({ data: { ownerId: A.id, customerId: A.customer, amount: 1000n, dueDate: new Date("2026-12-30"), operationId: randomUUID() } });
    await check("The author comes from the transaction and ends with it; without one it stays empty; a stranger is refused by the database", async () => {
      const as = (id: string) => db.$transaction(async tx => { await tx.$executeRaw`SELECT set_config('app.actor_id', ${id}, true)`; return debt(tx as never); });
      assert.equal((await as(A.id)).actorId, A.id); for (let i = 0; i < 12; i++) assert.equal((await debt(db)).actorId, null, "no connection remembers it");
      await refuses(as(stranger), /customer_opening_debts_actorId_fkey|Foreign key/i); await refuses(as(B.id), /customer_opening_debts_actorId_fkey|Foreign key/i);
      await db.businessMember.create({ data: { businessId: A.id, userId: B.id, role: "SELLER" } }); assert.equal((await as(B.id)).actorId, B.id);
    });
    await check("What the system generates has no author, whoever opens the screen; the fixed expense does", async () => {
      await ok(A, "POST", "/expenses/recurring", { ...op(), description: "Arriendo", categoryId: await category(A.id), paymentMethod: "CASH", estimatedAmount: "1000", frequency: "MONTHLY", interval: 1, anchorDate: s.today });
      const template = await db.recurringExpenseTemplate.findFirstOrThrow({ where: { ownerId: A.id } }), generated = await db.scheduledExpensePayment.findMany({ where: { templateId: template.id } });
      assert.equal(template.actorId, A.id); assert.ok(generated.length); assert.ok(generated.every(row => row.actorId === null && row.occurrenceDate));
    });
    await check("The activity: only ids and fixed names, of a member, and nobody changes nor deletes it until its business is closed and cleaned up", async () => {
      await ok(A, "PATCH", `/customers/${A.customer}`, { notes: "Nota privada" });
      const row = await db.businessActivity.findFirstOrThrow({ where: { businessId: A.id } }); assert.deepEqual([row.actorId, row.action, row.entityKind, row.entityId], [A.id, "CUSTOMER_UPDATED", "CUSTOMER", A.customer]);
      const base = { businessId: A.id, actorId: A.id, action: "ORDER_DELETED", entityKind: "ORDER" };
      for (const bad of [{ action: "Cliente Ana" }, { entityKind: "un texto" }, { entityId: "300 555 0101" }, { operationId: "a@b.co" }]) await refuses(db.businessActivity.create({ data: { ...base, ...bad } }), /business_activity_valid/);
      await refuses(db.businessActivity.create({ data: { ...base, actorId: stranger } }), /actorId_fkey|Foreign key/i);
      for (const run of [db.businessActivity.update({ where: { id: row.id }, data: { action: "ORDER_DELETED" } }), db.businessActivity.delete({ where: { id: row.id } }), db.$executeRaw`TRUNCATE business_activity`]) await refuses(run, /BUSINESS_ACTIVITY_IMMUTABLE/);
      const clean = (id: string) => db.$transaction(async tx => { await tx.$executeRaw`SELECT set_config('app.privacy_scope', ${`account:${id}`}, true)`; return tx.businessActivity.deleteMany({ where: { businessId: id } }); });
      await refuses(clean(A.id), /BUSINESS_ACTIVITY_IMMUTABLE/);
      await ok(B, "PATCH", `/customers/${B.customer}`, { notes: "Nota privada" }); await db.user.update({ where: { id: B.id }, data: { closedAt: new Date() } });
      assert.equal((await clean(B.id)).count, 1); assert.equal(await db.businessActivity.count({ where: { businessId: A.id } }), 1);
    });
    console.log(JSON.stringify({ passed, observations }, null, 2));
  } finally { api?.closeAllConnections(); api?.close(); await disconnect(); await schema.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
