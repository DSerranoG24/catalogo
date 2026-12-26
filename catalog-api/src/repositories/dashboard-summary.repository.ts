import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import type { PeriodQuery } from "../services/dashboard-period";
import { DASHBOARD_MODULES, figuresSince, periodFor, presentSummary, PURCHASES_MODULE, RECEIVABLES_MODULE, type DashboardDays } from "../services/dashboard-summary";
import { PAYABLES_SHOWN, PAYABLES_SOON_DAYS } from "../services/dashboard-purchases";
import { SOLD, soldAtSql } from "../services/profit";
import { readReceivablesSummary } from "../services/receivables.service";
import { bogotaToday } from "../services/receivables";
import { storeFilterWhere } from "../services/store-eligibility";
import { unchargedCostsSql, withoutCostSql } from "../services/service-order-charge";
import { toAbandonSql, toRemindSql } from "../services/service-order-pending";
import { sectionSql } from "../services/spare-parts";
import { documentsSql } from "./payables.repository";

// Definitions: src/services/dashboard-summary.ts. DateTime columns are timestamp(3) holding UTC wall time, so the
// Bogotá day of an instant is (column AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date, and day bounds are
// converted back to UTC wall time so the raw columns can be compared (and indexed) directly.
// Money is aggregated as numeric and returned as text: jsonb numbers would lose precision in JSON.parse.
/**
 * The days that the figures need, in Bogotá: the ones up to today (chart, today and months) and the ones of the period with those it is compared
 * with. Two windows, so an old range does not bring the years in between.
 */
const windowsOf = (asOf: Date, days: DashboardDays, query: PeriodQuery) => {
  const today = bogotaToday(asOf), period = periodFor(query, today);
  return { today, period, since: figuresSince(today, days) };
};
const TODAY: PeriodQuery = { key: "hoy" };

/** One row per day with activity (sales, returns and costs) and the rest of Inicio. The figures are added up in profit.ts. */
export function dashboardSummarySql(ownerId: string, asOf: Date, days: DashboardDays, query: PeriodQuery = TODAY) {
  const { today, period, since } = windowsOf(asOf, days, query);
  // A column of instants falls in one of the two windows.
  const inside = (column: Prisma.Sql) => Prisma.sql`((${column} >= w.from_utc AND ${column} < w.until_utc) OR (${column} >= w.period_from_utc AND ${column} < w.period_until_utc))`;
  const utc = (day: string, plus = 0) => Prisma.sql`((${day}::date + ${plus}::int)::timestamp AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'`;
  return Prisma.sql`
    WITH bounds AS (
      SELECT ${today}::date AS today
    ), win AS (
      SELECT ${utc(since)} AS from_utc, ${utc(today, 1)} AS until_utc,
        ${utc(period.previous.from)} AS period_from_utc, ${utc(period.to, 1)} AS period_until_utc,
        ${utc(period.from)} AS chosen_from_utc
    ), sales AS (
      -- R2b: a sale counts the day it is delivered (profit.ts).
      SELECT s.id, s.total::numeric AS amount, (${soldAtSql()} AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date AS day
      FROM "Sale" s CROSS JOIN win w
      WHERE s."userId" = ${ownerId} AND s.status IN ${SOLD} AND ${inside(soldAtSql())}
    ), sale_costs AS (
      SELECT l."saleId" AS id, coalesce(sum(l."unitCost"::numeric * l.quantity), 0) AS cost, bool_or(l."unitCost" IS NULL OR ${withoutCostSql}) AS missing
      FROM "SaleLine" l JOIN sales s ON s.id = l."saleId"
      GROUP BY l."saleId"
    ), returned AS (
      SELECT (r."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date AS day,
        sum((l."unitPrice" - l."unitDiscount")::numeric * rl."receivedQuantity") AS amount,
        sum(coalesce(l."unitCost", 0)::numeric * rl."resellableQuantity") AS cost
      FROM "SaleReturn" r
        JOIN "SaleReturnLine" rl ON rl."returnId" = r.id
        JOIN "SaleLine" l ON l.id = rl."saleLineId"
        JOIN "Sale" s ON s.id = l."saleId" AND s."userId" = ${ownerId}
        CROSS JOIN win w
      WHERE r."userId" = ${ownerId} AND s.status IN ('DELIVERED', 'RETURNED')
        AND ${inside(Prisma.sql`r."createdAt"`)}
      GROUP BY 1
    ), uncharged AS (
      -- F4-5: internal costs of the service orders that ended without a charge. They are not a sale: they only lower the profit of that day.
      SELECT (u.at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date AS day, coalesce(sum(u.amount::numeric), 0) AS cost, (count(*) FILTER (WHERE u.amount IS NULL))::int AS missing
      FROM (${unchargedCostsSql(ownerId)}) u CROSS JOIN win w
      WHERE ${inside(Prisma.sql`u.at`)}
      GROUP BY 1
    ), supplier_losses AS (
      -- F2c-8: what the supplier did not recognise of the goods given back, the day of the return (a Bogotá date already).
      SELECT r."returnedOn" AS day, sum(r.value::numeric - r.amount::numeric) AS loss FROM supplier_returns r
      WHERE r."ownerId" = ${ownerId} AND r.status = 'REGISTERED' AND r.amount < r.value
        AND ((r."returnedOn" >= ${since}::date AND r."returnedOn" <= ${today}::date) OR (r."returnedOn" >= ${period.previous.from}::date AND r."returnedOn" <= ${period.to}::date))
      GROUP BY 1
    ), written_off AS (
      -- F2c-8: the write-offs of stock (I-4) of these days, with the loss that each one copied. Only a write-off is a manual exit out of «Disponible».
      SELECT m.id, m."itemId", m."lossUnitCost" AS unit_cost, (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date AS day
      FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" AND i."userId" = ${ownerId} CROSS JOIN win w
      WHERE m.type = 'OUT' AND m.bucket <> 'AVAILABLE' AND m.origin = 'MANUAL' AND m."lossTotal" > 0 AND ${inside(Prisma.sql`m."createdAt"`)}
    ), written_off_net AS (
      -- What a customer gave back damaged already lost its cost the day of that return (it is not in returned.cost), so writing it off does not
      -- count again: by phone, and for a product by quantity the ones already counted go first. net = units written off − units given back so far.
      SELECT m.id, m."itemId", m."unitId", m."createdAt",
        sum(CASE WHEN m.type = 'OUT' THEN m.quantity ELSE -m.quantity END) OVER (PARTITION BY m."itemId", m."unitId" ORDER BY m."createdAt", m.id) AS net
      FROM inventory_movements m LEFT JOIN "SaleLine" l ON l.id = m."saleLineId"
      WHERE m."itemId" IN (SELECT o."itemId" FROM written_off o)
        AND ((m.type = 'OUT' AND m.bucket <> 'AVAILABLE' AND m.origin = 'MANUAL') OR (m."saleMovementRole" = 'SALE_RETURN_DAMAGED' AND l."unitCost" IS NOT NULL))
    ), written_off_so_far AS (
      SELECT n.*, greatest(0, max(n.net) OVER (PARTITION BY n."itemId", n."unitId" ORDER BY n."createdAt", n.id)) AS counted FROM written_off_net n
    ), written_off_units AS (
      SELECT f.id, f.counted - coalesce(lag(f.counted) OVER (PARTITION BY f."itemId", f."unitId" ORDER BY f."createdAt", f.id), 0) AS quantity FROM written_off_so_far f
    ), write_off_losses AS (
      SELECT o.day, sum(u.quantity * o.unit_cost::numeric) AS loss FROM written_off o JOIN written_off_units u ON u.id = o.id WHERE u.quantity > 0 GROUP BY o.day
    ), daily AS (
      SELECT e.day, sum(e.sales) AS sales, sum(e.returns) AS returns, sum(e.cost) AS cost, sum(e.cost_back) AS cost_back,
        sum(e.uncharged) AS uncharged, sum(e.supplier_loss) AS supplier_loss, sum(e.write_off) AS write_off, sum(e.n) AS n, sum(e.missing) AS missing
      FROM (
        SELECT s.day, s.amount AS sales, 0::numeric AS returns, coalesce(c.cost, 0) AS cost, 0::numeric AS cost_back, 0::numeric AS uncharged, 0::numeric AS supplier_loss, 0::numeric AS write_off, 1 AS n,
          CASE WHEN c.missing THEN 1 ELSE 0 END AS missing
        FROM sales s LEFT JOIN sale_costs c ON c.id = s.id
        UNION ALL
        SELECT r.day, 0, r.amount, 0, r.cost, 0, 0, 0, 0, 0 FROM returned r
        UNION ALL
        SELECT u.day, 0, 0, 0, 0, u.cost, 0, 0, 0, u.missing FROM uncharged u
        UNION ALL
        SELECT l.day, 0, 0, 0, 0, 0, l.loss, 0, 0, 0 FROM supplier_losses l
        UNION ALL
        SELECT o.day, 0, 0, 0, 0, 0, 0, o.loss, 0, 0 FROM write_off_losses o
      ) e
      GROUP BY e.day
    ), undelivered AS (
      -- Sold in the period and still to be delivered: not in the figures, only told apart.
      SELECT count(*) AS n, coalesce(sum(s.total::numeric), 0) AS amount
      FROM "Sale" s CROSS JOIN win w
      WHERE s."userId" = ${ownerId} AND s.status = 'CONFIRMED' AND s."confirmedAt" >= w.chosen_from_utc AND s."confirmedAt" < w.period_until_utc
    ), stock AS (
      SELECT count(*) FILTER (WHERE i."minimumStock" > 0 AND i.stock > 0 AND i.stock <= i."minimumStock" AND p.status = 'ACTIVE') AS low,
        -- F4-3: a service has no stock, so it is never out of it. An archived product is not missed, neither low nor out (F4-4). The spare parts have their own screen (spare-parts.ts).
        count(*) FILTER (WHERE i.stock = 0 AND p.kind <> 'SERVICE' AND p.status = 'ACTIVE') AS out, count(*) AS total
      FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
      -- I-12: a variant archived with «Quitar variante» is not counted.
      WHERE i."userId" = ${ownerId} AND i."archivedAt" IS NULL AND ${sectionSql("p")}
    ), recent AS (
      SELECT s.id, s.status::text AS status, s.total::text AS total,
        to_char(s."confirmedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
        coalesce(s."customerNameSnapshot", s."customerName") AS customer_name
      FROM "Sale" s
      WHERE s."userId" = ${ownerId} AND s.status IN ('CONFIRMED', 'DELIVERED', 'CANCELLED', 'RETURNED') AND s."confirmedAt" IS NOT NULL
      ORDER BY s."confirmedAt" DESC, s.id DESC
      LIMIT 5
    )
    SELECT jsonb_build_object(
      'today', (SELECT today::text FROM bounds),
      'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', d.day::text, 'sales', d.sales::text, 'returns', d.returns::text, 'cost', d.cost::text,
        'costBack', d.cost_back::text, 'uncharged', d.uncharged::text, 'supplierLoss', d.supplier_loss::text, 'writeOff', d.write_off::text, 'count', d.n, 'missing', d.missing) ORDER BY d.day), '[]'::jsonb) FROM daily d),
      'undelivered', (SELECT jsonb_build_object('count', u.n, 'total', u.amount::text) FROM undelivered u),
      'attention', (SELECT jsonb_build_object('low', st.low, 'out', st.out, 'pending', (
        SELECT count(*) FROM orders o JOIN catalogs c ON c.id = o."catalogId"
        WHERE c."userId" = ${ownerId} AND o.status = 'PENDING' AND o."anonymizedAt" IS NULL),
        -- F1b: PENDING scheduled payments due within 7 days (today included) and overdue ones. Read only, never generated here.
        'dueSoon', (SELECT count(*) FROM scheduled_expense_payments sp CROSS JOIN bounds bd WHERE sp."ownerId" = ${ownerId} AND sp.status = 'PENDING'
          AND sp."dueDate" >= bd.today AND sp."dueDate" <= bd.today + 7),
        'overdue', (SELECT count(*) FROM scheduled_expense_payments sp CROSS JOIN bounds bd WHERE sp."ownerId" = ${ownerId} AND sp.status = 'PENDING' AND sp."dueDate" < bd.today),
        -- F4-6: devices ready that nobody picked up, with the rule of Servicio técnico (service-order-pending.ts).
        'serviceRemind', (SELECT count(*) FROM service_orders o WHERE o."ownerId" = ${ownerId} AND ${toRemindSql}),
        'serviceAbandon', (SELECT count(*) FROM service_orders o WHERE o."ownerId" = ${ownerId} AND ${toAbandonSql}))
        FROM stock st),
      'recent', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'total', r.total, 'at', r.at, 'customerName', r.customer_name)
        ORDER BY r.at DESC, r.id DESC), '[]'::jsonb) FROM recent r),
      'setup', jsonb_build_object(
        'hasInventoryItems', (SELECT total > 0 FROM stock),
        -- hasPublishedCatalog: readStoreSetup, with the rule of the store (C-8b).
        -- IN (not <> 'DRAFT') so the ("userId", status, "createdAt") index applies even for accounts without sales.
        'hasSales', EXISTS (SELECT 1 FROM "Sale" s WHERE s."userId" = ${ownerId} AND s.status IN ('CONFIRMED', 'DELIVERED', 'CANCELLED', 'RETURNED')))
    ) AS data`;
}

/** F1a expenses (table "expenses"): CONFIRMED only, by the Bogotá calendar date stored in "expenseDate"; one row per day with expenses. */
export function dashboardExpensesSql(ownerId: string, asOf: Date, days: DashboardDays = 7, query: PeriodQuery = TODAY) {
  const { today, period, since } = windowsOf(asOf, days, query);
  return Prisma.sql`
    SELECT coalesce(jsonb_agg(jsonb_build_object('date', d.day::text, 'amount', d.amount::text) ORDER BY d.day), '[]'::jsonb) AS data
    FROM (
      SELECT e."expenseDate" AS day, sum(e.amount::numeric) AS amount FROM expenses e
      WHERE e."ownerId" = ${ownerId} AND e.status = 'CONFIRMED'
        AND ((e."expenseDate" >= ${since}::date AND e."expenseDate" <= ${today}::date) OR (e."expenseDate" >= ${period.previous.from}::date AND e."expenseDate" <= ${period.to}::date))
      GROUP BY 1
    ) d`;
}

/**
 * F2c-6 (dashboard-purchases.ts): one row per day of the period and the one it is compared with, and what is owed today, over the same documents
 * as «Lo que debo» (payables.repository.ts). purchasedOn and paidOn are Bogotá dates already.
 */
export function dashboardPurchasesSql(ownerId: string, asOf: Date, query: PeriodQuery = TODAY) {
  const { today, period } = windowsOf(asOf, 7, query);
  const inside = (column: Prisma.Sql) => Prisma.sql`${column} >= ${period.previous.from}::date AND ${column} <= ${period.to}::date`;
  /** The debts of a colour: how many, how much and the suppliers with the earliest due date. */
  const due = (when: Prisma.Sql) => Prisma.sql`(
    WITH by_supplier AS (
      SELECT d."supplierId" AS id, count(*) AS n, sum(d.balance::numeric) AS total, min(d."dueDate") AS due FROM docs d WHERE ${when} GROUP BY 1
    ), shown AS (
      SELECT b.*, s.name FROM by_supplier b JOIN suppliers s ON s.id = b.id AND s."ownerId" = ${ownerId} ORDER BY b.due, b.total DESC, b.id LIMIT ${PAYABLES_SHOWN}
    )
    SELECT jsonb_build_object('count', coalesce(sum(b.n), 0), 'total', coalesce(sum(b.total), 0)::text, 'suppliers', count(*),
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('supplierId', x.id, 'name', x.name, 'count', x.n, 'total', x.total::text, 'dueDate', x.due::text) ORDER BY x.due, x.total DESC, x.id), '[]'::jsonb) FROM shown x))
    FROM by_supplier b)`;
  return Prisma.sql`
    WITH docs AS MATERIALIZED (SELECT * FROM (${documentsSql(ownerId, null)}) o WHERE o.balance > 0),
    daily AS (
      SELECT e.day, sum(e.invested) AS invested, sum(e.paid) AS paid, sum(e.n) AS n FROM (
        SELECT p."purchasedOn" AS day, p.total::numeric AS invested, p."paidAmount"::numeric AS paid, 1 AS n
          FROM purchases p WHERE p."ownerId" = ${ownerId} AND p.status = 'REGISTERED' AND ${inside(Prisma.sql`p."purchasedOn"`)}
        UNION ALL
        SELECT a."paidOn", 0, CASE WHEN a."reversesPaymentId" IS NULL THEN a.amount::numeric ELSE -a.amount::numeric END, 0
          FROM supplier_payments a WHERE a."ownerId" = ${ownerId} AND NOT a."fromCredit" AND ${inside(Prisma.sql`a."paidOn"`)}
      ) e GROUP BY e.day
    ), returned AS (
      SELECT r."returnedOn" AS day, sum(r.amount::numeric) FILTER (WHERE r.settlement = 'CREDIT') AS credited, sum(r.amount::numeric) FILTER (WHERE r.settlement = 'REFUND') AS refunded, count(*) AS n
        FROM supplier_returns r WHERE r."ownerId" = ${ownerId} AND r.status = 'REGISTERED' AND ${inside(Prisma.sql`r."returnedOn"`)} GROUP BY 1
    )
    SELECT jsonb_build_object(
      'returnDays', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', r.day::text, 'credited', coalesce(r.credited, 0)::text, 'refunded', coalesce(r.refunded, 0)::text, 'count', r.n) ORDER BY r.day), '[]'::jsonb) FROM returned r),
      'hasOpeningDebts', EXISTS (SELECT 1 FROM supplier_opening_debts d WHERE d."ownerId" = ${ownerId} AND d.status = 'ACTIVE'),
      'credit', (SELECT coalesce(sum(e.amount::numeric), 0)::text FROM supplier_credit_entries e WHERE e."ownerId" = ${ownerId}),
      'hasPurchases', EXISTS (SELECT 1 FROM purchases p WHERE p."ownerId" = ${ownerId}),
      'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', d.day::text, 'invested', d.invested::text, 'paid', d.paid::text, 'count', d.n) ORDER BY d.day), '[]'::jsonb) FROM daily d),
      'balance', (SELECT coalesce(sum(d.balance::numeric), 0)::text FROM docs d),
      'suppliers', (SELECT count(DISTINCT d."supplierId") FROM docs d),
      'overdue', ${due(Prisma.sql`d."dueDate" < ${today}::date`)},
      'dueSoon', ${due(Prisma.sql`d."dueDate" >= ${today}::date AND d."dueDate" <= ${today}::date + ${PAYABLES_SOON_DAYS}::int`)}
    ) AS data`;
}

type StoreReader = { inventoryProduct: Pick<Prisma.TransactionClient["inventoryProduct"], "count">; catalog: Pick<Prisma.TransactionClient["catalog"], "count"> };
/**
 * C-8b: the step «Publica tu tienda» counts what Catálogo counts (store-eligibility.ts, storeFilterWhere.visible): an active store
 * that shows at least one reference with price and photo. Not a rule of its own: test:dashboard-postgres compares both.
 */
export async function readStoreSetup(tx: StoreReader, ownerId: string) {
  const visibleReferences = await tx.inventoryProduct.count({ where: { ownerId, ...storeFilterWhere.visible } });
  const stores = await tx.catalog.count({ where: { userId: ownerId, active: true, archivedAt: null } });
  return { visibleReferences, hasPublishedCatalog: stores > 0 && visibleReferences > 0 };
}
/** The row of dashboardSummarySql with the step of the store, as presentSummary reads it. */
export function withStoreSetup(data: unknown, store: { hasPublishedCatalog: boolean }) {
  const row = (data ?? {}) as { setup?: Record<string, unknown> };
  return { ...row, setup: { ...row.setup, hasPublishedCatalog: store.hasPublishedCatalog } };
}

type Database = Pick<PrismaClient, "$transaction">;
/**
 * Fixed number of statements per request: SET TRANSACTION, statement_timeout, clock, summary, the two counts of the store and, only
 * with the expenses, Cartera and Compras modules, one more each. Read-only snapshot so every figure comes from the same instant.
 */
export async function readDashboardSummary(ownerId: string, days: DashboardDays, { database = prisma as Database, expenses = DASHBOARD_MODULES.expenses, receivables = RECEIVABLES_MODULE, purchases = PURCHASES_MODULE, period = TODAY } = {}) {
  return readRetryFor(database)("dashboard.summary", () => database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '3000ms'`;
    const [clock] = await tx.$queryRaw<{ asOf: Date }[]>`SELECT CURRENT_TIMESTAMP AS "asOf"`;
    if (!clock) throw new Error("DASHBOARD_UNAVAILABLE");
    const [summary] = await tx.$queryRaw<{ data: unknown }[]>(dashboardSummarySql(ownerId, clock.asOf, days, period));
    if (!summary) throw new Error("DASHBOARD_UNAVAILABLE");
    const store = await readStoreSetup(tx, ownerId);
    let expenseData: unknown | null = null;
    if (expenses) {
      const [row] = await tx.$queryRaw<{ data: unknown }[]>(dashboardExpensesSql(ownerId, clock.asOf, days, period));
      if (!row) throw new Error("DASHBOARD_UNAVAILABLE");
      expenseData = row.data;
    }
    // F2-3: the Cartera summary of F2-2, same query, same snapshot, on the Bogotá day of the database clock.
    const receivablesData = receivables ? await readReceivablesSummary(tx, ownerId, bogotaToday(clock.asOf)) : null;
    let purchaseData: unknown | null = null;
    if (purchases) {
      const [row] = await tx.$queryRaw<{ data: unknown }[]>(dashboardPurchasesSql(ownerId, clock.asOf, period));
      if (!row) throw new Error("DASHBOARD_UNAVAILABLE");
      purchaseData = row.data;
    }
    return presentSummary(withStoreSetup(summary.data, store), expenseData, clock.asOf, days, receivablesData, period, purchaseData);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5000, timeout: 5000 }));
}
