import "./local-db-test-guard";
import assert from "node:assert/strict";
import { isolationFixture } from "./business-isolation-fixture";

/**
 * A-1a (docs/business-contract.md, 16): no data of a business reaches another one, in EVERY endpoint of the real application.
 * Two businesses full of data (privacy-fixture, plus store, orders, photos and an open batch). The routes come from the application, not
 * from a list: a new route with a parameter, or a new read, fails here until it is covered. For each one:
 *   - B asks with the ids of A and a valid body: 404, never 400 (a body refused before looking at the owner would prove nothing);
 *   - no answer to B carries an id nor a text of A;
 *   - afterwards not one row of A changed, and no row of B points at A;
 *   - then A asks the same: it does not get a 404, so the ids and the body were good.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-business-isolation-postgres.js. Never production.
 */
async function main() {
  const f = await isolationFixture("business_isolation"), { call, ask, withIds, input, routes, mine, withId, reads, rowsOf, idsOf, touching, controlOrder, refused, CASES, OWN_ONLY, READS, REFERENCES } = f;
  let failed = 0;
  const passed: string[] = [], observations: Record<string, unknown> = {};
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { failed += 1; console.error(`FAIL ${name}`, error); } };
  try {
    const A = await f.business("NEGA"), B = await f.business("NEGB");
    const start = await rowsOf(), idsA = idsOf(start, A.owner), idsB = idsOf(start, B.owner), rowsA = touching(start, idsA), clean = f.guard(idsA, f.secretsOf(A));
    observations.routes = routes.length; observations.ofABusiness = mine.length; observations.withId = withId.length; observations.reads = reads.length; observations.idsOfA = idsA.size; observations.rowsOfA = rowsA.length;

    await check("The routes are the ones of the application: every one with an id, every read and every write has its case here", async () => {
      assert.ok(routes.length > 260, String(routes.length)); assert.deepEqual([...idsA].filter(id => idsB.has(id)), [], "the two businesses share nothing"); assert.ok(idsA.size > 100);
      assert.deepEqual(withId.filter(route => !(route in CASES)), []); assert.deepEqual(Object.keys(CASES).filter(route => !withId.includes(route)), []);
      const referenced = new Set(REFERENCES.map(row => row.route)); assert.deepEqual([...referenced].filter(route => !mine.includes(route)), []);
      assert.deepEqual(mine.filter(route => !route.startsWith("GET ") && !route.includes(":") && !referenced.has(route) && !OWN_ONLY.includes(route)), []);
    });
    const failures = async (run: () => Promise<string[]>) => { const found = await run(); assert.deepEqual(found, []); };
    await check("With the ids of the other business and a valid body: 404 in every route, and nothing of it in the answer", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of withId) { const answer = await ask(B, route, A.ids, B.ids); clean(route, answer.text); if (answer.status !== (CASES[route]!.other ?? 404)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    await check("Every list, summary, search and export shows only its own business", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of reads) { const spec = READS[route], answer = await call(B, route, withIds(spec?.url ?? route.split(" ")[1]!, A.ids)); clean(route, answer.text); if (answer.status !== (spec?.status ?? 200)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    await check("A write in its own business that names something of the other one is refused", () => failures(async () => {
      const wrong: string[] = [];
      for (const { route, url, says, body } of REFERENCES) { const sent = body(input(A.ids, B.ids)), answer = await call(B, route, withIds(url ?? route.split(" ")[1]!, B.ids), sent); clean(route, answer.text, JSON.stringify(sent)); if (says ? answer.status !== 400 || !answer.text.includes(says) : ![404, 409].includes(answer.status) || /VERSION/.test(answer.text)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 200)}`); }
      return wrong;
    }));
    await check("After all of it, not one row of A changed and no row of B points at A", async () => { const now = touching(await rowsOf(), idsA); assert.deepEqual(now.filter(row => !rowsA.includes(row)).map(row => row.slice(0, 200)), []); assert.equal(now.length, rowsA.length); });
    await check("Control: the same requests, asked by A, find what they ask for", () => failures(async () => {
      const wrong: string[] = [];
      for (const route of controlOrder()) { const answer = await ask(A, route, A.ids, B.ids); if (refused(answer)) wrong.push(`${route} ${answer.status} ${answer.text.slice(0, 160)}`); }
      return wrong;
    }));
    if (failed) process.exitCode = 1;
    console.log(JSON.stringify({ passed, failed, observations: { ...observations, requests: f.requests(), controlsWithoutData: Object.values(CASES).filter(spec => spec.control === false).length } }, null, 2));
  } finally { await f.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
