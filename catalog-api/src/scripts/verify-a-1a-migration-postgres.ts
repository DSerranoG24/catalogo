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
 * A-1a (docs/business-contract.md, 13; runbook docs/despliegue-a-1a.md): the five migrations of business and members over the data that the
 * published API leaves. The preflight before and after; the connection cut in the middle and the retry; no row of any table changes; the
 * same figures in every screen; the way back and again; and the rules of the database.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-a-1a-migration-postgres.js. Never production.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of the preflight and JSON answers, checked field by field.
type Any = any;
const STEPS = ["20261226100000_businesses", "20261226110000_business_owns_inventory", "20261226120000_business_owns_sales", "20261226130000_business_owns_rest", "20261226140000_business_actor_member"];

async function main() {
  const later = (await readdir(path.resolve("prisma/migrations"))).filter(name => /^\d/.test(name) && name > STEPS[4]!).sort();
  const schema = await createMigratedSchema("business_migration", { holdBack: [...STEPS, ...later] }), { db } = schema;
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
      calls += 1; const answer = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${who.token}`, "x-forwarded-for": `10.1.${calls >> 8}.${calls & 255}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await answer.text(); return { status: answer.status, text, body: (text.startsWith("{") ? JSON.parse(text) : null) as Any };
    };
    const ok = async (who: { token: string }, method: string, url: string, body?: object) => { const answer = await call(who, method, url, body); assert.ok(answer.status < 300, `${method} ${url} ${answer.status} ${answer.text.slice(0, 300)}`); return answer.body?.result ?? answer.body; };

    const tables = (await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`).map(row => row.name);
    /** Content and place of each row: a rewrite, even with the same values, changes ctid and xmin. An empty column that A-1c adds is not a change. */
    const digest = async () => { const out: Record<string, string> = {}; for (const table of tables) out[table] = JSON.stringify((await db.$queryRawUnsafe(`SELECT count(*)::int AS n, md5(string_agg(jsonb_strip_nulls(to_jsonb(t))::text || ctid::text || xmin::text, ',' ORDER BY ctid)) AS hash FROM "${table}" t`) as Any[])[0]); return out; };
    const rules = async () => Object.fromEntries((json<Any[]>(await db.$queryRaw`SELECT conrelid::regclass::text || '.' || conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND contype <> 't'
      UNION ALL SELECT tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = current_schema()::regnamespace AND NOT tgisinternal
      UNION ALL SELECT 'función.' || proname || '(' || pg_get_function_identity_arguments(oid) || ')', md5(regexp_replace(prosrc, '\\s+', ' ', 'g')) FROM pg_proc WHERE pronamespace = current_schema()::regnamespace`)).map(row => [row.name, row.def]));
    const text = (await readFile(path.resolve("../docs/sql/verify-a-1a-preflight.sql"), "utf8")).split(/\r?\n/).filter(line => !line.startsWith("--")).join("\n");
    const preflight = async (migrated: boolean) => { const out: Any[] = []; for (const statement of text.split(";").map(part => part.trim()).filter(part => part.startsWith("SELECT"))) out.push(!migrated && statement.includes("negocios_mal") ? [] : json(await db.$queryRawUnsafe(statement))); return out; };
    const log = async () => Object.fromEntries(json<Any[]>(await db.$queryRaw`SELECT migration_name AS name, CASE WHEN rolled_back_at IS NOT NULL THEN 'revertida' WHEN finished_at IS NULL THEN 'fallida' ELSE 'aplicada' END AS state FROM _prisma_migrations WHERE migration_name >= ${STEPS[0]!} ORDER BY started_at`).filter(row => STEPS.includes(row.name)).map(row => [row.name, row.state]));
    // The rules as they were, read before anything of A-1a. The API needs the business since A-1b, so the data are written with the migrations on
    // and then the way back leaves the database as the published API had it.
    const rulesBefore = await rules(); assert.equal((await schema.release([...STEPS, ...later])).status, 0);

    // Two open accounts with movement in every module, and one closed before.
    const s = await privacyServices(db);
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
      await seedPurchases(db, user.id, items[1]!, { supplier: marks.purchaseSupplier, phone: marks.purchasePhone, note: marks.purchaseNote, invoice: marks.invoice, methodNote: marks.supplierMethodNote, reference: marks.supplierReference, reason: marks.supplierReason, debtNote: marks.supplierDebtNote, voidReason: marks.purchaseVoid });
      const categories = json<Any>(await s.expenses.seedCategories(user.id, op())).categories;
      await s.expenses.createExpense(user.id, { ...op(), expenseDate: s.today, amount: "30000", categoryId: categories[0].id, paymentMethod: "CASH", description: "Internet" } as never);
      // The order goes in SQL: the answer of this branch already reads the author as a member.
      await db.$executeRaw`INSERT INTO service_settings ("ownerId", "lastOrderNumber", "updatedAt") VALUES (${user.id}, 0, now()) ON CONFLICT DO NOTHING`.catch(() => undefined);
      return { ...who, items, customer, sell };
    };
    const A = await account("ANTA"), B = await account("ANTB");
    const closed = (await db.user.create({ data: { email: `${randomUUID()}@closed.invalid`, closedAt: new Date("2026-11-02T10:00:00Z") } })).id;

    const SCREENS = ["/dashboard/summary?periodo=hoy", "/dashboard/summary?days=30", "/dashboard/summary?days=90", "/inventory/summary", "/inventory/products", "/inventory/items", "/receivables/summary", "/receivables", "/sales", "/customers",
      "/payables", "/purchases", "/suppliers", "/supplier-returns", "/service-orders/summary", "/service-orders", `/expenses/overview?month=${s.today.slice(0, 7)}`, `/expenses?from=${s.addDays(s.today, -30)}&to=${s.today}`];
    const screens = async () => { const out: Record<string, Any> = {}; for (const [name, who] of Object.entries({ A, B })) for (const url of SCREENS) { const answer = await call(who, "GET", url); out[`${name} ${url}`] = [answer.status, answer.text.replace(/"(generatedAt|asOf|now|updatedAt)":"[^"]+"/g, "")]; } return out; };
    const screensBefore = await screens();
    const goBack = async () => {
      // The later migrations build on A-1a: they go back first, as in production.
      // F2c-8 only replaced a function: going back without it changes nothing.
      assert.equal(schema.runSql("../docs/sql/f2c-8-vuelta.sql").status, 0, schema.output().text);
      if ((await db.$queryRaw<{ on: boolean }[]>`SELECT to_regclass('service_order_estimates') IS NOT NULL AS "on"`)[0]!.on) assert.equal(schema.runSql("../docs/sql/f4-8-vuelta.sql").status, 0, schema.output().text);
      if ((await db.$queryRaw<{ on: boolean }[]>`SELECT to_regclass('business_activity') IS NOT NULL AS "on"`)[0]!.on) assert.equal(schema.runSql("../docs/sql/a-1c-vuelta.sql").status, 0, schema.output().text);
      assert.equal(schema.runSql("../docs/sql/a-1a-vuelta.sql").status, 0, schema.output().text); assert.deepEqual([...new Set(Object.values(await log()))], ["revertida"]); };
    await goBack(); assert.deepEqual(await rules(), rulesBefore);
    const [before, rowsBefore] = [await preflight(false), await digest()];
    await check("Preflight before: nothing of A-1a, 42 keys of ownership and 23 of author towards people, and no author that is not the owner", async () => {
      assert.equal(before.length, 7); assert.deepEqual(before[0], []); assert.deepEqual(before[1], [{ propiedad: "42", autor: "23", sin_validar: "0" }]);
      assert.ok(Object.values(before[2][0]).every(value => value === "0"), JSON.stringify(before[2])); assert.ok(!before[4].some((row: Any) => STEPS.includes(row.migracion) && !row.revertida));
      for (const [url, [status]] of Object.entries(screensBefore)) assert.equal(status, 200, url);
    });

    // Somebody reads "Sale" for a long time: step 3 cannot take its tables. There the connection is cut.
    await check("The connection cut in the middle: steps 1 and 2 stay, step 3 leaves nothing, and the retry finishes", async () => {
      let free = () => {}; const busy = new Promise<void>(resolve => { free = resolve; });
      const reader = db.$transaction(async tx => { await tx.$executeRaw`LOCK TABLE "Sale" IN ACCESS SHARE MODE`; await busy; }, { timeout: 60000 });
      const deploy = schema.releaseMeanwhile(STEPS); let cut = 0;
      for (let i = 0; i < 300 && !cut; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        const [state] = await db.$queryRaw<{ ready: boolean }[]>`SELECT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = ${STEPS[2]!} AND finished_at IS NULL) AS ready`;
        // Only the connection of this deploy: another suite that migrates its own schema at the same time spends here less than 0.1 s.
        if (state!.ready) cut = Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(pg_terminate_backend(pid)) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '-- A-1a, paso 3 de 5%' AND query_start < now() - interval '1 second'`)[0]!.n);
      }
      assert.ok(cut >= 1, "the connection was cut"); assert.notEqual((await deploy).status, 0); free(); await reader;
      assert.deepEqual(await log(), { [STEPS[0]!]: "aplicada", [STEPS[1]!]: "aplicada", [STEPS[2]!]: "fallida", [STEPS[3]!]: "revertida", [STEPS[4]!]: "revertida" });
      const half = await rules(); assert.ok(half["\"Sale\".\"Sale_userId_fkey\""]?.includes("REFERENCES users") ?? Object.entries(half).some(([name, def]) => name.includes("Sale_userId_fkey") && String(def).includes("users(")), "step 3 left nothing");
      assert.notEqual(schema.deploy().status, 0); assert.equal(schema.output().code, "P3009", "Prisma refuses to go on until it is resolved");
      assert.equal(schema.rolledBack(STEPS[2]!).status, 0); const started = Date.now(); assert.equal(schema.deploy().status, 0); observations.retryMs = Date.now() - started;
      const [failedOnce] = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM _prisma_migrations WHERE migration_name = ${STEPS[2]!}`; assert.equal(Number(failedOnce!.n), 3, "the one of the data, the one cut and the retry");
    });
    await check("Preflight after: 15 objects, no key of ownership towards people, the same figures, one business and one owner per account", async () => {
      const after = await preflight(true); assert.equal(after[0].length, 15); assert.deepEqual(after[1], [{ propiedad: "0", autor: "1", sin_validar: "0" }]); assert.deepEqual([after[2], after[3]], [before[2], before[3]]);
      assert.deepEqual(after[6], [{ negocios: "3", miembros: "3", cuentas: "3", negocios_mal: "0", duenos_mal: "0" }]);
      assert.deepEqual(json<Any[]>(await db.$queryRaw`SELECT id, "closedAt" IS NOT NULL AS closed FROM businesses ORDER BY id`), [A.id, B.id, closed].sort().map(id => ({ id, closed: id === closed })));
    });
    await check(`Not one row of the ${tables.length} tables changed nor was rewritten, and the ${SCREENS.length} screens of the two accounts answer the same, byte by byte`, async () => { assert.deepEqual(await digest(), rowsBefore); assert.deepEqual(await screens(), screensBefore); });

    const rulesAfter = await rules();
    await check("The way back: the rules of the database are the ones from before, with the same rows; and it applies again", async () => {
      await goBack(); assert.deepEqual(await rules(), rulesBefore); assert.deepEqual(await digest(), rowsBefore);
      assert.equal(schema.deploy().status, 0); assert.deepEqual(await rules(), rulesAfter); assert.deepEqual(await digest(), rowsBefore);
      assert.deepEqual([...new Set(Object.values(await log()))], ["aplicada"]); assert.deepEqual(await screens(), screensBefore);
    });
    // «With sales in progress» and «the application with the migration by halves» were measured with the API published then, which did not need the
    // business (contract, 14.6). Since A-1b no API of this repository works without A-1a, which is already applied in production.

    const refuses = (run: Promise<unknown>, code: RegExp) => assert.rejects(run, code);
    await check("A new account brings its business; closing the account closes it, and a closed business does not open again", async () => {
      const id = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id, own = await db.business.findUniqueOrThrow({ where: { id }, include: { members: true } });
      assert.ok(own.openedAt && !own.closedAt); assert.deepEqual(own.members.map(member => [member.userId, member.role, member.status]), [[id, "OWNER", "ACTIVE"]]);
      const closedAt = new Date("2026-12-24T12:00:00Z"); await db.user.update({ where: { id }, data: { closedAt } });
      assert.equal((await db.business.findUniqueOrThrow({ where: { id } })).closedAt?.toISOString(), closedAt.toISOString());
      await refuses(db.business.update({ where: { id }, data: { closedAt: null } }), /BUSINESS_IMMUTABLE/); await refuses(db.business.delete({ where: { id } }), /BUSINESS_IMMUTABLE/);
      await refuses(db.catalog.create({ data: { userId: id, name: "Tienda", slug: `t-${id}` } }), /ACCOUNT_CLOSED/);
    });
    await check("An open business always has an active owner, also when two leave at once; a member is never deleted nor moved", async () => {
      const mine = { businessId_userId: { businessId: A.id, userId: A.id } }, second = { businessId_userId: { businessId: A.id, userId: B.id } }, out = { status: "INACTIVE" as const, deactivatedAt: new Date() };
      await refuses(db.businessMember.update({ where: mine, data: out }), /LAST_OWNER/); await refuses(db.businessMember.update({ where: mine, data: { role: "ADMIN" } }), /LAST_OWNER/);
      await refuses(db.business.create({ data: { id: randomUUID() } }), /LAST_OWNER/); await refuses(db.businessMember.delete({ where: mine }), /BUSINESS_MEMBER_IMMUTABLE/); await refuses(db.businessMember.update({ where: mine, data: { userId: B.id } }), /BUSINESS_MEMBER_IMMUTABLE|Unique/);
      await db.businessMember.create({ data: { businessId: A.id, userId: B.id, role: "OWNER" } });
      const both = await Promise.allSettled([db.businessMember.update({ where: mine, data: out }), db.businessMember.update({ where: second, data: out })]);
      assert.deepEqual(both.map(result => result.status).sort(), ["fulfilled", "rejected"]); assert.equal(await db.businessMember.count({ where: { businessId: A.id, role: "OWNER", status: "ACTIVE" } }), 1);
      await db.businessMember.update({ where: mine, data: { status: "ACTIVE", deactivatedAt: null } }); await db.businessMember.update({ where: second, data: out });
    });
    await check("The author of a change is a member of the business of the row; a stranger is refused by the database", async () => {
      const stranger = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid` } })).id, move = (actorUserId: string) => db.inventoryMovement.create({ data: { itemId: A.items[1]!, key: randomUUID(), type: "IN", quantity: 1, previousStock: 0, resultingStock: 1, delta: 1, reason: "Prueba", actorUserId, origin: "MANUAL" } });
      await refuses(move(stranger), /INVENTORY_MOVEMENT_ACTOR/); await refuses(db.inventoryItem.update({ where: { id: A.items[1]! }, data: { archivedAt: new Date(), archivedById: stranger } }), /archivedById_fkey|Foreign key/i);
      await refuses(db.$executeRaw`INSERT INTO device_brands (id, "ownerId", "createdById", "updatedById", "updatedAt") VALUES (${randomUUID()}, ${A.id}, ${stranger}, ${A.id}, now())`, /device_brands_createdById_fkey/);
      await move(B.id); // it is a member of A since the check before
    });
    await check("Going back is refused once there is a second member", async () => { assert.notEqual(schema.runSql("../docs/sql/a-1a-vuelta.sql").status, 0); assert.match(schema.output().text, /A1_YA_HAY_EQUIPO/); assert.deepEqual([...new Set(Object.values(await log()))], ["aplicada"]); });
    console.log(JSON.stringify({ migrations: STEPS.length, passed, observations }, null, 2));
  } finally { api?.closeAllConnections(); api?.close(); await disconnect(); await schema.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
