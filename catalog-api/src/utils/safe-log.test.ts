import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { Prisma } from "@prisma/client";
import { apiErrorHandler } from "../middlewares/error.middleware";
import { errorSummary, logServerError, routeOf } from "./safe-log";

// S-2: the logs never carry the content of an error (its message holds the query's arguments) nor the request.
const personal = ["Ana Sentinela Pérez", "3009998877", "ana.sentinela@correo-test.invalid", "Calle Falsa 123", "No enciende desde ayer"];
const prismaValidation = () => new Prisma.PrismaClientValidationError(
  `Invalid \`prisma.customer.create()\` invocation:\n{ data: { fullName: "${personal[0]}", phone: ${personal[1]}, email: "${personal[2]}", address: "${personal[3]}", notes: "${personal[4]}" } }\nArgument \`phone\`: Invalid value provided. Expected String, provided Int.`,
  { clientVersion: "test" });
function capture<T>(work: () => T) {
  const lines: string[] = [], original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(value => typeof value === "string" ? value : JSON.stringify(value)).join(" ")); };
  try { return { value: work(), lines }; } finally { console.error = original; }
}
const clean = (line: string) => personal.every(value => !line.includes(value));

test("S-2 logs: class and code only; an API code from the message is kept, any other message is dropped", () => {
  assert.deepEqual(errorSummary(prismaValidation()), { name: "PrismaClientValidationError", code: null });
  assert.deepEqual(errorSummary(new Prisma.PrismaClientKnownRequestError(`Unique constraint failed: ${personal[0]}`, { code: "P2002", clientVersion: "test" })), { name: "PrismaClientKnownRequestError", code: "P2002" });
  assert.deepEqual(errorSummary(new Error("VERSION_CONFLICT")), { name: "Error", code: "VERSION_CONFLICT" });
  assert.deepEqual(errorSummary(new Error(`No se encontró ${personal[0]}`)), { name: "Error", code: null });
  assert.deepEqual(errorSummary(Object.assign(new Error("x"), { code: personal[0] })), { name: "Error", code: null }, "a code with spaces is not a code");
  assert.deepEqual(errorSummary("texto"), { name: "string", code: null });
  assert.equal(routeOf({ baseUrl: "/api/sales", route: { path: "/:id/confirm" } }), "/api/sales/:id/confirm");
  assert.equal(routeOf({}), "unmatched");
  const { value: errorId, lines } = capture(() => logServerError("unhandled_error", prismaValidation(), { method: "POST", baseUrl: "/api/customers", route: { path: "/" } }));
  assert.equal(lines.length, 1); assert.ok(clean(lines[0]));
  assert.deepEqual(JSON.parse(lines[0]), { event: "unhandled_error", errorId, name: "PrismaClientValidationError", code: null, method: "POST", route: "/api/customers/" });
});

test("S-2 logs: the API's error handler answers the same 500 and logs one line without the customer's data, the URL or the body", async () => {
  const app = express(); app.use(express.json());
  app.post("/api/customers/:id", () => { throw prismaValidation(); });
  app.use(apiErrorHandler);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const lines: string[] = [], original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(value => typeof value === "string" ? value : JSON.stringify(value)).join(" ")); };
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/customers/${encodeURIComponent(personal[0])}?q=${personal[1]}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fullName: personal[0], phone: personal[1] }) });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { success: false, error: "INTERNAL_SERVER_ERROR" });
    assert.equal(lines.length, 1); assert.ok(clean(lines[0]), "no personal data in the log");
    const entry = JSON.parse(lines[0]);
    assert.deepEqual(entry, { event: "unhandled_error", errorId: response.headers.get("x-error-id"), name: "PrismaClientValidationError", code: null, method: "POST", route: "/api/customers/:id" });
  } finally {
    console.error = original;
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
