import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import express from "express";
import type { User } from "@prisma/client";
import { deviceNameKey, deviceText } from "../schemas/compatibility.schema";

test("normalization preserves identity distinctions and rejects invisible or too long names", () => {
  assert.equal(deviceNameKey("  OPPO   A58  "), "oppo a58"); assert.notEqual(deviceNameKey("A58 5G"), deviceNameKey("A58"));
  assert.notEqual(deviceNameKey("A+"), deviceNameKey("A")); assert.notEqual(deviceNameKey("é"), deviceNameKey("e"));
  assert.equal(deviceText(100).parse("  Oppo   A58 "), "Oppo A58");
  for (const name of ["", " ", "Op\u200bpo", "Op\npo", "x".repeat(101)]) assert.equal(deviceText(100).safeParse(name).success, false);
});

test("migration is additive, includes ownership FKs, canonical guards and immutable history without legacy updates", () => {
  const sql = readFileSync("prisma/migrations/20261124000000_private_item_compatibilities/migration.sql","utf8");
  assert.match(sql,/^BEGIN;/); assert.match(sql,/COMMIT;/);
  assert.match(sql,/FOREIGN KEY \("inventoryItemId", "ownerId"\).*REFERENCES "inventory_items"\("id", "userId"\)/);
  assert.match(sql,/DEFERRABLE INITIALLY DEFERRED/); assert.match(sql,/device_model_one_canonical/);
  assert.match(sql,/BEFORE UPDATE OR DELETE ON compatibility_events/);
  assert.doesNotMatch(sql,/UPDATE\s+(?:"?products|"?inventory_items|"?Sale|"?orders)\b/i);
  assert.doesNotMatch(sql,/DROP\s+(TABLE|COLUMN|TYPE)/i);
});

test("HTTP: one device model, only for a session and only of its business; the old API of compatibilities is gone", async () => {
  process.env.JWT_SECRET = "compatibility-tests-only-secret-at-least-32-bytes";
  const { makeCompatibilityRouter } = await import("../routes/compatibility.routes.js");
  const { makeAuthenticate } = await import("../middlewares/auth.middleware.js");
  const { generateToken } = await import("../utils/jwt.js");
  const owner = randomUUID(), other = randomUUID(), modelId = randomUUID(), brandId = randomUUID(); let broken = false;
  const model = { id: modelId, ownerId: owner, brandId, version: 2, retiredAt: null, manufacturerCode: "CPH-1", names: [{ label: "A58 4G" }], brand: { retiredAt: null, names: [{ label: "Oppo" }] } };
  const database = { deviceModel: { findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => { if (broken) throw new Error("fixture-read-failure"); return where.id === modelId && where.ownerId === owner ? model : null; } } };
  const user = (id: string): User => ({ id, email: "fixture@example.invalid", passwordHash: null, googleId: null, emailVerifiedAt: null, sessionVersion: 0, closedAt: null, role: "USER", name: null, createdAt: new Date(), updatedAt: new Date() });
  const app = express(); app.use("/api", makeCompatibilityRouter(database as never, makeAuthenticate(async id => id === owner || id === other ? { ...user(id), businessOpen: true } : null)));
  app.get("/api/public-fixture", (_req, res) => res.json({ public: true }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); assert.ok(address && typeof address !== "string");
  const request = (path: string, who: string | null = owner, method = "GET") => fetch(`http://127.0.0.1:${address.port}/api${path}`, { method, headers: who ? { Authorization: `Bearer ${generateToken({ userId: who, email: "fixture@example.invalid" })}` } : {} });
  try {
    assert.equal((await request(`/device-models/${modelId}`, null)).status, 401);
    assert.equal((await request("/public-fixture", null)).status, 200, "the router does not close what comes after it");
    const reply = await request(`/device-models/${modelId}`); assert.equal(reply.status, 200); assert.equal(reply.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await reply.json(), { success: true, result: { id: modelId, name: "A58 4G", version: 2, retiredAt: null, brandId, brandName: "Oppo", brandRetiredAt: null, manufacturerCode: "CPH-1" } });
    assert.equal((await request(`/device-models/${modelId}`, other)).status, 404); assert.equal((await request("/device-models/bad")).status, 400);
    for (const [method, path] of [["GET", "/device-models"], ["POST", "/device-models"], ["GET", "/device-brands"], ["POST", `/device-models/${modelId}/names`], ["GET", `/inventory/items/${modelId}/compatibilities`]] as const) assert.equal((await request(path, owner, method)).status, 404, path);
    broken = true; const failure = await request(`/device-models/${modelId}`); assert.equal(failure.status, 503); assert.doesNotMatch(await failure.text(), /fixture-read-failure/);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
