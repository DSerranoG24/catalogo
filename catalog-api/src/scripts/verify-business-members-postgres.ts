import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { UUID, isolationFixture } from "./business-isolation-fixture";
import { workday } from "./business-member-workday";
import { requestAccountClosure } from "../services/account-closure.service";

/**
 * A-1b (docs/business-contract.md, 5.2, 7, 8, 9 and 10): the API tells the person from the business, in EVERY endpoint of the real application.
 * Two businesses full of data and four people: M works in both, D was deactivated in A, X is in neither, and each one has its own business.
 *   - M sees and changes in each business only what is of that business, chosen by X-Business-Id, and every row it writes carries its name, in every column that says who (A-1c), and every write leaves a trace;
 *   - D and X get a 403 everywhere, never a 401, and their own business goes on;
 *   - who is deactivated while its request waits for the lock is refused, and closing an account leaves the other businesses in order.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-business-members-postgres.js. Never production.
 */
/** Writes that change nothing that has an author: they only calculate, repeat what already is so, or are of the system. */
const WITHOUT_TRACE = ["POST /customers/:id/reactivate", "POST /expenses/scheduled/sync", "POST /inventory/compatibilities/own-model-check",
  "POST /inventory/imports/:id/discard", "POST /inventory/imports/:id/review", "POST /orders/:orderId/customer-preview", "POST /supplier-returns/preview"];

async function main() {
  const f = await isolationFixture("business_members"), { db, call, ask, withIds, input, mine, withId, reads, rowsOf, idsOf, touching, READS, REFERENCES, CASES } = f;
  let failed = 0;
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { failed += 1; console.error(`FAIL ${name}`, error); } };
  const failures = async (run: () => Promise<string[]>) => { const found = await run(); assert.deepEqual(found, []); };
  try {
    const A = await f.business("NEGA"), B = await f.business("NEGB");
    const person = async (name: string) => { const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid`, name, emailVerifiedAt: new Date() } }); return { id: user.id, token: f.generateToken({ userId: user.id, email: user.email, sessionVersion: user.sessionVersion } as never) }; };
    const M = await person("Miembro de los dos"), D = await person("Desactivada"), X = await person("Ajena");
    for (const business of [A, B]) await db.businessMember.create({ data: { businessId: business.owner, userId: M.id, role: "ADMIN" } });
    await db.businessMember.create({ data: { businessId: A.owner, userId: D.id, role: "ADMIN", status: "INACTIVE", deactivatedAt: new Date() } });
    const inA = { token: M.token, business: A.owner }, inB = { token: M.token, business: B.owner };
    const start = await rowsOf(), idsA = idsOf(start, A.owner), rowsA = touching(start, idsA);
    // M is in both: its own id is no data of A.
    idsA.delete(M.id); idsA.delete(D.id);
    const cleanOfA = f.guard(idsA, f.secretsOf(A));
    const unavailable = (answer: { status: number; text: string }) => answer.status === 403 && JSON.parse(answer.text).error === "BUSINESS_UNAVAILABLE";

    await check("A person deactivated, one who is not a member and a bad header: 403 in every endpoint, never a 401; their own business goes on", () => failures(async () => {
      const wrong: string[] = [];
      for (const [name, who] of [["desactivada", { token: D.token, business: A.owner }], ["ajena", { token: X.token, business: A.owner }], ["otro dueño", { token: B.token, business: A.owner }], ["cabecera inválida", { token: A.token, business: `${A.owner}, ${B.owner}` }]] as const)
        for (const route of mine) { const answer = withId.includes(route) ? await ask(who, route, A.ids) : await call(who, route, withIds(route.split(" ")[1]!, A.ids), route.startsWith("GET ") ? undefined : {}); if (!unavailable(answer)) wrong.push(`${name}: ${route} ${answer.status} ${answer.text.slice(0, 120)}`); }
      for (const who of [D, X]) { const own = await call(who, "GET /customers", "/customers"); if (own.status !== 200 || JSON.parse(own.text).customers?.length) wrong.push(`negocio propio ${own.status}`); }
      // The routes of the person do not look at the business.
      for (const who of [D, X]) if ((await call({ ...who, business: A.owner }, "GET /me", "/me")).status !== 200) wrong.push("/me");
      return wrong;
    }));
    await check("None of it touched a row of A", async () => { const now = touching(await rowsOf(), idsA); assert.deepEqual(now.filter(row => !rowsA.includes(row)).map(row => row.slice(0, 200)), []); });

    await check("Working in B, the ids of A do not exist, although the same person also works in A", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of withId) { const answer = await ask(inB, route, A.ids, B.ids); cleanOfA(route, answer.text); if (answer.status !== (CASES[route]!.other ?? 404)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      for (const { route, url, says, body } of REFERENCES) { const sent = body(input(A.ids, B.ids)), answer = await call(inB, route, withIds(url ?? route.split(" ")[1]!, B.ids), sent); cleanOfA(route, answer.text, JSON.stringify(sent)); if (says ? answer.status !== 400 || !answer.text.includes(says) : ![404, 409].includes(answer.status) || /VERSION/.test(answer.text)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 200)}`); }
      return wrong;
    }));
    await check("Its lists are the ones of the business of the header: in A, the same answer as its owner; in B, nothing of A; without a header, its own", () => failures(async () => {
      const wrong: string[] = []; let compared = 0;
      for (const route of reads) {
        const spec = READS[route], url = withIds(spec?.url ?? route.split(" ")[1]!, A.ids);
        const [owner, member, again, other, own] = [await call(A, route, url), await call(inA, route, url), await call(A, route, url), await call(inB, route, url), await call(M, route, url)];
        cleanOfA(route, other.text); cleanOfA(route, own.text);
        if (member.status !== owner.status) wrong.push(`${route} ${member.status} ${owner.status}`);
        // What changes by itself (signed links, dates of a file) cannot be compared.
        if (owner.text === again.text) { compared += 1; if (member.text !== owner.text) wrong.push(`${route} answers another thing to the member`); }
      }
      observations.readsCompared = `${compared}/${reads.length}`; assert.ok(compared > reads.length * 0.8, String(compared));
      return wrong;
    }));

    await check("What it changes in A it finds, and every row it writes there carries its name, not the one of the owner", () => failures(async () => {
      const wrong: string[] = [];
      const columns = await db.$queryRaw<{ table: string; column: string }[]>`SELECT c.conrelid::regclass::text AS "table", a.attname AS "column" FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[2]
        WHERE c.contype = 'f' AND c.confrelid = 'business_members'::regclass AND c.connamespace = current_schema()::regnamespace`;
      // Only the columns that this code knows: rehearse:previous-api runs it over a database with newer migrations.
      const known = new Set(Prisma.dmmf.datamodel.models.flatMap(model => model.fields.map(field => `${model.dbName ?? model.name}.${field.dbName ?? field.name}`)));
      const authors = [...columns.map(row => ({ table: row.table.replaceAll('"', "").split(".").pop()!, column: row.column })).filter(({ table, column }) => known.has(`${table}.${column}`)), { table: "inventory_movements", column: "actorUserId" }];
      // The authors of before, the movements, the ones of A-1c, the activity and the estimates of F4-8: a table can only add more.
      assert.ok(authors.length >= 23 + 1 + 22 + 1 + 1, `only ${authors.length} columns say who`);
      const place = (row: { table: string; text: string; id?: string }) => { const value = JSON.parse(row.text); return `${row.table} ${row.id ?? value.operationId}`; };
      const before = new Map((await rowsOf()).map(row => [place(row), JSON.parse(row.text)]));
      // What M has signed, before and after each write: a write that changes nothing of it left no trace of who did it.
      const trace = `SELECT md5(string_agg(h, ',' ORDER BY h)) AS h FROM (${authors.map(({ table, column }) => `SELECT md5('${table}.${column}' || t::text) AS h FROM "${table}" t WHERE "${column}" = $1`).join(" UNION ALL ")}) x`;
      const signature = async () => (await db.$queryRawUnsafe<{ h: string }[]>(trace, M.id))[0]!.h, untraced = new Set<string>(), traced = new Set<string>();
      const watched = async (route: string, send: () => ReturnType<typeof call>) => {
        const was = await signature(), answer = await send(), name = route.replace(UUID, ":id");
        if (answer.status < 300 && (!route.startsWith("GET ") || route.includes("export"))) (await signature() === was ? untraced : traced).add(name);
        // Who did it is not in the answers yet (contract, 15): only where it already was, the history of an order.
        if (/"actorId"/.test(answer.text) && !/\/service-orders/.test(name)) wrong.push(`${name} answers actorId`);
        return answer;
      };
      await workday(f, inA, A.ids, (who, route, url, body) => watched(route, () => call(who, route, url, body)));
      for (const { route, url, body } of REFERENCES) { const answer = await watched(route, () => call(inA, route, withIds(url ?? route.split(" ")[1]!, A.ids), body(input(A.ids, A.ids)))); if (answer.status === 401 || answer.status === 403 || answer.status >= 500) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      for (const route of f.controlOrder()) { const answer = await watched(route, () => ask(inA, route, A.ids, A.ids)); if (f.refused(answer)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      // Last: a new import takes the place of the one in progress, which the walk uses.
      const imported = await watched("POST /inventory/imports/preview", () => call(inA, "POST /inventory/imports/preview", "/inventory/imports/preview", { importId: randomUUID(), rows: [{ row: 2, values: { product: "Importado del equipo", variant: "Única", sku: "EQ-IMPORTADO", price: "1000" } }] }));
      assert.equal(imported.status, 200, imported.text.slice(0, 300));
      const signed = new Map<string, number>();
      for (const row of await rowsOf()) for (const { column } of authors.filter(author => author.table === row.table)) {
        const now = JSON.parse(row.text), was = before.get(place(row));
        // Empty only in what the system generates: the payments of a fixed expense.
        if (column === "actorId" && now.actorId === null && !was && !(row.table === "scheduled_expense_payments" && now.occurrenceDate)) wrong.push(`${row.table}.${column} without an author`);
        if (now[column] == null || (was && was[column] === now[column] && (column !== "updatedById" || was.version === now.version))) continue;
        if (now[column] === M.id) signed.set(`${row.table}.${column}`, (signed.get(`${row.table}.${column}`) ?? 0) + 1); else wrong.push(`${row.table}.${column} signed by ${now[column] === A.owner ? "the owner" : now[column]}`);
      }
      observations.signed = Object.fromEntries([...signed].sort()); observations.authorColumnsNotWritten = authors.map(author => `${author.table}.${author.column}`).filter(name => !signed.has(name));
      observations.writesTraced = traced.size; observations.withoutTrace = [...untraced].filter(name => !traced.has(name)).sort();
      assert.deepEqual(observations.authorColumnsNotWritten, []); assert.deepEqual((observations.withoutTrace as string[]).filter(name => !WITHOUT_TRACE.includes(name)), []);
      return wrong;
    }));

    /** Holds a change of a membership or a business without committing it, sends the requests, and lets it go when they wait. */
    const whileChanging = async (change: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>, requests: () => Promise<{ route: string; status: number; text: string }[]>) => {
      let answers: ReturnType<typeof requests> | undefined, waiting = 0;
      await db.$transaction(async tx => {
        await change(tx); answers = requests(); answers.catch(() => undefined);
        for (let n = 0; n < 40; n++) { await new Promise(resolve => setTimeout(resolve, 50)); const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted`; waiting = Math.max(waiting, row!.n); if (n > 10 && waiting) break; }
      }, { timeout: 20000 });
      return { answers: await answers!, waiting };
    };
    // One write for each handler of errors.
    const WRITES = ["PATCH /customers/:id", "PATCH /inventory/products/:id", "POST /inventory/items/:id/movements", "POST /inventory/variants/:id/compatibilities/remove", "PATCH /expenses/:id", "PATCH /suppliers/:id", "POST /service-orders/:id/notes", "PUT /inventory/variants/:id/offer"];
    await check("Deactivated while its request waits: refused with a 403, nothing written, and its session goes on in its own business", () => failures(async () => {
      const wrong: string[] = [], known = WRITES.filter(route => withId.includes(route)); assert.deepEqual(known, WRITES);
      for (let from = 0; from < known.length; from += 4) {
        const { answers, waiting } = await whileChanging(tx => tx.businessMember.update({ where: { businessId_userId: { businessId: B.owner, userId: M.id } }, data: { status: "INACTIVE", deactivatedAt: new Date(), version: { increment: 1 } } }),
          () => Promise.all(known.slice(from, from + 4).map(async route => ({ route, ...await ask(inB, route, B.ids) }))));
        if (!waiting) wrong.push("nobody waited");
        for (const answer of answers) if (!unavailable(answer)) wrong.push(`${answer.route} ${answer.status} ${answer.text.slice(0, 160)}`);
        await db.businessMember.update({ where: { businessId_userId: { businessId: B.owner, userId: M.id } }, data: { status: "ACTIVE", deactivatedAt: null } });
      }
      // The read of Cartera checks the member too, without locks.
      if ((await call(inB, "GET /receivables", "/receivables")).status !== 200) wrong.push("the member is back");
      if ((await call(M, "GET /customers", "/customers")).status !== 200) wrong.push("its own business");
      return wrong;
    }));

    await check("Closing an account: not with people in its business nor as the last owner of another; if it can, it leaves the others open and its name in what it did", async () => {
      const close = (id: string) => requestAccountClosure(id, {}, db, async () => {});
      await assert.rejects(close(B.owner), /BUSINESS_HAS_MEMBERS/);
      // An additional business, with an id of its own and M as its only owner.
      const extra = randomUUID();
      await db.$transaction(async tx => { await tx.business.create({ data: { id: extra, openedAt: new Date() } }); await tx.businessMember.create({ data: { businessId: extra, userId: M.id, role: "OWNER" } }); });
      assert.equal((await call({ ...M, business: extra }, "GET /customers", "/customers")).status, 200);
      const created = await call({ ...M, business: extra }, "POST /customers", "/customers", { fullName: "Cliente del negocio adicional", phone: "3005550101" }); assert.equal(created.status, 201, created.text);
      assert.equal((await db.customer.findFirstOrThrow({ where: { fullName: "Cliente del negocio adicional" } })).ownerId, extra);
      await assert.rejects(close(M.id), /LAST_OWNER/);
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: M.id } })).closedAt, null);
      await db.businessMember.create({ data: { businessId: extra, userId: X.id, role: "OWNER" } });
      const signed = await db.inventoryMovement.count({ where: { actorUserId: M.id } }); assert.ok(signed > 0);
      const job = await close(M.id); assert.deepEqual(await close(M.id), job);
      assert.deepEqual((await db.businessMember.findMany({ where: { userId: M.id }, orderBy: { businessId: "asc" } })).map(row => [row.businessId, row.status]).sort(), [[A.owner, "INACTIVE"], [B.owner, "INACTIVE"], [extra, "INACTIVE"], [M.id, "ACTIVE"]].sort());
      const closed = async (id: string) => (await db.business.findUniqueOrThrow({ where: { id } })).closedAt !== null;
      assert.deepEqual([await closed(A.owner), await closed(B.owner), await closed(extra), await closed(M.id)], [false, false, false, true]);
      assert.equal(await db.inventoryMovement.count({ where: { actorUserId: M.id } }), signed);
      assert.equal((await call(inA, "GET /customers", "/customers")).status, 401, "the account of the person is closed: now it is its session");
      assert.equal((await call(A, "GET /customers", "/customers")).status, 200);
    });
    await check("A closed business: 403 for the people in it, who keep their session", async () => {
      await db.businessMember.create({ data: { businessId: B.owner, userId: X.id, role: "SELLER" } });
      const inside = { ...X, business: B.owner }; assert.equal((await call(inside, "GET /customers", "/customers")).status, 200);
      const { answers } = await whileChanging(tx => tx.business.update({ where: { id: B.owner }, data: { closedAt: new Date() } }), async () => [{ route: "PATCH /customers/:id", ...await ask(inside, "PATCH /customers/:id", B.ids) }]);
      assert.ok(unavailable(answers[0]!), answers[0]!.text);
      assert.ok(unavailable(await call(inside, "GET /customers", "/customers"))); assert.equal((await call(X, "GET /customers", "/customers")).status, 200);
    });
    if (failed) process.exitCode = 1;
    console.log(JSON.stringify({ passed, failed, observations: { ...observations, requests: f.requests() } }, null, 2));
  } finally { await f.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
