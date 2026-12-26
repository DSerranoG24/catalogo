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

// Rehearsal of GET /api/dashboard/summary SQL on a local throwaway PostgreSQL (never production).
// Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-dashboard-postgres.js
const moduleRequire = createRequire(__filename);
const runId = randomUUID().replaceAll("-", "");
const schema = `dashboard_verify_${runId}`;
const results: string[] = [];
const observations: Record<string, unknown> = {};
let stage = "INPUT_VALIDATION";
let database: PrismaClient | undefined;
let schemaCreated = false;
let folder: string | undefined;
const loopback = (host: string) => host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
const passed = (check: string) => results.push(check);

async function main() {
  let input = "";
  for await (const chunk of process.stdin) { input += String(chunk); assert.ok(input.length <= 8192); }
  const target = new URL(input.trim());
  const host = target.hostname.replace(/^\[|\]$/g, "");
  assert.ok(["postgres:", "postgresql:"].includes(target.protocol));
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(host));
  assert.equal(target.pathname, "/catalogo_test");
  assert.ok([...target.searchParams.keys()].every(key => key === "schema"));
  assert.ok((await lookup(host, { all: true })).every(address => loopback(address.address)));
  target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connection_limit", "4");
  process.env.DATABASE_URL = target.toString();
  database = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  const db = database;
  const [identity] = await db.$queryRaw<{ db: string; address: string }[]>`SELECT current_database() AS db, host(inet_server_addr()) AS address`;
  assert.ok(identity && identity.db === "catalogo_test" && loopback(identity.address));
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`); schemaCreated = true;
  await db.$disconnect();

  stage = "ALL_MIGRATIONS";
  folder = await mkdtemp(path.join(tmpdir(), "vitrinaya-dashboard-"));
  await writeFile(path.join(folder, "schema.prisma"), await readFile("prisma/schema.prisma"));
  await cp(path.resolve("prisma/migrations"), path.join(folder, "migrations"), { recursive: true });
  const child = spawnSync(process.execPath, [moduleRequire.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(folder, "schema.prisma")],
    { cwd: folder, env: { ...process.env, DATABASE_URL: target.toString() }, encoding: "utf8", timeout: 180000, maxBuffer: 1024 * 1024 });
  // CLI output may include connection details: only the Prisma code is reported.
  assert.equal(child.status, 0, `MIGRATION_DEPLOY_FAILED ${`${child.stdout}${child.stderr}`.match(/\bP\d{4}\b/)?.[0] ?? ""}`);
  const [applied] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${schema}"._prisma_migrations WHERE finished_at IS NOT NULL`);
  observations.migrations = Number(applied?.n);
  passed(`${observations.migrations} migrations applied`);

  const { dashboardSummarySql, dashboardExpensesSql, readDashboardSummary, readStoreSetup, withStoreSetup } = await import("../repositories/dashboard-summary.repository.js");
  const { presentSummary } = await import("../services/dashboard-summary.js");
  async function summaryAt(ownerId: string, asOf: Date, days: 7 | 30 | 90, expenses = false) {
    const [row] = await db.$queryRaw<{ data: unknown }[]>(dashboardSummarySql(ownerId, asOf, days));
    const expenseRow = expenses ? (await db.$queryRaw<{ data: unknown }[]>(dashboardExpensesSql(ownerId, asOf, days)))[0]?.data : null;
    // The step of the store, as readDashboardSummary reads it (C-8b: the rule of the store).
    return presentSummary(withStoreSetup(row?.data, await readStoreSetup(db, ownerId)), expenseRow ?? null, asOf, days);
  }

  stage = "FIXTURES";
  const [a, b, c] = await Promise.all(["a", "b", "c"].map(name => db.user.create({ data: { email: `${runId}-${name}@example.invalid` }, select: { id: true } })));
  assert.ok(a && b && c);
  const item = (userId: string, sku: string, stock: number, minimumStock: number) => db.inventoryItem.create({ data: { userId, name: `Artículo ${sku}`, sku, stock, minimumStock }, select: { id: true } });
  const items = { x: await item(a.id, "X", 5, 10), y: await item(a.id, "Y", 0, 3), z: await item(a.id, "Z", 3, 3), w: await item(a.id, "W", 0, 0), v: await item(a.id, "V", 50, 0), bItem: await item(b.id, "B", 1, 0) };
  type Line = { item: string; quantity: number; unitPrice: bigint; unitDiscount?: bigint; unitCost: bigint | null };
  async function sale(userId: string, status: "DRAFT" | "CONFIRMED" | "DELIVERED" | "CANCELLED" | "RETURNED", confirmedAt: string | null, lines: Line[], customerNameSnapshot: string | null = null, deliveredAt: string | null = null) {
    const rows = lines.map(l => ({ ...l, unitDiscount: l.unitDiscount ?? 0n }));
    const subtotal = rows.reduce((sum, l) => sum + l.unitPrice * BigInt(l.quantity), 0n), discountTotal = rows.reduce((sum, l) => sum + l.unitDiscount * BigInt(l.quantity), 0n);
    return db.sale.create({ data: { userId, status, confirmedAt: confirmedAt ? new Date(confirmedAt) : null, deliveredAt: deliveredAt ? new Date(deliveredAt) : null, subtotal, discountTotal, total: subtotal - discountTotal, customerNameSnapshot,
      lines: { create: rows.map(l => ({ inventoryItemId: l.item, quantity: l.quantity, itemName: "Línea", sku: "SKU", unitPrice: l.unitPrice, unitDiscount: l.unitDiscount, unitCost: l.unitCost,
        lineTotal: (l.unitPrice - l.unitDiscount) * BigInt(l.quantity), commercialTermsVersion: 1 })) } }, include: { lines: true } });
  }
  async function giveBack(userId: string, saleId: string, lineId: string, at: string, resellable: number, damaged: number) {
    await db.saleReturn.create({ data: { saleId, userId, operationId: randomUUID(), reason: "Prueba", createdAt: new Date(at),
      lines: { create: [{ saleLineId: lineId, receivedQuantity: resellable + damaged, resellableQuantity: resellable, damagedQuantity: damaged }] } } });
  }
  // asOf: 2026-03-01 10:00 in Bogotá (UTC−5). Today = Mar 1, yesterday = Feb 28 (28-day month), previous month = February.
  const asOf = new Date("2026-03-01T15:00:00.000Z");
  const big = 9007199254740993000n;
  await sale(a.id, "DELIVERED", "2026-03-01T05:00:00.000Z", [{ item: items.x.id, quantity: 2, unitPrice: 50000n, unitCost: 30000n }], "Cliente A"); // 00:00 today
  await sale(a.id, "DELIVERED", "2026-03-01T04:59:59.999Z", [{ item: items.y.id, quantity: 1, unitPrice: 7000n, unitCost: null }]); // 23:59:59.999 Feb 28
  await sale(a.id, "CANCELLED", "2026-03-01T13:00:00.000Z", [{ item: items.z.id, quantity: 1, unitPrice: 999999n, unitCost: 1n }]);
  await sale(a.id, "DRAFT", null, [{ item: items.w.id, quantity: 1, unitPrice: 5555n, unitCost: 1n }]);
  const s5 = await sale(a.id, "RETURNED", "2026-02-10T17:00:00.000Z", [{ item: items.v.id, quantity: 1, unitPrice: big, unitCost: 1n }]);
  await giveBack(a.id, s5.id, s5.lines[0]!.id, "2026-03-01T15:00:00.000Z", 1, 0); // returned today: −big, cost back 1
  const s6 = await sale(a.id, "DELIVERED", "2026-02-01T04:00:00.000Z", [{ item: items.x.id, quantity: 3, unitPrice: 1000n, unitDiscount: 100n, unitCost: 400n }]); // Jan 31 23:00
  await giveBack(a.id, s6.id, s6.lines[0]!.id, "2026-02-15T12:00:00.000Z", 0, 1); // damaged: −900 on Feb 15, no cost back
  await sale(a.id, "DELIVERED", "2026-03-01T14:00:00.000Z", [{ item: items.y.id, quantity: 1, unitPrice: 1000n, unitCost: 10n }, { item: items.z.id, quantity: 1, unitPrice: 2000n, unitCost: null }]);
  await sale(b.id, "DELIVERED", "2026-03-01T14:30:00.000Z", [{ item: items.bItem.id, quantity: 1, unitPrice: 123n, unitCost: 100n }]);
  const catalogA = await db.catalog.create({ data: { userId: a.id, name: "A", slug: `a-${runId}` }, select: { id: true } });
  const catalogB = await db.catalog.create({ data: { userId: b.id, name: "B", slug: `b-${runId}`, active: false }, select: { id: true } });
  // The store of A shows one reference: X, with price and photo. The other references of A have neither.
  await db.itemCommercialTerms.create({ data: { itemId: items.x.id, userId: a.id, unitSalePrice: 50000n } });
  await db.inventoryItemImage.create({ data: { inventoryItemId: items.x.id, storagePath: `${a.id}/inventory/${items.x.id}/1.png` } });
  const order = (catalogId: string, status: "PENDING" | "CONFIRMED", anonymizedAt: Date | null = null) =>
    db.order.create({ data: { catalogId, customerName: "PRIVATE_CANARY", customerPhone: "3000000000", total: 1000, status, anonymizedAt } });
  await order(catalogA.id, "PENDING"); await order(catalogA.id, "PENDING", new Date()); await order(catalogA.id, "CONFIRMED"); await order(catalogB.id, "PENDING");
  passed("Fixtures: three accounts, border-time sales, cancelled/draft, returns on other days, big amounts, stock and orders");

  stage = "OWNER_A_7_DAYS";
  const sumA = await summaryAt(a.id, asOf, 7);
  assert.deepEqual(sumA.today, { date: "2026-03-01", salesTotal: (100000n + 3000n - big).toString(), salesCount: 2, yesterdaySalesTotal: "7000" });
  assert.equal(sumA.month.salesTotal, (103000n - big).toString());
  assert.equal(sumA.month.costOfSales, "60009", "60000 + 10 − 1 resellable cost returned");
  assert.equal(sumA.month.salesWithoutCostCount, 1);
  assert.equal(sumA.month.estimatedProfit, (103000n - big - 60009n).toString());
  assert.deepEqual(sumA.month.previousMonth, { salesTotal: (7000n + big - 900n).toString(), expensesTotal: null, estimatedProfit: (7000n + big - 900n - 1n).toString() });
  assert.deepEqual(sumA.salesSeries, [["2026-02-23", "0"], ["2026-02-24", "0"], ["2026-02-25", "0"], ["2026-02-26", "0"], ["2026-02-27", "0"], ["2026-02-28", "7000"], ["2026-03-01", (103000n - big).toString()]].map(([date, total]) => ({ date, total })));
  // F4-6: Servicio técnico has its own suite (verify-service-extras-postgres.ts).
  const service = { serviceRemindersCount: 0, serviceAbandonCount: 0 };
  assert.deepEqual(sumA.attention, { lowStockCount: 2, outOfStockCount: 2, pendingOrdersCount: 1, scheduledDueSoonCount: 0, scheduledOverdueCount: 0, ...service });
  assert.deepEqual(sumA.recent.map(r => [r.status, r.total, r.at]), [["DELIVERED", "3000", "2026-03-01T14:00:00.000Z"], ["CANCELLED", "999999", "2026-03-01T13:00:00.000Z"],
    ["DELIVERED", "100000", "2026-03-01T05:00:00.000Z"], ["DELIVERED", "7000", "2026-03-01T04:59:59.999Z"], ["RETURNED", big.toString(), "2026-02-10T17:00:00.000Z"]]);
  assert.equal(sumA.recent[2]?.customerName, "Cliente A");
  assert.deepEqual(sumA.setup, { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true });
  assert.deepEqual(sumA.modules, { expenses: false, scheduledExpenses: true, receivables: false }, "presentSummary without the Cartera block (F2-3)");
  passed("Owner A: 23:59:59.999/00:00 Bogotá borders, cancelled and drafts excluded, return subtracted on its own day, resellable cost back, damaged cost kept, sale without cost counted once, BigInt beyond 2^53, low/out stock, pending non-anonymized orders, recent 5 by confirmation");

  stage = "OWNER_A_30_DAYS";
  const sum30 = await summaryAt(a.id, asOf, 30);
  assert.equal(sum30.salesSeries.length, 30); assert.equal(sum30.salesSeries[0]?.date, "2026-01-31");
  assert.equal(sum30.salesSeries[0]?.total, "2700", "Jan 31 23:00 Bogotá is Feb 1 in UTC but belongs to Jan 31");
  assert.equal(sum30.salesSeries.find(p => p.date === "2026-02-15")?.total, "-900");
  assert.equal(sum30.salesSeries.find(p => p.date === "2026-02-10")?.total, big.toString());
  assert.equal(sum30.month.previousMonth.salesTotal, sumA.month.previousMonth.salesTotal, "the range does not change the months");
  const sum90 = await summaryAt(a.id, asOf, 90);
  assert.equal(sum90.salesSeries.length, 90); assert.equal(sum90.salesSeries.filter(p => p.total !== "0").length, 5);
  passed("30/90 days: series with every day filled, Bogotá day of a UTC-next-day sale, months independent of the range");

  stage = "MONTH_BORDERS";
  const endOfMonth = await summaryAt(a.id, new Date("2026-03-01T04:59:59.999Z"), 7); // Feb 28 23:59:59.999 Bogotá
  assert.equal(endOfMonth.today.date, "2026-02-28");
  assert.equal(endOfMonth.today.salesTotal, "7000"); assert.equal(endOfMonth.month.salesTotal, (7000n + big - 900n).toString(), "February to date");
  assert.equal(endOfMonth.month.previousMonth.salesTotal, "2700", "January (31 days) contains the Jan 31 23:00 sale");
  const leap = await summaryAt(a.id, new Date("2028-03-01T05:00:00.000Z"), 7);
  assert.equal(leap.today.date, "2028-03-01"); assert.equal(leap.salesSeries[0]?.date, "2028-02-24"); assert.equal(leap.month.previousMonth.salesTotal, "0");
  const midMonth = await summaryAt(a.id, new Date("2026-04-30T23:00:00.000Z"), 7); // Apr 30 18:00: 30-day month, March is previous
  assert.equal(midMonth.month.previousMonth.salesTotal, (103000n - big).toString());
  passed("Month borders: 23:59:59.999 of the last day, 28/29/30/31-day months and leap year");

  stage = "ISOLATION";
  const sumB = await summaryAt(b.id, asOf, 7);
  assert.deepEqual(sumB.today, { date: "2026-03-01", salesTotal: "123", salesCount: 1, yesterdaySalesTotal: "0" });
  assert.equal(sumB.month.costOfSales, "100");
  assert.deepEqual(sumB.attention, { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 1, scheduledDueSoonCount: 0, scheduledOverdueCount: 0, ...service });
  assert.deepEqual(sumB.setup, { hasInventoryItems: true, hasPublishedCatalog: false, hasSales: true }, "inactive catalog is not published");
  assert.equal(sumB.recent.length, 1);
  const sumC = await summaryAt(c.id, asOf, 7);
  assert.deepEqual({ today: sumC.today, month: sumC.month, attention: sumC.attention, recent: sumC.recent, setup: sumC.setup },
    { today: { date: "2026-03-01", salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" },
      month: { salesTotal: "0", costOfSales: "0", salesWithoutCostCount: 0, expensesTotal: null, estimatedProfit: "0", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } },
      attention: { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0, scheduledDueSoonCount: 0, scheduledOverdueCount: 0, ...service }, recent: [], setup: { hasInventoryItems: false, hasPublishedCatalog: false, hasSales: false } });
  assert.ok(sumC.salesSeries.every(p => p.total === "0"));
  passed("Two accounts isolated (B never sees A and vice versa); new account all zeros with setup false");

  stage = "STORE_STEP_IS_THE_RULE_OF_CATALOGO";
  // C-8b: «Publica tu tienda» counts what Catálogo shows as visible, state by state (store-eligibility.ts).
  const { makeOwnerStoreRepository } = await import("../repositories/owner-store.repository.js");
  const { storeProductsQuerySchema } = await import("../schemas/owner-store.schema.js");
  const catalogo = makeOwnerStoreRepository(db);
  const d = await db.user.create({ data: { email: `${runId}-d@example.invalid` }, select: { id: true } });
  await db.catalog.create({ data: { userId: d.id, name: "D", slug: `d-${runId}`, active: true } });
  const same = async (label: string, visible: number) => {
    const store = await readStoreSetup(db, d.id), shown = (await catalogo.products(d.id, storeProductsQuerySchema.parse({}))).counts.visible;
    assert.deepEqual([store.visibleReferences, shown, store.hasPublishedCatalog, (await summaryAt(d.id, asOf, 7)).setup.hasPublishedCatalog], [visible, visible, visible > 0, visible > 0], label);
  };
  await same("without references", 0);
  const variant = await db.inventoryItem.create({ data: { userId: d.id, name: "Forro", sku: `D-${runId}`, stock: 1 }, select: { id: true, productId: true } });
  await same("without price nor photo", 0);
  await db.itemCommercialTerms.create({ data: { itemId: variant.id, userId: d.id, unitSalePrice: 0n } });
  await db.inventoryItemImage.create({ data: { inventoryItemId: variant.id, storagePath: `${d.id}/inventory/${variant.id}/1.png` } });
  await same("price 0", 0);
  await db.itemCommercialTerms.update({ where: { itemId: variant.id }, data: { unitSalePrice: 30000n } });
  await same("price and photo", 1);
  await db.inventoryProduct.update({ where: { id: variant.productId }, data: { storeHidden: true } });
  await same("hidden by the owner", 0);
  const hiddenCategory = await db.inventoryCategory.create({ data: { ownerId: d.id, name: "Oculta" } });
  await db.storeCategorySettings.create({ data: { ownerId: d.id, categoryId: hiddenCategory.id, hidden: true } });
  await db.inventoryProduct.update({ where: { id: variant.productId }, data: { storeHidden: false, categoryId: hiddenCategory.id } });
  await same("in a hidden category", 0);
  await db.storeCategorySettings.update({ where: { ownerId_categoryId: { ownerId: d.id, categoryId: hiddenCategory.id } }, data: { hidden: false } });
  await same("in a shown category", 1);
  await db.inventoryProduct.update({ where: { id: variant.productId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
  await same("archived", 0);
  passed("«Publica tu tienda» counts the references of Catálogo (store-eligibility): price above 0, photo, not hidden, category shown, active");

  stage = "EXPENSES_PROVIDER";
  // Real F1a rows (migration 20261125000000_operating_expenses, with its CHECKs and triggers).
  const category = (ownerId: string) => db.expenseCategory.create({ data: { ownerId, name: "Servicios", normalizedKey: "servicios" }, select: { id: true } });
  const [categoryA, categoryB] = [await category(a.id), await category(b.id)];
  const spend = (ownerId: string, categoryId: string, amount: bigint, day: string, voided = false) => db.expense.create({ data: {
    ownerId, categoryId, amount, expenseDate: new Date(`${day}T00:00:00.000Z`), paymentMethod: "CASH", description: "Gasto de prueba", categoryNameSnapshot: "Servicios",
    confirmedAt: new Date("2026-03-01T15:00:00.000Z"), ...(voided ? { status: "VOIDED" as const, voidedAt: new Date("2026-03-01T15:30:00.000Z"), voidReason: "Registrado dos veces" } : {}) } });
  await spend(a.id, categoryA.id, 500n, "2026-03-01");
  await spend(a.id, categoryA.id, 999n, "2026-03-01", true);
  await spend(a.id, categoryA.id, 200n, "2026-02-28");
  await spend(a.id, categoryA.id, 50n, "2026-01-31");
  await spend(b.id, categoryB.id, 777n, "2026-03-01");
  const withExpenses = await summaryAt(a.id, asOf, 7, true);
  assert.equal(withExpenses.month.expensesTotal, "500", "the voided 999 is excluded"); assert.equal(withExpenses.month.previousMonth.expensesTotal, "200");
  assert.equal(withExpenses.month.estimatedProfit, (103000n - big - 60009n - 500n).toString());
  assert.equal(withExpenses.month.previousMonth.estimatedProfit, (7000n + big - 900n - 1n - 200n).toString());
  assert.equal(withExpenses.modules.expenses, true);
  const februaryEnd = await summaryAt(a.id, new Date("2026-03-01T04:59:59.999Z"), 7, true); // Feb 28 23:59:59.999 in Bogotá
  assert.equal(februaryEnd.month.expensesTotal, "200", "February to date"); assert.equal(februaryEnd.month.previousMonth.expensesTotal, "50", "January (31 days)");
  assert.equal((await summaryAt(b.id, asOf, 7, true)).month.expensesTotal, "777", "B only sees its own expenses");
  assert.equal((await summaryAt(c.id, asOf, 7, true)).month.expensesTotal, "0");
  passed("Expenses module on real F1a rows: only CONFIRMED (voided excluded) of the owner by expenseDate, Bogotá month borders, profit subtracts them, isolated per owner, zero for an account without expenses");

  stage = "EXPENSES_OVERVIEW";
  const { readExpenseOverview } = await import("../repositories/expense-overview.repository.js");
  const rent = await db.expenseCategory.create({ data: { ownerId: a.id, name: "Arriendo", normalizedKey: "arriendo" }, select: { id: true } });
  await spend(a.id, rent.id, 1500n, "2026-03-10");
  const march = await readExpenseOverview(a.id, "2026-03", db);
  assert.deepEqual({ from: march.from, to: march.to, total: march.total, count: march.count, voided: march.voidedCount, previous: march.previousMonth },
    { from: "2026-03-01", to: "2026-03-31", total: "2000", count: 2, voided: 1, previous: { month: "2026-02", total: "200" } });
  assert.equal(march.days.length, 31); assert.equal(march.days[0]?.total, "500"); assert.equal(march.days[9]?.total, "1500"); assert.equal(march.days[1]?.total, "0");
  assert.deepEqual(march.byCategory.map(c => [c.name, c.total, c.percent]), [["Arriendo", "1500", "75"], ["Servicios", "500", "25"]], "voided 999 never adds");
  const february = await readExpenseOverview(a.id, "2026-02", db);
  assert.equal(february.days.length, 28); assert.equal(february.total, "200"); assert.equal(february.previousMonth.total, "50");
  const otherOwner = await readExpenseOverview(b.id, "2026-03", db);
  assert.equal(otherOwner.total, "777"); assert.deepEqual(otherOwner.byCategory.map(c => c.name), ["Servicios"]);
  assert.equal((await readExpenseOverview(c.id, "2026-03", db)).byCategory.length, 0);
  passed("Expenses overview on real F1a rows: confirmed total, voided apart, previous month, one point per day (31/28), categories with server percent, isolated per owner");

  stage = "PERIODS";
  // R2b: a sale counts when it is delivered; each period and its previous one; the days of a month add up to the month.
  {
    const p = await db.user.create({ data: { email: `${runId}-p@example.invalid` }, select: { id: true } });
    const thing = await item(p.id, "P", 100, 0), clock = new Date("2026-03-21T15:00:00.000Z"); // 21 Mar 2026 10:00 in Bogotá
    const sell = (quantity: number, unitPrice: bigint, unitCost: bigint | null, confirmedAt: string, deliveredAt: string | null, status: "CONFIRMED" | "DELIVERED" | "RETURNED" = "DELIVERED") =>
      sale(p.id, status, confirmedAt, [{ item: thing.id, quantity, unitPrice, unitCost }], null, deliveredAt);
    await sell(1, 100000n, 60000n, "2026-03-20T15:00:00.000Z", "2026-03-21T14:00:00.000Z"); // confirmed on the 20th, delivered today
    await sell(1, 40000n, null, "2026-03-21T14:30:00.000Z", "2026-03-21T14:30:00.000Z"); // today, without cost
    await sell(1, 70000n, 1000n, "2026-03-21T14:40:00.000Z", null, "CONFIRMED"); // today, still to be delivered
    await sell(1, 30000n, 10000n, "2026-03-21T04:59:59.999Z", "2026-03-21T04:59:59.999Z"); // 23:59:59.999 of the 20th
    await sell(1, 5000n, 2000n, "2026-03-21T05:00:00.000Z", "2026-03-21T05:00:00.000Z"); // 00:00 of the 21st
    const old = await sell(2, 25000n, 15000n, "2026-02-21T17:00:00.000Z", "2026-02-21T17:00:00.000Z"); // 21 Feb
    await giveBack(p.id, old.id, old.lines[0]!.id, "2026-03-21T13:00:00.000Z", 1, 0); // one comes back today
    await sell(1, 9000n, 4000n, "2026-02-25T17:00:00.000Z", "2026-02-25T17:00:00.000Z"); // after the 21st of the previous month
    await sell(1, 8000n, 3000n, "2025-03-22T17:00:00.000Z", "2025-03-22T17:00:00.000Z"); // a year ago
    const cat = await category(p.id);
    await spend(p.id, cat.id, 12000n, "2026-03-21"); await spend(p.id, cat.id, 3000n, "2026-03-05"); await spend(p.id, cat.id, 1000n, "2026-02-10"); await spend(p.id, cat.id, 500n, "2026-02-28");
    type Query = NonNullable<NonNullable<Parameters<typeof readDashboardSummary>[2]>["period"]>;
    const read = async (query: Query, ownerId = p.id) => {
      const [row] = await db.$queryRaw<{ data: unknown }[]>(dashboardSummarySql(ownerId, clock, 7, query)), [spent] = await db.$queryRaw<{ data: unknown }[]>(dashboardExpensesSql(ownerId, clock, 7, query));
      return presentSummary(withStoreSetup(row?.data, { hasPublishedCatalog: false }), spent?.data, clock, 7, null, query);
    };
    const brief = (f: { salesTotal: string; salesCount: number; costOfSales: string; grossProfit: string; expensesTotal: string | null; netProfit: string }) => [f.salesTotal, f.salesCount, f.costOfSales, f.grossProfit, f.expensesTotal, f.netProfit];
    const today = (await read({ key: "hoy" })).period;
    assert.deepEqual([today.from, today.to, today.previous.from, today.previous.to], ["2026-03-21", "2026-03-21", "2026-03-20", "2026-03-20"]);
    assert.deepEqual(brief(today), ["120000", 3, "47000", "73000", "12000", "61000"], "100000 + 40000 + 5000 − 25000 returned; 60000 + 2000 − 15000 back in stock");
    assert.equal(today.salesWithoutCostCount, 1); assert.deepEqual(today.undelivered, { count: 1, total: "70000" }, "confirmed today, not delivered: told apart");
    assert.deepEqual(brief(today.previous), ["30000", 1, "10000", "20000", "0", "20000"], "23:59:59.999 belongs to the 20th; the sale confirmed that day counts when delivered");
    assert.deepEqual(brief((await read({ key: "ayer" })).period), brief(today.previous));
    const week = (await read({ key: "7d" })).period;
    assert.deepEqual([week.from, week.to, week.previous.from, week.previous.to], ["2026-03-15", "2026-03-21", "2026-03-08", "2026-03-14"]);
    assert.deepEqual(brief(week), ["150000", 4, "57000", "93000", "12000", "81000"]);
    const whole = await read({ key: "mes" }), month = whole.period;
    assert.deepEqual([month.from, month.to, month.previous.from, month.previous.to], ["2026-03-01", "2026-03-21", "2026-02-01", "2026-02-21"]);
    assert.deepEqual(brief(month), ["150000", 4, "57000", "93000", "15000", "78000"]);
    assert.deepEqual(brief(month.previous), ["50000", 1, "30000", "20000", "1000", "19000"], "the same days of February: not the 25th nor the 28th");
    assert.deepEqual([whole.month.salesTotal, whole.month.costOfSales, whole.month.expensesTotal, whole.month.estimatedProfit], [month.salesTotal, month.costOfSales, month.expensesTotal, month.netProfit], "`month` is the same figure");
    const last = (await read({ key: "mes_anterior" })).period;
    assert.deepEqual([last.from, last.to, last.previous.from, last.previous.to], ["2026-02-01", "2026-02-28", "2026-01-01", "2026-01-31"]);
    assert.deepEqual(brief(last), ["59000", 2, "34000", "25000", "1500", "23500"], "the return of March does not change February");
    const year = (await read({ key: "rango", from: "2025-03-21", to: "2026-03-21" })).period;
    assert.deepEqual(brief(year), ["217000", 7, "94000", "123000", "16500", "106500"]);
    const far = await read({ key: "rango", from: "2025-03-22", to: "2025-03-22" });
    assert.deepEqual(brief(far.period), ["8000", 1, "3000", "5000", "0", "5000"], "an old range has a window of its own"); assert.equal(far.today.salesTotal, "120000");
    // Day by day = the month (March to date and the whole February).
    for (const [range, total] of [[month, month], [last, last]] as const) {
      const sums = { salesTotal: 0n, costOfSales: 0n, grossProfit: 0n, expensesTotal: 0n, netProfit: 0n }; let sales = 0, missing = 0;
      for (const day = new Date(`${range.from}T00:00:00Z`); day.toISOString().slice(0, 10) <= range.to; day.setUTCDate(day.getUTCDate() + 1)) {
        const date = day.toISOString().slice(0, 10), one = (await read({ key: "rango", from: date, to: date })).period;
        for (const key of Object.keys(sums) as (keyof typeof sums)[]) sums[key] += BigInt(one[key] ?? "0");
        sales += one.salesCount; missing += one.salesWithoutCostCount;
      }
      assert.deepEqual([sums.salesTotal, sums.costOfSales, sums.grossProfit, sums.expensesTotal, sums.netProfit].map(String).concat(String(sales), String(missing)),
        [total.salesTotal, total.costOfSales, total.grossProfit, total.expensesTotal, total.netProfit, String(total.salesCount), String(total.salesWithoutCostCount)], `${range.from} to ${range.to}: the days add up to the month`);
    }
    const other = await read({ key: "rango", from: "2025-03-21", to: "2026-03-21" }, c.id);
    assert.deepEqual(brief(other.period), ["0", 0, "0", "0", "0", "0"], "another account sees nothing");
    await assert.rejects(() => read({ key: "rango", from: "2026-03-20", to: "2026-03-22" }), /INVALID_DASHBOARD_QUERY/, "a range cannot end after today");
  }
  passed("R2b: hoy, ayer, 7d, mes, mes_anterior and a range with their previous period; a sale counts the day it is delivered; return on another day; sales without cost; the days of a month add up to the month; another account sees zeros");

  stage = "WRITE_OFFS";
  // F2c-8: a write-off lowers the profit of its Bogotá day, but not for what a customer gave back damaged, whose cost was already lost that day.
  {
    const q = await db.user.create({ data: { email: `${runId}-q@example.invalid` }, select: { id: true } });
    const clock = new Date("2026-03-21T15:00:00.000Z");
    const [mixed, plain, unknown] = [await item(q.id, "Q1", 100, 0), await item(q.id, "Q2", 100, 0), await item(q.id, "Q3", 100, 0)];
    const move = (itemId: string, at: string, quantity: number, extra: object) => db.inventoryMovement.create({ data: { itemId, key: randomUUID(), quantity, reason: "Prueba", actorUserId: q.id, bucket: "DAMAGED", createdAt: new Date(at), ...extra } as never });
    const writeOff = (itemId: string, at: string, quantity: number, cost: bigint | null, bucket = "DAMAGED") =>
      move(itemId, at, quantity, { type: "OUT", bucket, previousStock: 50, resultingStock: 50 - quantity, delta: -quantity, lossUnitCost: cost, lossTotal: cost === null ? null : cost * BigInt(quantity) });
    const damagedReturn = async (itemId: string, at: string, quantity: number, unitCost: bigint | null) => {
      const sold = await sale(q.id, "RETURNED", "2025-06-01T17:00:00.000Z", [{ item: itemId, quantity, unitPrice: 1000n, unitCost }]);
      await giveBack(q.id, sold.id, sold.lines[0]!.id, at, 0, quantity);
      await move(itemId, at, quantity, { type: "IN", origin: "SALE", previousStock: 0, resultingStock: quantity, delta: quantity, saleId: sold.id, saleLineId: sold.lines[0]!.id, saleMovementRole: "SALE_RETURN_DAMAGED" });
    };
    await damagedReturn(mixed.id, "2026-03-10T17:00:00.000Z", 2, 800n);
    await writeOff(mixed.id, "2026-03-21T04:59:59.999Z", 1, 1000n); // 23:59:59.999 of the 20th: the first of the two given back
    await writeOff(mixed.id, "2026-03-21T05:00:00.000Z", 3, 1000n); // 00:00 of the 21st: the second one and two more
    await writeOff(mixed.id, "2026-03-21T13:00:00.000Z", 1, null); // without cost: nothing to subtract
    await writeOff(mixed.id, "2026-03-21T14:00:00.000Z", 1, 1000n, "AT_SUPPLIER");
    await writeOff(plain.id, "2026-03-21T04:59:59.999Z", 2, 500n);
    await damagedReturn(plain.id, "2026-03-21T13:00:00.000Z", 1, 400n); // a later return does not take back what already counted
    await writeOff(plain.id, "2026-03-21T14:00:00.000Z", 1, 500n);
    await damagedReturn(unknown.id, "2026-03-11T17:00:00.000Z", 1, null); // its sale had no cost, so the return lost none
    await writeOff(unknown.id, "2026-03-15T17:00:00.000Z", 1, 70n);
    await writeOff(plain.id, "2026-02-10T17:00:00.000Z", 1, 900n); // the previous month
    type Query = NonNullable<NonNullable<Parameters<typeof readDashboardSummary>[2]>["period"]>;
    const read = async (query: Query, ownerId = q.id) => presentSummary(withStoreSetup((await db.$queryRaw<{ data: unknown }[]>(dashboardSummarySql(ownerId, clock, 7, query)))[0]?.data, { hasPublishedCatalog: false }), null, clock, 7, null, query);
    const today = (await read({ key: "hoy" })).period;
    assert.deepEqual([today.writeOffLoss, today.costOfSales, today.supplierReturnLoss], ["3000", "3000", "0"], "2 × 1.000 + 1 × 1.000; the one of Q2 was already lost with its return");
    assert.deepEqual([today.grossProfit, today.netProfit, today.salesCount, today.salesWithoutCostCount], ["-4000", "-4000", 0, 0], "and the 1.000 of the sale given back");
    assert.deepEqual([today.previous.writeOffLoss, today.previous.grossProfit], ["1000", "-1000"], "the 20th: only the 2 × 500 of Q2");
    const whole = await read({ key: "mes" });
    assert.equal(whole.period.writeOffLoss, "4070"); assert.equal(whole.period.previous.writeOffLoss, "900");
    assert.equal(whole.month.estimatedProfit, whole.period.netProfit, "the month of before R2b says the same");
    let days = 0n, net = 0n;
    for (let n = 1; n <= 21; n += 1) { const date = `2026-03-${String(n).padStart(2, "0")}`, one = (await read({ key: "rango", from: date, to: date })).period; days += BigInt(one.writeOffLoss); net += BigInt(one.netProfit); }
    assert.deepEqual([days.toString(), net.toString()], [whole.period.writeOffLoss, whole.period.netProfit], "the days add up to the month");
    assert.equal((await read({ key: "mes" }, c.id)).period.writeOffLoss, "0", "another account sees nothing");
  }
  passed("F2c-8: a write-off lowers the profit of its Bogotá day (gross and net), from «Averiados» or from the supplier; what a customer gave back damaged is not counted twice; without cost it adds nothing; the days add up to the month; isolated");

  stage = "RUNTIME_PATH";
  const bogotaToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  await spend(a.id, categoryA.id, 321n, bogotaToday);
  const live = await readDashboardSummary(a.id, 30, { database: db });
  assert.equal(live.salesSeries.length, 30); assert.equal(live.modules.expenses, true);
  assert.equal(live.month.expensesTotal, "321", "runtime path (database clock) reads today's real F1a expense");
  passed("readDashboardSummary runs read-only in RepeatableRead against the real schema");

  stage = "EXPLAIN";
  await db.$executeRawUnsafe(`
    INSERT INTO "Sale" (id, "userId", status, total, subtotal, "discountTotal", "confirmedAt", "createdAt", "updatedAt")
    SELECT gen_random_uuid()::text, CASE WHEN g % 10 = 0 THEN '${a.id}' ELSE '${b.id}' END, 'DELIVERED', 1000, 1000, 0,
      timestamp '2026-03-01 05:00' - (g % 365) * interval '1 day', now(), now() FROM generate_series(1, 200000) g`);
  // F2c-8: 100,000 movements of 1,000 items of A, 1 in 10 a write-off of the last year.
  await db.$executeRawUnsafe(`INSERT INTO inventory_items (id, "userId", name, sku, "updatedAt") SELECT 'bulk-' || g, '${a.id}', 'Bulk ' || g, 'BULK-' || g, now() FROM generate_series(1, 1000) g`);
  await db.$executeRawUnsafe(`
    INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, bucket, "lossUnitCost", "lossTotal", "createdAt")
    SELECT gen_random_uuid()::text, 'bulk-' || (1 + g % 1000), 'bulk-' || g, CASE WHEN x.off THEN 'OUT' ELSE 'IN' END, 1, 5, CASE WHEN x.off THEN 4 ELSE 6 END, CASE WHEN x.off THEN -1 ELSE 1 END, 'Carga', '${a.id}', 'MANUAL',
      (CASE WHEN x.off THEN 'DAMAGED' ELSE 'AVAILABLE' END)::"InventoryBucket", CASE WHEN x.off THEN 10 END, CASE WHEN x.off THEN 10 END, timestamp '2026-03-01 05:00' - (g % 365) * interval '1 day'
    FROM generate_series(1, 100000) g CROSS JOIN LATERAL (SELECT (g / 1000) % 10 = 0 AS off) x`);
  for (const table of ["Sale", "SaleLine", "SaleReturn", "SaleReturnLine", "inventory_items", "inventory_movements", "orders", "catalogs"]) await db.$executeRawUnsafe(`ANALYZE "${table}"`);
  const sql = dashboardSummarySql(a.id, asOf, 90);
  const plan = await db.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql.text}`, ...sql.values);
  const text = plan.map(row => row["QUERY PLAN"]).join("\n");
  observations.executionMs = Number(text.match(/Execution Time: ([\d.]+) ms/)?.[1]);
  observations.saleScans = [...new Set(text.match(/(Seq Scan|Index Scan|Bitmap Heap Scan|Index Only Scan)[^\n]* on "Sale"/g) ?? [])];
  const lines = text.split("\n");
  observations.saleSeqScans = lines.flatMap((line, i) => /Seq Scan on "Sale"/.test(line) ? [lines.slice(Math.max(0, i - 3), i + 3).map(l => l.trim()).join(" | ")] : []);
  const wide = dashboardSummarySql(a.id, asOf, 90, { key: "rango", from: "2025-03-01", to: "2026-03-01" });
  const widePlan = (await db.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${wide.text}`, ...wide.values)).map(row => row["QUERY PLAN"]).join("\n");
  observations.yearExecutionMs = Number(widePlan.match(/Execution Time: ([\d.]+) ms/)?.[1]);
  assert.ok(Number(observations.yearExecutionMs) < 1500, "a range of 366 days stays under half of the statement timeout");
  const empty = dashboardSummarySql(c.id, asOf, 90);
  const emptyPlan = (await db.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${empty.text}`, ...empty.values)).map(row => row["QUERY PLAN"]).join("\n");
  observations.emptyAccountExecutionMs = Number(emptyPlan.match(/Execution Time: ([\d.]+) ms/)?.[1]);
  observations.emptyAccountSeqScansOnSale = (emptyPlan.match(/Seq Scan on "Sale"/g) ?? []).length;
  assert.equal(observations.emptyAccountSeqScansOnSale, 0, "an account without sales must not scan the whole sales table");
  passed(`EXPLAIN with 200,000 sales: owner with 20,000 sales ${observations.executionMs} ms; account without sales ${observations.emptyAccountExecutionMs} ms, no sequential scan on "Sale"`);
}

main().then(() => { console.log(JSON.stringify({ success: true, checks: results, observations, productionAccess: false }, null, 2)); })
  .catch(error => { process.exitCode = 1; console.log(JSON.stringify({ success: false, stage, error: error instanceof Error ? error.message.slice(0, 600) : "UNKNOWN", checks: results }, null, 2)); })
  .finally(async () => {
    try { if (database && schemaCreated) await database.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); } catch { /* reported by the run */ }
    await database?.$disconnect();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
