import assert from "node:assert/strict";
import test from "node:test";
import { allocate } from "./receivables";
import { oldestDebt, payableMovements, payableStatus, payOrder, type PayableDocument } from "./payables";
import { registerPurchaseSchema, supplierPaymentSchema } from "../schemas/purchase.schema";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute));
const doc = (id: string, since: string, dueDate: string | null, balance: bigint, minute = 0): PayableDocument =>
  ({ type: "PURCHASE", id, supplierId: "s", number: 1, since, dueDate, createdAt: at(minute), amount: balance, balance });

test("F2c-4: an abono pays by due date, then by day, then as registered; without a due date a debt counts from its own day", () => {
  const documents = [doc("tarde", "2026-10-01", "2026-12-30", 100n), doc("sin-fecha", "2026-11-01", null, 50n), doc("vence-antes", "2026-11-20", "2026-11-25", 30n), doc("mismo-dia", "2026-11-01", null, 10n, 5)];
  assert.deepEqual([...documents].sort(payOrder).map(d => d.id), ["sin-fecha", "mismo-dia", "vence-antes", "tarde"]);
  assert.deepEqual(allocate(75n, documents, payOrder).map(p => [p.document.id, p.amount]), [["sin-fecha", 50n], ["mismo-dia", 10n], ["vence-antes", 15n]]);
  assert.throws(() => allocate(191n, documents, payOrder), /ALLOCATION_EXCEEDS_DEBT/);
  assert.equal(oldestDebt(documents)!.id, "tarde", "«desde cuándo» is the oldest day, whatever its due date");
  assert.equal(oldestDebt([]), null);
});

test("F2c-4: only a debt with a due date can be overdue", () => {
  assert.equal(payableStatus(null, "2026-12-23").status, "NO_DUE_DATE");
  assert.deepEqual(payableStatus("2026-12-20", "2026-12-23"), { status: "OVERDUE", daysOverdue: 3, daysToDue: 0 });
  assert.equal(payableStatus("2026-12-23", "2026-12-23").status, "DUE_SOON");
});

test("F2c-4: the movements follow the order in which they were registered, never below 0, and end in what is owed", () => {
  const rows = payableMovements(
    [{ id: "p1", number: 1, purchasedOn: "2026-12-01", creditAmount: 100n, createdAt: at(1), voidedAt: null, voidedOn: null },
      { id: "p2", number: 2, purchasedOn: "2026-12-01", creditAmount: 0n, createdAt: at(2), voidedAt: null, voidedOn: null },
      { id: "p3", number: 3, purchasedOn: "2026-12-01", creditAmount: 40n, createdAt: at(6), voidedAt: at(7), voidedOn: "2026-12-01" }],
    [{ id: "d1", amount: 50n, createdOn: "2026-12-01", createdAt: at(3), voidedAt: null, voidedOn: null }],
    // An abono of an earlier day than the purchase it pays: it enters where it was written.
    [{ id: "a1", amount: 120n, paidOn: "2026-11-20", createdAt: at(4), reversesPaymentId: null }, { id: "r1", amount: 120n, paidOn: "2026-12-01", createdAt: at(5), reversesPaymentId: "a1" }]);
  assert.deepEqual(rows.map(r => [r.kind, r.amount, r.balance]), [["PURCHASE", 100n, 100n], ["OPENING_DEBT", 50n, 150n], ["PAYMENT", -120n, 30n], ["REVERSAL", 120n, 150n], ["PURCHASE", 40n, 190n], ["PURCHASE_VOIDED", -40n, 150n]]);
});

test("F2c-4: the payment of a purchase: cash as F2c-2 sends it, on credit, part and part; anything contradictory is refused", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const parse = (payment: object) => registerPurchaseSchema.safeParse({ operationId: id, requestId: id, supplierId: id, purchasedOn: "2026-12-01", payment, lines: [{ itemId: id, quantity: 1, unitCost: "10" }] }).success;
  assert.ok(parse({ method: "CASH" })); assert.ok(parse({ paidAmount: "0", creditAmount: "10", dueDate: "2026-12-30" })); assert.ok(parse({ method: "NEQUI", paidAmount: "4", creditAmount: "6" }));
  for (const bad of [{}, { paidAmount: "4" }, { creditAmount: "6" }, { method: "CASH", creditAmount: "6" }, { paidAmount: "4", creditAmount: "6" }, { method: "CASH", paidAmount: "0", creditAmount: "10" },
    { method: "CASH", dueDate: "2026-12-30" }, { method: "OTHER", paidAmount: "4", creditAmount: "6" }, { method: "CASH", paidAmount: 4, creditAmount: 6 }, { method: "CASH", balance: "1" }]) assert.ok(!parse(bad), JSON.stringify(bad));
  const pay = (body: object) => supplierPaymentSchema.safeParse({ operationId: id, requestId: id, amount: "10", method: "CASH", ...body }).success;
  assert.ok(pay({})); assert.ok(pay({ method: "OTHER", methodNote: "Bono", reference: "Entregado al mensajero" }));
  for (const bad of [{ amount: "0" }, { amount: "-1" }, { amount: "1.5" }, { method: "OTHER" }, { methodNote: "Bono" }, { purchaseId: id, openingDebtId: id }, { ownerId: id }]) assert.ok(!pay(bad), JSON.stringify(bad));
});
