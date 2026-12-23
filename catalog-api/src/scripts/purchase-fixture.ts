import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * F2c-1: Compras of one account written in SQL, as F2c-2 will write them (docs/purchases-contract.md, 4 to 6): there is no API yet. A supplier,
 * a purchase on part credit with freight and its entry, a purchase registered and then voided, an opening debt, a payment to the purchase
 * that is reversed and another to the debt, and an idempotency receipt. Every text a supplier could see as personal carries the given marks.
 * Only for local rehearsal schemas. The variant is of a QUANTITY reference with commercial terms.
 */
export type PurchaseMarks = { supplier: string; phone: string; note: string; invoice: string; methodNote: string; reference: string; reason: string; debtNote: string; voidReason: string };

type Tx = Prisma.TransactionClient;

/** Stock of the three buckets and the reference cost, with the item locked. */
async function itemState(tx: Tx, itemId: string) {
  const [row] = await tx.$queryRaw<{ stock: number; buckets: number; cost: bigint | null; name: string; sku: string }[]>`SELECT i.stock, i.stock + i."damagedStock" + i."atSupplierStock" AS buckets,
    t."referenceUnitCost" AS cost, i.name, i.sku FROM inventory_items i LEFT JOIN item_commercial_terms t ON t."itemId" = i.id WHERE i.id = ${itemId} FOR UPDATE OF i`;
  return row!;
}
/** Contract 6.1: half up, in whole pesos. */
export const averageCost = (stock: bigint, cost: bigint | null, landed: bigint, quantity: bigint) =>
  stock === 0n || cost === null ? (2n * landed + quantity) / (2n * quantity) : (2n * (stock * cost + landed) + stock + quantity) / (2n * (stock + quantity));

/** One registered purchase of one line: purchase, line, entry, new cost and supplier ↔ variant. Returns its ids. */
export async function registerPurchase(tx: Tx, input: { owner: string; supplierId: string; itemId: string; number: number; quantity: number; unitCost: bigint; freight: bigint;
  paid: bigint; method?: string; methodNote?: string | null; invoice?: string | null; note?: string | null; dueInDays?: number | null }) {
  // Agents.md: supplier before the item.
  const [supplier] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM suppliers WHERE id = ${input.supplierId} FOR UPDATE`;
  const id = randomUUID(), line = randomUUID(), state = await itemState(tx, input.itemId);
  const value = BigInt(input.quantity) * input.unitCost, landed = value + input.freight, total = landed;
  const costAfter = averageCost(BigInt(state.buckets), state.cost, landed, BigInt(input.quantity));
  await tx.$executeRaw`INSERT INTO purchases (id, "ownerId", number, "supplierId", "supplierNameSnapshot", "purchasedOn", "invoiceReference", note, subtotal, freight, total,
      "paidAmount", "paidMethod", "paidMethodNote", "creditAmount", "dueDate", "operationId", "actorUserId")
    VALUES (${id}, ${input.owner}, ${input.number}, ${input.supplierId}, ${supplier!.name}, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date, ${input.invoice ?? null}, ${input.note ?? null},
      ${value}, ${input.freight}, ${total}, ${input.paid}, ${input.paid > 0n ? input.method ?? "CASH" : null}::"SalePaymentMethod", ${input.paid > 0n ? input.methodNote ?? null : null}, ${total - input.paid},
      CASE WHEN ${input.dueInDays ?? null}::int IS NULL OR ${total - input.paid} = 0 THEN NULL ELSE (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date + ${input.dueInDays ?? 0}::int END,
      ${randomUUID()}, ${input.owner})`;
  await tx.$executeRaw`INSERT INTO purchase_lines (id, "ownerId", "purchaseId", "supplierId", "purchasedOn", position, "itemId", "itemNameSnapshot", "skuSnapshot", quantity, "unitCost",
      "lineValue", "freightShare", "landedTotal", "stockBefore", "costBefore", "costAfter")
    SELECT ${line}, ${input.owner}, ${id}, ${input.supplierId}, "purchasedOn", 0, ${input.itemId}, ${state.name}, ${state.sku}, ${input.quantity}, ${input.unitCost}, ${value}, ${input.freight}, ${landed},
      ${state.buckets}, ${state.cost}, ${costAfter} FROM purchases WHERE id = ${id}`;
  await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal")
    VALUES (${randomUUID()}, ${input.itemId}, ${randomUUID()}, 'IN', ${input.quantity}, ${state.stock}, ${state.stock + input.quantity}, ${input.quantity}, ${`Compra CP-${String(input.number).padStart(4, "0")}`},
      ${input.owner}, 'PURCHASE', ${id}, ${line}, ${(2n * landed + BigInt(input.quantity)) / (2n * BigInt(input.quantity))}, ${landed})`;
  await tx.$executeRaw`UPDATE inventory_items SET stock = stock + ${input.quantity} WHERE id = ${input.itemId}`;
  await tx.$executeRaw`UPDATE item_commercial_terms SET "referenceUnitCost" = ${costAfter} WHERE "itemId" = ${input.itemId}`;
  await tx.$executeRaw`INSERT INTO supplier_items ("ownerId", "supplierId", "itemId", source) VALUES (${input.owner}, ${input.supplierId}, ${input.itemId}, 'PURCHASE') ON CONFLICT DO NOTHING`;
  return { id, line, landed, quantity: input.quantity };
}

/** Voids a registered purchase of one line, as F2c-5 will (contract 6.5, option A): its exit, the cost undone and the purchase VOIDED. */
export async function voidPurchase(tx: Tx, owner: string, purchase: { id: string; line: string; landed: bigint; quantity: number }, itemId: string, reason: string) {
  const state = await itemState(tx, itemId), q = BigInt(purchase.quantity), s = BigInt(state.buckets);
  const [line] = await tx.$queryRaw<{ costBefore: bigint | null }[]>`SELECT "costBefore" FROM purchase_lines WHERE id = ${purchase.line}`;
  // Undo the average with this moment's stock and cost; with nothing left, the cost before the purchase; never below 0 (then the current one).
  const left = s - q, undone = state.cost === null ? null : s * state.cost - purchase.landed;
  const after = left === 0n ? line!.costBefore ?? state.cost ?? 0n : undone === null ? 0n : undone < 0n ? state.cost! : (2n * undone + left) / (2n * left);
  await tx.$executeRaw`UPDATE purchases SET status = 'VOIDED', "voidedAt" = CURRENT_TIMESTAMP, "voidReason" = ${reason}, "voidOperationId" = ${randomUUID()} WHERE id = ${purchase.id} AND "ownerId" = ${owner}`;
  await tx.$executeRaw`INSERT INTO inventory_movements (id, "itemId", key, type, quantity, "previousStock", "resultingStock", delta, reason, "actorUserId", origin, "purchaseId", "purchaseLineId", "unitCost", "costTotal")
    VALUES (${randomUUID()}, ${itemId}, ${randomUUID()}, 'OUT', ${purchase.quantity}, ${state.stock}, ${state.stock - purchase.quantity}, ${-purchase.quantity}, 'Anulación de la compra', ${owner}, 'PURCHASE',
      ${purchase.id}, ${purchase.line}, ${(2n * purchase.landed + q) / (2n * q)}, ${purchase.landed})`;
  await tx.$executeRaw`UPDATE inventory_items SET stock = stock - ${purchase.quantity} WHERE id = ${itemId}`;
  await tx.$executeRaw`UPDATE item_commercial_terms SET "referenceUnitCost" = ${after} WHERE "itemId" = ${itemId}`;
  await tx.$executeRaw`UPDATE purchase_lines SET "voidStockBefore" = ${state.buckets}, "voidCostBefore" = ${state.cost}, "voidCostAfter" = ${after} WHERE id = ${purchase.line}`;
}

/** A payment with its parts ([purchase or debt, amount]); a reversal undoes every part of `reverses`. */
export async function pay(tx: Tx, input: { owner: string; supplierId: string; amount: bigint; parts: { purchaseId?: string; openingDebtId?: string; amount: bigint }[];
  methodNote?: string | null; reference?: string | null; reverses?: string; reason?: string; target?: { purchaseId?: string; openingDebtId?: string } }) {
  const id = randomUUID();
  await tx.$executeRaw`INSERT INTO supplier_payments (id, "ownerId", "supplierId", amount, method, "methodNote", reference, "paidOn", "targetPurchaseId", "targetOpeningDebtId", "reversesPaymentId", reason, "operationId")
    VALUES (${id}, ${input.owner}, ${input.supplierId}, ${input.amount}, 'NEQUI', ${input.methodNote ?? null}, ${input.reference ?? null}, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date,
      ${input.target?.purchaseId ?? null}, ${input.target?.openingDebtId ?? null}, ${input.reverses ?? null}, ${input.reason ?? null}, ${randomUUID()})`;
  for (const [position, part] of input.parts.entries())
    await tx.$executeRaw`INSERT INTO supplier_payment_allocations (id, "ownerId", "supplierId", "paymentId", "purchaseId", "openingDebtId", amount, position)
      VALUES (${randomUUID()}, ${input.owner}, ${input.supplierId}, ${id}, ${part.purchaseId ?? null}, ${part.openingDebtId ?? null}, ${part.amount}, ${position})`;
  return id;
}

/**
 * The whole module for one account, each operation in its own transaction like the API: the supplier owes 27.000 of the first purchase
 * (credit 27.000 − the reversed 15.000 + 15.000 back) plus 10.000 − 5.000 of the opening debt = 32.000.
 */
export async function seedPurchases(db: PrismaClient, owner: string, itemId: string, marks: PurchaseMarks) {
  const supplierId = randomUUID(), lock = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(${owner}))`;
  await db.$executeRaw`INSERT INTO suppliers (id, "ownerId", name, "normalizedKey", phone, note, "updatedAt") VALUES (${supplierId}, ${owner}, ${marks.supplier}, ${marks.supplier.toLowerCase()}, ${marks.phone}, ${marks.note}, now())`;
  const first = await db.$transaction(async tx => { await lock(tx); return registerPurchase(tx, { owner, supplierId, itemId, number: 1, quantity: 5, unitCost: 9000n, freight: 2000n, paid: 20000n,
    methodNote: marks.methodNote, invoice: marks.invoice, note: marks.note, dueInDays: 30 }); });
  const second = await db.$transaction(async tx => { await lock(tx); return registerPurchase(tx, { owner, supplierId, itemId, number: 2, quantity: 2, unitCost: 1000n, freight: 0n, paid: 2000n }); });
  await db.$transaction(async tx => { await lock(tx); await voidPurchase(tx, owner, second, itemId, marks.voidReason); });
  const debtId = randomUUID();
  await db.$executeRaw`INSERT INTO supplier_opening_debts (id, "ownerId", "supplierId", amount, note, "operationId") VALUES (${debtId}, ${owner}, ${supplierId}, 10000, ${marks.debtNote}, ${randomUUID()})`;
  const payment = await db.$transaction(tx => pay(tx, { owner, supplierId, amount: 15000n, parts: [{ purchaseId: first.id, amount: 15000n }], methodNote: marks.methodNote, reference: marks.reference, target: { purchaseId: first.id } }));
  await db.$transaction(tx => pay(tx, { owner, supplierId, amount: 15000n, parts: [{ purchaseId: first.id, amount: -15000n }], reverses: payment, reason: marks.reason }));
  await db.$transaction(tx => pay(tx, { owner, supplierId, amount: 5000n, parts: [{ openingDebtId: debtId, amount: 5000n }] }));
  await db.$executeRaw`INSERT INTO purchase_operations ("ownerId", "operationId", "requestId", kind, "resourceId", "requestHash", "responseSnapshot")
    VALUES (${owner}, ${randomUUID()}, ${randomUUID()}, 'PURCHASE_REGISTER', ${first.id}, ${randomBytes(32).toString("hex")}, ${JSON.stringify({ purchaseId: first.id, status: "REGISTERED", lines: 1 })}::jsonb)`;
  // F2c-7: only where its migration is applied (the rehearsals of older migrations seed before it).
  const [{ ready }] = await db.$queryRaw<{ ready: boolean }[]>`SELECT to_regclass('supplier_returns') IS NOT NULL AS ready`;
  const returned = ready ? await seedReturns(db, owner, first.id, itemId, marks) : 0n;
  return { supplierId, purchaseId: first.id, lineId: first.line, voidedId: second.id, debtId, paymentId: payment, debt: 32000n - returned, returned };
}

/**
 * F2c-7, through the repository: one unit given back with a refund and reversed (its four texts), and another on credit, in force, that pays
 * its purchase. Returns what the credit lowered of the debt.
 */
async function seedReturns(db: PrismaClient, owner: string, purchaseId: string, itemId: string, marks: PurchaseMarks) {
  const { makeSupplierReturnRepository } = await import("../repositories/supplier-returns.repository.js"), returns = makeSupplierReturnRepository(db as never);
  const keys = () => ({ operationId: randomUUID(), requestId: randomUUID() }), lines = [{ itemId, available: 1 }];
  type Saved = { supplierReturn: { id: string; version: number; amount: unknown } };
  const send = async (work: Promise<unknown>) => { const answer = await work as { result?: Saved } & Saved; return (answer.result ?? answer).supplierReturn; };
  const refund = await send(returns.register(owner, { ...keys(), purchaseId, lines, settlement: "REFUND", refund: { method: "OTHER", methodNote: marks.methodNote, reference: marks.reference }, reason: marks.reason }));
  await send(returns.reverse(owner, refund.id, { ...keys(), expectedVersion: refund.version, reason: marks.voidReason }));
  return BigInt(String((await send(returns.register(owner, { ...keys(), purchaseId, lines, settlement: "CREDIT", reason: marks.reason }))).amount));
}
