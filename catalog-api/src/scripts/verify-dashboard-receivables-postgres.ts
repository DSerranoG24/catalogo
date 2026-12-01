import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { makeSaleService } from "../services/sale.service";
import { makeReceivablesService } from "../services/receivables.service";
import { addDays, bogotaToday } from "../services/receivables";
import { readDashboardSummary } from "../repositories/dashboard-summary.repository";
import { closurePreview } from "../services/account-closure.service";

// Rehearsal of Cartera in Inicio and in the account closure preview (F2-3, docs/sales-payments-cartera-contract.md
// section 21) on a local throwaway PostgreSQL with every real migration. Two owners. Never production.
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-dashboard-receivables-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `dashboard_receivables_${runId}`;
const results: string[] = [];
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => { results.push(check); console.error(`PASS ${stage}`); };
const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() });
const json = <T>(value: unknown) => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === "bigint" ? v.toString() : v)) as T;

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
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = target.toString(); process.env.NODE_ENV = "test";
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const [identity] = await database.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await database.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;
  stage = "ALL_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "dashboard-receivables-"));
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
  const sales = makeSaleService(db), rec = makeReceivablesService(db);
  const today = bogotaToday();
  const owner = async (tag: string) => (await db.user.create({ data: { email: `${runId}-${tag}@example.invalid` }, select: { id: true } })).id;
  const customer = async (ownerId: string, name: string) => (await db.customer.create({ data: { ownerId, fullName: name, phone: "3001234567" }, select: { id: true } })).id;
  const item = async (ownerId: string, price: bigint) => {
    const row = await db.inventoryItem.create({ data: { userId: ownerId, name: `Art ${price}`, sku: `S-${randomUUID().slice(0, 8)}`, stock: 100 } });
    await db.itemCommercialTerms.create({ data: { itemId: row.id, userId: ownerId, unitSalePrice: price } });
    return row.id;
  };
  const onCredit = async (ownerId: string, itemId: string, customerId: string, paid: bigint, total: bigint) => {
    const created = await sales.create(ownerId, { ...keys(), customerId }) as unknown as { id: string; version: number };
    const d = await sales.updateDraft(ownerId, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: itemId, quantity: 1, unitDiscount: "0" }] }) as unknown as { id: string; version: number };
    return sales.confirm(ownerId, d.id, { ...keys(), expectedVersion: d.version, deliverImmediately: true, payments: paid ? [{ method: "CASH", amount: String(paid) }] : [], creditAmount: String(total - paid) });
  };
  type Block = { debtTotal: string; debtCustomers: number; overdueTotal: string; overdueCount: number; pendingOrderBalance: string; creditTotal: string };
  const inicio = async (ownerId: string) => json<{ receivables?: Block; modules: { receivables: boolean } }>(await readDashboardSummary(ownerId, 7, { database: db }));
  const cartera = async (ownerId: string) => json<{ debtTotal: string; debtCustomers: number; overdueTotal: string; overdueCustomers: number; pendingOrderBalance: string; creditTotal: string }>(await rec.summary(ownerId));
  const same = async (ownerId: string, label: string) => {
    const [home, summary] = [await inicio(ownerId), await cartera(ownerId)];
    assert.equal(home.modules.receivables, true);
    assert.deepEqual(home.receivables, { debtTotal: summary.debtTotal, debtCustomers: summary.debtCustomers, overdueTotal: summary.overdueTotal, overdueCount: summary.overdueCustomers,
      pendingOrderBalance: summary.pendingOrderBalance, creditTotal: summary.creditTotal }, `${label}: Inicio = GET /receivables/summary`);
    return home.receivables!;
  };

  const a = await owner("a"), b = await owner("b"), empty = await owner("empty");
  const ana = await customer(a, "Ana"), beto = await customer(a, "Beto"), carla = await customer(b, "Carla");
  const phone = await item(a, 300000n), other = await item(b, 70000n);

  stage = "EMPTY_ACCOUNT";
  assert.deepEqual(await same(empty, "empty"), { debtTotal: "0", debtCustomers: 0, overdueTotal: "0", overdueCount: 0, pendingOrderBalance: "0", creditTotal: "0" });
  passed("An account without Cartera: the block is present with zeros, equal to the Cartera summary");

  stage = "TWO_OWNERS";
  await onCredit(a, phone, ana, 100000n, 300000n);
  await rec.createOpeningDebt(a, beto, { ...keys(), amount: "50000", dueDate: addDays(today, -10) });
  await rec.createOpeningDebt(a, ana, { ...keys(), amount: "20000", dueDate: addDays(today, -1) });
  await onCredit(b, other, carla, 0n, 70000n);
  let home = await same(a, "owner a");
  assert.deepEqual([home.debtTotal, home.debtCustomers, home.overdueTotal, home.overdueCount], ["270000", 2, "70000", 2], "200.000 fiado + 50.000 and 20.000 overdue opening debts");
  assert.deepEqual([(await same(b, "owner b")).debtTotal, (await same(b, "owner b")).overdueCount], ["70000", 0], "each owner sees only its own Cartera");
  await rec.receipt(a, beto, { ...keys(), amount: "50000", method: "NEQUI" });
  home = await same(a, "after a receipt");
  assert.deepEqual([home.debtTotal, home.debtCustomers, home.overdueTotal, home.overdueCount], ["220000", 1, "20000", 1]);
  passed("Two owners: Inicio's block equals GET /receivables/summary before and after a receipt; overdue counts customers; no mixing");

  stage = "CLOSURE_WITH_OPENING_DEBT";
  const closer = await owner("closer"), dora = await customer(closer, "Dora");
  let preview = json<{ openingDebts: { total: string; count: number }; requiresConfirmation: boolean; balanceDue: string }>(await closurePreview(closer, db));
  assert.deepEqual([preview.openingDebts, preview.requiresConfirmation], [{ total: "0", count: 0 }, false]);
  const debt = json<{ result: { id: string } }>(await rec.createOpeningDebt(closer, dora, { ...keys(), amount: "45000", dueDate: today }));
  preview = json(await closurePreview(closer, db));
  assert.deepEqual([preview.openingDebts, preview.requiresConfirmation, preview.balanceDue], [{ total: "45000", count: 1 }, true, "0"], "only an opening debt: closing needs confirmation");
  await rec.receipt(closer, dora, { ...keys(), amount: "45000", method: "CASH" });
  preview = json(await closurePreview(closer, db));
  assert.deepEqual([preview.openingDebts, preview.requiresConfirmation], [{ total: "0", count: 0 }, false], "a paid opening debt is not open");
  await rec.voidOpeningDebt(closer, dora, debt.result.id, { ...keys(), reason: "Ya estaba pagada" });
  const withCredit = json<{ openingDebts: { total: string }; customerCredit: { total: string; customers: number }; requiresConfirmation: boolean }>(await closurePreview(closer, db));
  assert.deepEqual([withCredit.openingDebts.total, withCredit.customerCredit, withCredit.requiresConfirmation], ["0", { total: "45000", customers: 1 }, true], "voiding moves it to credit in favour, which still counts");
  assert.deepEqual((json<{ openingDebts: { total: string } }>(await closurePreview(a, db))).openingDebts, { total: "20000", count: 1 }, "per owner");
  passed("Closure preview: an open opening debt requires confirmation; paid ones do not; the credit in favour it leaves still counts");
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 800) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
