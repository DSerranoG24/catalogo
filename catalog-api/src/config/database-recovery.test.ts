import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { Prisma } from "@prisma/client";
import { DatabaseDeadlineError, makeRenewableClient, MAX_RETIRED, recoverableCode, type DatabaseEvent } from "./database-recovery";

const known = (code: string) => new Prisma.PrismaClientKnownRequestError(`private-canary ${code}`, { code, clientVersion: "test" });
const unreachable = () => new Prisma.PrismaClientInitializationError("private-canary unreachable", "test", "P1001");
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Clients numbered from 1; `answer` decides what a query of each one does. */
function fixture(answer: (client: number) => Promise<unknown>, options: { retireAfterMs?: number; intervalMs?: number } = {}) {
  const events: DatabaseEvent[] = [], closed: number[] = [];
  let created = 0;
  const database = makeRenewableClient(() => { const id = ++created; return { id, query: () => answer(id), $disconnect: async () => { closed.push(id); } }; },
    { log: entry => events.push(entry), intervalMs: 0, ...options });
  return { ...database, events, closed, get created() { return created; } };
}

test("T-4: P1001, P1017, P2028 and a read without an answer are recoverable; any other error is not", () => {
  assert.deepEqual([known("P1017"), known("P2028"), unreachable(), new DatabaseDeadlineError(), new Prisma.PrismaClientInitializationError("starting up", "test"), known("P2002"), new Error("P1017"), null].map(recoverableCode), ["P1017", "P2028", "P1001", "DB_DEADLINE", "DB_CONNECT", null, null, null]);
});

for (const [code, fail] of [["P1017", () => Promise.reject(known("P1017"))], ["P2028", () => Promise.reject(known("P2028"))], ["P1001", () => Promise.reject(unreachable())], ["DB_DEADLINE", () => new Promise(() => undefined)]] as const) {
  test(`T-4: a read that fails with ${code} is repeated once, with a new client`, async () => {
    const f = fixture(id => id === 1 ? fail() : Promise.resolve(`rows of ${id}`));
    assert.equal(await f.readWithRetry("inventory.read", () => f.client.query(), 30), "rows of 2");
    assert.deepEqual([f.created, f.closed], [2, []], "the old one is not closed while it may be finishing something");
    assert.deepEqual(f.events.map(({ ms: _ms, ...entry }) => entry), [
      { event: "DB_RECOVERABLE", code, operation: "inventory.read", retry: false }, { event: "DB_RETRY_OK", code, operation: "inventory.read", retry: true },
    ]);
    // Only the code, the operation, the time and the retry: never the message of the error.
    for (const entry of f.events) assert.deepEqual(Object.keys(entry).sort(), ["code", "event", "ms", "operation", "retry"]);
    assert.ok(!JSON.stringify(f.events).includes("private-canary"));
    await f.client.$disconnect(); assert.deepEqual(f.closed.sort(), [1, 2], "$disconnect closes the retired one too");
  });
}

test("T-4: only one retry; the second error is the one thrown, and no failed state is kept", async () => {
  let down = true, calls = 0;
  const f = fixture(async () => { calls++; if (down) throw known(calls === 1 ? "P2028" : "P1017"); return "rows"; });
  await assert.rejects(f.readWithRetry("dashboard.summary", () => f.client.query()), (error: unknown) => recoverableCode(error) === "P1017");
  assert.equal(calls, 2);
  assert.deepEqual(f.events.map(entry => [entry.event, entry.code]), [["DB_RECOVERABLE", "P2028"], ["DB_RETRY_FAILED", "P1017"]]);
  down = false; assert.equal(await f.readWithRetry("dashboard.summary", () => f.client.query()), "rows");
  await f.client.$disconnect();
});

test("T-4: an error that is not of the connection is not retried nor changes the client", async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; throw calls === 1 ? known("P2002") : new Error("PRODUCT_NOT_FOUND"); });
  await assert.rejects(f.readWithRetry("store.read", () => f.client.query()));
  await assert.rejects(f.readWithRetry("store.read", () => f.client.query()), /PRODUCT_NOT_FOUND/);
  assert.deepEqual([calls, f.created, f.events.length], [2, 1, 0]);
});

test("T-4: reads that fail at once share one new client, and a database that is down does not open one per request", async () => {
  const f = fixture(id => id === 1 ? Promise.reject(known("P1017")) : Promise.resolve(id));
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => f.readWithRetry("store.read", () => f.client.query()))), [2, 2, 2]);
  assert.equal(f.created, 2);
  await f.client.$disconnect();
  const down = fixture(() => Promise.reject(unreachable()), { intervalMs: 10_000 });
  for (let i = 0; i < 5; i++) await assert.rejects(down.readWithRetry("store.read", () => down.client.query()));
  assert.equal(down.created, 2);
  await down.client.$disconnect();
  // Closed connections (P1017) do not wait for the interval, but only a few retired clients are kept.
  const closing = fixture(() => Promise.reject(known("P1017")), { intervalMs: 10_000 });
  for (let i = 0; i < 10; i++) await assert.rejects(closing.readWithRetry("store.read", () => closing.client.query()));
  assert.deepEqual([closing.created, closing.closed.length], [11, 10 - MAX_RETIRED], "the oldest ones are closed");
  await closing.client.$disconnect();
});

test("T-4: what the old client was doing (a sale of another request) finishes; it is closed later", async () => {
  let finish!: (value: string) => void;
  const f = fixture(id => id === 1 ? new Promise(resolve => { finish = resolve as typeof finish; }) : Promise.resolve("new"), { retireAfterMs: 60 });
  const sale = f.client.query(), finishSale = finish;
  assert.equal(await f.readWithRetry("inventory.read", () => f.client.query(), 20), "new");
  assert.deepEqual(f.closed, []);
  finishSale("sold"); assert.equal(await sale, "sold");
  await wait(120); assert.deepEqual(f.closed, [1]);
});

test("T-4: inventory reads are retried; inventory writes go once", async () => {
  const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
  let transactions = 0;
  const repository = makeInventoryV2Repository({ $transaction: async () => { transactions++; throw known("P2028"); } } as unknown as Parameters<typeof makeInventoryV2Repository>[0]);
  const log = console.error; console.error = () => undefined;
  try {
    await assert.rejects(repository.listCategories("owner"), (error: unknown) => recoverableCode(error) === "P2028");
    assert.equal(transactions, 2);
    transactions = 0;
    await assert.rejects(repository.createCategory("owner", { operationId: "00000000-0000-4000-8000-000000000001", name: "Forros" }), (error: unknown) => recoverableCode(error) === "P2028");
    assert.equal(transactions, 1);
  } finally { console.error = log; }
});

test("T-4: /api/health answers 200 with the database up and 503 with it down, without the error", async () => {
  const { makeHealthController } = await import("../controllers/health.controller.js");
  let up = true;
  const app = express(); app.get("/api/health", makeHealthController(async () => { if (!up) throw unreachable(); return { api: "ok", database: "ok" }; }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/health`;
  const log = console.error; console.error = () => undefined;
  try {
    let response = await fetch(url);
    assert.deepEqual([response.status, await response.json(), response.headers.get("cache-control")], [200, { success: true, api: "ok", database: "ok" }, "no-store"]);
    up = false; response = await fetch(url);
    assert.deepEqual([response.status, await response.json()], [503, { success: false, api: "ok", database: "error" }]);
    up = true; assert.equal((await fetch(url)).status, 200);
  } finally { console.error = log; server.close(); }
});

test("T-4: when the database fails while checking the session, the answer is 503, never the 401 that makes the panel close the session", async () => {
  process.env.JWT_SECRET ??= "t4-test-only-signing-secret-at-least-32-bytes-long";
  const { makeAuthenticate } = await import("../middlewares/auth.middleware.js");
  const { generateToken } = await import("../utils/jwt.js");
  let failure: Error | null = known("P1017");
  const user = { id: "owner", email: "private@example.invalid", passwordHash: null, sessionVersion: 0, closedAt: null, emailVerifiedAt: null, businessOpen: true };
  const lookup = (async () => { if (failure) throw failure; return user; }) as unknown as Parameters<typeof makeAuthenticate>[0];
  const app = express(); app.get("/private", makeAuthenticate(lookup), (_req, res) => { res.json({ ok: true }); });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/private`, headers = { authorization: `Bearer ${generateToken({ userId: user.id, email: user.email })}` };
  try {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 503);
    const body = await response.json() as { error: string; message: string };
    assert.equal(body.error, "DATABASE_UNAVAILABLE");
    failure = unreachable(); assert.equal((await fetch(url, { headers })).status, 503);
    // A bad token is still a 401.
    failure = null; assert.equal((await fetch(url, { headers: { authorization: "Bearer not-a-token" } })).status, 401);
    assert.equal((await fetch(url, { headers })).status, 200);
  } finally { server.close(); }
});
