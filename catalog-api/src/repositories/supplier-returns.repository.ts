import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma";
import { fail, lockSupplier, purchaseTransactions, type Tx } from "./purchase-core";
import { creditPayment, lockDocuments, openDocuments, sum, supplierCredit, undoPayment, writePayment } from "./payables.repository";
import { phonesInShop } from "./purchase-void";
import { lockUnits, moveUnit } from "./inventory-units";
import { averageCost, ENTRY_AMOUNT_MAX, purchaseLabel, roundHalfUp, supplierKey } from "../services/purchases";
import { averageAfterReturn, exitCosts, returnLabel, returnValue } from "../services/supplier-returns";
import { documentLabel, payOrder, type PayableDocument } from "../services/payables";
import { allocate } from "../services/receivables";
import { bogotaToday, fromDbDate, isAllowedExpenseDate, toDbDate } from "../services/expense-dates";
import { keepDraftsOnCostChange, lockDraftSales } from "../services/draft-cost";
import { refText } from "../services/receipt-ref";
import { previewReturnSchema, registerReturnSchema, returnListSchema, returnOptionsSchema, reverseReturnSchema } from "../schemas/purchase.schema";
import { authorIn } from "../config/business-context";

/**
 * F2c-7 (docs/purchases-contract.md, 23): goods given back to a supplier. Lock order of Agents.md: account money lock -> receipt -> sales in
 * draft -> supplier -> purchases -> opening debts -> supplier_returns -> items by id -> phones by id. The preview and the write share
 * `returnPlan`, so what the owner confirms is what is done. Nothing is edited: a return is only reversed, whole, with its compensating entries.
 */
const PAGE = 25;
type Asked = z.infer<typeof previewReturnSchema>;
type Place = "AVAILABLE" | "AT_SUPPLIER";

/** Units and pesos of the returns in force, per purchase line. */
async function returnedOf(tx: Tx, purchaseLineIds: string[]) {
  if (!purchaseLineIds.length) return new Map<string, { quantity: number; cost: bigint }>();
  const rows = await tx.supplierReturnLine.groupBy({ by: ["purchaseLineId"], where: { purchaseLineId: { in: purchaseLineIds }, supplierReturn: { status: "REGISTERED" } }, _sum: { quantity: true, costTotal: true } });
  return new Map(rows.map(row => [row.purchaseLineId!, { quantity: row._sum.quantity ?? 0, cost: row._sum.costTotal ?? 0n }]));
}
const itemSelect = { id: true, name: true, sku: true, stock: true, damagedStock: true, atSupplierStock: true, archivedAt: true, productId: true, product: { select: { kind: true, internalUse: true } },
  commercialTerms: { select: { referenceUnitCost: true, version: true } } } as const;

/** What this return would do now. It fails with the first rule it breaks. Reads only. */
async function returnPlan(tx: Tx, ownerId: string, asked: Asked) {
  const purchase = asked.purchaseId ? await tx.purchase.findFirst({ where: { id: asked.purchaseId, ownerId }, include: { lines: { include: { units: true } } } }) ?? fail("PURCHASE_NOT_FOUND") : null;
  if (purchase?.status === "VOIDED") fail("PURCHASE_ALREADY_VOIDED");
  const supplierId = purchase?.supplierId ?? asked.supplierId!;
  const supplier = await tx.supplier.findFirst({ where: { id: supplierId, ownerId }, select: { id: true, name: true } }) ?? fail("SUPPLIER_NOT_FOUND");
  const itemIds = asked.lines.map(line => line.itemId);
  const items = new Map((await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } }, select: itemSelect })).map(item => [item.id, item]));
  if (items.size !== itemIds.length) fail("VARIANT_NOT_FOUND", { itemIds: itemIds.filter(id => !items.has(id)) });
  const units = new Map((await tx.inventoryUnit.findMany({ where: { ownerId, id: { in: asked.lines.flatMap(line => line.unitIds ?? []) } },
    include: { purchaseLineUnits: { include: { line: { include: { purchase: { select: { id: true, number: true, status: true } } } } } } } })).map(unit => [unit.id, unit]));
  const returned = await returnedOf(tx, purchase?.lines.map(line => line.id) ?? []);
  const phones = await phonesInShop(tx, ownerId, itemIds.filter(id => items.get(id)!.product.kind === "UNIT"));

  const lines = asked.lines.map(line => {
    const item = items.get(line.itemId)!, isUnit = item.product.kind === "UNIT", cost = item.commercialTerms?.referenceUnitCost ?? null;
    const about = { itemId: item.id, itemName: item.name };
    if (item.archivedAt) fail("VARIANT_ARCHIVED", about);
    const bought = purchase?.lines.find(row => row.itemId === item.id) ?? null;
    if (purchase && !bought) fail("RETURN_LINE_NOT_FOUND", about);
    if (isUnit !== Boolean(line.unitIds)) fail(isUnit ? "RETURN_UNITS_REQUIRED" : "UNITS_NOT_ALLOWED", about);
    let leaving: { unitId: string; imei1: string; bucket: Place; cost: bigint }[] = [], available = line.available ?? 0, atSupplier = line.atSupplier ?? 0, value: bigint;
    if (isUnit) {
      // Bought by quantity and converted to phones after: which phones came in that purchase is not known.
      if (bought && !bought.units.length) fail("RETURN_VARIANT_CHANGED", about);
      leaving = line.unitIds!.map(id => {
        const unit = units.get(id), phone = { ...about, unitId: id, imei1: unit?.imei1 ?? null };
        if (!unit || unit.itemId !== item.id) return fail("RETURN_UNIT_NOT_FOUND", phone);
        if (unit.status !== "AT_SUPPLIER" && !(purchase && unit.status === "AVAILABLE")) fail(purchase ? "RETURN_STOCK_GONE" : "RETURN_NOT_AT_SUPPLIER", { ...phone, status: unit.status });
        const own = unit.purchaseLineUnits[0] ?? null;
        if (bought && own?.lineId !== bought.id) fail("RETURN_UNIT_NOT_FOUND", phone);
        // A phone registered in Compras goes back through its purchase: its supplier and its cost are there.
        if (!purchase && own) fail("RETURN_HAS_PURCHASE", { ...phone, purchaseId: own.line.purchase.id, label: purchaseLabel(own.line.purchase.number) });
        return { unitId: id, imei1: unit.imei1, bucket: unit.status as Place, cost: own?.landedUnitCost ?? unit.purchaseCost ?? cost ?? fail("RETURN_COST_REQUIRED", phone) };
      }).sort((a, b) => a.unitId < b.unitId ? -1 : 1);
      available = leaving.filter(unit => unit.bucket === "AVAILABLE").length; atSupplier = leaving.length - available;
      value = leaving.reduce((total, unit) => total + unit.cost, 0n);
    } else {
      const quantity = available + atSupplier;
      if (!purchase && available) fail("RETURN_NOT_AT_SUPPLIER", about);
      const before = bought ? returned.get(bought.id) ?? { quantity: 0, cost: 0n } : null;
      if (bought && quantity > bought.quantity - before!.quantity) fail("RETURN_EXCEEDS_PURCHASE", { ...about, left: bought.quantity - before!.quantity });
      if (available > item.stock || atSupplier > item.atSupplierStock) fail("RETURN_STOCK_GONE", { ...about, available: item.stock, atSupplier: item.atSupplierStock });
      value = bought ? returnValue(bought, before!, quantity) : (cost ?? fail("RETURN_COST_REQUIRED", about)) * BigInt(quantity);
    }
    const quantity = available + atSupplier, stock = isUnit ? phones.get(item.id) ?? 0 : item.stock + item.damagedStock + item.atSupplierStock;
    const after = averageAfterReturn(BigInt(stock), cost, { quantity: BigInt(quantity), landed: value },
      bought && { quantity: BigInt(bought.quantity), stockBefore: BigInt(bought.stockBefore), costBefore: bought.costBefore, costAfter: bought.costAfter });
    return { item, bought, leaving, available, atSupplier, quantity, value, stock, cost, after };
  });
  const value = lines.reduce((total, line) => total + line.value, 0n);
  if (value > ENTRY_AMOUNT_MAX) fail("AMOUNT_TOO_LARGE");
  const amount = asked.amount === undefined ? value : BigInt(asked.amount);
  if (amount > value) fail("RETURN_AMOUNT_EXCEEDS", { value: value.toString() });
  // The credit pays its own purchase first and then the oldest debts of the supplier; the rest stays in favour.
  const documents = await openDocuments(tx, ownerId, [supplierId]), debt = sum(documents);
  const order = (a: PayableDocument, b: PayableDocument) => Number(b.id === purchase?.id) - Number(a.id === purchase?.id) || payOrder(a, b);
  const applied = asked.settlement === "REFUND" ? 0n : amount < debt ? amount : debt;
  const parts = applied > 0n ? allocate(applied, documents, order) : [];
  const credit = await supplierCredit(tx, ownerId, supplierId);
  const revision = createHash("sha256").update(JSON.stringify([asked.settlement, String(amount), String(debt), String(credit), parts.map(part => [part.document.id, String(part.amount)]),
    lines.map(l => [l.item.id, l.available, l.atSupplier, l.leaving.map(unit => [unit.unitId, unit.bucket]), String(l.value), l.stock, String(l.cost), String(l.after.cost)])])).digest("hex");
  return { purchase, supplier, lines, value, amount, debt, applied, parts, credit, revision };
}

const returnInclude = {
  supplier: { select: { id: true, name: true, active: true } }, purchase: { select: { id: true, number: true } },
  lines: { orderBy: { position: "asc" }, include: { item: { select: { productId: true, product: { select: { internalUse: true } } } }, units: { orderBy: { position: "asc" }, include: { unit: { select: { imei1: true, status: true } } } } } },
  payments: { include: { allocations: { orderBy: { position: "asc" }, include: { purchase: { select: { number: true } } } } } },
} satisfies Prisma.SupplierReturnInclude;
async function returnDetail(tx: Tx, ownerId: string, id: string) {
  const r = await tx.supplierReturn.findFirst({ where: { id, ownerId }, include: returnInclude }) ?? fail("RETURN_NOT_FOUND");
  const applied = r.payments.reduce((total, payment) => total + payment.amount, 0n);
  return {
    id: r.id, number: r.number, label: returnLabel(r.number), status: r.status, returnedOn: fromDbDate(r.returnedOn), reason: r.reason, supplier: r.supplier,
    purchase: r.purchase && { id: r.purchase.id, label: purchaseLabel(r.purchase.number) }, settlement: r.settlement, value: r.value, amount: r.amount,
    refundMethod: r.refundMethod, refundMethodNote: r.refundMethodNote, refundReference: r.refundReference,
    /** What this return paid of the debt when it was registered, and what it left in favour. */
    applied: { total: applied, documents: r.payments.flatMap(payment => payment.allocations.map(a => ({ type: a.purchaseId ? "PURCHASE" as const : "OPENING_DEBT" as const, id: a.purchaseId ?? a.openingDebtId!,
      label: documentLabel(a.purchaseId ? "PURCHASE" : "OPENING_DEBT", a.purchase?.number ?? null), amount: a.amount }))) },
    toCredit: r.settlement === "CREDIT" ? r.amount - applied : 0n,
    reversedAt: r.reversedAt?.toISOString() ?? null, reversalReason: r.reversalReason, version: r.version, createdAt: r.createdAt.toISOString(),
    lines: r.lines.map(line => ({ id: line.id, itemId: line.itemId, productId: line.item.productId, part: line.item.product.internalUse, itemName: line.itemNameSnapshot, sku: line.skuSnapshot, quantity: line.quantity,
      available: line.availableQuantity, atSupplier: line.supplierQuantity, costTotal: line.costTotal, stockBefore: line.stockBefore, stockAfter: line.stockBefore - line.quantity, costBefore: line.costBefore, costAfter: line.costAfter,
      outcome: line.costOutcome, units: line.units.map(row => ({ unitId: row.unitId, imei1: row.unit.imei1, status: row.unit.status, cost: row.landedUnitCost })) })),
  };
}

export function makeSupplierReturnRepository(database = prisma) {
  const { mutation, read } = purchaseTransactions(database);
  type Answer = { supplierReturn: Awaited<ReturnType<typeof returnDetail>> };
  const ref = (result: Answer) => ({ resourceId: result.supplierReturn.id, returnId: result.supplierReturn.id, number: result.supplierReturn.number, status: result.supplierReturn.status, lines: result.supplierReturn.lines.length });
  const replay = (ownerId: string) => async (tx: Tx, stored: Record<string, unknown>): Promise<Answer> => ({ supplierReturn: await returnDetail(tx, ownerId, refText(stored as never, "returnId")) });
  const lockItems = (tx: Tx, ownerId: string, ids: string[]) => tx.$queryRaw(Prisma.sql`SELECT id FROM inventory_items WHERE "userId" = ${ownerId} AND id IN (${Prisma.join([...ids].sort())}) ORDER BY id FOR UPDATE`);
  /** Only the cost changes: the sales in draft take the new one and keep their price. */
  async function saveCost(tx: Tx, drafts: string[], item: { id: string; commercialTerms: { referenceUnitCost: bigint | null; version: number } | null }, cost: bigint | null) {
    if (!item.commercialTerms || item.commercialTerms.referenceUnitCost === cost) return;
    const saved = await tx.itemCommercialTerms.update({ where: { itemId: item.id }, data: { referenceUnitCost: cost } });
    await keepDraftsOnCostChange(tx, drafts, item.id, item.commercialTerms.version, saved.version, cost);
  }

  return {
    preview(ownerId: string, raw: unknown) {
      const input = previewReturnSchema.parse(raw);
      return read(ownerId, async tx => {
        const plan = await returnPlan(tx, ownerId, input);
        return { supplier: plan.supplier, settlement: input.settlement, value: plan.value, amount: plan.amount, revision: plan.revision, debtBefore: plan.debt, debtAfter: plan.debt - plan.applied,
          applied: { total: plan.applied, documents: plan.parts.map(part => ({ type: part.document.type, id: part.document.id, label: documentLabel(part.document.type, part.document.number), amount: part.amount })) },
          toCredit: input.settlement === "CREDIT" ? plan.amount - plan.applied : 0n, creditBefore: plan.credit,
          lines: plan.lines.map(l => ({ itemId: l.item.id, itemName: l.item.name, quantity: l.quantity, available: l.available, atSupplier: l.atSupplier, value: l.value, stockBefore: l.stock, stockAfter: l.stock - l.quantity,
            costBefore: l.cost, costAfter: l.after.cost, outcome: l.after.outcome, units: l.leaving.map(unit => ({ unitId: unit.unitId, imei1: unit.imei1, cost: unit.cost })) })) };
      });
    },

    register(ownerId: string, raw: unknown) {
      const input = registerReturnSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_RETURN", input.purchaseId ?? input.supplierId!, {}, async tx => {
        const today = bogotaToday(), returnedOn = input.returnedOn ?? today;
        const found = input.purchaseId ? await tx.purchase.findFirst({ where: { id: input.purchaseId, ownerId }, select: { supplierId: true, purchasedOn: true } }) ?? fail("PURCHASE_NOT_FOUND") : null;
        if (!isAllowedExpenseDate(returnedOn) || (found && returnedOn < fromDbDate(found.purchasedOn))) fail("INVALID_RETURN_DATE");
        const itemIds = input.lines.map(line => line.itemId), supplierId = found?.supplierId ?? input.supplierId!;
        const drafts = await lockDraftSales(tx, ownerId, itemIds);
        await lockSupplier(tx, ownerId, supplierId);
        await lockDocuments(tx, ownerId, [...await openDocuments(tx, ownerId, [supplierId]), ...(input.purchaseId ? [{ type: "PURCHASE" as const, id: input.purchaseId }] : [])]);
        await lockItems(tx, ownerId, itemIds);
        const units = await lockUnits(tx, ownerId, input.lines.flatMap(line => line.unitIds ?? []));
        const { settlement, purchaseId, lines: asked, amount: askedAmount } = input;
        const plan = await returnPlan(tx, ownerId, { settlement, lines: asked, purchaseId, supplierId: purchaseId ? undefined : supplierId, amount: askedAmount });
        if (input.expectedRevision !== undefined && input.expectedRevision !== plan.revision) fail("RETURN_PREVIEW_CHANGED");

        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`SELECT coalesce(max(number), 0)::int + 1 AS next FROM supplier_returns WHERE "ownerId" = ${ownerId}`;
        const id = randomUUID(), label = returnLabel(next), reason = `Devolución al proveedor ${label}`, refund = settlement === "REFUND" && plan.amount > 0n ? input.refund! : null;
        await tx.supplierReturn.create({ data: { id, ownerId, number: next, supplierId, purchaseId: purchaseId ?? null, returnedOn: toDbDate(returnedOn), reason: input.reason, settlement, value: plan.value, amount: plan.amount,
          refundMethod: refund?.method ?? null, refundMethodNote: refund?.methodNote ?? null, refundReference: refund?.reference ?? null, operationId: input.operationId, actorUserId: authorIn(ownerId), createdAt: new Date() } });
        for (const [position, line] of plan.lines.entries()) {
          const { item } = line, lineId = randomUUID(), left = { AVAILABLE: item.stock, AT_SUPPLIER: item.atSupplierStock };
          await tx.supplierReturnLine.create({ data: { id: lineId, ownerId, returnId: id, purchaseId: purchaseId ?? null, purchaseLineId: line.bought?.id ?? null, position, itemId: item.id, itemNameSnapshot: item.name, skuSnapshot: item.sku,
            quantity: line.quantity, availableQuantity: line.available, supplierQuantity: line.atSupplier, costTotal: line.value, stockBefore: line.stock, costBefore: line.cost, costAfter: line.after.cost, costOutcome: line.after.outcome } });
          const exit = async (bucket: Place, quantity: number, costTotal: bigint, unitId: string | null) => {
            const previous = left[bucket]; left[bucket] -= quantity;
            await tx.inventoryMovement.create({ data: { itemId: item.id, key: `${input.operationId}:${unitId ?? `${position}:${bucket}`}`, type: "OUT", quantity, previousStock: previous, resultingStock: left[bucket], delta: -quantity,
              reason, actorUserId: authorIn(ownerId), origin: "SUPPLIER_RETURN", bucket, supplierReturnId: id, supplierReturnLineId: lineId, unitId, unitCost: roundHalfUp(costTotal, BigInt(quantity)), costTotal } });
          };
          if (line.leaving.length) for (const [index, unit] of line.leaving.entries()) {
            await tx.supplierReturnUnit.create({ data: { lineId, unitId: unit.unitId, ownerId, itemId: item.id, position: index, bucket: unit.bucket, landedUnitCost: unit.cost } });
            await moveUnit(tx, ownerId, units.get(unit.unitId)!, "WRITTEN_OFF", { action: "SUPPLIER_RETURNED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
            await exit(unit.bucket, 1, unit.cost, unit.unitId);
          } else {
            const costs = exitCosts(line.value, line.available, line.atSupplier);
            if (line.available) await exit("AVAILABLE", line.available, costs.AVAILABLE, null);
            if (line.atSupplier) await exit("AT_SUPPLIER", line.atSupplier, costs.AT_SUPPLIER, null);
          }
          await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: left.AVAILABLE, atSupplierStock: left.AT_SUPPLIER, stockVersion: { increment: 1 } } });
          await saveCost(tx, drafts, item, line.after.cost);
        }
        // All of the credit enters the account with the supplier; what pays debts leaves it at once, as an abono without money.
        if (settlement === "CREDIT" && plan.amount > 0n) {
          await tx.supplierCreditEntry.create({ data: { ownerId, supplierId, kind: "RETURN", amount: plan.amount, returnId: id, createdAt: new Date() } });
          if (plan.applied > 0n) await writePayment(tx, ownerId, supplierId, { ...creditPayment({ amount: plan.applied, note: `Devolución ${label}`, operationId: input.operationId, paidOn: today }), supplierReturnId: id }, plan.parts);
        }
        return { supplierReturn: await returnDetail(tx, ownerId, id) };
      }, ref, replay(ownerId));
    },

    /** Undoes a return whole, once and with a reason: everything enters again where it was, at the cost it left with. */
    reverse(ownerId: string, id: string, raw: unknown) {
      const input = reverseReturnSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_RETURN_REVERSAL", id, {}, async tx => {
        const found = await tx.supplierReturn.findFirst({ where: { id, ownerId }, select: { supplierId: true, purchaseId: true, lines: { select: { itemId: true, units: { select: { unitId: true } } } } } }) ?? fail("RETURN_NOT_FOUND");
        const itemIds = found.lines.map(line => line.itemId), { supplierId } = found;
        const drafts = await lockDraftSales(tx, ownerId, itemIds);
        await lockSupplier(tx, ownerId, supplierId);
        const payment = await tx.supplierPayment.findFirst({ where: { ownerId, supplierReturnId: id, reversedBy: { none: {} } }, include: { allocations: { orderBy: { position: "asc" } } } });
        await lockDocuments(tx, ownerId, [...(found.purchaseId ? [{ type: "PURCHASE" as const, id: found.purchaseId }] : []),
          ...(payment?.allocations ?? []).map(a => ({ type: a.purchaseId ? "PURCHASE" as const : "OPENING_DEBT" as const, id: a.purchaseId ?? a.openingDebtId! }))]);
        await tx.$queryRaw`SELECT id FROM supplier_returns WHERE id = ${id} AND "ownerId" = ${ownerId} FOR UPDATE`;
        await lockItems(tx, ownerId, itemIds);
        const units = await lockUnits(tx, ownerId, found.lines.flatMap(line => line.units.map(row => row.unitId)));
        const r = await tx.supplierReturn.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" }, include: { units: { orderBy: { position: "asc" } } } } } });
        if (r.status === "REVERSED") fail("RETURN_ALREADY_REVERSED");
        if (r.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        const items = new Map((await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } }, select: itemSelect })).map(item => [item.id, item]));
        const freed = new Set((await tx.inventoryUnit.findMany({ where: { ownerId, id: { in: [...units.keys()] }, identityReleasedAt: { not: null } }, select: { id: true } })).map(unit => unit.id));
        for (const line of r.lines) {
          const item = items.get(line.itemId)!, about = { itemId: item.id, itemName: item.name };
          if (item.archivedAt) fail("VARIANT_ARCHIVED", about);
          // F2c-8: its IMEI entered again as another phone: this one cannot come back.
          const taken = line.units.map(row => units.get(row.unitId)!).find(unit => freed.has(unit.id)); if (taken) fail("RETURN_IMEI_REUSED", { ...about, imei: taken.imei1 });
          if ((item.product.kind === "UNIT") !== line.units.length > 0) fail("RETURN_VARIANT_CHANGED", about);
          if (Math.max(item.stock + line.availableQuantity, item.atSupplierStock + line.supplierQuantity) > 2147483647) fail("BUCKET_LIMIT", about);
        }
        // Its credit must still be there: what it paid comes back, and the rest cannot have been used in another debt.
        if (r.settlement === "CREDIT" && r.amount > 0n) {
          const back = await supplierCredit(tx, ownerId, supplierId) + (payment?.amount ?? 0n);
          if (back < r.amount) fail("RETURN_CREDIT_USED", { supplierId, missing: (r.amount - back).toString() });
        }
        const label = returnLabel(r.number), reason = `Reversión de la devolución ${label}`;
        await tx.supplierReturn.update({ where: { id }, data: { status: "REVERSED", reversedAt: new Date(), reversalReason: input.reason, reversalOperationId: input.operationId } });
        if (payment) await undoPayment(tx, payment, reason, input.operationId);
        if (r.settlement === "CREDIT" && r.amount > 0n) await tx.supplierCreditEntry.create({ data: { ownerId, supplierId, kind: "RETURN_REVERSED", amount: -r.amount, returnId: id, createdAt: new Date() } });
        const phones = await phonesInShop(tx, ownerId, itemIds.filter(itemId => items.get(itemId)!.product.kind === "UNIT"));
        for (const line of r.lines) {
          const item = items.get(line.itemId)!, now = { AVAILABLE: item.stock, AT_SUPPLIER: item.atSupplierStock }, cost = item.commercialTerms?.referenceUnitCost ?? null;
          const stock = line.units.length ? phones.get(item.id) ?? 0 : item.stock + item.damagedStock + item.atSupplierStock;
          // Exactly as the return left it: the cost of before comes back. Otherwise it is an entry like any other, averaged at the cost it left with.
          const costAfter = stock === line.stockBefore - line.quantity && cost === line.costAfter ? line.costBefore : averageCost(BigInt(stock), cost, line.costTotal, BigInt(line.quantity));
          const enter = async (bucket: Place, quantity: number, costTotal: bigint, unitId: string | null) => {
            const previous = now[bucket]; now[bucket] += quantity;
            await tx.inventoryMovement.create({ data: { itemId: item.id, key: `${input.operationId}:${unitId ?? `${line.position}:${bucket}`}`, type: "IN", quantity, previousStock: previous, resultingStock: now[bucket], delta: quantity, reason,
              actorUserId: authorIn(ownerId), origin: "SUPPLIER_RETURN", bucket, supplierReturnId: id, supplierReturnLineId: line.id, unitId, unitCost: roundHalfUp(costTotal, BigInt(quantity)), costTotal, ...(costAfter === null ? {} : { costBefore: cost, costAfter }) } });
          };
          if (line.units.length) for (const row of line.units) {
            await moveUnit(tx, ownerId, units.get(row.unitId)!, row.bucket as Place, { action: "SUPPLIER_RETURN_REVERSED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
            await enter(row.bucket as Place, 1, row.landedUnitCost, row.unitId);
          } else {
            const costs = exitCosts(line.costTotal, line.availableQuantity, line.supplierQuantity);
            if (line.availableQuantity) await enter("AVAILABLE", line.availableQuantity, costs.AVAILABLE, null);
            if (line.supplierQuantity) await enter("AT_SUPPLIER", line.supplierQuantity, costs.AT_SUPPLIER, null);
          }
          await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: now.AVAILABLE, atSupplierStock: now.AT_SUPPLIER, stockVersion: { increment: 1 } } });
          await saveCost(tx, drafts, item, costAfter);
        }
        return { supplierReturn: await returnDetail(tx, ownerId, id) };
      }, ref, replay(ownerId));
    },

    get: (ownerId: string, id: string) => read(ownerId, tx => returnDetail(tx, ownerId, id)),
    list(ownerId: string, raw: unknown) {
      const query = returnListSchema.parse(raw);
      return read(ownerId, async tx => {
        const rows = await tx.supplierReturn.findMany({ where: { ownerId, ...(query.supplierId ? { supplierId: query.supplierId } : {}), ...(query.purchaseId ? { purchaseId: query.purchaseId } : {}) }, orderBy: { number: "desc" },
          skip: (query.page - 1) * PAGE, take: PAGE + 1, include: { supplier: { select: { id: true, name: true } }, purchase: { select: { id: true, number: true } }, lines: { select: { quantity: true } } } });
        return { items: rows.slice(0, PAGE).map(r => ({ id: r.id, label: returnLabel(r.number), status: r.status, returnedOn: fromDbDate(r.returnedOn), supplier: r.supplier, purchase: r.purchase && { id: r.purchase.id, label: purchaseLabel(r.purchase.number) },
          settlement: r.settlement, value: r.value, amount: r.amount, units: r.lines.reduce((total, line) => total + line.quantity, 0) })), page: query.page, hasMore: rows.length > PAGE };
      });
    },

    /** What can be returned: of a purchase, or of a variant that is at the supplier (which purchase each phone came in, or the purchases of it). */
    options(ownerId: string, raw: unknown) {
      const query = returnOptionsSchema.parse(raw);
      return read(ownerId, async tx => {
        if (query.purchaseId) {
          const p = await tx.purchase.findFirst({ where: { id: query.purchaseId, ownerId }, include: { supplier: { select: { id: true, name: true } }, lines: { orderBy: { position: "asc" }, include: { item: { select: itemSelect },
            units: { orderBy: { position: "asc" }, include: { unit: { select: { id: true, imei1: true, status: true } } } } } } } }) ?? fail("PURCHASE_NOT_FOUND");
          const returned = await returnedOf(tx, p.lines.map(line => line.id)), documents = await openDocuments(tx, ownerId, [p.supplierId]);
          return { purchase: { id: p.id, label: purchaseLabel(p.number), status: p.status, purchasedOn: fromDbDate(p.purchasedOn), balance: documents.find(d => d.id === p.id)?.balance ?? 0n }, supplier: p.supplier, debt: sum(documents), credit: await supplierCredit(tx, ownerId, p.supplierId),
            lines: p.lines.map(line => { const left = line.quantity - (returned.get(line.id)?.quantity ?? 0), isUnit = line.units.length > 0;
              const can = (stock: number) => !line.item.archivedAt && line.item.product.kind === "QUANTITY" ? Math.min(stock, left) : 0;
              return { itemId: line.itemId, itemName: line.itemNameSnapshot, sku: line.skuSnapshot, kind: isUnit ? "UNIT" as const : "QUANTITY" as const, quantity: line.quantity, returned: line.quantity - left, left, damaged: line.item.damagedStock,
                available: can(line.item.stock), atSupplier: can(line.item.atSupplierStock), landedUnitCost: roundHalfUp(line.landedTotal, BigInt(line.quantity)),
                units: line.units.map(row => ({ unitId: row.unitId, imei1: row.unit.imei1, status: row.unit.status, cost: row.landedUnitCost, returnable: row.unit.status === "AVAILABLE" || row.unit.status === "AT_SUPPLIER" })) }; }) };
        }
        const item = await tx.inventoryItem.findFirst({ where: { id: query.itemId!, userId: ownerId }, select: itemSelect }) ?? fail("VARIANT_NOT_FOUND");
        const units = await tx.inventoryUnit.findMany({ where: { ownerId, itemId: item.id, status: "AT_SUPPLIER" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200,
          include: { purchaseLineUnits: { include: { line: { include: { purchase: { select: { id: true, number: true } } } } } } } });
        const lines = item.product.kind === "UNIT" ? [] : await tx.purchaseLine.findMany({ where: { ownerId, itemId: item.id, purchase: { status: "REGISTERED" } }, orderBy: [{ purchasedOn: "desc" }, { purchase: { number: "desc" } }], take: 50,
          include: { purchase: { select: { id: true, number: true, supplier: { select: { id: true, name: true } } } } } });
        const returned = await returnedOf(tx, lines.map(line => line.id));
        // To whom it was last sent: the registered supplier chosen then, or the one with that name.
        const sent = await tx.inventoryMovement.findFirst({ where: { itemId: item.id, bucket: "AT_SUPPLIER", origin: "MANUAL", delta: { gt: 0 }, supplierName: { not: null } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { supplierId: true, supplierName: true } });
        const last = sent && await tx.supplier.findFirst({ where: { ownerId, ...(sent.supplierId ? { id: sent.supplierId } : { normalizedKey: supplierKey(sent.supplierName!) }) }, select: { id: true, name: true } });
        return { item: { itemId: item.id, itemName: item.name, sku: item.sku, kind: item.product.kind, atSupplier: item.atSupplierStock, unitCost: item.commercialTerms?.referenceUnitCost ?? null }, lastSupplier: last,
          units: units.map(unit => { const own = unit.purchaseLineUnits[0]; return { unitId: unit.id, imei1: unit.imei1, cost: own?.landedUnitCost ?? unit.purchaseCost ?? item.commercialTerms?.referenceUnitCost ?? null,
            purchase: own ? { id: own.line.purchase.id, label: purchaseLabel(own.line.purchase.number) } : null }; }),
          purchases: lines.map(line => ({ id: line.purchase.id, label: purchaseLabel(line.purchase.number), purchasedOn: fromDbDate(line.purchasedOn), supplier: line.purchase.supplier, left: line.quantity - (returned.get(line.id)?.quantity ?? 0) })).filter(row => row.left > 0) };
      });
    },
  };
}
export type SupplierReturnRepository = ReturnType<typeof makeSupplierReturnRepository>;
