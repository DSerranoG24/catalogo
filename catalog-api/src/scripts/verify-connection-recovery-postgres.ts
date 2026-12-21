import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { PrismaClient } from "@prisma/client";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";

/**
 * T-4 (docs/despliegue-t-4.md): the API recovers by itself from the connection to the database, on the real HTTP application and
 * PostgreSQL with every migration and a Storage double. The application gets a pool of ONE connection, the worst case:
 * - the failure of production: the network forgets the open connections without closing them. Every one hangs without an error, and the next
 *   requests answer without a restart (before T-4: P2028 for ever). A sale in course in another connection is not cut;
 * - the database that goes down and comes back: 503 in /api/health and 200 again;
 * - the pause: PostgreSQL closes every connection of the application (pg_terminate_backend) and the next requests answer without a restart;
 * - a write after the pause is never repeated by the API: its operationId applies it once;
 * - a slow Storage does not hold the only connection while a read of Inventario signs its photos (signing goes after the transaction), and
 *   one slower than its own limit leaves the page without the photo, never without the page;
 * - the queue of photos at a slow Storage does not hold the only connection: the panel answers meanwhile;
 * - /api/health answers 200 with SELECT 1.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-connection-recovery-postgres.js
 */
const APP = "t4_recovery_app";

/** Between the application and PostgreSQL. `freeze`: the connections open now stay open and nothing passes any more. `down`: no new ones. */
async function network(port: number) {
  const links = new Set<{ app: Socket; database: Socket; frozen: boolean }>(), state = { down: false };
  const server = createServer(app => {
    if (state.down) { app.destroy(); return; }
    const link = { app, database: connect(port, "127.0.0.1"), frozen: false }; links.add(link);
    app.on("data", data => { if (!link.frozen) link.database.write(data); }); link.database.on("data", data => { if (!link.frozen) app.write(data); });
    app.on("error", () => undefined); link.database.on("error", () => undefined);
    app.on("close", () => { link.database.destroy(); links.delete(link); }); link.database.on("close", () => { if (!link.frozen) app.destroy(); });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { port: address.port, state, freeze: () => { let count = 0; for (const link of links) if (!link.frozen) { link.frozen = true; count++; } return count; },
    cut: () => { for (const link of links) link.app.destroy(); }, close: () => { for (const link of links) link.app.destroy(); server.close(); } };
}

async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("connection_recovery").catch(error => { storage.server.close(); throw error; });
  // The application's own pool: one connection, with a name so that only its connections are closed.
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("connection_limit", "1"); url.searchParams.set("application_name", APP);
  const net = await network(Number(url.port || 5432));
  const direct = new URL(url); url.hostname = "127.0.0.1"; url.port = String(net.port);
  process.env.DATABASE_URL = url.toString();
  process.env.SUPABASE_URL = storage.url; process.env.SUPABASE_SECRET_KEY ||= "integration-test-key"; process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  // The administrator of the rehearsal closes connections with its own client, outside the pool of the application.
  const admin = new PrismaClient({ datasources: { db: { url: (() => { const own = new URL(direct); own.searchParams.delete("connection_limit"); own.searchParams.set("application_name", "t4_recovery_admin"); return own.toString(); })() } }, log: [] });
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
  const events: string[] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => { const line = args.map(String).join(" "); if (line.includes("\"event\":\"DB_")) events.push(line); else log(...args); };
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error = log; console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { REPLACE_INTERVAL_MS } = await import("../config/database-recovery.js");
    const { generateToken } = await import("../utils/jwt.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña" } });
    const catalog = await db.catalog.create({ data: { userId: user.id, name: "Dueña", slug: `tienda-${randomUUID().slice(0, 8)}`, whatsappPhone: "+573000000000" } });
    const token = generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    const call = async (method: string, path: string, body?: object): Promise<{ status: number; body: Json; text: string; ms: number }> => {
      const started = Date.now();
      const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), text = await response.text();
      return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null, ms: Date.now() - started };
    };
    const ok = async (method: string, path: string, body?: object) => { const answer = await call(method, path, body); assert.ok(answer.status === 200 || answer.status === 201, `${path} ${answer.status} ${answer.text}`); return answer; };
    /** The pause: PostgreSQL closes every connection of the application, as the pooler or the network does after a while without use. */
    const pause = async () => {
      const [closed] = await admin.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${APP} AND datname = current_database()) x`;
      return closed!.n;
    };

    const created = await ok("POST", "/inventory/products/quick", { operationId: randomUUID(), requestId: randomUUID(), product: { name: "Forro silicona" }, variants: [{ sku: `T4-${randomUUID().slice(0, 8)}`, attributes: [{ name: "Color", value: "Negro" }], price: "30000", cost: "10000", initialStock: 2 }] });
    /** The answer of a write: `{ result: { result, idempotent } }`; of a read: `{ result }`. */
    const result = (answer: { body: Json }) => answer.body.result?.result ?? answer.body.result;
    const productId = result(created).product.id as string;

    await check("/api/health answers 200 with SELECT 1, without cache", async () => {
      const response = await fetch(`${base}/health`);
      assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { success: true, api: "ok", database: "ok" });
    });

    await check("Hung connections (open, but nothing passes): the next requests answer without a restart, and the following ones at once", async () => {
      assert.ok(net.freeze() >= 1);
      const first = await ok("GET", "/inventory/products");
      assert.ok(first.ms < 6000, `the first request answered in ${first.ms} ms`);
      for (const path of [`/inventory/products/${productId}`, "/dashboard/summary?days=7"]) { const next = await ok("GET", path); assert.ok(next.ms < 1500, `${path} ${next.ms} ms`); }
      assert.ok(events.some(line => line.includes("DB_DEADLINE")) && events.some(line => line.includes("DB_RETRY_OK")));
      await new Promise(resolve => setTimeout(resolve, REPLACE_INTERVAL_MS));
      // The ping that keeps the API awake finds them too, before a person does.
      net.freeze(); const started = Date.now();
      assert.equal((await fetch(`${base}/health`)).status, 200); assert.ok(Date.now() - started < 4000);
    });

    await check("A write in course when the client is replaced finishes: it is not cut nor repeated", async () => {
      await new Promise(resolve => setTimeout(resolve, REPLACE_INTERVAL_MS));
      const name = `En curso ${randomUUID().slice(0, 6)}`;
      let working!: () => void; const begun = new Promise<void>(resolve => { working = resolve; });
      const write = prisma.$transaction(async tx => { await tx.inventoryCategory.create({ data: { ownerId: user.id, name, position: 99 } }); working(); await new Promise(resolve => setTimeout(resolve, 7000)); return tx.inventoryCategory.count({ where: { ownerId: user.id, name } }); });
      await begun;
      // The only connection is busy: this read waits, gets a new client and answers while the write goes on.
      await ok("GET", "/inventory/products");
      assert.equal(await db.inventoryCategory.count({ where: { ownerId: user.id, name } }), 0, "the write is still open");
      assert.equal(await write, 1); assert.equal(await db.inventoryCategory.count({ where: { ownerId: user.id, name } }), 1);
    });

    await check("The database goes down and comes back: /api/health answers 503 and then 200, a session is never closed (503, not 401)", async () => {
      net.state.down = true; net.cut();
      try {
        assert.equal((await fetch(`${base}/health`)).status, 503);
        const answer = await call("GET", "/inventory/products"); assert.deepEqual([answer.status, answer.body.error], [503, "DATABASE_UNAVAILABLE"]);
      } finally { net.state.down = false; }
      assert.equal((await fetch(`${base}/health`)).status, 200); await ok("GET", "/inventory/products");
    });

    await check("After the pause (every connection of the pool closed by PostgreSQL), Inventario, Inicio, the session and /api/health answer without a restart", async () => {
      for (const path of ["/inventory/products", `/inventory/products/${productId}`, "/dashboard/summary?days=7"]) {
        assert.ok(await pause() >= 1, "the application had a connection to close");
        const answer = await ok("GET", path);
        assert.ok(answer.ms < 8000, `${path} answered in ${answer.ms} ms`);
      }
      await pause();
      assert.equal((await fetch(`${base}/health`)).status, 200);
      // The pool opened a new connection by itself.
      const [open] = await admin.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = ${APP} AND datname = current_database()`;
      assert.ok(open!.n >= 1);
      // Each event says the code, the operation, the time and whether it was the retry; never a person's data.
      for (const line of events) { const entry = JSON.parse(line); assert.deepEqual(Object.keys(entry).sort(), ["code", "event", "ms", "operation", "retry"]); assert.ok(!line.includes(user.email)); }
    });

    await check("A write after the pause is never repeated by the API: its operationId applies it once, also when the panel sends it again", async () => {
      const body = { operationId: randomUUID(), name: `Forros T4 ${randomUUID().slice(0, 6)}` };
      await pause();
      const first = await call("POST", "/inventory/categories", body);
      assert.ok([200, 201, 500, 503].includes(first.status), first.text);
      assert.ok(await db.inventoryCategory.count({ where: { ownerId: user.id, name: body.name } }) <= 1);
      const again = await ok("POST", "/inventory/categories", body);
      assert.equal(await db.inventoryCategory.count({ where: { ownerId: user.id, name: body.name } }), 1);
      assert.equal(result(again).category.name, body.name);
    });

    await check("A slow Storage does not hold the only connection while Inventario signs its photos; slower than its limit, the page comes without the photo", async () => {
      const addPhoto = async () => {
        const photo = `${user.id}/inventory/products/${productId}/${randomUUID()}.png`;
        storage.objects.add(photo);
        await db.inventoryProductImage.deleteMany({ where: { productId } });
        await db.inventoryProductImage.create({ data: { ownerId: user.id, productId, storagePath: photo, position: 0, isPrimary: true } });
      };
      await addPhoto();
      // Below the limit of a signature of Supabase (5 s, storage.service.ts): the photo arrives, and the pool is free meanwhile.
      storage.control.delayMs = 3500;
      try {
        const slow = ok("GET", `/inventory/products/${productId}`);
        await new Promise(resolve => setTimeout(resolve, 800));
        const meanwhile = await ok("GET", "/inventory/categories");
        assert.ok(meanwhile.ms < 2000, `another request answered in ${meanwhile.ms} ms while the photos were being signed`);
        const answer = await slow;
        assert.ok(answer.ms >= 3000, "the slow Storage was really waited for");
        assert.match(answer.text, /token=test/, "with the signed URL of the photo");
        // Slower than its limit: the page without the photo, never INVENTORY_UNAVAILABLE.
        await addPhoto();
        storage.control.delayMs = 7000;
        const late = await ok("GET", `/inventory/products/${productId}`);
        assert.doesNotMatch(late.text, /token=test/);
        assert.equal(result(late).product.id, productId);
      } finally { storage.control.delayMs = 0; }
    });

    await check("The queue of photos at a slow Storage does not hold the only connection of the pool: the panel answers meanwhile", async () => {
      const path = `${catalog.id}/banners/${randomUUID()}.jpeg`;
      storage.objects.add(path);
      await db.productImageCleanupTask.create({ data: { path, catalogId: catalog.id, nextAttemptAt: new Date(0) } });
      storage.control.delayMs = 4000;
      let worker: Promise<boolean> | undefined;
      try {
        worker = runProductImageCleanupBatch(closureStorage);
        await new Promise(resolve => setTimeout(resolve, 500));
        const answer = await ok("GET", "/inventory/products");
        assert.ok(answer.ms < 3000, `the panel answered in ${answer.ms} ms, while Storage was still removing`);
        assert.equal(await worker, true);
      } finally { await worker?.catch(() => undefined); storage.control.delayMs = 0; }
      assert.equal(storage.objects.has(path), false);
      assert.equal(await db.productImageCleanupTask.count({ where: { path } }), 0);
    });

    console.error = log;
    console.log(JSON.stringify({ success: true, checks: passed, recoveries: events.length }, null, 2));
  } finally {
    console.error = log;
    api?.close(); await disconnect(); await admin.$disconnect(); net.close(); storage.server.close(); await close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
