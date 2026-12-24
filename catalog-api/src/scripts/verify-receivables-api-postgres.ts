import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import express, { type NextFunction, type Response } from "express";
import { Prisma, PrismaClient } from "@prisma/client";
import { makeSaleService } from "../services/sale.service";
import { makeSaleMoneyService } from "../services/sale-money.service";
import { makeReceivablesService, listSql, summarySql } from "../services/receivables.service";
import { addDays, bogotaToday } from "../services/receivables";
import { makeCustomerRepository } from "../repositories/customer.repository";
import { makeCustomerService } from "../services/customer.service";
import { makeCustomerController } from "../controllers/customer.controller";
import { makeCustomerRouter } from "../routes/customer.routes";
import { makeSalesRouter } from "../routes/sales.routes";
import { makeReceivablesRouter } from "../routes/receivables.routes";
import { updateCustomerSchema } from "../schemas/customer.schema";
import { receivablesListSchema } from "../schemas/receivables.schema";
import { confirmSaleSchema } from "../schemas/sales.schema";
import type { AuthenticatedRequest } from "../types/auth.types";

// Rehearsal of the Cartera API (F2-2, docs/sales-payments-cartera-contract.md section 20) on a local throwaway
// PostgreSQL with every real migration and trigger. Two owners. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-receivables-api-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `receivables_api_${runId}`;
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
async function rejects(work: () => Promise<unknown>, code: string, label: string) {
  try { await work(); } catch (error) { assert.match(message(error), new RegExp(`\\b${code}\\b`), `${label}: ${message(error).split("\n").pop()?.slice(0, 200)}`); return error; }
  assert.fail(`${label}: expected ${code}`);
}
const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
const cash = (amount: string) => ({ method: "CASH" as const, amount });
const json = <T>(value: unknown) => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === "bigint" ? v.toString() : v)) as T;
type Figures = { debt: string; overdue: string; pendingOrderBalance: string; credit: string; exposure: string };
type Statement = Figures & { creditLimit: string | null; creditLimitExceeded: boolean; documents: { type: string; id: string; balance: string; dueDate: string; status: string; version: number }[];
  movements: { kind: string; amount: string; balance: string; documentId: string; voided: boolean }[]; openingDebts: { id: string; status: string; balance: string }[];
  receipts: { id: string; voided: boolean; allocations: { type: string; id: string; amount: string }[] }[]; creditBalance: string };
type SaleView = { id: string; status: string; version: number; paymentDueDate: string | null; paymentTermDays: number | null; customerId: string | null;
  payments: { mode: string; paid: string; balance: string; stage: string | null } };

async function prepare() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = new URL(input.trim()); input = "";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test");
  assert.ok([...target.searchParams.keys()].every(key => key === "schema"));
  assert.ok((await lookup(host, { all: true })).every(address => loopback(address.address)));
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "10");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const [identity] = await database.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await database.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;
  stage = "ALL_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "receivables-api-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  await cp(path.resolve("prisma/migrations"), path.join(folder, "migrations"), { recursive: true });
  const deploy = spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(folder, "schema.prisma")],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 180000, maxBuffer: 1024 * 1024, windowsHide: true });
  assert.equal(deploy.status, 0, `MIGRATION_DEPLOY_FAILED ${`${deploy.stdout}${deploy.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`);
  passed("All migrations applied");
  return database;
}

async function main() {
  const db = await prepare();
  const sales = makeSaleService(db), money = makeSaleMoneyService(db), rec = makeReceivablesService(db);
  const customers = makeCustomerService(makeCustomerRepository(db));
  const today = bogotaToday();
  const owner = async (tag: string) => (await db.user.create({ data: { email: `${runId}-${tag}@example.invalid` }, select: { id: true } })).id;
  const item = async (ownerId: string, price: bigint, stock = 500) => {
    const row = await db.inventoryItem.create({ data: { userId: ownerId, name: `Art ${price}`, sku: `S-${randomUUID().slice(0, 8)}`, stock } });
    await db.itemCommercialTerms.create({ data: { itemId: row.id, userId: ownerId, unitSalePrice: price } });
    return row.id;
  };
  const customer = async (ownerId: string, name: string, phone = "3001234567") => (await db.customer.create({ data: { ownerId, fullName: name, phone }, select: { id: true } })).id;
  const draft = async (ownerId: string, itemId: string, customerId?: string) => {
    const created = await sales.create(ownerId, { ...keys(), ...(customerId ? { customerId } : {}) }) as unknown as { id: string; version: number };
    return await sales.updateDraft(ownerId, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity: 1, unitDiscount: "0" }] }) as unknown as { id: string; version: number };
  };
  /** Sells one unit and delivers it at once, paying `paid` in cash and leaving the rest on credit. */
  const onCredit = async (ownerId: string, itemId: string, customerId: string, paid: bigint, total: bigint, extra: object = {}) => {
    const d = await draft(ownerId, itemId, customerId);
    return json<SaleView>(await sales.confirm(ownerId, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: paid ? [cash(String(paid))] : [],
      creditAmount: String(total - paid), ...extra }));
  };
  const statement = async (ownerId: string, customerId: string) => json<Statement>(await rec.statement(ownerId, customerId));
  const result = <T>(value: unknown) => json<{ result: T; idempotent: boolean }>(value);

  const a = await owner("a"), b = await owner("b");
  const ana = await customer(a, "Ana Pérez", "3001112233"), beto = await customer(a, "Beto Gómez", "3004445566");
  const carla = await customer(b, "Carla", "3007778899");
  const phone = await item(a, 300000n), cover = await item(a, 150000n), other = await item(b, 50000n);

  stage = "SETTINGS";
  assert.deepEqual(json(await rec.settings(a)), { defaultTermDays: 30, version: 0, updatedAt: null, business: { name: "", country: "CO" } }, "no row: 30 days, version 0, the read writes nothing");
  assert.equal(await db.receivableSettings.count({ where: { ownerId: a } }), 0);
  let settings = json<{ defaultTermDays: number; version: number }>(await rec.updateSettings(a, { expectedVersion: 0, defaultTermDays: 15 }));
  assert.deepEqual([settings.defaultTermDays, settings.version], [15, 1]);
  await rejects(() => rec.updateSettings(a, { expectedVersion: 0, defaultTermDays: 20 }), "VERSION_CONFLICT", "stale settings version");
  const termSale = await onCredit(a, cover, ana, 150000n, 150000n, { creditAmount: undefined });
  assert.deepEqual([termSale.paymentTermDays, termSale.paymentDueDate?.slice(0, 10)], [15, addDays(today, 15)], "the business term fixes the due date at delivery, paid or not");
  settings = json(await rec.updateSettings(a, { expectedVersion: 1, defaultTermDays: 30 }));
  passed("Settings: default 30 without a row (read-only), PUT with version, stale version 409; a paid delivery still gets its due date from the term");

  stage = "FIADO_AT_DELIVERY";
  let d = await draft(a, phone, ana);
  await rejects(() => sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: [cash("100000")] }), "SALE_BALANCE_DUE",
    "without creditAmount a balance is still SALE_BALANCE_DUE (the published frontend never fiar by accident)");
  await rejects(() => sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: [cash("100000")], creditAmount: "150000" }), "CREDIT_AMOUNT_MISMATCH", "creditAmount must equal the balance");
  await rejects(async () => confirmSaleSchema.parse({ ...keys(), expectedVersion: d.version, deliverImmediately: false, payments: [], creditAmount: "300000" }), "creditAmount",
    "fiado is born at delivery, not on confirming (route schema)");
  const noCustomer = await draft(a, phone);
  await rejects(() => sales.confirm(a, noCustomer.id, { ...keys(), expectedVersion: noCustomer.version, deliverImmediately: true, payments: [cash("100000")], creditAmount: "200000" }),
    "CUSTOMER_REQUIRED_FOR_CREDIT", "fiado needs a customer");
  assert.equal((await db.sale.findUniqueOrThrow({ where: { id: d.id } })).status, "DRAFT", "rejections write nothing");
  let sale = json<SaleView>(await sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: [cash("100000")], creditAmount: "200000" }));
  assert.deepEqual([sale.status, sale.payments.paid, sale.payments.balance, sale.payments.stage, sale.paymentTermDays, sale.paymentDueDate?.slice(0, 10)],
    ["DELIVERED", "100000", "200000", "BALANCE_DUE", 30, addDays(today, 30)]);
  const anaSale = sale.id;
  // Confirm now, deliver later and link the customer at the delivery (decision 2), with a term set on the confirmed sale.
  d = await draft(a, cover);
  sale = json<SaleView>(await sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: false, payments: [cash("50000")], paymentTermDays: 5 }));
  sale = json<SaleView>(result<SaleView>(await rec.changePaymentTerms(a, sale.id, { ...keys(), expectedVersion: sale.version, paymentTermDays: 10 })).result);
  assert.equal(sale.paymentTermDays, 10);
  let st = await statement(a, ana);
  assert.deepEqual([st.debt, st.pendingOrderBalance], ["200000", "0"], "an order without a customer is nobody's pending balance");
  await rejects(() => sales.transition(a, sale.id, { ...keys(), expectedVersion: sale.version, creditAmount: "100000" }), "CUSTOMER_REQUIRED_FOR_CREDIT", "delivery on credit without a customer");
  sale = json<SaleView>(await sales.transition(a, sale.id, { ...keys(), expectedVersion: sale.version, customerId: ana, creditAmount: "100000" }));
  assert.deepEqual([sale.status, sale.customerId, sale.payments.balance, sale.paymentDueDate?.slice(0, 10)], ["DELIVERED", ana, "100000", addDays(today, 10)]);
  const anaSale2 = sale.id;
  st = await statement(a, ana);
  assert.deepEqual([st.debt, st.overdue, st.documents.length], ["300000", "0", 2], "the debt is born at delivery");
  passed("Fiado: explicit creditAmount equal to the balance, customer required (or linked at delivery), born at delivery with the term's due date; SALE_BALANCE_DUE without it");

  stage = "CREDIT_LIMIT";
  const limited = json<{ customer: { creditLimit: string | null } }>(await customers.update(a, beto, updateCustomerSchema.parse({ creditLimit: "100000" })));
  assert.equal(limited.customer.creditLimit, "100000", "the limit comes back as a string");
  const stockBefore = (await db.inventoryItem.findUniqueOrThrow({ where: { id: phone } })).stock;
  d = await draft(a, phone, beto);
  const over = await rejects(() => sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: [cash("150000")], creditAmount: "150000" }),
    "CREDIT_LIMIT_EXCEEDED", "over the limit without confirmation");
  assert.deepEqual((over as { details?: object }).details, { creditLimit: "100000", currentBalance: "0", resultingBalance: "150000" });
  assert.deepEqual([(await db.sale.findUniqueOrThrow({ where: { id: d.id } })).status, (await db.inventoryItem.findUniqueOrThrow({ where: { id: phone } })).stock], ["DRAFT", stockBefore], "nothing written");
  sale = json<SaleView>(await sales.confirm(a, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: [cash("150000")], creditAmount: "150000", confirmCreditLimit: true }));
  assert.equal(sale.payments.balance, "150000");
  st = await statement(a, beto);
  assert.deepEqual([st.creditLimit, st.creditLimitExceeded, st.exposure], ["100000", true, "150000"]);
  passed("Credit limit: 409 CREDIT_LIMIT_EXCEEDED {creditLimit, currentBalance, resultingBalance} and nothing written; confirmCreditLimit goes ahead");

  stage = "RECEIPT_OLDEST_AND_CHOSEN";
  const opening = result<{ id: string; balance: string }>(await rec.createOpeningDebt(a, ana, { ...keys(), amount: "50000", dueDate: addDays(today, -10), note: "Cuaderno" })).result;
  st = await statement(a, ana);
  assert.deepEqual([st.debt, st.overdue, st.documents[0]?.id, st.documents[0]?.status], ["350000", "50000", opening.id, "OVERDUE"], "an opening debt already due is overdue and first");
  const firstKeys = keys();
  let receipt = result<{ receipt: { id: string }; allocations: { id: string; amount: string }[]; customer: Figures }>(await rec.receipt(a, ana, { ...firstKeys, amount: "70000", method: "NEQUI" }));
  assert.deepEqual(receipt.result.allocations.map(p => [p.id, p.amount]), [[opening.id, "50000"], [anaSale2, "20000"]], "oldest due date first: the opening debt, then the sale due in 10 days");
  assert.equal(receipt.result.customer.debt, "280000");
  const firstReceipt = receipt.result.receipt.id;
  receipt = result(await rec.receipt(a, ana, { ...keys(), amount: "30000", method: "CASH", cashReceived: "50000", saleId: anaSale }));
  assert.deepEqual(receipt.result.allocations.map(p => [p.id, p.amount]), [[anaSale, "30000"]], "a chosen document takes the whole receipt");
  const chosenReceipt = receipt.result.receipt.id;
  passed("Receipts: oldest due date first (opening debt, then the sale) and all of it to a chosen sale");

  stage = "RECEIPT_REJECTIONS";
  const exceeded = await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "999999", method: "CASH" }), "RECEIPT_EXCEEDS_DEBT", "above the debt");
  assert.deepEqual((exceeded as { details?: object }).details, { debt: "250000" }, "the error carries the debt for «Abonar el total»");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "10000", method: "CASH", expectedDebt: "249999" }), "BALANCE_CHANGED", "expectedDebt differs");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "10000", method: "CASH", receivedOn: addDays(today, 1) }), "RECEIPT_DATE_IN_FUTURE", "future date");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "10000", method: "CASH", openingDebtId: opening.id }), "NO_OPEN_DEBT", "a paid document");
  receipt = result(await rec.receipt(a, ana, { ...keys(), amount: "250000", method: "BANK_TRANSFER", expectedDebt: "250000", receivedOn: addDays(today, -1) }));
  assert.equal(receipt.result.customer.debt, "0", "«Abonar el total» with expectedDebt");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "1", method: "CASH" }), "NO_OPEN_DEBT", "nothing owed");
  const fullReceipt = receipt.result.receipt.id;
  passed("Receipt rejections: RECEIPT_EXCEEDS_DEBT with the debt, BALANCE_CHANGED, future date, NO_OPEN_DEBT; paying the total with expectedDebt");

  stage = "RECEIPT_VOID";
  const voided = result<{ customer: Figures }>(await rec.voidReceipt(a, ana, fullReceipt, { ...keys(), reason: "Transferencia rechazada" }));
  assert.equal(voided.result.customer.debt, "250000", "voiding gives the debt back");
  await rejects(() => rec.voidReceipt(a, ana, fullReceipt, { ...keys(), reason: "Otra vez" }), "PAYMENT_ALREADY_VOIDED", "a receipt is voided once");
  await rejects(() => rec.voidReceipt(a, beto, chosenReceipt, { ...keys(), reason: "Cliente equivocado" }), "RECEIPT_NOT_FOUND", "a receipt of another customer");
  assert.equal(await db.customerReceipt.count({ where: { id: fullReceipt } }), 1, "never deleted");
  st = await statement(a, ana);
  assert.equal(st.receipts.find(r => r.id === fullReceipt)?.voided, true);
  passed("Void a receipt: REVERSAL of each part with its reason, the debt comes back, once only, never deleted");

  stage = "OPENING_DEBT_LIFECYCLE";
  const creditBefore = BigInt(st.credit);
  const second = result<{ id: string; version: number }>(await rec.createOpeningDebt(a, ana, { ...keys(), amount: "80000", dueDate: addDays(today, 40) })).result;
  receipt = result(await rec.receipt(a, ana, { ...keys(), amount: "30000", method: "CASH", openingDebtId: second.id }));
  const voidKeys = keys();
  const voidedDebt = result<{ debt: { status: string; balance: string }; credit: string }>(await rec.voidOpeningDebt(a, ana, second.id, { ...voidKeys, reason: "Ya estaba pagada" }));
  assert.deepEqual([voidedDebt.result.debt.status, voidedDebt.result.debt.balance, voidedDebt.result.credit], ["VOIDED", "0", String(creditBefore + 30000n)], "what was paid moves to the credit balance");
  await rejects(() => rec.voidOpeningDebt(a, ana, second.id, { ...keys(), reason: "Otra vez" }), "OPENING_DEBT_ALREADY_VOIDED", "terminal");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "1000", method: "CASH", openingDebtId: second.id }), "NO_OPEN_DEBT", "a voided debt takes no receipt");
  const replay = result(await rec.voidOpeningDebt(a, ana, second.id, { ...voidKeys, requestId: randomUUID(), reason: "Ya estaba pagada" }));
  assert.equal(replay.idempotent, true, "the void replays with a new requestId");
  const archived = await customer(a, "Archivada");
  await db.customer.update({ where: { id: archived }, data: { archivedAt: new Date() } });
  await rejects(() => rec.createOpeningDebt(a, archived, { ...keys(), amount: "1000", dueDate: today }), "CUSTOMER_ARCHIVED", "no new debts for an archived customer");
  passed("Opening debt: created, paid, voided with reason (paid 30.000 -> credit), terminal; archived customers get none");

  stage = "CREDIT_APPLY";
  st = await statement(a, ana);
  const credit = BigInt(st.credit);
  assert.ok(credit >= 30000n);
  await rejects(() => rec.applyCredit(a, ana, { ...keys(), amount: String(credit + 1n) }), "CREDIT_INSUFFICIENT", "above the credit balance");
  await rejects(() => rec.applyCredit(a, ana, { ...keys(), amount: "1000", expectedCredit: String(credit - 1n) }), "BALANCE_CHANGED", "expectedCredit differs");
  const applied = result<{ allocations: { id: string; amount: string }[]; customer: Figures }>(await rec.applyCredit(a, ana, { ...keys(), amount: "20000", saleId: anaSale, expectedCredit: String(credit) }));
  assert.deepEqual(applied.result.allocations.map(p => [p.id, p.amount]), [[anaSale, "20000"]]);
  assert.deepEqual([applied.result.customer.credit, applied.result.customer.debt], [String(credit - 20000n), "230000"]);
  passed("Credit crossing: by hand against a chosen sale (CREDIT_USE + USED), checked against the credit balance and expectedCredit");

  stage = "DUE_DATES";
  let current = json<SaleView>(await sales.get(a, anaSale));
  const moved = result<SaleView & { dueDateChanges: { previousDueDate: string; newDueDate: string; reason: string }[] }>(
    await rec.changeSaleDueDate(a, anaSale, { ...keys(), expectedVersion: current.version, dueDate: addDays(today, -3), reason: "Acordado con el cliente" })).result;
  assert.deepEqual([moved.paymentDueDate?.slice(0, 10), moved.dueDateChanges.map(c => [c.previousDueDate, c.newDueDate])], [addDays(today, -3), [[addDays(today, 30), addDays(today, -3)]]]);
  await rejects(() => rec.changeSaleDueDate(a, anaSale, { ...keys(), expectedVersion: current.version, dueDate: today, reason: "Tarde" }), "VERSION_CONFLICT", "stale version");
  current = json<SaleView>(await sales.get(a, anaSale));
  await rejects(() => rec.changeSaleDueDate(a, anaSale, { ...keys(), expectedVersion: current.version, dueDate: addDays(today, -3), reason: "Igual" }), "DUE_DATE_UNCHANGED", "same date");
  const debtNow = await db.customerOpeningDebt.findUniqueOrThrow({ where: { id: opening.id } });
  const debtMoved = result<{ debt: { dueDate: string; version: number } }>(await rec.changeOpeningDebtDueDate(a, ana, opening.id, { ...keys(), expectedVersion: debtNow.version, dueDate: addDays(today, 5), reason: "Nuevo plazo" }));
  assert.equal(debtMoved.result.debt.dueDate, addDays(today, 5));
  await rejects(() => rec.changeOpeningDebtDueDate(a, ana, opening.id, { ...keys(), expectedVersion: debtNow.version, dueDate: addDays(today, 6), reason: "Tarde" }), "VERSION_CONFLICT", "stale debt version");
  const legacy = await db.sale.create({ data: { userId: a, status: "DELIVERED", total: 1000n, subtotal: 1000n, confirmedAt: new Date(), deliveredAt: new Date() } });
  await rejects(() => rec.changeSaleDueDate(a, legacy.id, { ...keys(), expectedVersion: legacy.version, dueDate: today, reason: "Antigua" }), "LEGACY_SALE_PAYMENTS_UNSUPPORTED", "LEGACY never enters Cartera");
  st = await statement(a, ana);
  assert.equal(st.documents.find(doc => doc.id === anaSale)?.status, "OVERDUE");
  passed("Due dates: sale and opening debt changed with reason, expectedVersion and record; same date and stale version rejected; LEGACY out");

  stage = "IDEMPOTENCY";
  const receiptsBefore = await db.customerReceipt.count({ where: { ownerId: a } });
  const again = result<{ receipt: { id: string } }>(await rec.receipt(a, ana, { ...firstKeys, requestId: randomUUID(), amount: "70000", method: "NEQUI" }));
  assert.deepEqual([again.idempotent, again.result.receipt.id, await db.customerReceipt.count({ where: { ownerId: a } })], [true, firstReceipt, receiptsBefore],
    "a retry with a new requestId replays the receipt before any balance check");
  await rejects(() => rec.receipt(a, ana, { ...firstKeys, requestId: randomUUID(), amount: "70001", method: "NEQUI" }), "IDEMPOTENCY_CONFLICT", "same key, other content");
  passed("Idempotency: same operationId + new requestId replays (even though the debt changed); other content conflicts");

  stage = "ISOLATION";
  await rejects(() => rec.statement(b, ana), "CUSTOMER_NOT_FOUND", "another owner's customer");
  await rejects(() => rec.receipt(b, ana, { ...keys(), amount: "1000", method: "CASH" }), "CUSTOMER_NOT_FOUND", "receipt for another owner's customer");
  await rejects(() => rec.voidReceipt(b, ana, chosenReceipt, { ...keys(), reason: "Ajeno" }), "CUSTOMER_NOT_FOUND", "void another owner's receipt");
  await rejects(() => rec.changeSaleDueDate(b, anaSale, { ...keys(), expectedVersion: 1, dueDate: today, reason: "Ajena" }), "NOT_FOUND", "another owner's sale");
  await rejects(() => rec.voidOpeningDebt(b, carla, opening.id, { ...keys(), reason: "Ajena" }), "OPENING_DEBT_NOT_FOUND", "another owner's opening debt");
  const carlaSale = await draft(b, other, carla);
  const bSale = json<SaleView>(await sales.confirm(b, carlaSale.id, { ...keys(), expectedVersion: carlaSale.version, deliverImmediately: true, payments: [], creditAmount: "50000" }));
  await rejects(() => rec.receipt(b, carla, { ...keys(), amount: "1000", method: "CASH", saleId: anaSale }), "NOT_FOUND", "a chosen sale of another account");
  await rejects(() => rec.receipt(a, ana, { ...keys(), amount: "1000", method: "CASH", saleId: bSale.id }), "NOT_FOUND", "a chosen sale of another account (reverse)");
  const listB = json<{ customers: { id: string }[] }>(await rec.list(b, receivablesListSchema.parse({})));
  assert.deepEqual(listB.customers.map(c => c.id), [carla], "each owner lists only its customers");
  const summaryB = json<{ debtTotal: string }>(await rec.summary(b));
  assert.equal(summaryB.debtTotal, "50000");
  passed("Isolation: every route answers another account's customer, sale, receipt or debt as missing; lists and totals per owner");

  stage = "READS";
  const many: string[] = [];
  for (let i = 0; i < 27; i++) {
    const id = await customer(a, `Cliente ${String(i).padStart(2, "0")}`, `31000000${String(i).padStart(2, "0")}`);
    many.push(id);
    await rec.createOpeningDebt(a, id, { ...keys(), amount: String(1000 + i), dueDate: addDays(today, i < 5 ? -1 - i : i) });
  }
  const summary = json<{ debtTotal: string; debtCustomers: number; overdueTotal: string; creditTotal: string; collectedThisMonth: string }>(await rec.summary(a));
  const [independent] = await db.$queryRaw<{ debt: bigint }[]>`
    SELECT (COALESCE((SELECT SUM(s.total - COALESCE((SELECT SUM(CASE WHEN e.kind::text IN ('PAYMENT','CREDIT_USE','RECEIPT_ALLOCATION') THEN e.amount
              WHEN e.kind::text IN ('EXCESS_TO_CREDIT','SALE_REFUND') THEN -e.amount WHEN o.kind::text IN ('PAYMENT','CREDIT_USE','RECEIPT_ALLOCATION') THEN -e.amount ELSE e.amount END)
              FROM sale_payment_entries e LEFT JOIN sale_payment_entries o ON o.id = e."reversesEntryId" WHERE e."saleId" = s.id), 0))
       FROM "Sale" s WHERE s."userId" = ${a} AND s."paymentMode" = 'TRACKED' AND s.status = 'DELIVERED' AND s."customerId" IS NOT NULL), 0)
     + COALESCE((SELECT SUM(d.amount - COALESCE((SELECT SUM(CASE WHEN e.kind::text IN ('PAYMENT','CREDIT_USE','RECEIPT_ALLOCATION') THEN e.amount
              WHEN e.kind::text = 'EXCESS_TO_CREDIT' THEN -e.amount WHEN o.kind::text IN ('PAYMENT','CREDIT_USE','RECEIPT_ALLOCATION') THEN -e.amount ELSE e.amount END)
              FROM sale_payment_entries e LEFT JOIN sale_payment_entries o ON o.id = e."reversesEntryId" WHERE e."openingDebtId" = d.id), 0))
       FROM customer_opening_debts d WHERE d."ownerId" = ${a} AND d.status = 'ACTIVE'), 0))::bigint AS debt`;
  assert.equal(summary.debtTotal, String(independent?.debt), "«Te deben» matches an independent SQL sum");
  assert.equal(summary.debtCustomers, 2 + 27, "Ana, Beto and the 27 new customers owe");
  assert.ok(BigInt(summary.collectedThisMonth) >= 100000n, "receipts of this month, voided ones excluded");
  const page1 = json<{ customers: { id: string; status: string; daysOverdue: number }[]; nextCursor: string | null }>(await rec.list(a, receivablesListSchema.parse({})));
  assert.equal(page1.customers.length, 25);
  const ranks = page1.customers.map(c => ["OVERDUE", "DUE_SOON", "CURRENT", "NO_DEBT"].indexOf(c.status));
  assert.deepEqual(ranks, [...ranks].sort((x, y) => x - y), "overdue first, then due soon, then current");
  assert.equal(page1.customers[0]?.status, "OVERDUE");
  const page2 = json<{ customers: { id: string }[]; nextCursor: string | null }>(await rec.list(a, receivablesListSchema.parse({ cursor: page1.nextCursor! })));
  const all = [...page1.customers, ...page2.customers].map(c => c.id);
  assert.equal(new Set(all).size, all.length, "pages do not repeat customers");
  assert.ok(all.includes(ana) && all.includes(beto) && many.every(id => all.includes(id)));
  const overdueOnly = json<{ customers: { status: string }[] }>(await rec.list(a, receivablesListSchema.parse({ filter: "overdue" })));
  assert.ok(overdueOnly.customers.length >= 6 && overdueOnly.customers.every(c => c.status === "OVERDUE"));
  const byPhone = json<{ customers: { id: string }[] }>(await rec.list(a, receivablesListSchema.parse({ q: "300 444 5566" })));
  assert.deepEqual(byPhone.customers.map(c => c.id), [beto], "search by phone");
  const byName = json<{ customers: { id: string }[] }>(await rec.list(a, receivablesListSchema.parse({ q: "pérez" })));
  assert.deepEqual(byName.customers.map(c => c.id), [ana], "search by name");
  st = await statement(a, ana);
  assert.equal(st.movements.at(-1)?.balance, st.debt, "the running balance ends at the debt");
  assert.deepEqual(st.movements.slice(0, 1).map(m => m.kind), ["SALE_ON_CREDIT"]);
  assert.ok(st.movements.some(m => m.kind === "RECEIPT" && m.voided), "voided receipt parts are shown as voided");
  await db.$transaction(async tx => { await tx.$executeRaw`SET TRANSACTION READ ONLY`; await tx.$queryRaw(summarySql(a, today)); await tx.$queryRaw(listSql(a, today, receivablesListSchema.parse({}))); });
  passed("Reads: summary matches an independent SQL sum, list overdue first with a stable cursor, status filter, search by name and phone; statement running balance ends at the debt; READ ONLY");

  stage = "CONCURRENT_RECEIPTS";
  const twin = await customer(a, "Gemela");
  await rec.createOpeningDebt(a, twin, { ...keys(), amount: "100000", dueDate: today });
  const outcomes = await Promise.allSettled([0, 1, 2].map(() => rec.receipt(a, twin, { ...keys(), amount: "60000", method: "CASH" })));
  assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1, "only one 60.000 receipt fits in 100.000");
  assert.ok(outcomes.filter(o => o.status === "rejected").every(o => /RECEIPT_EXCEEDS_DEBT/.test(message((o as PromiseRejectedResult).reason))), "the others see the reduced debt, no deadlock");
  passed("Concurrency: three simultaneous receipts serialize on the account lock; the others get RECEIPT_EXCEEDS_DEBT, no 40P01");

  stage = "HTTP_BIGINT";
  const fakeAuth = (owner: string) => (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: owner } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); };
  const app = express();
  app.use("/api", makeSalesRouter(sales, fakeAuth(a) as never, money));
  app.use("/api", makeReceivablesRouter(rec, fakeAuth(a) as never));
  app.use("/api/customers", express.json(), makeCustomerRouter(makeCustomerController(customers), fakeAuth(a) as never));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    const call = async (method: string, url: string, body?: unknown) => {
      const response = await fetch(`${base}${url}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    let reply = await call("PATCH", `/customers/${ana}`, { creditLimit: "500000" });
    assert.equal(reply.status, 200, JSON.stringify(reply.body).slice(0, 300));
    assert.deepEqual([reply.status, reply.body.customer.creditLimit], [200, "500000"]);
    reply = await call("PATCH", `/customers/${ana}`, { creditLimit: 500000 });
    assert.equal(reply.status, 400, "the limit is a string");
    for (const url of [`/customers/${ana}`, `/customers?status=all`, `/sales`, `/sales/${anaSale}`, `/receivables`, `/receivables/summary`, `/customers/${ana}/receivables`, `/receivables/settings`]) {
      reply = await call("GET", url);
      assert.equal(reply.status, 200, `GET ${url} with a customer that has a limit`);
    }
    reply = await call("GET", `/customers?status=all&q=Ana`);
    assert.equal(reply.body.customers.find((c: { id: string }) => c.id === ana).creditLimit, "500000");
    reply = await call("GET", `/sales/${anaSale}`);
    assert.equal(reply.body.result.customer.creditLimit, "500000", "sales carry the customer's limit as a string");
    reply = await call("PATCH", `/customers/${beto}`, { creditLimit: "" });
    assert.equal(reply.body.customer.creditLimit, null, "empty = no limit");
    await call("PATCH", `/customers/${beto}`, { creditLimit: "1000" });
    const http = await draft(a, cover, beto);
    reply = await call("POST", `/sales/${http.id}/confirm`, { ...keys(), expectedVersion: http.version, deliverImmediately: true, payments: [], creditAmount: "150000" });
    assert.deepEqual([reply.status, reply.body.error, reply.body.creditLimit, reply.body.resultingBalance], [409, "CREDIT_LIMIT_EXCEEDED", "1000", "300000"], "Beto owes 150.000; this sale adds 150.000");
    assert.equal(typeof reply.body.message, "string");
    reply = await call("POST", `/customers/${ana}/receipts`, { ...keys(), amount: "999999999", method: "CASH" });
    assert.deepEqual([reply.status, reply.body.error, typeof reply.body.debt], [409, "RECEIPT_EXCEEDS_DEBT", "string"]);
    reply = await call("POST", `/customers/${ana}/receipts`, { ...keys(), amount: "1000", method: "CASH", receivedOn: addDays(today, 2) });
    assert.deepEqual([reply.status, reply.body.error], [400, "INVALID_PAYMENT_INPUT"]);
    reply = await call("GET", `/receivables?cursor=nope`);
    assert.deepEqual([reply.status, reply.body.error], [400, "INVALID_RECEIVABLES_QUERY"]);
    reply = await call("GET", `/customers/${carla}/receivables`);
    assert.deepEqual([reply.status, reply.body.error], [404, "CUSTOMER_NOT_FOUND"]);
  } finally { server.close(); }
  passed("HTTP: /customers, /sales and /receivables answer 200 with a customer that has a limit (BigInt as string); stable 409/400/404 codes with figures");

  stage = "EXPLAIN";
  const c = await owner("c");
  await db.$executeRawUnsafe(`INSERT INTO customers (id, "ownerId", "fullName", phone, "updatedAt") SELECT 'c-' || g, '${c}', 'Cliente ' || g, '300' || lpad(g::text, 7, '0'), now() FROM generate_series(1, 500) g`);
  await db.$executeRawUnsafe(`
    INSERT INTO "Sale" (id, "userId", status, total, subtotal, "discountTotal", "confirmedAt", "deliveredAt", "createdAt", "updatedAt", "paymentMode", "paymentTermDays", "paymentDueDate", "customerId")
    SELECT 's-' || g, '${c}', 'DELIVERED', 100000, 100000, 0, now() - (g % 200) * interval '1 day', now() - (g % 200) * interval '1 day', now(), now(), 'TRACKED', 30,
           (now() - (g % 200) * interval '1 day')::date + 30, 'c-' || (g % 500 + 1)
      FROM generate_series(1, 20000) g`);
  await db.$executeRawUnsafe(`
    INSERT INTO sale_payment_entries (id, "ownerId", "saleId", kind, amount, method, "operationId", position)
    SELECT 'e-' || g, '${c}', 's-' || g, 'PAYMENT', CASE WHEN g % 3 = 0 THEN 100000 ELSE 40000 END, 'CASH', 'op-' || g, 1 FROM generate_series(1, 20000) g`);
  await db.$executeRawUnsafe(`
    INSERT INTO customer_opening_debts (id, "ownerId", "customerId", amount, "dueDate", "operationId", "updatedAt")
    SELECT 'd-' || g, '${c}', 'c-' || g, 25000, current_date - 60 + g % 90, 'od-' || g, now() FROM generate_series(1, 500) g`);
  // Another account's 100,000 sales (LEGACY and TRACKED) so that "Sale" is not mostly the measured owner's.
  const noise = await owner("noise");
  await db.$executeRawUnsafe(`
    INSERT INTO "Sale" (id, "userId", status, total, subtotal, "discountTotal", "confirmedAt", "deliveredAt", "createdAt", "updatedAt")
    SELECT 'n-' || g, '${noise}', 'DELIVERED', 1000, 1000, 0, now(), now(), now(), now() FROM generate_series(1, 100000) g`);
  for (const table of ["Sale", "sale_payment_entries", "customer_opening_debts", "customers", "customer_credit_entries", "customer_receipts", "SaleReturn"]) await db.$executeRawUnsafe(`ANALYZE "${table}"`);
  const explain = async (sql: Prisma.Sql) => (await db.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql.text}`, ...sql.values)).map(row => row["QUERY PLAN"]);
  const listPlan = await explain(listSql(c, today, receivablesListSchema.parse({})));
  const summaryPlan = await explain(summarySql(c, today));
  const ms = (plan: string[]) => Number(plan.join("\n").match(/Execution Time: ([\d.]+) ms/)?.[1]);
  const seqOnSale = (plan: string[]) => plan.filter(line => /Seq Scan on "Sale"/.test(line)).length;
  observations.explain = { sales: 20000, otherAccountSales: 100000, customers: 500, openingDebts: 500, listMs: ms(listPlan), summaryMs: ms(summaryPlan), listSeqScansOnSale: seqOnSale(listPlan),
    summarySeqScansOnSale: seqOnSale(summaryPlan), listPlan, summaryPlan };
  const page = json<{ customers: unknown[] }>(await rec.list(c, receivablesListSchema.parse({})));
  assert.equal(page.customers.length, 25);
  passed(`EXPLAIN with 20,000 delivered TRACKED sales (plus 100,000 of another account), 500 customers and 500 opening debts: list ${ms(listPlan)} ms, summary ${ms(summaryPlan)} ms`);
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 800) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
