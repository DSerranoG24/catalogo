import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import { lockAccountForMoney } from "../repositories/account-lock";
import { datosDelNegocio } from "../repositories/business-profile.repository";
import { refText, type ReceiptRef } from "./receipt-ref";
import type { applyCreditSchema, dueDateChangeSchema, openingDebtSchema, openingDebtVoidSchema, paymentTermsSchema, receiptSchema, receiptVoidSchema,
  receivablesListSchema, receivableSettingsSchema } from "../schemas/receivables.schema";
import { attachPayments, customerCredit, customerCreditAvailable, customerCreditBalance, ledgerWriter, netPaid, PaymentError, reversedIds, reverseEntry, settleSale, withMoneyReceipt, plainMoneyReceipt, type MoneyReceiptCodec,
  type LedgerWriter } from "./sale-payment";
import { allocate, bogotaToday, customerStatus, dateText, dateValue, decodeCursor, dueStatus, encodeCursor, oldestFirst, RECEIVABLES_PAGE_SIZE, DUE_SOON_DAYS,
  statementMovements, addDays, type ReceivableDocument } from "./receivables";

type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, string | number | null>): never => { throw new PaymentError(code, details); };
export const DEFAULT_TERM_DAYS = 30;

/** Business payment term: the account's setting, or 30 when it has none (a read never creates the row). */
export async function defaultTermDays(tx: Tx, ownerId: string) {
  return (await tx.receivableSettings.findUnique({ where: { ownerId }, select: { defaultTermDays: true } }))?.defaultTermDays ?? DEFAULT_TERM_DAYS;
}

// ---- SQL of the portfolio (contract 5.1 and 5.2). The balance is derived from the ledger, never stored. ----

const signed = Prisma.sql`receivable_entry_signed(e."kind"::text, o."kind"::text, e."amount")`;
/**
 * Every receivable document of an owner (optionally of one customer) with its balance: delivered TRACKED sales with a
 * customer (LEGACY sales never enter) and active opening debts. A sale delivered before F2-2 without a due date counts
 * as due on its delivery day.
 */
function documentsSql(ownerId: string, customerId: string | null) {
  const saleCustomer = customerId ? Prisma.sql`AND s."customerId" = ${customerId}` : Prisma.sql`AND s."customerId" IS NOT NULL`;
  const debtCustomer = customerId ? Prisma.sql`AND d."customerId" = ${customerId}` : Prisma.empty;
  return Prisma.sql`
    WITH sales AS (
      SELECT s."id", s."customerId", s."total", s."version", s."deliveredAt" AS "anchor",
             COALESCE(s."paymentDueDate", (s."deliveredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date) AS "dueDate"
        FROM "Sale" s
       WHERE s."userId" = ${ownerId} AND s."paymentMode" = 'TRACKED' AND s."status" = 'DELIVERED' ${saleCustomer}
    ), returned AS (
      SELECT r."saleId", SUM((l."unitPrice" - l."unitDiscount") * rl."receivedQuantity") AS "value"
        FROM sales x JOIN "SaleReturn" r ON r."saleId" = x."id" JOIN "SaleReturnLine" rl ON rl."returnId" = r."id" JOIN "SaleLine" l ON l."id" = rl."saleLineId"
       GROUP BY r."saleId"
    ), sale_paid AS (
      SELECT e."saleId", SUM(${signed}) AS "value"
        FROM sales x JOIN sale_payment_entries e ON e."ownerId" = ${ownerId} AND e."saleId" = x."id" LEFT JOIN sale_payment_entries o ON o."id" = e."reversesEntryId"
       GROUP BY e."saleId"
    ), debts AS (
      SELECT d."id", d."customerId", d."amount", d."version", d."createdAt" AS "anchor", d."dueDate"
        FROM customer_opening_debts d WHERE d."ownerId" = ${ownerId} AND d."status" = 'ACTIVE' ${debtCustomer}
    ), debt_paid AS (
      SELECT e."openingDebtId", SUM(${signed}) AS "value"
        FROM debts x JOIN sale_payment_entries e ON e."ownerId" = ${ownerId} AND e."openingDebtId" = x."id" LEFT JOIN sale_payment_entries o ON o."id" = e."reversesEntryId"
       GROUP BY e."openingDebtId"
    )
    SELECT 'SALE' AS "type", s."id", s."customerId", s."dueDate", s."anchor", s."version", s."total" AS "amount",
           (s."total" - COALESCE(r."value", 0) - COALESCE(p."value", 0))::bigint AS "balance"
      FROM sales s LEFT JOIN returned r ON r."saleId" = s."id" LEFT JOIN sale_paid p ON p."saleId" = s."id"
    UNION ALL
    SELECT 'OPENING_DEBT', d."id", d."customerId", d."dueDate", d."anchor", d."version", d."amount", (d."amount" - COALESCE(p."value", 0))::bigint
      FROM debts d LEFT JOIN debt_paid p ON p."openingDebtId" = d."id"`;
}
/** «Por cobrar de pedidos»: balance of CONFIRMED TRACKED sales with a customer, per customer. Not part of «Te deben». */
function pendingSql(ownerId: string, customerId: string | null) {
  const scope = customerId ? Prisma.sql`AND s."customerId" = ${customerId}` : Prisma.sql`AND s."customerId" IS NOT NULL`;
  return Prisma.sql`
    SELECT s."customerId", SUM(s."total" - COALESCE(p."value", 0))::bigint AS "pending"
      FROM "Sale" s
      LEFT JOIN LATERAL (SELECT SUM(${signed}) AS "value" FROM sale_payment_entries e LEFT JOIN sale_payment_entries o ON o."id" = e."reversesEntryId"
                          WHERE e."ownerId" = ${ownerId} AND e."saleId" = s."id") p ON TRUE
     WHERE s."userId" = ${ownerId} AND s."paymentMode" = 'TRACKED' AND s."status" = 'CONFIRMED' ${scope}
     GROUP BY s."customerId"`;
}
/** Credit balance (saldo a favor) per customer. */
function creditSql(ownerId: string, customerId: string | null) {
  const scope = customerId ? Prisma.sql`AND c."customerId" = ${customerId}` : Prisma.empty;
  return Prisma.sql`
    SELECT c."customerId", SUM(CASE WHEN c."kind"::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN c."amount" WHEN c."kind" IN ('USED', 'REFUND') THEN -c."amount"
                                    WHEN o."kind"::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN -c."amount" ELSE c."amount" END)::bigint AS "credit"
      FROM customer_credit_entries c LEFT JOIN customer_credit_entries o ON o."id" = c."reversesEntryId"
     WHERE c."ownerId" = ${ownerId} ${scope}
     GROUP BY c."customerId"`;
}

/** Totals of the account for the Cartera summary: «Te deben», overdue, collected this month and credit in favour. */
export function summarySql(ownerId: string, today: string) {
  const monthStart = `${today.slice(0, 7)}-01`;
  return Prisma.sql`
    WITH docs AS (SELECT * FROM (${documentsSql(ownerId, null)}) d WHERE d."balance" > 0),
    owed AS (SELECT "customerId", SUM("balance") AS "debt", SUM("balance") FILTER (WHERE "dueDate" < ${today}::date) AS "overdue" FROM docs GROUP BY "customerId"),
    pending AS (${pendingSql(ownerId, null)}),
    credit AS (${creditSql(ownerId, null)}),
    collected AS (
      SELECT COALESCE(SUM(r."amount"), 0)::bigint AS "total", COUNT(*)::int AS "count"
        FROM customer_receipts r
       WHERE r."ownerId" = ${ownerId} AND r."receivedOn" BETWEEN ${monthStart}::date AND ${today}::date
         AND NOT EXISTS (SELECT 1 FROM sale_payment_entries a JOIN sale_payment_entries v ON v."reversesEntryId" = a."id"
                          WHERE a."ownerId" = ${ownerId} AND a."receiptId" = r."id"))
    SELECT (SELECT COALESCE(SUM("debt"), 0) FROM owed)::bigint AS "debtTotal",
           (SELECT COUNT(*) FROM owed)::int AS "debtCustomers",
           (SELECT COALESCE(SUM("overdue"), 0) FROM owed)::bigint AS "overdueTotal",
           (SELECT COUNT(*) FROM owed WHERE "overdue" > 0)::int AS "overdueCustomers",
           (SELECT COALESCE(SUM("pending"), 0) FROM pending WHERE "pending" > 0)::bigint AS "pendingOrderBalance",
           (SELECT COALESCE(SUM("credit"), 0) FROM credit WHERE "credit" > 0)::bigint AS "creditTotal",
           (SELECT COUNT(*) FROM credit WHERE "credit" > 0)::int AS "creditCustomers",
           (SELECT "total" FROM collected) AS "collectedThisMonth",
           (SELECT "count" FROM collected) AS "receiptsThisMonth"`;
}

/**
 * The Cartera summary of an account on a Bogotá day, in the caller's transaction (read-only). Shared by
 * GET /receivables/summary (F2-2) and the Inicio summary (F2-3, GET /dashboard/summary): one query, one set of rules.
 */
export async function readReceivablesSummary(tx: Tx, ownerId: string, today: string) {
  const [row] = await tx.$queryRaw<Record<string, bigint | number>[]>(summarySql(ownerId, today));
  if (!row) throw new Error("RECEIVABLES_UNAVAILABLE");
  const money = (key: string) => BigInt(row[key] ?? 0).toString(), count = (key: string) => Number(row[key] ?? 0);
  return { asOf: today, debtTotal: money("debtTotal"), debtCustomers: count("debtCustomers"), overdueTotal: money("overdueTotal"), overdueCustomers: count("overdueCustomers"),
    pendingOrderBalance: money("pendingOrderBalance"), creditTotal: money("creditTotal"), creditCustomers: count("creditCustomers"),
    collectedThisMonth: money("collectedThisMonth"), receiptsThisMonth: count("receiptsThisMonth") };
}
export type ReceivablesSummary = Awaited<ReturnType<typeof readReceivablesSummary>>;

/** Active opening debts with a balance (F2-3, account closure preview): total owed and how many. Read-only. */
export async function openOpeningDebts(tx: Tx, ownerId: string) {
  const [row] = await tx.$queryRaw<{ total: bigint; count: number }[]>`
    SELECT COALESCE(SUM(d."balance"), 0)::bigint AS "total", COUNT(*)::int AS "count"
      FROM (${documentsSql(ownerId, null)}) d WHERE d."type" = 'OPENING_DEBT' AND d."balance" > 0`;
  return { total: BigInt(row?.total ?? 0), count: Number(row?.count ?? 0) };
}

export type ListQuery = z.infer<typeof receivablesListSchema>;
/**
 * Customers with a balance owed, credit in favour or orders to collect, one row each with the figures of 5.2. Default
 * order: overdue first, then due soon, then current, then no debt; inside each, the oldest due date and the id.
 */
export function listSql(ownerId: string, today: string, query: ListQuery) {
  const rank = Prisma.sql`CASE WHEN COALESCE(o."overdue", 0) > 0 THEN 0
    WHEN COALESCE(o."debt", 0) > 0 AND o."nextDue" <= ${addDays(today, DUE_SOON_DAYS)}::date THEN 1
    WHEN COALESCE(o."debt", 0) > 0 THEN 2 ELSE 3 END`;
  const term = query.q.replace(/[\\%_]/g, "\\$&");
  const digits = /^\+?[0-9() .-]+$/.test(query.q) ? query.q.replace(/[^0-9]/g, "") : "";
  const search = term ? Prisma.sql`AND (c."fullName" ILIKE ${`%${term}%`} ${digits ? Prisma.sql`OR c."phone" LIKE ${`%${digits}%`}` : Prisma.empty})` : Prisma.empty;
  const filter = { all: Prisma.empty, open: Prisma.sql`AND "debt" > 0`, overdue: Prisma.sql`AND "rank" = 0`, due_soon: Prisma.sql`AND "rank" = 1`, current: Prisma.sql`AND "rank" = 2`,
    credit: Prisma.sql`AND "credit" > 0` }[query.filter];
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const after = cursor ? Prisma.sql`AND ("rank", "sortDue", "id") > (${cursor.rank}, ${cursor.due}::date, ${cursor.id})` : Prisma.empty;
  return Prisma.sql`
    WITH docs AS (SELECT * FROM (${documentsSql(ownerId, null)}) d WHERE d."balance" > 0),
    owed AS (SELECT "customerId", SUM("balance") AS "debt", SUM("balance") FILTER (WHERE "dueDate" < ${today}::date) AS "overdue",
                    MIN("dueDate") AS "oldestDue", MIN("dueDate") FILTER (WHERE "dueDate" >= ${today}::date) AS "nextDue", COUNT(*)::int AS "documents"
               FROM docs GROUP BY "customerId"),
    pending AS (${pendingSql(ownerId, null)}),
    credit AS (${creditSql(ownerId, null)}),
    rows AS (
      SELECT c."id", c."fullName", c."phone", c."archivedAt", c."creditLimit",
             COALESCE(o."debt", 0)::bigint AS "debt", COALESCE(o."overdue", 0)::bigint AS "overdue", o."oldestDue", o."nextDue", COALESCE(o."documents", 0) AS "documents",
             COALESCE(p."pending", 0)::bigint AS "pending", COALESCE(k."credit", 0)::bigint AS "credit",
             ${rank} AS "rank", COALESCE(o."oldestDue", DATE '2100-12-31') AS "sortDue"
        FROM customers c
        LEFT JOIN owed o ON o."customerId" = c."id" LEFT JOIN pending p ON p."customerId" = c."id" LEFT JOIN credit k ON k."customerId" = c."id"
       WHERE c."ownerId" = ${ownerId} AND (o."debt" > 0 OR p."pending" > 0 OR k."credit" > 0) ${search})
    SELECT "id", "fullName", "phone", "archivedAt", "creditLimit", "debt", "overdue", to_char("oldestDue", 'YYYY-MM-DD') AS "oldestDue",
           to_char("nextDue", 'YYYY-MM-DD') AS "nextDue", "documents", "pending", "credit", "rank", to_char("sortDue", 'YYYY-MM-DD') AS "sortDue"
      FROM rows WHERE TRUE ${filter} ${after}
     ORDER BY "rank", "sortDue", "id" LIMIT ${RECEIVABLES_PAGE_SIZE + 1}`;
}

type DocumentRow = { type: "SALE" | "OPENING_DEBT"; id: string; customerId: string; dueDate: Date; anchor: Date; version: number; amount: bigint; balance: bigint };
const toDocument = (row: DocumentRow): ReceivableDocument => ({ ...row, dueDate: dateText(row.dueDate), amount: BigInt(row.amount), balance: BigInt(row.balance) });
/** Documents of a customer with a balance, oldest first. */
async function openDocuments(tx: Tx, ownerId: string, customerId: string) {
  const rows = await tx.$queryRaw<DocumentRow[]>`SELECT * FROM (${documentsSql(ownerId, customerId)}) d WHERE d."balance" > 0`;
  return rows.map(toDocument).sort(oldestFirst);
}

/** Debt, overdue, orders to collect, credit and exposure of one customer (contract 5.2). */
export async function customerFigures(tx: Tx, ownerId: string, customerId: string, today: string) {
  const documents = await openDocuments(tx, ownerId, customerId);
  const [pending] = await tx.$queryRaw<{ pending: bigint }[]>`SELECT "pending" FROM (${pendingSql(ownerId, customerId)}) p`;
  const debt = documents.reduce((sum, d) => sum + d.balance, 0n);
  const overdue = documents.filter(d => d.dueDate < today).reduce((sum, d) => sum + d.balance, 0n);
  const pendingOrderBalance = pending ? BigInt(pending.pending) : 0n;
  return { documents, debt, overdue, pendingOrderBalance, credit: await customerCreditBalance(tx, ownerId, customerId), exposure: debt + pendingOrderBalance };
}

/**
 * Credit limit (cupo) at delivery with fiado (decision 5, owner's correction of 01/12/2026): the sale is already
 * DELIVERED in this transaction, so its balance is part of the debt. Over the limit without confirmCreditLimit:
 * 409 CREDIT_LIMIT_EXCEEDED with the limit, the balance before this sale and the resulting one; nothing is written.
 */
export async function checkCreditLimit(tx: Tx, ownerId: string, customerId: string, creditAmount: bigint, confirmed: boolean) {
  const [customer] = await tx.$queryRaw<{ creditLimit: bigint | null }[]>`SELECT "creditLimit" FROM customers WHERE id = ${customerId} AND "ownerId" = ${ownerId}`;
  if (!customer || customer.creditLimit === null) return;
  const { exposure } = await customerFigures(tx, ownerId, customerId, bogotaToday());
  if (exposure > customer.creditLimit && !confirmed) fail("CREDIT_LIMIT_EXCEEDED", { creditLimit: customer.creditLimit.toString(),
    currentBalance: (exposure - creditAmount).toString(), resultingBalance: exposure.toString() });
}

// ---- Presentation (money as BigInt here; routes write it as strings) ----

function presentDocument(document: ReceivableDocument, today: string) {
  const due = dueStatus(document.dueDate, today);
  return { type: document.type, id: document.id, dueDate: document.dueDate, status: due.status, daysOverdue: due.daysOverdue, daysToDue: due.daysToDue,
    amount: document.amount, balance: document.balance, version: document.version, since: document.anchor };
}
type DebtRow = Prisma.CustomerOpeningDebtGetPayload<object>;
const presentDebt = (debt: DebtRow, balance: bigint | null) => ({ id: debt.id, customerId: debt.customerId, amount: debt.amount, dueDate: dateText(debt.dueDate), note: debt.note,
  status: debt.status, voidedAt: debt.voidedAt, voidReason: debt.voidReason, version: debt.version, createdAt: debt.createdAt, balance });
type ReceiptRow = Prisma.CustomerReceiptGetPayload<object>;
const presentReceipt = (receipt: ReceiptRow) => ({ id: receipt.id, customerId: receipt.customerId, amount: receipt.amount, method: receipt.method, methodNote: receipt.methodNote,
  reference: receipt.reference, cashReceived: receipt.cashReceived, change: receipt.cashReceived === null ? null : receipt.cashReceived - receipt.amount,
  receivedOn: dateText(receipt.receivedOn), saleId: receipt.targetSaleId, openingDebtId: receipt.targetOpeningDebtId, createdAt: receipt.createdAt });
const presentFigures = (figures: Awaited<ReturnType<typeof customerFigures>>) =>
  ({ debt: figures.debt, overdue: figures.overdue, pendingOrderBalance: figures.pendingOrderBalance, credit: figures.credit, exposure: figures.exposure });

/**
 * Cartera por cobrar (F2-2, contract section 8 and 20). Money operations follow the single lock order (Agents.md):
 * lockAccountForMoney -> receipt (sale_money_operations, replayed before any check) -> customer FOR SHARE ->
 * sales by id FOR UPDATE -> opening debts by id FOR UPDATE, in one transaction. Reads run READ ONLY and never write.
 */
export function makeReceivablesService(database = prisma) {
  const run = <T>(work: (tx: Tx) => Promise<T>) => database.$transaction(work);
  const retry = readRetryFor(database);
  const read = <T>(ownerId: string, work: (tx: Tx) => Promise<T>) => retry("receivables.read", () => database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    // A plain read (FOR SHARE is not allowed in a READ ONLY transaction): a closed account reads nothing.
    if (!await tx.user.findFirst({ where: { id: ownerId, closedAt: null }, select: { id: true } })) fail("ACCOUNT_CLOSED");
    return work(tx);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }));

  async function lockCustomer(tx: Tx, ownerId: string, customerId: string) {
    const rows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>`SELECT id, "archivedAt" FROM customers WHERE id = ${customerId} AND "ownerId" = ${ownerId} FOR SHARE`;
    return rows[0] ?? fail("CUSTOMER_NOT_FOUND");
  }
  /** Rows FOR UPDATE by kind, then by id: sales, then opening debts. */
  async function lockDocuments(tx: Tx, ownerId: string, documents: { type: string; id: string }[]) {
    const sales = [...new Set(documents.filter(d => d.type === "SALE").map(d => d.id))].sort();
    const debts = [...new Set(documents.filter(d => d.type === "OPENING_DEBT").map(d => d.id))].sort();
    if (sales.length) await tx.$queryRaw`SELECT id FROM "Sale" WHERE "userId" = ${ownerId} AND id IN (${Prisma.join(sales)}) ORDER BY id FOR UPDATE`;
    if (debts.length) await tx.$queryRaw`SELECT id FROM customer_opening_debts WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join(debts)}) ORDER BY id FOR UPDATE`;
  }
  /** Every change of a document's balance raises its version (contract 4): a stale screen gets VERSION_CONFLICT. */
  async function bump(tx: Tx, documents: { type: string; id: string }[]) {
    for (const d of documents) {
      if (d.type === "SALE") await tx.sale.update({ where: { id: d.id }, data: { version: { increment: 1 } } });
      else await tx.customerOpeningDebt.update({ where: { id: d.id }, data: { version: { increment: 1 } } });
    }
  }
  /**
   * The documents an operation may pay: the chosen one (all of the amount goes to it, contract 19) or every open
   * document of the customer, oldest first. A chosen document of another customer or account answers as missing.
   */
  async function payable(tx: Tx, ownerId: string, customerId: string, target: { saleId?: string; openingDebtId?: string }) {
    const documents = await openDocuments(tx, ownerId, customerId);
    if (target.saleId) {
      const found = documents.find(d => d.type === "SALE" && d.id === target.saleId);
      if (found) return [found];
      if (!await tx.sale.findFirst({ where: { id: target.saleId, userId: ownerId, customerId }, select: { id: true } })) fail("NOT_FOUND");
      return fail("NO_OPEN_DEBT", { debt: "0" });
    }
    if (target.openingDebtId) {
      const found = documents.find(d => d.type === "OPENING_DEBT" && d.id === target.openingDebtId);
      if (found) return [found];
      if (!await tx.customerOpeningDebt.findFirst({ where: { id: target.openingDebtId, ownerId, customerId }, select: { id: true } })) fail("OPENING_DEBT_NOT_FOUND");
      return fail("NO_OPEN_DEBT", { debt: "0" });
    }
    if (!documents.length) fail("NO_OPEN_DEBT", { debt: "0" });
    return documents;
  }
  const documentOf = (d: { type: string; id: string }) => d.type === "SALE" ? { saleId: d.id } : { openingDebtId: d.id };

  /**
   * Settles an opening debt after a change, like a sale (contract 5.5): money a void took back from a moved excess is
   * first recovered from the credit balance; what was paid beyond the effective amount (0 once VOIDED) goes to the
   * customer's credit balance.
   */
  async function settleDebt(tx: Tx, w: LedgerWriter, ownerId: string, debtId: string, reason: string) {
    const debt = await tx.customerOpeningDebt.findFirstOrThrow({ where: { id: debtId, ownerId } });
    let entries = await tx.salePaymentEntry.findMany({ where: { ownerId, openingDebtId: debtId }, orderBy: [{ createdAt: "asc" }, { position: "asc" }, { id: "asc" }] });
    let paid = netPaid(entries);
    if (paid < 0n) {
      const undone = reversedIds(entries);
      for (const entry of entries.filter(e => e.kind === "EXCESS_TO_CREDIT" && !undone.has(e.id)).reverse()) {
        if (paid >= 0n) break;
        await reverseEntry(tx, w, ownerId, entry, reason);
        paid += entry.amount;
      }
      if (paid < 0n) fail("CREDIT_ALREADY_USED");
      entries = await tx.salePaymentEntry.findMany({ where: { ownerId, openingDebtId: debtId } });
      paid = netPaid(entries);
    }
    const excess = paid - (debt.status === "VOIDED" ? 0n : debt.amount);
    if (excess > 0n) {
      const moved = await w.credit(debt.customerId, { kind: "FROM_SALE", amount: excess, openingDebtId: debtId });
      await w.document({ openingDebtId: debtId }, { kind: "EXCESS_TO_CREDIT", amount: excess, creditEntryId: moved.id });
    }
    if (await customerCreditAvailable(tx, ownerId, debt.customerId) < 0n) fail("CREDIT_ALREADY_USED");
  }
  async function debtView(tx: Tx, ownerId: string, debtId: string) {
    const debt = await tx.customerOpeningDebt.findFirstOrThrow({ where: { id: debtId, ownerId } });
    const entries = await tx.salePaymentEntry.findMany({ where: { ownerId, openingDebtId: debtId } });
    return presentDebt(debt, debt.status === "VOIDED" ? 0n : debt.amount - netPaid(entries));
  }
  async function saleView(tx: Tx, ownerId: string, saleId: string) {
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, include: { lines: true, returns: { include: { lines: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
    const changes = await tx.receivableDueDateChange.findMany({ where: { ownerId, saleId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return { ...(await attachPayments(tx, ownerId, [sale], true))[0], dueDateChanges: changes.map(presentChange) };
  }
  const presentChange = (c: Prisma.ReceivableDueDateChangeGetPayload<object>) => ({ id: c.id, previousDueDate: dateText(c.previousDueDate), newDueDate: dateText(c.newDueDate),
    reason: c.reason, createdAt: c.createdAt });
  // ---- S-2: receipts keep ids and amounts; a repetition reads the receipt, debt, change or sale again by id. ----
  const readReceipt = async (tx: Tx, ownerId: string, ref: ReceiptRef) => presentReceipt(await tx.customerReceipt.findFirstOrThrow({ where: { id: refText(ref, "receiptId"), ownerId } }));
  const readDebt = async (tx: Tx, ownerId: string, ref: ReceiptRef) => {
    const debt = await tx.customerOpeningDebt.findFirstOrThrow({ where: { id: refText(ref, "openingDebtId"), ownerId } });
    return presentDebt(debt, ref.balance === null ? null : BigInt(refText(ref, "balance")));
  };
  type Answer = Record<string, any>;
  const receiptReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: r => ({ receiptId: r.receipt.id, allocations: r.allocations, customer: r.customer }),
    fromRef: async ref => ({ receipt: await readReceipt(tx, ownerId, ref), allocations: ref.allocations, customer: ref.customer }) });
  const voidedReceiptReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: r => ({ receiptId: r.receipt.id, customer: r.customer }),
    fromRef: async ref => ({ receipt: { ...await readReceipt(tx, ownerId, ref), voided: true }, customer: ref.customer }) });
  const debtReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: r => ({ openingDebtId: r.id, balance: r.balance }), fromRef: ref => readDebt(tx, ownerId, ref) });
  const voidedDebtReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: r => ({ openingDebtId: r.debt.id, balance: r.debt.balance, credit: r.credit }),
    fromRef: async ref => ({ debt: await readDebt(tx, ownerId, ref), credit: ref.credit }) });
  const debtDueDateReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: r => ({ openingDebtId: r.debt.id, balance: r.debt.balance, changeId: r.change.id }),
    fromRef: async ref => ({ debt: await readDebt(tx, ownerId, ref),
      change: presentChange(await tx.receivableDueDateChange.findFirstOrThrow({ where: { id: refText(ref, "changeId"), ownerId } })) }) });
  const saleViewReceipt = (tx: Tx, ownerId: string): MoneyReceiptCodec<Answer> => ({
    toRef: sale => ({ saleId: sale.id }), fromRef: ref => saleView(tx, ownerId, refText(ref, "saleId")) });

  return {
    /** Abono (decision 7): to the chosen document, or oldest first; never above what is owed. */
    receipt(ownerId: string, customerId: string, input: z.infer<typeof receiptSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "CUSTOMER_RECEIPT", customerId, async () => {
        await lockCustomer(tx, ownerId, customerId);
        const today = bogotaToday(), receivedOn = input.receivedOn ?? today;
        if (receivedOn > today) fail("RECEIPT_DATE_IN_FUTURE");
        const documents = await payable(tx, ownerId, customerId, input);
        const debt = documents.reduce((sum, d) => sum + d.balance, 0n), amount = BigInt(input.amount);
        if (input.expectedDebt !== undefined && BigInt(input.expectedDebt) !== debt) fail("BALANCE_CHANGED", { debt: debt.toString() });
        if (amount > debt) fail("RECEIPT_EXCEEDS_DEBT", { debt: debt.toString() });
        const parts = allocate(amount, documents);
        await lockDocuments(tx, ownerId, parts.map(p => p.document));
        const receipt = await tx.customerReceipt.create({ data: { ownerId, customerId, amount, method: input.method, methodNote: input.methodNote ?? null, reference: input.reference ?? null,
          cashReceived: input.cashReceived === undefined ? null : BigInt(input.cashReceived), receivedOn: dateValue(receivedOn), targetSaleId: input.saleId ?? null,
          targetOpeningDebtId: input.openingDebtId ?? null, operationId: input.operationId } });
        const w = ledgerWriter(tx, ownerId, input.operationId);
        for (const part of parts) await w.document(documentOf(part.document), { kind: "RECEIPT_ALLOCATION", amount: part.amount, receiptId: receipt.id });
        await bump(tx, parts.map(p => p.document));
        return { receipt: presentReceipt(receipt), allocations: parts.map(p => ({ type: p.document.type, id: p.document.id, amount: p.amount })),
          customer: presentFigures(await customerFigures(tx, ownerId, customerId, today)) };
      }, receiptReceipt(tx, ownerId)); });
    },
    /** Void an abono with a reason: a REVERSAL of each of its parts, all or nothing (contract 5.5). Never deleted. */
    voidReceipt(ownerId: string, customerId: string, receiptId: string, input: z.infer<typeof receiptVoidSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "CUSTOMER_RECEIPT_VOID", receiptId, async () => {
        await lockCustomer(tx, ownerId, customerId);
        const receipt = await tx.customerReceipt.findFirst({ where: { id: receiptId, ownerId, customerId } }) ?? fail("RECEIPT_NOT_FOUND");
        const parts = await tx.salePaymentEntry.findMany({ where: { ownerId, receiptId, kind: "RECEIPT_ALLOCATION" }, orderBy: [{ position: "asc" }, { id: "asc" }] });
        if (await tx.salePaymentEntry.findFirst({ where: { ownerId, reversesEntryId: { in: parts.map(p => p.id) } }, select: { id: true } })) fail("PAYMENT_ALREADY_VOIDED");
        const documents = parts.map(p => p.saleId ? { type: "SALE", id: p.saleId } : { type: "OPENING_DEBT", id: p.openingDebtId! });
        await lockDocuments(tx, ownerId, documents);
        const w = ledgerWriter(tx, ownerId, input.operationId);
        for (const part of parts) await reverseEntry(tx, w, ownerId, part, input.reason);
        // A part of a sale already returned (or of a voided debt) may have moved to the credit balance: take it back.
        for (const d of documents) {
          if (d.type === "SALE") await settleSale(tx, w, ownerId, d.id, { reason: input.reason });
          else await settleDebt(tx, w, ownerId, d.id, input.reason);
        }
        await bump(tx, documents);
        return { receipt: { ...presentReceipt(receipt), voided: true }, customer: presentFigures(await customerFigures(tx, ownerId, customerId, bogotaToday())) };
      }, voidedReceiptReceipt(tx, ownerId)); });
    },
    /** «Cruzar saldo a favor» (decision F2-2): the customer's credit balance against its debt, by hand, recorded. */
    applyCredit(ownerId: string, customerId: string, input: z.infer<typeof applyCreditSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "CUSTOMER_CREDIT_APPLY", customerId, async () => {
        await lockCustomer(tx, ownerId, customerId);
        const credit = await customerCreditAvailable(tx, ownerId, customerId), amount = BigInt(input.amount);
        if (input.expectedCredit !== undefined && BigInt(input.expectedCredit) !== credit) fail("BALANCE_CHANGED", { credit: credit.toString() });
        if (amount > credit) fail("CREDIT_INSUFFICIENT", { credit: credit.toString() });
        const documents = await payable(tx, ownerId, customerId, input);
        const debt = documents.reduce((sum, d) => sum + d.balance, 0n);
        if (amount > debt) fail("PAYMENT_EXCEEDS_BALANCE", { debt: debt.toString() });
        const parts = allocate(amount, documents);
        await lockDocuments(tx, ownerId, parts.map(p => p.document));
        const w = ledgerWriter(tx, ownerId, input.operationId);
        for (const part of parts) {
          const used = await w.credit(customerId, { kind: "USED", amount: part.amount, ...documentOf(part.document) });
          await w.document(documentOf(part.document), { kind: "CREDIT_USE", amount: part.amount, creditEntryId: used.id });
        }
        await bump(tx, parts.map(p => p.document));
        return { allocations: parts.map(p => ({ type: p.document.type, id: p.document.id, amount: p.amount })),
          customer: presentFigures(await customerFigures(tx, ownerId, customerId, bogotaToday())) };
      }, plainMoneyReceipt()); });
    },
    /** Deuda inicial (decision 10): a debt from before the app, paid with abonos like any other. */
    createOpeningDebt(ownerId: string, customerId: string, input: z.infer<typeof openingDebtSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "OPENING_DEBT_CREATE", customerId, async () => {
        const customer = await lockCustomer(tx, ownerId, customerId);
        if (customer.archivedAt) fail("CUSTOMER_ARCHIVED");
        const debt = await tx.customerOpeningDebt.create({ data: { ownerId, customerId, amount: BigInt(input.amount), dueDate: dateValue(input.dueDate), note: input.note ?? null,
          operationId: input.operationId } });
        return presentDebt(debt, debt.amount);
      }, debtReceipt(tx, ownerId)); });
    },
    /** Void an opening debt with a reason (terminal): what was paid on it moves to the customer's credit balance. */
    voidOpeningDebt(ownerId: string, customerId: string, debtId: string, input: z.infer<typeof openingDebtVoidSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "OPENING_DEBT_VOID", debtId, async () => {
        await lockCustomer(tx, ownerId, customerId);
        await lockDocuments(tx, ownerId, [{ type: "OPENING_DEBT", id: debtId }]);
        const debt = await tx.customerOpeningDebt.findFirst({ where: { id: debtId, ownerId, customerId } }) ?? fail("OPENING_DEBT_NOT_FOUND");
        if (debt.status === "VOIDED") fail("OPENING_DEBT_ALREADY_VOIDED");
        await tx.customerOpeningDebt.update({ where: { id: debtId }, data: { status: "VOIDED", voidedAt: new Date(), voidReason: input.reason, version: { increment: 1 } } });
        await settleDebt(tx, ledgerWriter(tx, ownerId, input.operationId), ownerId, debtId, input.reason);
        return { debt: await debtView(tx, ownerId, debtId), credit: await customerCreditBalance(tx, ownerId, customerId) };
      }, voidedDebtReceipt(tx, ownerId)); });
    },
    /** New due date of an active opening debt, with its reason and record (decision 4). */
    changeOpeningDebtDueDate(ownerId: string, customerId: string, debtId: string, input: z.infer<typeof dueDateChangeSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "OPENING_DEBT_DUE_DATE", debtId, async () => {
        await lockCustomer(tx, ownerId, customerId);
        await lockDocuments(tx, ownerId, [{ type: "OPENING_DEBT", id: debtId }]);
        const debt = await tx.customerOpeningDebt.findFirst({ where: { id: debtId, ownerId, customerId } }) ?? fail("OPENING_DEBT_NOT_FOUND");
        if (debt.status === "VOIDED") fail("OPENING_DEBT_ALREADY_VOIDED");
        if (debt.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        const previous = dateText(debt.dueDate);
        if (previous === input.dueDate) fail("DUE_DATE_UNCHANGED");
        const change = await tx.receivableDueDateChange.create({ data: { ownerId, openingDebtId: debtId, previousDueDate: debt.dueDate, newDueDate: dateValue(input.dueDate),
          reason: input.reason, operationId: input.operationId } });
        await tx.customerOpeningDebt.update({ where: { id: debtId }, data: { dueDate: dateValue(input.dueDate), version: { increment: 1 } } });
        return { debt: await debtView(tx, ownerId, debtId), change: presentChange(change) };
      }, debtDueDateReceipt(tx, ownerId)); });
    },
    /**
     * New due date of a delivered TRACKED sale, with its reason and record (decision 4). A sale delivered before F2-2
     * without a due date counts as due on its delivery day; that day is the recorded previous date.
     */
    changeSaleDueDate(ownerId: string, saleId: string, input: z.infer<typeof dueDateChangeSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "SALE_DUE_DATE", saleId, async () => {
        await lockDocuments(tx, ownerId, [{ type: "SALE", id: saleId }]);
        const sale = await tx.sale.findFirst({ where: { id: saleId, userId: ownerId } }) ?? fail("NOT_FOUND");
        if (sale.paymentMode !== "TRACKED") fail("LEGACY_SALE_PAYMENTS_UNSUPPORTED");
        if (sale.status !== "DELIVERED" || !sale.deliveredAt) fail("INVALID_PAYMENT_STATE");
        if (sale.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        const previous = sale.paymentDueDate ? dateText(sale.paymentDueDate) : bogotaToday(sale.deliveredAt!);
        if (previous === input.dueDate) fail("DUE_DATE_UNCHANGED");
        await tx.receivableDueDateChange.create({ data: { ownerId, saleId, previousDueDate: dateValue(previous), newDueDate: dateValue(input.dueDate), reason: input.reason,
          operationId: input.operationId } });
        await tx.sale.update({ where: { id: saleId }, data: { paymentDueDate: dateValue(input.dueDate), version: { increment: 1 } } });
        return saleView(tx, ownerId, saleId);
      }, saleViewReceipt(tx, ownerId)); });
    },
    /** Payment term of a CONFIRMED TRACKED sale (0 to 365 days); the due date is fixed from it at delivery. */
    changePaymentTerms(ownerId: string, saleId: string, input: z.infer<typeof paymentTermsSchema>) {
      return run(async tx => { await lockAccountForMoney(tx, ownerId); return withMoneyReceipt(tx, ownerId, input, "SALE_PAYMENT_TERMS", saleId, async () => {
        await lockDocuments(tx, ownerId, [{ type: "SALE", id: saleId }]);
        const sale = await tx.sale.findFirst({ where: { id: saleId, userId: ownerId } }) ?? fail("NOT_FOUND");
        if (sale.paymentMode !== "TRACKED") fail("LEGACY_SALE_PAYMENTS_UNSUPPORTED");
        if (sale.status !== "CONFIRMED") fail("INVALID_PAYMENT_STATE");
        if (sale.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        await tx.sale.update({ where: { id: saleId }, data: { paymentTermDays: input.paymentTermDays, version: { increment: 1 } } });
        return saleView(tx, ownerId, saleId);
      }, saleViewReceipt(tx, ownerId)); });
    },
    /** Business payment term. Without a row: 30 days and version 0; the read never creates the row. C-7: `business`, who signs the reminders and from which country. */
    settings(ownerId: string) {
      return read(ownerId, async tx => {
        const row = await tx.receivableSettings.findUnique({ where: { ownerId } });
        const { name, country } = await datosDelNegocio(ownerId, tx);
        return { defaultTermDays: row?.defaultTermDays ?? DEFAULT_TERM_DAYS, version: row?.version ?? 0, updatedAt: row?.updatedAt ?? null, business: { name, country } };
      });
    },
    /** Change the business payment term. expectedVersion (0 = no row yet), when sent, must match. */
    updateSettings(ownerId: string, input: z.infer<typeof receivableSettingsSchema>) {
      return run(async tx => {
        const owners = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM users WHERE id = ${ownerId} AND "closedAt" IS NULL FOR SHARE`;
        if (!owners.length) fail("ACCOUNT_CLOSED");
        const [row] = await tx.$queryRaw<{ version: number }[]>`SELECT version FROM receivable_settings WHERE "ownerId" = ${ownerId} FOR UPDATE`;
        if (input.expectedVersion !== undefined && input.expectedVersion !== (row?.version ?? 0)) fail("VERSION_CONFLICT");
        const saved = row
          ? await tx.receivableSettings.update({ where: { ownerId }, data: { defaultTermDays: input.defaultTermDays, version: { increment: 1 } } })
          : await tx.receivableSettings.create({ data: { ownerId, defaultTermDays: input.defaultTermDays } });
        return { defaultTermDays: saved.defaultTermDays, version: saved.version, updatedAt: saved.updatedAt };
      });
    },
    /** Cartera summary: «Te deben» (and how many customers), overdue, collected this month and credit in favour. */
    summary(ownerId: string) {
      return read(ownerId, tx => readReceivablesSummary(tx, ownerId, bogotaToday()));
    },
    /** Customers with a portfolio, paginated (25), overdue first; filters by status and search by name or phone. */
    list(ownerId: string, query: ListQuery) {
      return read(ownerId, async tx => {
        const today = bogotaToday();
        type Row = { id: string; fullName: string; phone: string; archivedAt: Date | null; creditLimit: bigint | null; debt: bigint; overdue: bigint; oldestDue: string | null;
          nextDue: string | null; documents: number; pending: bigint; credit: bigint; rank: number; sortDue: string };
        const rows = await tx.$queryRaw<Row[]>(listSql(ownerId, today, query));
        const page = rows.slice(0, RECEIVABLES_PAGE_SIZE), last = page[page.length - 1];
        return {
          asOf: today,
          customers: page.map(row => {
            const status = customerStatus(row.debt, row.overdue, row.nextDue, today);
            return { id: row.id, fullName: row.fullName, phone: row.phone, archivedAt: row.archivedAt, creditLimit: row.creditLimit, debt: row.debt, overdue: row.overdue,
              pendingOrderBalance: row.pending, credit: row.credit, documents: row.documents, oldestDueDate: row.oldestDue, nextDueDate: row.nextDue, status,
              daysOverdue: row.oldestDue && row.oldestDue < today ? dueStatus(row.oldestDue, today).daysOverdue : 0,
              daysToDue: status === "OVERDUE" || !row.nextDue ? null : dueStatus(row.nextDue, today).daysToDue };
          }),
          nextCursor: rows.length > RECEIVABLES_PAGE_SIZE && last ? encodeCursor({ rank: Number(last.rank), due: last.sortDue, id: last.id }) : null,
          pageSize: RECEIVABLES_PAGE_SIZE,
        };
      });
    },
    /**
     * Extracto of a customer: open documents with their balance and status, the movements in order with a running
     * balance (fiado adds, abono subtracts), receipts, the credit balance and its movements, the limit and exposure.
     */
    statement(ownerId: string, customerId: string) {
      return read(ownerId, async tx => {
        const today = bogotaToday();
        const customer = await tx.customer.findFirst({ where: { id: customerId, ownerId }, select: { id: true, fullName: true, phone: true, archivedAt: true, creditLimit: true } })
          ?? fail("CUSTOMER_NOT_FOUND");
        const figures = await customerFigures(tx, ownerId, customerId, today);
        const sales = await tx.sale.findMany({ where: { userId: ownerId, customerId, paymentMode: "TRACKED", status: { in: ["DELIVERED", "RETURNED"] }, deliveredAt: { not: null } },
          include: { lines: { select: { id: true, unitPrice: true, unitDiscount: true, serviceOrderId: true, sku: true } }, returns: { select: { createdAt: true, lines: { select: { saleLineId: true, receivedQuantity: true } } } } } });
        const saleIds = sales.map(s => s.id);
        const [saleEntries, deliveries, debts, debtEntries, receipts, creditEntries, changes] = await Promise.all([
          saleIds.length ? tx.salePaymentEntry.findMany({ where: { ownerId, saleId: { in: saleIds } } }) : [],
          saleIds.length ? tx.saleOperation.findMany({ where: { userId: ownerId, saleId: { in: saleIds }, status: "SUCCEEDED", type: { in: ["CONFIRM", "DELIVER"] } }, select: { id: true, saleId: true } }) : [],
          tx.customerOpeningDebt.findMany({ where: { ownerId, customerId } }),
          tx.salePaymentEntry.findMany({ where: { ownerId, openingDebt: { customerId } } }),
          tx.customerReceipt.findMany({ where: { ownerId, customerId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], include: { allocations: { select: { id: true, saleId: true, openingDebtId: true, amount: true, kind: true } } } }),
          tx.customerCreditEntry.findMany({ where: { ownerId, customerId }, orderBy: [{ createdAt: "asc" }, { position: "asc" }, { id: "asc" }] }),
          tx.receivableDueDateChange.findMany({ where: { ownerId, OR: [{ saleId: { in: saleIds } }, { openingDebt: { customerId } }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
        ]);
        const credit = await customerCredit(tx, ownerId, customerId);
        // F4-5: the sale that charged a service order is known by the number of the order.
        // F4-7: by its line, not by the first one: the lines have no order, and a quick service can go with the products of Vender.
        const services = new Map(sales.flatMap(s => { const line = s.lines.find(row => row.serviceOrderId); return line ? [[s.id, line.sku] as const] : []; }));
        const movements = statementMovements(
          sales.map(s => ({ id: s.id, total: s.total, deliveredAt: s.deliveredAt!, deliveryOperationIds: deliveries.filter(d => d.saleId === s.id).map(d => d.id), lines: s.lines,
            returns: s.returns, entries: saleEntries.filter(e => e.saleId === s.id) })),
          debts.map(d => ({ id: d.id, amount: d.amount, createdAt: d.createdAt, voidedAt: d.voidedAt, entries: debtEntries.filter(e => e.openingDebtId === d.id) })));
        const allEntries = [...saleEntries, ...debtEntries], reversed = reversedIds(allEntries), creditReversed = reversedIds(creditEntries);
        return {
          asOf: today,
          customer: { ...customer, creditLimit: customer.creditLimit },
          ...presentFigures(figures),
          creditLimit: customer.creditLimit,
          creditLimitExceeded: customer.creditLimit !== null && figures.exposure > customer.creditLimit,
          documents: figures.documents.map(d => ({ ...presentDocument(d, today), serviceCode: services.get(d.id) ?? null })),
          movements: movements.map(m => ({ ...m, serviceCode: services.get(m.documentId) ?? null, voided: m.entryId ? reversed.has(m.entryId) : false })),
          openingDebts: debts.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
            .map(d => presentDebt(d, d.status === "VOIDED" ? 0n : d.amount - netPaid(debtEntries.filter(e => e.openingDebtId === d.id)))),
          receipts: receipts.map(r => ({ ...presentReceipt(r), voided: r.allocations.some(a => reversed.has(a.id)),
            allocations: r.allocations.filter(a => a.kind === "RECEIPT_ALLOCATION").map(a => ({ type: a.saleId ? "SALE" : "OPENING_DEBT", id: a.saleId ?? a.openingDebtId, amount: a.amount })) })),
          dueDateChanges: changes.map(c => ({ ...presentChange(c), saleId: c.saleId, openingDebtId: c.openingDebtId })),
          creditEntries: creditEntries.map(e => ({ id: e.id, kind: e.kind, amount: e.amount, saleId: e.saleId, openingDebtId: e.openingDebtId, serviceOrderId: e.serviceOrderId, method: e.method, methodNote: e.methodNote,
            reference: e.reference, reversesEntryId: e.reversesEntryId, reason: e.reason, voided: creditReversed.has(e.id), createdAt: e.createdAt })),
          // What can be crossed or given back; `credit` is the whole balance, with what is reserved for open service orders.
          creditBalance: credit.available, creditReserved: credit.reserved,
        };
      });
    },
  };
}
