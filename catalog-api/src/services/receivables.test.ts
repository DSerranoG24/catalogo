import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import { Prisma } from "@prisma/client";
import { allocate, customerStatus, dateValue, decodeCursor, dueDateFor, dueStatus, encodeCursor, isCalendarDate, oldestFirst, statementMovements, type ReceivableDocument } from "./receivables";
import { makeReceivablesService } from "./receivables.service";
import { moneyCommandHash, PaymentError } from "./sale-payment";
import { applyCreditSchema, receiptSchema, receivablesListSchema, receivableSettingsSchema } from "../schemas/receivables.schema";
import { confirmSaleSchema, deliverSaleSchema } from "../schemas/sales.schema";
import { updateCustomerSchema } from "../schemas/customer.schema";
import { presentCustomer } from "../repositories/customer.repository";
import { makeReceivablesRouter } from "../routes/receivables.routes";
import type { AuthenticatedRequest } from "../types/auth.types";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const doc = (n: number, dueDate: string, balance: bigint, anchor = "2026-11-01T12:00:00Z", type: "SALE" | "OPENING_DEBT" = "SALE"): ReceivableDocument =>
  ({ type, id: id(n), customerId: "c", dueDate, anchor: new Date(anchor), version: 1, amount: balance, balance });

test("oldest first: due date, then delivery or registration, then id; a receipt fills documents in that order", () => {
  const sale = doc(3, "2026-12-10", 80000n), opening = doc(2, "2026-11-30", 50000n, "2026-12-01T00:00:00Z", "OPENING_DEBT"), twin = doc(1, "2026-12-10", 10000n, "2026-11-01T12:00:00Z");
  assert.deepEqual([sale, opening, twin].sort(oldestFirst).map(d => d.id), [opening.id, twin.id, sale.id]);
  // Contract 5.4: 50.000 opening debt due 30/11 and 80.000 sale due 10/12; an abono of 70.000 -> 50.000 + 20.000.
  assert.deepEqual(allocate(70000n, [sale, opening]).map(p => [p.document.id, p.amount]), [[opening.id, 50000n], [sale.id, 20000n]]);
  assert.throws(() => allocate(140000n, [sale, opening]), /ALLOCATION_EXCEEDS_DEBT/);
});

test("due status: the due day is «vence hoy» (not overdue); overdue from the next day; due soon within 7 days", () => {
  assert.deepEqual(dueStatus("2026-12-01", "2026-12-01"), { status: "DUE_SOON", daysOverdue: 0, daysToDue: 0 });
  assert.deepEqual(dueStatus("2026-11-30", "2026-12-01"), { status: "OVERDUE", daysOverdue: 1, daysToDue: 0 });
  assert.equal(dueStatus("2026-12-08", "2026-12-01").status, "DUE_SOON");
  assert.equal(dueStatus("2026-12-09", "2026-12-01").status, "CURRENT");
  assert.equal(customerStatus(0n, 0n, null, "2026-12-01"), "NO_DEBT");
  assert.equal(customerStatus(10n, 1n, "2026-12-20", "2026-12-01"), "OVERDUE");
  assert.equal(customerStatus(10n, 0n, "2026-12-03", "2026-12-01"), "DUE_SOON");
});

test("dates: a 23:59 delivery in Bogotá counts on its Bogotá day; only real calendar dates between 2000 and 2100", () => {
  assert.equal(dueDateFor(new Date("2026-12-01T04:59:00Z"), 30), "2026-12-30", "30/11 23:59 Bogotá + 30 days");
  assert.equal(dueDateFor(new Date("2026-12-01T05:00:00Z"), 0), "2026-12-01", "plazo 0: due the delivery day");
  assert.deepEqual(["2026-02-28", "2026-02-30", "1999-12-31", "2101-01-01", "2026-1-01"].map(isCalendarDate), [true, false, false, false, false]);
  assert.equal(dateValue("2026-12-01").toISOString(), "2026-12-01T00:00:00.000Z");
});

test("list cursor round-trips and rejects anything else", () => {
  const cursor = { rank: 1, due: "2026-12-05", id: id(7) };
  assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  for (const bad of ["nope", Buffer.from("[9,\"2026-12-05\",\"x\"]").toString("base64url"), Buffer.from("{}").toString("base64url")]) assert.throws(() => decodeCursor(bad), /INVALID_CURSOR/);
});

test("statement: fiado at delivery adds, abonos and returns subtract, a voided part adds back; the running balance ends at the debt", () => {
  const delivered = new Date("2026-12-01T15:00:00Z"), later = (minutes: number) => new Date(delivered.getTime() + minutes * 60_000);
  const entry = (n: number, kind: string, amount: bigint, at: Date, extra: Partial<{ reversesEntryId: string; operationId: string; receiptId: string }> = {}) =>
    ({ id: id(n), kind, amount, reversesEntryId: null, operationId: "op", receiptId: null, createdAt: at, ...extra });
  const cash = entry(10, "PAYMENT", 100000n, new Date(delivered.getTime() + 5), { operationId: "deliver" });
  const abono = entry(11, "RECEIPT_ALLOCATION", 70000n, later(10), { receiptId: id(90) });
  const undo = entry(12, "REVERSAL", 70000n, later(20), { reversesEntryId: id(11) });
  const movements = statementMovements([{ id: id(1), total: 300000n, deliveredAt: delivered, deliveryOperationIds: ["deliver"], lines: [{ id: "l", unitPrice: 150000n, unitDiscount: 0n }],
    returns: [{ createdAt: later(30), lines: [{ saleLineId: "l", receivedQuantity: 1 }] }], entries: [cash, abono, undo] }],
  [{ id: id(2), amount: 50000n, createdAt: later(-60), voidedAt: later(40), entries: [] }]);
  assert.deepEqual(movements.map(m => [m.kind, m.amount, m.balance]), [
    ["OPENING_DEBT", 50000n, 50000n], ["SALE_ON_CREDIT", 200000n, 250000n], ["RECEIPT", -70000n, 180000n], ["REVERSAL", 70000n, 250000n],
    ["RETURN", -150000n, 100000n], ["OPENING_DEBT_VOIDED", -50000n, 50000n]]);
  const paidAtDelivery = statementMovements([{ id: id(3), total: 1000n, deliveredAt: delivered, deliveryOperationIds: ["x"], lines: [], returns: [], entries: [entry(13, "PAYMENT", 1000n, delivered, { operationId: "x" })] }], []);
  assert.equal(paidAtDelivery.length, 0, "a sale paid in full at delivery is not part of the statement");
});

test("schemas: amounts as strings, one document at most, cash received only in cash, fiado only at delivery, limits as strings", () => {
  const keys = { operationId: id(1), requestId: id(2) };
  assert.equal(receiptSchema.safeParse({ ...keys, amount: "1000", method: "CASH", cashReceived: "2000" }).success, true);
  assert.equal(receiptSchema.safeParse({ ...keys, amount: 1000, method: "CASH" }).success, false, "numbers are not money");
  assert.equal(receiptSchema.safeParse({ ...keys, amount: "1000", method: "NEQUI", cashReceived: "2000" }).success, false);
  assert.equal(receiptSchema.safeParse({ ...keys, amount: "1000", method: "CASH", saleId: id(3), openingDebtId: id(4) }).success, false);
  assert.equal(receiptSchema.safeParse({ ...keys, amount: "1000", method: "CASH", receivedOn: "2026-02-30" }).success, false);
  assert.equal(receiptSchema.safeParse({ ...keys, amount: "1000", method: "CASH", extra: 1 }).success, false, "strict");
  assert.equal(applyCreditSchema.safeParse({ ...keys, amount: "1", expectedCredit: "0" }).success, true);
  assert.equal(receivableSettingsSchema.safeParse({ defaultTermDays: 366 }).success, false);
  assert.equal(receivablesListSchema.safeParse({ filter: "late" }).success, false);
  assert.equal(confirmSaleSchema.safeParse({ ...keys, expectedVersion: 1, payments: [], creditAmount: "5" }).success, false, "fiado is born at delivery");
  assert.equal(confirmSaleSchema.safeParse({ ...keys, expectedVersion: 1, deliverImmediately: true, payments: [], creditAmount: "5", confirmCreditLimit: true, paymentTermDays: 0 }).success, true);
  assert.equal(deliverSaleSchema.safeParse({ ...keys, expectedVersion: 1, customerId: id(5), creditAmount: "5" }).success, true);
  for (const [value, expected] of [["", null], [null, null], ["0", 0n], ["1000000000000", 1000000000000n]] as const) assert.equal(updateCustomerSchema.parse({ creditLimit: value }).creditLimit, expected);
  for (const value of ["1000000000001", 5, "-1", "1.5", " 5"]) assert.equal(updateCustomerSchema.safeParse({ creditLimit: value }).success, false, String(value));
  assert.deepEqual(presentCustomer({ id: "c", creditLimit: 500000n }), { id: "c", creditLimit: "500000" });
  assert.deepEqual(presentCustomer({ id: "c", creditLimit: null }), { id: "c", creditLimit: null });
});

/** A strict transaction double: any property it does not intercept throws (T-1); every lock and write is recorded. */
function strictDatabase(options: { prior?: object } = {}) {
  const events: string[] = [];
  const sqlOf = (args: unknown[]) => { const [first, ...values] = args; return (Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : first as Prisma.Sql).sql.replace(/\s+/g, " "); };
  const documents = [
    { type: "SALE", id: id(20), customerId: id(9), dueDate: new Date("2026-12-10T00:00:00Z"), anchor: new Date("2026-11-10T00:00:00Z"), version: 3, amount: 80000n, balance: 80000n },
    { type: "OPENING_DEBT", id: id(21), customerId: id(9), dueDate: new Date("2026-11-30T00:00:00Z"), anchor: new Date("2026-11-01T00:00:00Z"), version: 1, amount: 50000n, balance: 50000n },
  ];
  const handlers: Record<string, unknown> = {
    $executeRaw: async (...args: unknown[]) => { assert.match(sqlOf(args), /pg_advisory_xact_lock\(hashtext\('account-money-v1'\)/); events.push("money-lock"); return 1; },
    $queryRaw: async (...args: unknown[]) => {
      const sql = sqlOf(args);
      if (/FROM businesses [\s\S]*FOR SHARE/.test(sql)) { events.push("business"); return [{ id: "owner" }]; }
      if (/FROM customers WHERE id = .* FOR SHARE/.test(sql)) { events.push("customer"); return [{ id: id(9), archivedAt: null }]; }
      if (/WITH sales AS/.test(sql)) { assert.match(sql, /"paymentMode" = 'TRACKED' AND s\."status" = 'DELIVERED'/, "LEGACY sales never enter"); return documents; }
      if (/FROM "Sale" WHERE "userId" = .* FOR UPDATE/.test(sql)) { events.push("sales-for-update"); return []; }
      if (/FROM customer_opening_debts WHERE "ownerId" = .* FOR UPDATE/.test(sql)) { events.push("debts-for-update"); return []; }
      if (/"pending"/.test(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql.slice(0, 80)}`);
    },
    saleMoneyOperation: {
      findUnique: async ({ where }: { where: { ownerId_operationId: { ownerId: string } } }) => { assert.equal(where.ownerId_operationId.ownerId, "owner"); events.push("receipt-lookup"); return options.prior ?? null; },
      create: async () => { events.push("receipt-stored"); return {}; },
    },
    customerReceipt: { create: async ({ data }: { data: Record<string, unknown> }) => { events.push("customer-receipt"); return { id: id(30), createdAt: new Date(), ...data }; } },
    salePaymentEntry: { create: async ({ data }: { data: { kind: string; saleId: string | null; openingDebtId: string | null; amount: bigint } }) => {
      events.push(`entry:${data.kind}:${data.saleId ?? data.openingDebtId}:${data.amount}`); return { id: "e", ...data }; } },
    sale: { update: async ({ where }: { where: { id: string } }) => { events.push(`bump:${where.id}`); return {}; } },
    customerOpeningDebt: { update: async ({ where }: { where: { id: string } }) => { events.push(`bump:${where.id}`); return {}; } },
    customerCreditEntry: { findMany: async ({ where }: { where: { ownerId: string } }) => { assert.equal(where.ownerId, "owner"); return []; } },
  };
  const tx = new Proxy({}, { get(_target, key) { if (typeof key === "string" && key in handlers) return handlers[key]; throw new Error(`Unexpected transaction property ${String(key)}`); } });
  const database = new Proxy({}, { get(_target, key) {
    if (key === "$transaction") return async (work: (client: unknown) => Promise<unknown>) => work(tx);
    throw new Error(`Unexpected database property ${String(key)}`);
  } });
  return { events, service: makeReceivablesService(database as never) };
}

test("receipt: account money lock -> receipt lookup -> customer -> sales -> opening debts, oldest first, then the versions", async () => {
  const { events, service } = strictDatabase();
  const input = { operationId: id(1), requestId: id(2), amount: "70000", method: "CASH" as const };
  const reply = await service.receipt("owner", id(9), input);
  assert.equal(reply.idempotent, false);
  assert.deepEqual(events, ["money-lock", "business", "receipt-lookup", "customer", "sales-for-update", "debts-for-update", "customer-receipt",
    `entry:RECEIPT_ALLOCATION:${id(21)}:50000`, `entry:RECEIPT_ALLOCATION:${id(20)}:20000`, `bump:${id(21)}`, `bump:${id(20)}`, "receipt-stored"]);
});

test("receipt above the debt: RECEIPT_EXCEEDS_DEBT with the debt, before any row lock or write", async () => {
  const { events, service } = strictDatabase();
  await assert.rejects(service.receipt("owner", id(9), { operationId: id(1), requestId: id(2), amount: "130001", method: "CASH" }),
    (error: unknown) => error instanceof PaymentError && error.message === "RECEIPT_EXCEEDS_DEBT" && error.details?.debt === "130000");
  assert.deepEqual(events, ["money-lock", "business", "receipt-lookup", "customer"]);
});

test("a repeated operationId replays its stored answer before reading the customer or the debt", async () => {
  const input = { operationId: id(1), requestId: id(2), amount: "70000", method: "CASH" as const };
  const prior = { kind: "CUSTOMER_RECEIPT", resourceId: id(9), requestHash: moneyCommandHash("CUSTOMER_RECEIPT", id(9), input), responseSnapshot: { receipt: { id: id(30) } } };
  const { events, service } = strictDatabase({ prior });
  const reply = await service.receipt("owner", id(9), { ...input, requestId: id(3) });
  assert.deepEqual([reply.idempotent, events], [true, ["money-lock", "business", "receipt-lookup"]]);
});

test("routes: stable codes with their figures, BigInt as strings, no-store, raw database errors never reach the client", async () => {
  const calls: string[] = [];
  const service = new Proxy({}, { get(_target, key) {
    const name = String(key);
    if (name === "summary") return async () => { calls.push(name); return { debtTotal: 12345678901234567n }; };
    if (name === "receipt") return async () => { calls.push(name); throw new PaymentError("RECEIPT_EXCEEDS_DEBT", { debt: "5000" }); };
    if (name === "voidReceipt") return async () => { calls.push(name); throw new Error("SALE_PAYMENT_BALANCE_INVALID"); };
    if (name === "statement") return async () => { calls.push(name); throw new Error("ACCOUNT_CLOSED"); };
    // Any other method fails when called (T-1): reading it is not a call, the router reads it before validating.
    return async () => { throw new Error(`Unexpected service call ${name}`); };
  } });
  const auth = (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: "owner" } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); };
  const app = express(); app.use("/api", makeReceivablesRouter(service as never, auth as never));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const silence = console.error; console.error = () => {};
  try {
    const call = async (method: string, url: string, body?: unknown) => {
      const response = await fetch(`${base}${url}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() as Record<string, unknown> };
    };
    let reply = await call("GET", "/receivables/summary");
    assert.deepEqual([reply.status, reply.cache, reply.body], [200, "private, no-store", { result: { debtTotal: "12345678901234567" } }]);
    reply = await call("GET", "/receivables?filter=late");
    assert.deepEqual([reply.status, reply.body.error], [400, "INVALID_RECEIVABLES_QUERY"]);
    reply = await call("POST", "/customers/not-a-uuid/receipts", { operationId: id(1), requestId: id(2), amount: "1", method: "CASH" });
    assert.deepEqual([reply.status, reply.body.error], [400, "INVALID_PAYMENT_INPUT"]);
    reply = await call("POST", `/customers/${id(9)}/receipts`, { operationId: id(1), requestId: id(2), amount: "6000", method: "CASH" });
    assert.deepEqual([reply.status, reply.body.error, reply.body.debt, typeof reply.body.message], [409, "RECEIPT_EXCEEDS_DEBT", "5000", "string"]);
    reply = await call("POST", `/customers/${id(9)}/receipts/${id(30)}/void`, { operationId: id(1), requestId: id(2), reason: "Error" });
    assert.deepEqual([reply.status, reply.body.error], [500, "RECEIVABLES_UNAVAILABLE"]);
    assert.ok(!JSON.stringify(reply.body).includes("SALE_PAYMENT_BALANCE_INVALID"), "the raw database code stays out of the response");
    reply = await call("GET", `/customers/${id(9)}/receivables`);
    assert.deepEqual([reply.status, reply.body.error], [401, "AUTH_REQUIRED"]);
    assert.deepEqual(calls, ["summary", "receipt", "voidReceipt", "statement"], "invalid input never reaches the service");
  } finally { console.error = silence; server.close(); }
});
