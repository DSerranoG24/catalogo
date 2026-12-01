import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { Prisma, PrismaClient } from "@prisma/client";
import { makeSaleService } from "../services/sale.service";
import { makeCustomerRepository } from "../repositories/customer.repository";
import { createCustomerSchema, customerListSchema } from "../schemas/customer.schema";

// Rehearsal of migration 20261130100000_receivables_portfolio (Cartera F2-1, docs/sales-payments-cartera-contract.md
// section 19) on a local throwaway PostgreSQL. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-receivables-schema-postgres.js
const MIGRATION = "20261130100000_receivables_portfolio";
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `receivables_verify_${runId}`;
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const key = () => randomUUID();
const day = (value: string) => new Date(`${value}T00:00:00Z`);
/** Expects a failure whose message matches (constraint, trigger or Postgres code; never row data). */
async function rejects(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  try { await work(); } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    assert.match(text, pattern, `${label}: ${text.split("\n").map(line => line.trim()).filter(Boolean).pop()?.slice(0, 200) ?? ""}`); return;
  }
  assert.fail(`${label}: expected a failure`);
}

type Db = PrismaClient;
type Tx = Prisma.TransactionClient | Db;

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = new URL(input.trim()); input = "";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test");
  assert.ok([...target.searchParams.keys()].every(name => name === "schema"));
  assert.ok((await lookup(host, { all: true })).every(address => loopback(address.address)));
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "8");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const db = database;
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;
  await db.$disconnect();

  stage = "BASELINE_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "receivables-"));
  const migrationRoot = path.resolve("prisma/migrations");
  const names = (await readdir(migrationRoot, { withFileTypes: true })).filter(v => v.isDirectory()).map(v => v.name).sort();
  const position = names.indexOf(MIGRATION);
  assert.ok(position > 0, "MIGRATION_MISSING");
  await cp("prisma/schema.prisma", path.join(folder, "schema.prisma"));
  await mkdir(path.join(folder, "migrations"));
  await cp(path.join(migrationRoot, "migration_lock.toml"), path.join(folder, "migrations/migration_lock.toml"));
  for (const name of names.slice(0, position)) await cp(path.join(migrationRoot, name), path.join(folder, "migrations", name), { recursive: true });
  // The CLI runs from the temporary folder: no prisma.config.ts, no .env, only this URL.
  const cli = (...args: string[]) => spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), ...args],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 180000, maxBuffer: 1024 * 1024, windowsHide: true });
  const deploy = () => { const run = cli("migrate", "deploy", "--schema", path.join(folder!, "schema.prisma")); return run.status === 0 ? "" : `${run.stdout}${run.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? "FAILED"; };
  assert.equal(deploy(), "", "baseline migrations");
  passed(`${position} migrations before F2-1 applied`);

  // Rows written by the published F2a API before the migration, with plain SQL (the new client names new columns).
  stage = "F2A_ROWS_BEFORE";
  const before = { owner: key(), customer: key(), item: key(), sale: key(), entry: key() };
  await db.$executeRaw`INSERT INTO users (id, email, "updatedAt") VALUES (${before.owner}, ${`${runId}-before@example.invalid`}, now())`;
  await db.$executeRaw`INSERT INTO customers (id, "ownerId", "fullName", phone, "updatedAt") VALUES (${before.customer}, ${before.owner}, 'Antes', '3000000000', now())`;
  await db.$executeRaw`INSERT INTO inventory_items (id, "userId", name, sku, stock, "updatedAt") VALUES (${before.item}, ${before.owner}, 'Funda', ${`B-${runId.slice(0, 8)}`}, 10, now())`;
  await db.$executeRaw`INSERT INTO "Sale" (id, "userId", "customerId", status, subtotal, total, "confirmedAt", "paymentMode", "paymentTermDays", "updatedAt")
    VALUES (${before.sale}, ${before.owner}, ${before.customer}, 'CONFIRMED', 50000, 50000, now(), 'TRACKED', 30, TIMESTAMP '2026-11-01 12:00:00')`;
  await db.$executeRaw`INSERT INTO "SaleLine" (id, "saleId", "inventoryItemId", quantity, "itemName", sku, "unitPrice", "lineTotal", "commercialTermsVersion")
    VALUES (${key()}, ${before.sale}, ${before.item}, 1, 'Funda', 'F', 50000, 50000, 1)`;
  await db.$executeRaw`INSERT INTO sale_payment_entries (id, "ownerId", "saleId", kind, amount, method, "operationId", position)
    VALUES (${before.entry}, ${before.owner}, ${before.sale}, 'PAYMENT', 20000, 'NEQUI', ${key()}, 1)`;
  passed("An F2a advance (TRACKED confirmed sale with a Nequi payment and a customer) exists before the migration");

  stage = "MIGRATION_APPLIES";
  for (const name of names.slice(position)) await cp(path.join(migrationRoot, name), path.join(folder, "migrations", name), { recursive: true });
  const started = Date.now();
  assert.equal(deploy(), "", "F2-1 migration");
  observations.migrationMs = Date.now() - started;
  const drift = cli("migrate", "diff", "--from-url", target.toString(), "--to-schema-datamodel", path.join(folder, "schema.prisma"), "--exit-code");
  assert.equal(drift.status, 0, "schema.prisma and the migrated database differ");
  const [applied] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${schema}"._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`);
  observations.migrations = Number(applied?.n);
  assert.equal(observations.migrations, names.length);
  passed(`${names.length} migrations applied from scratch; no drift against schema.prisma`);

  stage = "F2A_ROWS_UNTOUCHED";
  const [row] = await db.$queryRaw<{ saleId: string; openingDebtId: string | null; receiptId: string | null; updatedAt: Date; creditLimit: bigint | null }[]>`
    SELECT e."saleId", e."openingDebtId", e."receiptId", s."updatedAt", c."creditLimit" FROM sale_payment_entries e
      JOIN "Sale" s ON s.id = e."saleId" JOIN customers c ON c.id = s."customerId" WHERE e.id = ${before.entry}`;
  assert.deepEqual([row?.saleId, row?.openingDebtId, row?.receiptId, row?.creditLimit], [before.sale, null, null, null]);
  assert.equal(row?.updatedAt.toISOString(), "2026-11-01T12:00:00.000Z", "no row rewritten");
  await db.salePaymentEntry.create({ data: { ownerId: before.owner, saleId: before.sale, kind: "PAYMENT", amount: 30000n, method: "CASH", operationId: key(), position: 1 } });
  passed("Existing ledger rows keep their sale, no document or receipt; existing customers have no limit; the F2a payment flow still writes");

  await schemaStages(db);
  await compatibilityStage(db);
}

async function schemaStages(db: Db) {
  stage = "FIXTURES";
  const [a, b] = await Promise.all(["a", "b"].map(tag => db.user.create({ data: { email: `${runId}-${tag}@example.invalid` }, select: { id: true } })));
  assert.ok(a && b);
  const customer = async (ownerId: string, name: string) => (await db.customer.create({ data: { ownerId, fullName: name, phone: "3000000000" }, select: { id: true } })).id;
  const [ana, beto, carla] = [await customer(a.id, "Ana"), await customer(a.id, "Beto"), await customer(b.id, "Carla")];
  const items = new Map<string, string>();
  const itemOf = async (ownerId: string) => {
    if (!items.has(ownerId)) items.set(ownerId, (await db.inventoryItem.create({ data: { userId: ownerId, name: "Cargador", sku: `C-${ownerId.slice(0, 8)}`, stock: 100 }, select: { id: true } })).id);
    return items.get(ownerId)!;
  };
  /** A TRACKED sale with one line: CONFIRMED, or DELIVERED with its due date (the F2-2 delivery with fiado). */
  async function sale(ownerId: string, customerId: string | null, total: bigint, opts: { deliver?: string; legacy?: boolean } = {}) {
    const created = await db.sale.create({ data: { userId: ownerId, customerId, subtotal: total, total,
      lines: { create: { inventoryItemId: await itemOf(ownerId), quantity: 1, itemName: "Cargador", sku: "C", unitPrice: total, lineTotal: total, commercialTermsVersion: 1 } } } });
    if (opts.legacy) return db.sale.update({ where: { id: created.id }, data: { status: "DELIVERED", confirmedAt: new Date(), deliveredAt: new Date() } });
    const now = new Date();
    return db.sale.update({ where: { id: created.id }, data: { status: opts.deliver ? "DELIVERED" : "CONFIRMED", paymentMode: "TRACKED", paymentTermDays: 30,
      confirmedAt: now, deliveredAt: opts.deliver ? now : null, paymentDueDate: opts.deliver ? day(opts.deliver) : null, version: { increment: 1 } } });
  }
  const debt = (ownerId: string, customerId: string, amount: bigint, dueDate: string, client: Tx = db) =>
    client.customerOpeningDebt.create({ data: { ownerId, customerId, amount, dueDate: day(dueDate), operationId: key() } });
  type ReceiptData = Partial<Prisma.CustomerReceiptUncheckedCreateInput>;
  const receipt = (ownerId: string, customerId: string, amount: bigint, data: ReceiptData = {}, client: Tx = db) =>
    client.customerReceipt.create({ data: { ownerId, customerId, amount, method: "CASH", receivedOn: day("2026-11-29"), operationId: key(), ...data } });
  type EntryData = Omit<Prisma.SalePaymentEntryUncheckedCreateInput, "ownerId" | "operationId" | "position"> & { operationId?: string; position?: number };
  const entry = (ownerId: string, data: EntryData, client: Tx = db) =>
    client.salePaymentEntry.create({ data: { ownerId, operationId: data.operationId ?? key(), position: data.position ?? 1, ...data } });
  type CreditData = Omit<Prisma.CustomerCreditEntryUncheckedCreateInput, "ownerId" | "operationId" | "position">;
  const credit = (ownerId: string, data: CreditData, client: Tx = db) =>
    client.customerCreditEntry.create({ data: { ownerId, operationId: key(), position: 1, ...data } });
  const docPaid = async (column: "saleId" | "openingDebtId", id: string) => {
    const [r] = await db.$queryRawUnsafe<{ paid: string }[]>(`SELECT coalesce(sum(receivable_entry_signed(e.kind::text, o.kind::text, e.amount)), 0)::text AS paid
      FROM sale_payment_entries e LEFT JOIN sale_payment_entries o ON o.id = e."reversesEntryId" WHERE e."${column}" = $1`, id);
    return BigInt(r!.paid);
  };
  passed("Fixtures: two accounts; Ana and Beto in A, Carla in B");

  stage = "CHECKS";
  await db.customer.update({ where: { id: ana }, data: { creditLimit: 0n } });
  await db.customer.update({ where: { id: ana }, data: { creditLimit: 1000000000000n } });
  await db.customer.update({ where: { id: ana }, data: { creditLimit: null } });
  for (const value of [-1n, 1000000000001n]) await rejects(() => db.customer.update({ where: { id: beto }, data: { creditLimit: value } }), /customers_creditLimit_check|23514/, `credit limit ${value}`);
  await db.receivableSettings.create({ data: { ownerId: a.id, defaultTermDays: 0 } });
  await db.receivableSettings.update({ where: { ownerId: a.id }, data: { defaultTermDays: 365 } });
  for (const value of [-1, 366]) await rejects(() => db.receivableSettings.update({ where: { ownerId: a.id }, data: { defaultTermDays: value } }), /receivable_settings_valid_check|23514/, `term ${value}`);
  for (const [data, label] of [
    [{ amount: 0n }, "debt of 0"], [{ amount: -5n }, "negative debt"], [{ amount: 1000000000001n }, "debt over 1e12"],
    [{ dueDate: day("1999-12-31") }, "due date before 2000"], [{ note: "   " }, "blank note"],
    [{ status: "VOIDED" }, "voided without reason or date"], [{ voidReason: "Motivo" }, "reason on an active debt"],
  ] as [Partial<Prisma.CustomerOpeningDebtUncheckedCreateInput>, string][]) {
    await rejects(() => db.customerOpeningDebt.create({ data: { ownerId: a.id, customerId: ana, amount: 1000n, dueDate: day("2026-12-01"), operationId: key(), ...data } }), /customer_opening_debts_valid_check|23514/, label);
  }
  for (const [data, label] of [
    [{ amount: 0n }, "receipt of 0"], [{ amount: 1000000000001n }, "receipt over 1e12"], [{ method: "OTHER" }, "OTHER without note"],
    [{ methodNote: "Caja" }, "note without OTHER"], [{ cashReceived: 999n }, "cash received below the amount"],
    [{ method: "NEQUI", cashReceived: 1000n }, "cash received outside CASH"], [{ receivedOn: day("1999-01-01") }, "date before 2000"],
  ] as [ReceiptData, string][]) await rejects(() => db.$transaction(tx => receipt(a.id, ana, 1000n, data, tx)), /customer_receipts_valid_check|23514/, label);
  await rejects(() => db.$transaction(tx => receipt(a.id, ana, 1000n, { receivedOn: day("2100-01-01") }, tx)), /RECEIPT_DATE_IN_FUTURE/, "receipt dated in the future");
  passed("CHECKs: credit limit NULL or 0..1e12; default term 0..365; debt amount 1..1e12, due date from 2000, note not blank, void with date and reason; receipt amount, method note, cash received and dates; no future receipt (Bogotá)");

  stage = "DOCUMENT_AND_KIND_RULES";
  const sale80 = await sale(a.id, ana, 80000n, { deliver: "2026-12-10" });
  const debt50 = await debt(a.id, ana, 50000n, "2026-11-30");
  const someReceipt = () => db.customerReceipt.create({ data: { ownerId: a.id, customerId: ana, amount: 1n, method: "CASH", receivedOn: day("2026-11-29"), operationId: key() } });
  await rejects(() => entry(a.id, { saleId: sale80.id, openingDebtId: debt50.id, kind: "PAYMENT", amount: 1n, method: "CASH" }), /sale_payment_entries_document_check|23514/, "two documents");
  await rejects(() => entry(a.id, { kind: "PAYMENT", amount: 1n, method: "CASH" }), /sale_payment_entries_document_check|23514/, "no document");
  await rejects(() => entry(a.id, { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", amount: 1n }), /sale_payment_entries_kind_check|23514/, "allocation without receipt");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1n, {}, tx); await entry(a.id, { saleId: sale80.id, kind: "PAYMENT", amount: 1n, method: "CASH", receiptId: r.id }, tx); }), /sale_payment_entries_kind_check|23514/, "payment with a receipt");
  await rejects(() => entry(a.id, { openingDebtId: debt50.id, kind: "PAYMENT", amount: 1n, method: "CASH" }), /OPENING_DEBT_ENTRY_INVALID/, "plain payment on an opening debt");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1000n, {}, tx); await entry(a.id, { openingDebtId: debt50.id, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id, method: "CASH" }, tx); }), /sale_payment_entries_kind_check|23514/, "method on an allocation");
  const confirmedSale = await sale(a.id, ana, 10000n);
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1000n, {}, tx); await entry(a.id, { saleId: confirmedSale.id, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id }, tx); }), /RECEIPT_ALLOCATION_INVALID/, "allocation on a CONFIRMED sale (the debt is born at delivery)");
  const legacy = await sale(a.id, ana, 10000n, { legacy: true });
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1000n, {}, tx); await entry(a.id, { saleId: legacy.id, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id }, tx); }), /SALE_PAYMENTS_NOT_TRACKED/, "allocation on a LEGACY sale");
  await rejects(() => someReceipt(), /RECEIPT_ALLOCATION_MISMATCH/, "receipt without parts");
  passed("Ledger: one document per entry; RECEIPT_ALLOCATION carries its receipt and no method; opening debts take no plain payments; no allocation on CONFIRMED or LEGACY sales; a receipt needs its parts");

  stage = "RECEIPTS_EXAMPLE_5_4";
  // Contract 5.4: debt 50.000 due 30/11 and fiado sale 80.000 due 10/12; a receipt of 70.000 = 50.000 + 20.000.
  const r70 = await db.$transaction(async tx => {
    const r = await receipt(a.id, ana, 70000n, { method: "NEQUI" }, tx);
    await entry(a.id, { openingDebtId: debt50.id, kind: "RECEIPT_ALLOCATION", amount: 50000n, receiptId: r.id, operationId: r.operationId, position: 1 }, tx);
    await entry(a.id, { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", amount: 20000n, receiptId: r.id, operationId: r.operationId, position: 1 }, tx);
    return r;
  });
  assert.deepEqual([await docPaid("openingDebtId", debt50.id), await docPaid("saleId", sale80.id)], [50000n, 20000n], "debt paid, sale owes 60.000");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 10000n, {}, tx); await entry(a.id, { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", amount: 5000n, receiptId: r.id }, tx); }), /RECEIPT_ALLOCATION_MISMATCH/, "receipt above its parts");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 60001n, {}, tx); await entry(a.id, { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", amount: 60001n, receiptId: r.id }, tx); }), /SALE_PAYMENT_BALANCE_INVALID/, "receipt above the debt");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1n, {}, tx); await entry(a.id, { openingDebtId: debt50.id, kind: "RECEIPT_ALLOCATION", amount: 1n, receiptId: r.id }, tx); }), /OPENING_DEBT_BALANCE_INVALID/, "receipt on a paid opening debt");
  const targeted = (doc: { saleId?: string; openingDebtId?: string }, targetSaleId?: string) => db.$transaction(async tx => {
    const r = await receipt(a.id, ana, 1000n, targetSaleId ? { targetSaleId } : {}, tx); await entry(a.id, { ...doc, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id }, tx); });
  const otherSale = await sale(a.id, ana, 5000n, { deliver: "2026-12-01" });
  await rejects(() => targeted({ saleId: otherSale.id }, sale80.id), /RECEIPT_ALLOCATION_INVALID/, "a receipt with a chosen sale goes only to it");
  await targeted({ saleId: sale80.id }, sale80.id);
  const betoSale = await sale(a.id, beto, 5000n, { deliver: "2026-12-01" });
  await rejects(() => targeted({ saleId: betoSale.id }), /RECEIPT_ALLOCATION_INVALID/, "Ana's receipt on Beto's sale");
  await rejects(() => db.$transaction(tx => receipt(a.id, ana, 1000n, { targetSaleId: confirmedSale.id }, tx)), /RECEIPT_TARGET_INVALID/, "chosen sale not delivered");
  // A part is voided with its REVERSAL (contract 5.5); the receipt itself never changes.
  const part = await db.salePaymentEntry.findFirstOrThrow({ where: { receiptId: r70.id, saleId: sale80.id } });
  await entry(a.id, { saleId: sale80.id, kind: "REVERSAL", amount: 20000n, reversesEntryId: part.id, reason: "Abono mal registrado" });
  assert.equal(await docPaid("saleId", sale80.id), 1000n, "reversed part counts against the sale");
  passed("Example 5.4: 70.000 split 50.000 to the opening debt (oldest due date) and 20.000 to the sale; receipt = sum of parts; above the debt rejected; a chosen document only; same customer; a part reversed with reason");

  stage = "CREDIT_CROSS";
  // Credit balance from a cancelled sale (contract 4): 30.000 paid, cancelled, moved to Ana's credit.
  const cancelled = await sale(a.id, ana, 30000n);
  await entry(a.id, { saleId: cancelled.id, kind: "PAYMENT", amount: 30000n, method: "CASH" });
  await db.$transaction(async tx => {
    await tx.sale.update({ where: { id: cancelled.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    const c = await credit(a.id, { customerId: ana, kind: "FROM_SALE", amount: 30000n, saleId: cancelled.id }, tx);
    await entry(a.id, { saleId: cancelled.id, kind: "EXCESS_TO_CREDIT", amount: 30000n, creditEntryId: c.id }, tx);
  });
  const debt60 = await debt(a.id, ana, 60000n, "2026-12-05");
  // Manual cross (decision F2-2): CREDIT_USE on the debt paired with USED of the same debt.
  await db.$transaction(async tx => {
    const c = await credit(a.id, { customerId: ana, kind: "USED", amount: 30000n, openingDebtId: debt60.id }, tx);
    await entry(a.id, { openingDebtId: debt60.id, kind: "CREDIT_USE", amount: 30000n, creditEntryId: c.id }, tx);
  });
  assert.equal(await docPaid("openingDebtId", debt60.id), 30000n, "debt 30.000 left, credit 0");
  const debtOther = await debt(a.id, ana, 10000n, "2026-12-05");
  await rejects(() => db.$transaction(async tx => {
    const c = await credit(a.id, { customerId: ana, kind: "USED", amount: 1n, openingDebtId: debt60.id }, tx);
    await entry(a.id, { openingDebtId: debtOther.id, kind: "CREDIT_USE", amount: 1n, creditEntryId: c.id }, tx);
  }), /SALE_PAYMENT_CREDIT_MISMATCH/, "credit use paired with another debt");
  await rejects(() => db.$transaction(async tx => {
    const c = await credit(a.id, { customerId: ana, kind: "USED", amount: 1n, openingDebtId: debtOther.id }, tx);
    await entry(a.id, { openingDebtId: debtOther.id, kind: "CREDIT_USE", amount: 1n, creditEntryId: c.id }, tx);
  }), /CUSTOMER_CREDIT_NEGATIVE/, "crossing more credit than the customer has");
  await rejects(() => credit(a.id, { customerId: ana, kind: "USED", amount: 1n }), /customer_credit_entries_kind_check|23514/, "USED without document");
  await rejects(() => credit(a.id, { customerId: ana, kind: "USED", amount: 1n, saleId: sale80.id, openingDebtId: debt60.id }), /customer_credit_entries_kind_check|23514/, "USED with two documents");
  passed("Manual credit cross: CREDIT_USE on an opening debt paired with USED of that debt; never above the credit balance; one document per credit entry");

  stage = "OPENING_DEBT_VOID";
  const debt20 = await debt(a.id, ana, 20000n, "2026-12-15");
  await db.$transaction(async tx => { const r = await receipt(a.id, ana, 8000n, {}, tx); await entry(a.id, { openingDebtId: debt20.id, kind: "RECEIPT_ALLOCATION", amount: 8000n, receiptId: r.id }, tx); });
  const voided = { status: "VOIDED" as const, voidedAt: new Date(), voidReason: "Ya estaba pagada", version: { increment: 1 } };
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt20.id }, data: voided }), /OPENING_DEBT_BALANCE_INVALID/, "void keeping the net paid on the debt");
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt20.id }, data: { ...voided, voidReason: null } }), /customer_opening_debts_valid_check|23514/, "void without reason");
  await db.$transaction(async tx => {
    await tx.customerOpeningDebt.update({ where: { id: debt20.id }, data: voided });
    const c = await credit(a.id, { customerId: ana, kind: "FROM_SALE", amount: 8000n, openingDebtId: debt20.id }, tx);
    await entry(a.id, { openingDebtId: debt20.id, kind: "EXCESS_TO_CREDIT", amount: 8000n, creditEntryId: c.id }, tx);
  });
  assert.equal(await docPaid("openingDebtId", debt20.id), 0n);
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1n, {}, tx); await entry(a.id, { openingDebtId: debt20.id, kind: "RECEIPT_ALLOCATION", amount: 1n, receiptId: r.id }, tx); }), /OPENING_DEBT_VOIDED|RECEIPT_TARGET_INVALID/, "receipt on a voided debt");
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt20.id }, data: { status: "ACTIVE", voidedAt: null, voidReason: null, version: { increment: 1 } } }), /OPENING_DEBT_VOIDED/, "reactivating a voided debt");
  passed("Voiding an opening debt: terminal, with reason, only when its net paid moves to the credit balance (8.000 → FROM_SALE of the debt); no new receipts afterwards");

  stage = "DUE_DATE_CHANGES";
  await rejects(() => db.sale.update({ where: { id: sale80.id }, data: { paymentDueDate: day("2026-12-20"), version: { increment: 1 } } }), /DUE_DATE_CHANGE_UNLOGGED/, "sale due date changed without record");
  const change = (data: Partial<Prisma.ReceivableDueDateChangeUncheckedCreateInput>, client: Tx = db) =>
    client.receivableDueDateChange.create({ data: { ownerId: a.id, previousDueDate: day("2026-12-10"), newDueDate: day("2026-12-20"), reason: "Pidió plazo", operationId: key(), ...data } });
  await rejects(() => db.$transaction(async tx => {
    await tx.sale.update({ where: { id: sale80.id }, data: { paymentDueDate: day("2026-12-20") } });
    await change({ saleId: sale80.id, previousDueDate: day("2026-12-11") }, tx);
  }), /DUE_DATE_CHANGE_UNLOGGED/, "record with another previous date");
  await db.$transaction(async tx => {
    await tx.sale.update({ where: { id: sale80.id }, data: { paymentDueDate: day("2026-12-20"), version: { increment: 1 } } });
    await change({ saleId: sale80.id }, tx);
  });
  await rejects(() => change({ saleId: confirmedSale.id }), /DUE_DATE_CHANGE_INVALID/, "record on a sale not delivered");
  await rejects(() => change({ saleId: sale80.id, previousDueDate: day("2026-12-20") }), /receivable_due_date_changes_valid_check|23514/, "same date");
  await rejects(() => change({ saleId: sale80.id, reason: "ok" }), /receivable_due_date_changes_valid_check|23514/, "reason under 3 characters");
  await rejects(() => change({ saleId: sale80.id, openingDebtId: debt60.id }), /receivable_due_date_changes_valid_check|23514/, "two documents");
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt60.id }, data: { dueDate: day("2026-12-31"), version: { increment: 1 } } }), /DUE_DATE_CHANGE_UNLOGGED/, "debt due date without record");
  await rejects(() => db.$transaction(async tx => {
    await tx.customerOpeningDebt.update({ where: { id: debt60.id }, data: { dueDate: day("2026-12-31") } });
    await change({ openingDebtId: debt60.id, previousDueDate: day("2026-12-05"), newDueDate: day("2026-12-31") }, tx);
  }), /OPENING_DEBT_VERSION/, "debt change without a new version");
  await db.$transaction(async tx => {
    await tx.customerOpeningDebt.update({ where: { id: debt60.id }, data: { dueDate: day("2026-12-31"), version: { increment: 1 } } });
    await change({ openingDebtId: debt60.id, previousDueDate: day("2026-12-05"), newDueDate: day("2026-12-31") }, tx);
  });
  await rejects(() => change({ openingDebtId: debt20.id, previousDueDate: day("2026-12-15"), newDueDate: day("2026-12-31") }), /DUE_DATE_CHANGE_INVALID/, "record on a voided debt");
  passed("Due dates (decision 4): a set due date of a delivered sale or an active debt only changes with its record (same previous and new dates, reason 3..300) in the same transaction; debts also raise their version");

  stage = "OWNER_ISOLATION";
  const bSale = await sale(b.id, carla, 10000n, { deliver: "2026-12-01" });
  const bDebt = await debt(b.id, carla, 10000n, "2026-12-01");
  const fk = /Foreign key constraint|P2003|23503|violates foreign key/;
  // Where an insert guard sees the foreign row first, it rejects before the FK does: same guarantee.
  const isolated = /Foreign key constraint|P2003|23503|violates foreign key|RECEIPT_TARGET_INVALID|RECEIPT_ALLOCATION_INVALID/;
  await rejects(() => debt(a.id, carla, 1000n, "2026-12-01"), fk, "A's debt for B's customer");
  await rejects(() => db.$transaction(tx => receipt(a.id, carla, 1000n, {}, tx)), fk, "A's receipt for B's customer");
  await rejects(() => db.$transaction(tx => receipt(a.id, ana, 1000n, { targetSaleId: bSale.id }, tx)), isolated, "A's receipt targeting B's sale");
  await rejects(() => db.$transaction(tx => receipt(a.id, ana, 1000n, { targetOpeningDebtId: bDebt.id }, tx)), fk, "A's receipt targeting B's debt");
  await rejects(() => db.$transaction(tx => receipt(a.id, beto, 1000n, { targetOpeningDebtId: debt60.id }, tx)), fk, "Beto's receipt targeting Ana's debt");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(a.id, ana, 1000n, {}, tx); await entry(a.id, { openingDebtId: bDebt.id, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id }, tx); }), isolated, "A's allocation on B's debt");
  await rejects(() => db.$transaction(async tx => { const r = await receipt(b.id, carla, 1000n, {}, tx); await entry(a.id, { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", amount: 1000n, receiptId: r.id }, tx); }), isolated, "A's allocation with B's receipt");
  await rejects(() => credit(a.id, { customerId: beto, kind: "USED", amount: 1n, openingDebtId: debt60.id }), fk, "Beto's credit against Ana's debt");
  await rejects(() => change({ saleId: bSale.id, previousDueDate: day("2026-12-01"), newDueDate: day("2026-12-02") }), fk, "A's record of B's sale");
  await rejects(() => change({ openingDebtId: bDebt.id, previousDueDate: day("2026-12-01"), newDueDate: day("2026-12-02") }), fk, "A's record of B's debt");
  const saleEntry = await db.salePaymentEntry.findFirstOrThrow({ where: { saleId: sale80.id, kind: "RECEIPT_ALLOCATION", reversedBy: { none: {} } } });
  await rejects(() => entry(a.id, { openingDebtId: debt60.id, kind: "REVERSAL", amount: saleEntry.amount, reversesEntryId: saleEntry.id, reason: "Cruce de documentos" }), fk, "a debt reversal undoing a sale entry");
  passed("Composite FKs per owner: debts, receipts, targets, allocations, credit crosses and due date records never mix accounts or customers; a reversal stays on its document");

  stage = "HISTORY_IS_KEPT";
  const anyReceipt = await db.customerReceipt.findFirstOrThrow({ where: { ownerId: a.id } });
  const anyChange = await db.receivableDueDateChange.findFirstOrThrow({ where: { ownerId: a.id } });
  await rejects(() => db.customerReceipt.update({ where: { id: anyReceipt.id }, data: { amount: 1n } }), /MONEY_LEDGER_APPEND_ONLY/, "edit a receipt");
  await rejects(() => db.customerReceipt.delete({ where: { id: anyReceipt.id } }), /MONEY_LEDGER_APPEND_ONLY/, "delete a receipt");
  await rejects(() => db.receivableDueDateChange.update({ where: { id: anyChange.id }, data: { reason: "Otro motivo" } }), /MONEY_LEDGER_APPEND_ONLY/, "edit a due date record");
  await rejects(() => db.receivableDueDateChange.delete({ where: { id: anyChange.id } }), /MONEY_LEDGER_APPEND_ONLY/, "delete a due date record");
  await rejects(() => db.customerOpeningDebt.delete({ where: { id: debt60.id } }), /OPENING_DEBT_IMMUTABLE/, "delete an opening debt");
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt60.id }, data: { amount: 1n, version: { increment: 1 } } }), /OPENING_DEBT_IMMUTABLE/, "edit the amount of a debt");
  await rejects(() => db.customerOpeningDebt.update({ where: { id: debt60.id }, data: { note: "Cambiada", version: { increment: 1 } } }), /OPENING_DEBT_IMMUTABLE/, "edit the note of a debt");
  for (const table of ["customer_receipts", "receivable_due_date_changes", "customer_opening_debts", "sale_payment_entries"]) {
    await rejects(() => db.$executeRawUnsafe(`TRUNCATE "${schema}".${table} CASCADE`), /MONEY_LEDGER_APPEND_ONLY/, `truncate ${table}`);
  }
  await rejects(() => db.customer.delete({ where: { id: ana } }), /Foreign key constraint|P2003|23503|violates foreign key/, "delete a customer with debts and receipts");
  await rejects(() => db.sale.delete({ where: { id: sale80.id } }), /Foreign key constraint|P2003|23503|violates foreign key|MONEY_LEDGER|SALE_/, "delete a sale with ledger rows");
  passed("History kept: receipts and due date records are append-only; opening debts are never deleted and their amount and note never change; no TRUNCATE; customers and sales with history cannot be deleted (RESTRICT)");

  stage = "INDEXES";
  const indexes = await db.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema}
    AND indexname IN ('Sale_receivables_due_idx', 'Sale_receivables_customer_due_idx', 'customer_opening_debts_active_due_idx',
      'customer_opening_debts_ownerId_customerId_dueDate_idx', 'sale_payment_entries_ownerId_openingDebtId_createdAt_idx', 'customer_receipts_ownerId_customerId_createdAt_idx')`;
  assert.equal(indexes.length, 6);
  passed("Portfolio indexes present: delivered TRACKED sales by due date (account and customer), active opening debts by due date, ledger by debt, receipts by customer");
  observations.entries = await db.salePaymentEntry.count();
  observations.receipts = await db.customerReceipt.count();
  observations.openingDebts = await db.customerOpeningDebt.count();
}

/** The services published today keep working on the new schema, and customer responses stay JSON (no BigInt). */
async function compatibilityStage(db: Db) {
  stage = "CURRENT_API_COMPATIBILITY";
  const owner = await db.user.create({ data: { email: `${runId}-compat@example.invalid` }, select: { id: true } });
  const itemRow = await db.inventoryItem.create({ data: { userId: owner.id, name: "Vidrio", sku: `V-${runId.slice(0, 8)}`, stock: 10 } });
  await db.itemCommercialTerms.create({ data: { itemId: itemRow.id, userId: owner.id, unitSalePrice: 20000n } });
  const service = makeSaleService(db);
  const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const draft = async (quantity: number) => {
    const created = await service.create(owner.id, keys());
    return service.updateDraft(owner.id, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemRow.id, quantity, unitDiscount: "0" }] });
  };
  const one = await draft(2) as unknown as { id: string; version: number };
  const confirmed = await service.confirm(owner.id, one.id, { ...keys(), expectedVersion: one.version, deliverImmediately: false, payments: [{ method: "NEQUI", amount: "10000" }] }) as unknown as { version: number };
  const delivered = await service.transition(owner.id, one.id, { ...keys(), expectedVersion: confirmed.version, payments: [{ method: "CASH", amount: "30000" }] }) as unknown as { version: number; lines: { id: string }[] };
  await service.returnSale(owner.id, one.id, { ...keys(), expectedVersion: delivered.version, reason: "Parcial", lines: [{ saleLineId: delivered.lines[0]!.id, receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] });
  const two = await draft(1) as unknown as { id: string; version: number };
  const twoConfirmed = await service.confirm(owner.id, two.id, { ...keys(), expectedVersion: two.version, deliverImmediately: false, payments: [] }) as unknown as { version: number };
  await service.cancel(owner.id, two.id, { ...keys(), expectedVersion: twoConfirmed.version, reason: "Cliente desistió" });
  assert.deepEqual((await db.sale.findMany({ where: { userId: owner.id }, select: { status: true } })).map(r => r.status).sort(), ["CANCELLED", "DELIVERED"]);
  assert.equal(await db.salePaymentEntry.count({ where: { ownerId: owner.id, openingDebtId: null, receiptId: null } }), 2);

  const customers = makeCustomerRepository(db);
  const created = await customers.create(owner.id, createCustomerSchema.parse({ fullName: "Cliente con cupo", phone: "3009998888" }));
  await db.customer.update({ where: { id: created.customer.id }, data: { creditLimit: 500000n } });
  const list = await customers.list(owner.id, customerListSchema.parse({}));
  const detail = await customers.detail(owner.id, created.customer.id);
  // F2-2: customer responses carry the limit as a string (BigInt cannot go to JSON); null = no limit.
  for (const value of [created, list, detail]) assert.doesNotThrow(() => JSON.stringify(value), "customer responses stay JSON");
  assert.deepEqual([created.customer.creditLimit, list.customers.find(c => c.id === created.customer.id)?.creditLimit, detail?.creditLimit], [null, "500000", "500000"]);
  passed("Current services on the new schema: confirm, deliver, partial return and cancel write sale entries as before; customer create, list and detail stay JSON with the limit as a string");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, "<url>").slice(-700) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
