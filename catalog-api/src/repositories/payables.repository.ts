import { Prisma, type SupplierPayment, type SupplierPaymentAllocation } from "@prisma/client";
import { prisma } from "../config/prisma";
import { readRetryFor } from "../config/database-recovery";
import { jsonSafe, refText } from "../services/receipt-ref";
import { bogotaToday, fromDbDate, toDbDate } from "../services/expense-dates";
import { allocate } from "../services/receivables";
import { documentLabel, oldestDebt, payableMovements, payableStatus, payOrder, type PayableDocument, type PayableType } from "../services/payables";
import { payablesListSchema, supplierOpeningDebtSchema, supplierPaymentReversalSchema, supplierPaymentSchema, voidOpeningDebtSchema } from "../schemas/purchase.schema";
import { returnLabel } from "../services/supplier-returns";
import { fail, lockSupplier, purchaseTransactions, type Tx } from "./purchase-core";

/**
 * «Lo que debo» (F2c-4, docs/purchases-contract.md, 4.6, 4.7, 4.10, 6.6 and 18), the mirror of Cartera. What is owed is never stored: it is
 * the credit of the registered purchases plus the active opening debts minus the net parts of the abonos. Writes follow the order of
 * Agents.md: account money lock -> receipt -> supplier -> purchases by id -> opening debts by id. An inactive supplier is paid like any other.
 */
const PAGE = 25;
const bogotaDay = (column: Prisma.Sql) => Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date`;

/** Every document on credit of an account (or of some suppliers) with what is still owed on it. */
export function documentsSql(ownerId: string, supplierIds: string[] | null) {
  const scope = (alias: Prisma.Sql) => supplierIds ? Prisma.sql`AND ${alias}."supplierId" IN (${Prisma.join(supplierIds)})` : Prisma.empty;
  const paid = (column: Prisma.Sql) => Prisma.sql`SELECT a.${column} AS id, sum(a.amount) AS value FROM supplier_payment_allocations a
    WHERE a."ownerId" = ${ownerId} AND a.${column} IS NOT NULL ${scope(Prisma.sql`a`)} GROUP BY a.${column}`;
  return Prisma.sql`
    SELECT 'PURCHASE' AS type, p.id, p."supplierId", p.number, p."purchasedOn" AS since, p."dueDate", p."createdAt", p."creditAmount" AS amount, (p."creditAmount" - coalesce(x.value, 0))::bigint AS balance
      FROM purchases p LEFT JOIN (${paid(Prisma.sql`"purchaseId"`)}) x ON x.id = p.id
     WHERE p."ownerId" = ${ownerId} AND p.status = 'REGISTERED' AND p."creditAmount" > 0 ${scope(Prisma.sql`p`)}
    UNION ALL
    SELECT 'OPENING_DEBT', d.id, d."supplierId", NULL, ${bogotaDay(Prisma.sql`d."createdAt"`)}, d."dueDate", d."createdAt", d.amount, (d.amount - coalesce(x.value, 0))::bigint
      FROM supplier_opening_debts d LEFT JOIN (${paid(Prisma.sql`"openingDebtId"`)}) x ON x.id = d.id
     WHERE d."ownerId" = ${ownerId} AND d.status = 'ACTIVE' ${scope(Prisma.sql`d`)}`;
}
type DocumentRow = { type: PayableType; id: string; supplierId: string; number: number | null; since: Date; dueDate: Date | null; createdAt: Date; amount: bigint; balance: bigint };
/** What is owed to some suppliers, in the order in which an abono pays it. */
export async function openDocuments(tx: Tx, ownerId: string, supplierIds: string[]): Promise<PayableDocument[]> {
  if (!supplierIds.length) return [];
  const rows = await tx.$queryRaw<DocumentRow[]>(Prisma.sql`SELECT * FROM (${documentsSql(ownerId, supplierIds)}) d WHERE d.balance > 0`);
  return rows.map(row => ({ ...row, since: fromDbDate(row.since), dueDate: row.dueDate ? fromDbDate(row.dueDate) : null })).sort(payOrder);
}
export const sum = (documents: PayableDocument[]) => documents.reduce((total, d) => total + d.balance, 0n);

/** What is still owed of each purchase (0 for one in cash, paid or voided), for the list and the detail of Compras. */
export async function purchaseBalances(tx: Tx, ownerId: string, ids: string[]) {
  if (!ids.length) return new Map<string, bigint>();
  const rows = await tx.$queryRaw<{ id: string; balance: bigint }[]>(Prisma.sql`
    SELECT p.id, CASE WHEN p.status = 'REGISTERED' THEN p."creditAmount" - coalesce((SELECT sum(a.amount) FROM supplier_payment_allocations a WHERE a."ownerId" = p."ownerId" AND a."purchaseId" = p.id), 0) ELSE 0 END::bigint AS balance
      FROM purchases p WHERE p."ownerId" = ${ownerId} AND p.id IN (${Prisma.join(ids)})`);
  return new Map(rows.map(row => [row.id, BigInt(row.balance)]));
}
/** The whole account: how much it owes and to how many suppliers (also the notice of the account closure, contract 9.5). Read-only. */
export async function openSupplierDebts(tx: Tx, ownerId: string) {
  const [row] = await tx.$queryRaw<{ total: bigint; suppliers: number }[]>(Prisma.sql`
    SELECT coalesce(sum(d.balance), 0)::bigint AS total, count(DISTINCT d."supplierId")::int AS suppliers FROM (${documentsSql(ownerId, null)}) d WHERE d.balance > 0`);
  return { total: BigInt(row?.total ?? 0), suppliers: Number(row?.suppliers ?? 0) };
}

const documentView = (document: PayableDocument, today: string) => ({ type: document.type, id: document.id, label: documentLabel(document.type, document.number), since: document.since,
  dueDate: document.dueDate, ...payableStatus(document.dueDate, today), amount: document.amount, balance: document.balance });

// ---- F2c-7: the credit in favour with a supplier (contract 23.4). Its balance is the sum of supplier_credit_entries, never stored. ----
export async function supplierCredit(tx: Tx, ownerId: string, supplierId: string) {
  return (await tx.supplierCreditEntry.aggregate({ where: { ownerId, supplierId }, _sum: { amount: true } }))._sum.amount ?? 0n;
}
/** Rows FOR UPDATE by kind and then by id (Agents.md): purchases, then opening debts. */
export async function lockDocuments(tx: Tx, ownerId: string, documents: { type: PayableType; id: string }[]) {
  const ids = (type: PayableType) => [...new Set(documents.filter(d => d.type === type).map(d => d.id))].sort();
  const purchases = ids("PURCHASE"), debts = ids("OPENING_DEBT");
  if (purchases.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM purchases WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join(purchases)}) ORDER BY id FOR UPDATE`);
  if (debts.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM supplier_opening_debts WHERE "ownerId" = ${ownerId} AND id IN (${Prisma.join(debts)}) ORDER BY id FOR UPDATE`);
}
type Part = { document: Pick<PayableDocument, "type" | "id">; amount: bigint };
/** The row of an abono with its parts. With `fromCredit` it spends the credit in favour instead of money. The caller locked the documents. */
export async function writePayment(tx: Tx, ownerId: string, supplierId: string, data: Omit<Prisma.SupplierPaymentUncheckedCreateInput, "ownerId" | "supplierId" | "createdAt">, parts: Part[]) {
  const payment = await tx.supplierPayment.create({ data: { ...data, ownerId, supplierId, createdAt: new Date() } });
  await tx.supplierPaymentAllocation.createMany({ data: parts.map((part, position) => ({ ownerId, supplierId, paymentId: payment.id, position, amount: part.amount,
    ...(part.document.type === "PURCHASE" ? { purchaseId: part.document.id } : { openingDebtId: part.document.id }) })) });
  if (data.fromCredit) await tx.supplierCreditEntry.create({ data: { ownerId, supplierId, kind: data.reversesPaymentId ? "USE_REVERSED" : "USED", amount: data.reversesPaymentId ? payment.amount : -payment.amount, paymentId: payment.id, createdAt: new Date() } });
  return payment;
}
/** A payment made with the credit in favour: today, without a method of its own. */
export const creditPayment = (input: { amount: bigint; note: string; operationId: string; paidOn: string }) =>
  ({ amount: input.amount, method: "OTHER" as const, methodNote: input.note, fromCredit: true, operationId: input.operationId, paidOn: toDbDate(input.paidOn) });
/** Undoes an abono whole: another row that gives back each of its parts (and the credit it spent). The caller locked the supplier. */
export async function undoPayment(tx: Tx, original: SupplierPayment & { allocations: SupplierPaymentAllocation[] }, reason: string, operationId: string) {
  const parts = original.allocations.map((a): Part => ({ document: { type: a.purchaseId ? "PURCHASE" : "OPENING_DEBT", id: a.purchaseId ?? a.openingDebtId! }, amount: -a.amount }));
  await lockDocuments(tx, original.ownerId, parts.map(part => part.document));
  return writePayment(tx, original.ownerId, original.supplierId, { amount: original.amount, method: original.method, paidOn: toDbDate(bogotaToday()), reversesPaymentId: original.id, reason, operationId, fromCredit: original.fromCredit }, parts);
}

type PaymentRow = Prisma.SupplierPaymentGetPayload<{ include: { supplierReturn: { select: { id: true; number: true } }; allocations: { include: { purchase: { select: { number: true } } } }; reversedBy: { select: { id: true; reason: true; createdAt: true; paidOn: true } } } }>;
const paymentInclude = { supplierReturn: { select: { id: true, number: true } }, allocations: { orderBy: { position: "asc" }, include: { purchase: { select: { number: true } } } }, reversedBy: { select: { id: true, reason: true, createdAt: true, paidOn: true } } } as const;
const paymentView = (p: PaymentRow) => ({ id: p.id, supplierId: p.supplierId, amount: p.amount, method: p.method, methodNote: p.methodNote, reference: p.reference, paidOn: fromDbDate(p.paidOn),
  createdAt: p.createdAt.toISOString(), reversesPaymentId: p.reversesPaymentId, reason: p.reason,
  /** F2c-7: paid with the credit in favour, not with money; and the return that applied it, if it was one. */ fromCredit: p.fromCredit, supplierReturn: p.supplierReturn && { id: p.supplierReturn.id, label: returnLabel(p.supplierReturn.number) },
  allocations: p.allocations.map(a => { const type: PayableType = a.purchaseId ? "PURCHASE" : "OPENING_DEBT"; return { type, id: a.purchaseId ?? a.openingDebtId!, label: documentLabel(type, a.purchase?.number ?? null), amount: a.amount }; }),
  reversal: p.reversedBy[0] ? { id: p.reversedBy[0].id, reason: p.reversedBy[0].reason, date: fromDbDate(p.reversedBy[0].paidOn), at: p.reversedBy[0].createdAt.toISOString() } : null });

export function makePayablesRepository(database = prisma) {
  const { mutation } = purchaseTransactions(database);
  const retry = readRetryFor(database);
  /** One snapshot for the totals and the rows, without locks, as Cartera reads. */
  const read = <T>(ownerId: string, work: (tx: Tx) => Promise<T>) => retry("payables.read", () => database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    if (!await tx.user.findFirst({ where: { id: ownerId, closedAt: null }, select: { id: true } })) throw new Error("ACCOUNT_CLOSED");
    return jsonSafe<T>(await work(tx));
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }));

  const debtOf = async (tx: Tx, ownerId: string, supplierId: string) => sum(await openDocuments(tx, ownerId, [supplierId]));
  /** What an abono may pay: the chosen document, or every one of the supplier from the oldest. One of another supplier or account is missing. */
  async function payable(tx: Tx, ownerId: string, supplierId: string, target: { purchaseId?: string; openingDebtId?: string }) {
    const documents = await openDocuments(tx, ownerId, [supplierId]);
    const chosen = target.purchaseId ?? target.openingDebtId;
    if (!chosen) return documents.length ? documents : fail("NO_OPEN_DEBT", { debt: "0" });
    const found = documents.find(d => d.id === chosen && d.type === (target.purchaseId ? "PURCHASE" : "OPENING_DEBT"));
    if (found) return [found];
    if (target.purchaseId && !await tx.purchase.findFirst({ where: { id: chosen, ownerId, supplierId }, select: { id: true } })) fail("PURCHASE_NOT_FOUND");
    if (target.openingDebtId && !await tx.supplierOpeningDebt.findFirst({ where: { id: chosen, ownerId, supplierId }, select: { id: true } })) fail("OPENING_DEBT_NOT_FOUND");
    return fail("NO_OPEN_DEBT", { debt: "0" });
  }
  async function paymentOf(tx: Tx, ownerId: string, id: string) {
    return paymentView(await tx.supplierPayment.findFirstOrThrow({ where: { id, ownerId }, include: paymentInclude }));
  }
  async function openingDebtView(tx: Tx, ownerId: string, id: string) {
    const d = await tx.supplierOpeningDebt.findFirstOrThrow({ where: { id, ownerId }, include: { allocations: { select: { amount: true } } } });
    return { id: d.id, supplierId: d.supplierId, amount: d.amount, dueDate: d.dueDate ? fromDbDate(d.dueDate) : null, note: d.note, status: d.status, voidedAt: d.voidedAt?.toISOString() ?? null, voidReason: d.voidReason, createdAt: d.createdAt.toISOString(),
      since: bogotaToday(d.createdAt), balance: d.status === "ACTIVE" ? d.amount - d.allocations.reduce((total, a) => total + a.amount, 0n) : 0n };
  }
  type Answer = { payment: ReturnType<typeof paymentView>; supplier: { id: string; debt: bigint | string } };
  /** S-2: the receipt keeps ids and the debt that was left; a repetition reads the abono again. */
  const paymentRef = (result: Answer) => ({ resourceId: result.payment.id, paymentId: result.payment.id, supplierId: result.supplier.id, debt: result.supplier.debt });
  const paymentReplay = (ownerId: string) => async (tx: Tx, ref: Record<string, unknown>): Promise<Answer> =>
    ({ payment: await paymentOf(tx, ownerId, refText(ref as never, "paymentId")), supplier: { id: refText(ref as never, "supplierId"), debt: refText(ref as never, "debt") } });

  return {
    /** «Lo que debo»: the total and the suppliers owed, from the oldest debt. */
    list(ownerId: string, raw: unknown) {
      const query = payablesListSchema.parse(raw), today = bogotaToday();
      return read(ownerId, async tx => {
        const { total, suppliers } = await openSupplierDebts(tx, ownerId);
        const rows = await tx.$queryRaw<{ id: string; name: string; phone: string | null; active: boolean }[]>(Prisma.sql`
          SELECT s.id, s.name, s.phone, s.active FROM suppliers s
            JOIN (SELECT d."supplierId", min(d.since) AS since FROM (${documentsSql(ownerId, null)}) d WHERE d.balance > 0 GROUP BY d."supplierId") o ON o."supplierId" = s.id
           WHERE s."ownerId" = ${ownerId} ORDER BY o.since, s."normalizedKey", s.id LIMIT ${PAGE + 1} OFFSET ${(query.page - 1) * PAGE}`);
        const shown = rows.slice(0, PAGE), ids = shown.map(row => row.id);
        const documents = await openDocuments(tx, ownerId, ids);
        const last = new Map(ids.length ? (await tx.$queryRaw<{ supplierId: string; id: string; amount: bigint; paidOn: Date }[]>(Prisma.sql`
          SELECT DISTINCT ON (p."supplierId") p."supplierId", p.id, p.amount, p."paidOn" FROM supplier_payments p
           WHERE p."ownerId" = ${ownerId} AND p."supplierId" IN (${Prisma.join(ids)}) AND p."reversesPaymentId" IS NULL AND NOT p."fromCredit"
             AND NOT EXISTS (SELECT 1 FROM supplier_payments r WHERE r."reversesPaymentId" = p.id)
           ORDER BY p."supplierId", p."paidOn" DESC, p."createdAt" DESC, p.id`)).map(row => [row.supplierId, { id: row.id, amount: row.amount, paidOn: fromDbDate(row.paidOn) }]) : []);
        // F2c-7: the suppliers with a credit in favour, also those to whom nothing is owed.
        const favour = await tx.$queryRaw<{ supplierId: string; name: string; credit: bigint }[]>`SELECT e."supplierId", s.name, sum(e.amount)::bigint AS credit FROM supplier_credit_entries e JOIN suppliers s ON s.id = e."supplierId"
          WHERE e."ownerId" = ${ownerId} GROUP BY e."supplierId", s.name HAVING sum(e.amount) > 0 ORDER BY 3 DESC, s.name LIMIT 200`;
        const credits = new Map(favour.map(row => [row.supplierId, row.credit]));
        return { asOf: today, total, suppliers, credit: { total: favour.reduce((all, row) => all + row.credit, 0n), items: favour }, page: query.page, hasMore: rows.length > PAGE, items: shown.map(supplier => {
          const own = documents.filter(d => d.supplierId === supplier.id), oldest = oldestDebt(own)!, purchase = oldestDebt(own.filter(d => d.type === "PURCHASE"));
          return { supplier, debt: sum(own), overdue: sum(own.filter(d => d.dueDate !== null && d.dueDate < today)), documents: own.length, oldest: documentView(oldest, today),
            credit: credits.get(supplier.id) ?? 0n, oldestPurchase: purchase && documentView(purchase, today), lastPayment: last.get(supplier.id) ?? null };
        }) };
      });
    },

    /** The account with one supplier: what is owed, on what, and every movement with the balance after it. */
    statement(ownerId: string, supplierId: string) {
      const today = bogotaToday();
      return read(ownerId, async tx => {
        const supplier = await tx.supplier.findFirst({ where: { id: supplierId, ownerId }, select: { id: true, name: true, phone: true, active: true, version: true } }) ?? fail("SUPPLIER_NOT_FOUND");
        const documents = await openDocuments(tx, ownerId, [supplierId]);
        const purchases = await tx.purchase.findMany({ where: { ownerId, supplierId, creditAmount: { gt: 0 } }, select: { id: true, number: true, purchasedOn: true, creditAmount: true, createdAt: true, voidedAt: true } });
        const debts = await tx.supplierOpeningDebt.findMany({ where: { ownerId, supplierId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, amount: true, createdAt: true, voidedAt: true } });
        const payments = await tx.supplierPayment.findMany({ where: { ownerId, supplierId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: paymentInclude });
        const day = (value: Date | null) => value ? bogotaToday(value) : null;
        // F2c-7: its returns (credit and refunds) and the credit in favour with every change.
        const returns = await tx.supplierReturn.findMany({ where: { ownerId, supplierId }, orderBy: { number: "desc" }, take: 100, select: { id: true, number: true, status: true, settlement: true, value: true, amount: true, returnedOn: true, refundMethod: true, refundMethodNote: true } });
        const entries = await tx.supplierCreditEntry.findMany({ where: { ownerId, supplierId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { supplierReturn: { select: { number: true } } } });
        return { asOf: today, supplier, credit: { balance: entries.reduce((all, e) => all + e.amount, 0n), entries: entries.map(e => ({ id: e.id, kind: e.kind, amount: e.amount, date: bogotaToday(e.createdAt),
            label: e.supplierReturn && returnLabel(e.supplierReturn.number), returnId: e.returnId, paymentId: e.paymentId })) },
          returns: returns.map(r => ({ id: r.id, label: returnLabel(r.number), status: r.status, settlement: r.settlement, value: r.value, amount: r.amount, returnedOn: fromDbDate(r.returnedOn), refundMethod: r.refundMethod, refundMethodNote: r.refundMethodNote })),
          debt: sum(documents), overdue: sum(documents.filter(d => d.dueDate !== null && d.dueDate < today)), documents: documents.map(d => documentView(d, today)),
          movements: payableMovements(purchases.map(p => ({ ...p, purchasedOn: fromDbDate(p.purchasedOn), voidedOn: day(p.voidedAt) })),
            debts.map(d => ({ ...d, createdOn: bogotaToday(d.createdAt), voidedOn: day(d.voidedAt) })), payments.map(p => ({ ...p, paidOn: fromDbDate(p.paidOn) }))),
          openingDebts: await Promise.all(debts.map(d => openingDebtView(tx, ownerId, d.id))), payments: payments.map(paymentView) };
      });
    },

    /** What was already owed before the app (contract 4.7); also to an inactive supplier (6.10). */
    createOpeningDebt(ownerId: string, supplierId: string, raw: unknown) {
      const input = supplierOpeningDebtSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_OPENING_DEBT", supplierId, {}, async tx => {
        await lockSupplier(tx, ownerId, supplierId);
        const debt = await tx.supplierOpeningDebt.create({ data: { ownerId, supplierId, amount: BigInt(input.amount), dueDate: input.dueDate ? toDbDate(input.dueDate) : null, note: input.note ?? null,
          operationId: input.operationId, createdAt: new Date() } });
        return { openingDebt: await openingDebtView(tx, ownerId, debt.id), supplier: { id: supplierId, debt: await debtOf(tx, ownerId, supplierId) as bigint | string } };
      }, result => ({ resourceId: result.openingDebt.id, openingDebtId: result.openingDebt.id, supplierId, debt: result.supplier.debt }),
      async (tx, ref) => ({ openingDebt: await openingDebtView(tx, ownerId, refText(ref as never, "openingDebtId")), supplier: { id: supplierId, debt: refText(ref as never, "debt") } }));
    },

    /** F2c-5: an opening debt written wrong is voided whole, once and with a reason, while no abono pays it. It stays in the account, marked. */
    voidOpeningDebt(ownerId: string, supplierId: string, debtId: string, raw: unknown) {
      const input = voidOpeningDebtSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_OPENING_DEBT_VOID", debtId, {}, async tx => {
        await lockSupplier(tx, ownerId, supplierId);
        const debt = await tx.supplierOpeningDebt.findFirst({ where: { id: debtId, ownerId, supplierId }, select: { status: true } }) ?? fail("OPENING_DEBT_NOT_FOUND");
        await lockDocuments(tx, ownerId, [{ type: "OPENING_DEBT", id: debtId }]);
        if (debt.status === "VOIDED") fail("OPENING_DEBT_ALREADY_VOIDED");
        const { amount, balance } = await openingDebtView(tx, ownerId, debtId);
        if (balance !== amount) fail("OPENING_DEBT_HAS_PAYMENTS", { supplierId, appliedPayments: (amount - balance).toString() });
        await tx.supplierOpeningDebt.update({ where: { id: debtId }, data: { status: "VOIDED", voidedAt: new Date(), voidReason: input.reason } });
        return { openingDebt: await openingDebtView(tx, ownerId, debtId), supplier: { id: supplierId, debt: await debtOf(tx, ownerId, supplierId) as bigint | string } };
      }, result => ({ resourceId: debtId, openingDebtId: debtId, supplierId, status: result.openingDebt.status, debt: result.supplier.debt }),
      async (tx, ref) => ({ openingDebt: await openingDebtView(tx, ownerId, refText(ref as never, "openingDebtId")), supplier: { id: supplierId, debt: refText(ref as never, "debt") } }));
    },

    /** Abono (contract 6.6): to the chosen document or from the oldest; never above what is owed. */
    pay(ownerId: string, supplierId: string, raw: unknown) {
      const input = supplierPaymentSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_PAYMENT", supplierId, {}, async tx => {
        await lockSupplier(tx, ownerId, supplierId);
        const today = bogotaToday(), paidOn = input.paidOn ?? today;
        if (paidOn > today) fail("INVALID_PAYMENT_DATE");
        const documents = await payable(tx, ownerId, supplierId, input), debt = sum(documents), amount = BigInt(input.amount);
        if (input.expectedDebt !== undefined && BigInt(input.expectedDebt) !== debt) fail("BALANCE_CHANGED", { debt: debt.toString() });
        if (amount > debt) fail("PAYMENT_EXCEEDS_DEBT", { debt: debt.toString() });
        if (input.fromCredit) { const credit = await supplierCredit(tx, ownerId, supplierId); if (amount > credit) fail("CREDIT_EXCEEDED", { credit: credit.toString() }); }
        const parts = allocate(amount, documents, payOrder);
        await lockDocuments(tx, ownerId, parts.map(part => part.document));
        const payment = await writePayment(tx, ownerId, supplierId, { ...(input.fromCredit ? creditPayment({ amount, note: "Saldo a favor", operationId: input.operationId, paidOn })
          : { amount, method: input.method!, methodNote: input.methodNote ?? null, operationId: input.operationId, paidOn: toDbDate(paidOn) }),
          reference: input.reference ?? null, targetPurchaseId: input.purchaseId ?? null, targetOpeningDebtId: input.openingDebtId ?? null }, parts);
        return { payment: await paymentOf(tx, ownerId, payment.id), supplier: { id: supplierId, debt: await debtOf(tx, ownerId, supplierId) } } as Answer;
      }, paymentRef, paymentReplay(ownerId));
    },

    /** Undoes an abono whole, once and with a reason: another row that gives back each of its parts. Nothing is deleted. */
    reverse(ownerId: string, supplierId: string, paymentId: string, raw: unknown) {
      const input = supplierPaymentReversalSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_PAYMENT_REVERSAL", paymentId, {}, async tx => {
        await lockSupplier(tx, ownerId, supplierId);
        const original = await tx.supplierPayment.findFirst({ where: { id: paymentId, ownerId, supplierId }, include: { allocations: { orderBy: { position: "asc" } }, reversedBy: { select: { id: true } } } }) ?? fail("PAYMENT_NOT_FOUND");
        if (original.reversesPaymentId) fail("PAYMENT_NOT_REVERSIBLE");
        if (original.reversedBy.length) fail("ALREADY_REVERSED");
        await undoPayment(tx, original, input.reason, input.operationId);
        // The answer is the abono with its reversal, as the screen shows it.
        return { payment: await paymentOf(tx, ownerId, original.id), supplier: { id: supplierId, debt: await debtOf(tx, ownerId, supplierId) } } as Answer;
      }, paymentRef, paymentReplay(ownerId));
    },
  };
}
export type PayablesRepository = ReturnType<typeof makePayablesRepository>;
