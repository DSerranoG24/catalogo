import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import type { InventoryImportRepository } from "../repositories/inventory-import.repository";
import { IMPORT_ERRORS, makeInventoryImportRouter } from "./inventory-import.routes";

const importId = randomUUID(), planHash = "a".repeat(64);
async function withServer(repository: Partial<Record<keyof InventoryImportRepository, (...args: never[]) => unknown>>, work: (call: (method: string, path: string, body?: unknown, user?: string) => Promise<{ status: number; type: string; body: string }>) => Promise<void>, limits?: { writes: number; files: number }) {
  const app = express(), auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { const id = req.headers["x-test-user"]; if (id) req.user = { id: String(id) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
  app.use("/inventory", makeInventoryImportRouter(repository as unknown as InventoryImportRepository, auth, limits));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    await work(async (method, path, body, user = "owner") => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/inventory/imports${path}`, { method, headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
      return { status: response.status, type: response.headers.get("content-type") ?? "", body: await response.text() };
    });
  } finally { server.closeAllConnections(); server.close(); }
}

test("each route gives the repository the user of the session and what was checked", async () => {
  const calls: unknown[][] = [], spy = (name: string) => (...args: never[]) => { calls.push([name, ...args]); return Promise.resolve(name === "exportFile" ? { bytes: Buffer.from("PK") } : name.endsWith("File") || name === "previousSheet" ? Buffer.from("PK") : { ok: true }); };
  await withServer({ overview: spy("overview"), preview: spy("preview"), review: spy("review"), apply: spy("apply"), discard: spy("discard"), exportFile: spy("exportFile"), pendingFile: spy("pendingFile"), previousSheet: spy("previousSheet") }, async call => {
    const rows = [{ row: 2, values: { product: "Forro" } }];
    for (const [method, path, body] of [["GET", ""], ["POST", "/preview", { importId, rows }], ["POST", `/${importId}/review`, {}], ["POST", `/${importId}/parts/2/apply`, { planHash }], ["POST", `/${importId}/discard`, {}]] as const) assert.equal((await call(method, path, body)).status, 200, path);
    for (const path of ["/template", "/export", "/export?file=2", "/previous-sheet", `/${importId}/pending`]) { const file = await call("GET", path); assert.equal(file.status, 200, path); assert.match(file.type, /spreadsheetml\.sheet/); }
    assert.deepEqual(calls, [["overview", "owner"], ["preview", "owner", importId, rows, false, false], ["review", "owner", importId], ["apply", "owner", importId, 2, { planHash, acceptRepeat: false }], ["discard", "owner", importId], ["exportFile", "owner", 1], ["exportFile", "owner", 2], ["previousSheet", "owner"], ["pendingFile", "owner", importId]]);
    for (const [method, path] of [["GET", ""], ["GET", "/template"], ["GET", "/export"], ["POST", "/preview"], ["POST", `/${importId}/review`]] as const) assert.equal((await call(method, path, method === "POST" ? {} : undefined, "")).status, 401);
  });
});

test("a wrong request or a failure answers a stable code and a Spanish message, never the raw error", async () => {
  let failure: Error = new Error("connect ECONNREFUSED postgres://secret");
  await withServer({ preview: () => Promise.reject(failure), apply: () => Promise.reject(failure), exportFile: () => Promise.reject(failure) }, async call => {
    const error = async (method: string, path: string, body?: unknown) => { const answer = await call(method, path, body), value = JSON.parse(answer.body); return [answer.status, value.error, value.message]; };
    const good = { importId, rows: [{ row: 2, values: { product: "A" } }] };
    for (const body of [{}, { ...good, userId: "x" }, { ...good, rows: [] }, "{roto"]) assert.deepEqual(await error("POST", "/preview", body), [400, "INVALID_IMPORT", IMPORT_ERRORS.INVALID_IMPORT![1]]);
    assert.deepEqual((await error("POST", "/preview", JSON.stringify({ ...good, extra: "x".repeat(4 * 1024 * 1024) }))).slice(0, 2), [413, "IMPORT_TOO_LARGE"]);
    for (const path of ["/no-es-id/parts/1/apply", `/${importId}/parts/0/apply`, `/${importId}/parts/x/apply`]) assert.equal((await error("POST", path, { planHash }))[0], 400);
    assert.equal((await error("POST", `/${importId}/parts/1/apply`, { planHash: "x" }))[0], 400); assert.equal((await error("GET", "/export?file=0"))[0], 400);
    const original = console.error; console.error = () => undefined;
    try { assert.deepEqual(await error("POST", "/preview", good), [503, "INVENTORY_UNAVAILABLE", "No se pudo completar la importación. Reintenta: lo que ya se aplicó no se repite."]); } finally { console.error = original; }
    for (const [code, [status, message]] of Object.entries(IMPORT_ERRORS)) { failure = new InventoryV2Error(code); assert.deepEqual(await error("POST", `/${importId}/parts/1/apply`, { planHash }), [status, code, message]); assert.ok(!/[A-Z]{2,}_/.test(message)); }
    failure = new Error("ACCOUNT_CLOSED"); assert.equal((await error("POST", "/preview", good))[0], 401);
  });
});

test("too many writes or downloads wait, per account", async () => {
  await withServer({ discard: () => Promise.resolve({}) }, async call => {
    assert.equal((await call("POST", `/${importId}/discard`, {})).status, 200); const limited = await call("POST", `/${importId}/discard`, {}); assert.equal(limited.status, 429); assert.equal(JSON.parse(limited.body).error, "RATE_LIMITED");
    assert.equal((await call("POST", `/${importId}/discard`, {}, "other")).status, 200);
    assert.equal((await call("GET", "/template")).status, 200); assert.equal((await call("GET", "/template")).status, 429);
  }, { writes: 1, files: 1 });
});
