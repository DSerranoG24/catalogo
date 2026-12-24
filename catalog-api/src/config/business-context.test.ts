import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import express from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { authorIn, businessUnavailable, closedBusinessError, inBusiness } from "./business-context";

process.env.JWT_SECRET ??= "a1b-test-only-signing-secret-at-least-32-bytes-long";
const request = (personId: string, businessId: string) => ({ user: { id: personId, email: "p@example.invalid" }, business: { id: businessId } }) as AuthenticatedRequest;

test("A-1b: who signs is the person of the request, also in requests at the same time; outside a request, the owner of the business", async () => {
  const pause = () => new Promise(resolve => setTimeout(resolve, 5));
  const signed = await Promise.all([["ana", "tienda"], ["luis", "tienda"], ["ana", "ana"]].map(([person, business]) => inBusiness(request(person!, business!), async id => { await pause(); return [id, authorIn(id)]; })));
  assert.deepEqual(signed, [["tienda", "ana"], ["tienda", "luis"], ["ana", "ana"]]);
  assert.equal(authorIn("tienda"), "tienda");
  inBusiness(request("ana", "tienda"), () => assert.throws(() => authorIn("otro"), /AUTHOR_OUTSIDE_BUSINESS/));
  assert.throws(() => inBusiness({ user: { id: "ana", email: "p@example.invalid" } } as AuthenticatedRequest, id => id), /BUSINESS_NOT_RESOLVED/);
});

test("A-1b: a business closed halfway is the closed account of its owner, and never a 401 for somebody else", () => {
  assert.equal(inBusiness(request("ana", "ana"), id => closedBusinessError(id).message), "ACCOUNT_CLOSED");
  const error = inBusiness(request("ana", "tienda"), closedBusinessError), answer: unknown[] = [];
  const res = { status(code: number) { answer.push(code); return this; }, json(body: { error: string }) { answer.push(body.error); return this; } };
  assert.equal(businessUnavailable(error, res as never), true); assert.deepEqual(answer, [403, "BUSINESS_UNAVAILABLE"]);
  assert.equal(businessUnavailable(new Error("ACCOUNT_CLOSED"), res as never), false);
});

test("A-1b: the session asks for the business of the header or its own; without access it is a 403, and the routes of the person ignore it", async () => {
  const { makeAuthenticate } = await import("../middlewares/auth.middleware.js"), { generateToken } = await import("../utils/jwt.js");
  const asked: string[] = [], open = new Set(["ana", "tienda"]);
  const lookup = async (id: string, businessId: string) => { asked.push(businessId); return { id, email: "p@example.invalid", emailVerifiedAt: null, passwordHash: null, closedAt: null, sessionVersion: 0, businessOpen: open.has(businessId) }; };
  const app = express();
  app.get("/data", makeAuthenticate(lookup), (req: AuthenticatedRequest, res) => { inBusiness(req, id => res.json([id, authorIn(id)])); });
  app.get("/me", makeAuthenticate(lookup, "person"), (req: AuthenticatedRequest, res) => { res.json([req.user!.id, req.business ?? null]); });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const get = async (url: string, business?: string) => { const answer = await fetch(`http://127.0.0.1:${address.port}${url}`, { headers: { authorization: `Bearer ${generateToken({ userId: "ana", email: "p@example.invalid" })}`, ...(business === undefined ? {} : { "x-business-id": business }) } }); return [answer.status, await answer.json()]; };
  try {
    assert.deepEqual(await get("/data"), [200, ["ana", "ana"]]); assert.deepEqual(await get("/data", "tienda"), [200, ["tienda", "ana"]]);
    for (const bad of ["ajeno", "", "tienda, ana", "x".repeat(65), "' OR 1=1"]) { const [status, body] = await get("/data", bad); assert.deepEqual([status, (body as { error: string }).error], [403, "BUSINESS_UNAVAILABLE"], bad); }
    assert.deepEqual(await get("/me", "ajeno"), [200, ["ana", null]]);
    open.delete("ana"); assert.equal((await get("/data"))[0], 403); assert.equal((await get("/me"))[0], 200);
    assert.deepEqual(asked, ["ana", "tienda", "ajeno", "", "", "", "", "ana", "ana", "ana"]);
  } finally { server.close(); }
});

/** The rules of the module, read from the code: they fail in the first change that forgets them. */
test("A-1b: in the code, the business only comes from inBusiness and a change is never signed with the id of the business", () => {
  const root = path.resolve(__dirname, ".."), wrong: string[] = [];
  const OF_THE_PERSON = ["middlewares/auth.middleware.ts", "middlewares/admin.middleware.ts", "routes/me.routes.ts", "routes/auth.routes.ts", "routes/account-action.routes.ts", "routes/account-closure.routes.ts", "config/business-context.ts"];
  const AUTHOR = /\b(?:createdById|updatedById|verifiedById|actorId|actorUserId|authorId|openedById|resolvedById|archivedById)(?:: ([^,;}\n]+)|(?=[ ,}]))/g;
  for (const file of readdirSync(root, { recursive: true }).map(name => String(name).replaceAll("\\", "/")).filter(name => name.endsWith(".ts") && !/\.test\.ts$|^scripts\/|^testing\//.test(name))) {
    readFileSync(path.join(root, file), "utf8").split("\n").forEach((line, index) => {
      const at = `${file}:${index + 1}`;
      if (!OF_THE_PERSON.includes(file)) {
        if (/req\.business/.test(line)) wrong.push(`${at} req.business`);
        if (/req\.user[!?]?\.id/.test(line) && !/keyGenerator/.test(line)) wrong.push(`${at} req.user.id`);
      }
      if (/^(?:repositories|services)\//.test(file)) {
        for (const [, value] of line.matchAll(AUTHOR)) if (value && /^(?:\w+\.)?(?:ownerId|userId|businessId|user|owner|business)\b/.test(value.trim())) wrong.push(`${at} ${value}`);
      }
    });
  }
  assert.deepEqual(wrong, []);
});

test("A-1c: no read brings who wrote a row in the 22 tables where the database puts it, and only the lock of the business says who acts", async () => {
  const { AUTHOR_OMITTED } = await import("./prisma.js");
  assert.deepEqual(Object.keys(AUTHOR_OMITTED).sort(), ["compatibilityOperation", "customerCreditEntry", "customerOpeningDebt", "customerReceipt", "expense", "expenseEvent", "expenseOperation", "inventoryBatch", "orderCustomerOperation",
    "purchaseOperation", "receivableDueDateChange", "recurringExpenseTemplate", "sale", "saleMoneyOperation", "saleOperation", "salePaymentEntry", "saleReturn", "scheduledExpensePayment", "storeOperation", "supplierCreditEntry", "supplierOpeningDebt", "supplierPayment"]);
  const root = path.resolve(__dirname, ".."), sets = readdirSync(root, { recursive: true }).map(name => String(name).replaceAll("\\", "/"))
    .filter(name => name.endsWith(".ts") && !/\.test\.ts$|^scripts\//.test(name) && /set_config\('app\.actor_id'/.test(readFileSync(path.join(root, name), "utf8")));
  assert.deepEqual(sets, ["repositories/account-lock.ts"]);
});
