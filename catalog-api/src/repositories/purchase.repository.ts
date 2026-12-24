import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { fail, lockSupplier, purchaseCommandHash, PurchaseError, purchaseTransactions, type SupplierRow, type Tx } from "./purchase-core";
import { creditPayment, purchaseBalances, supplierCredit, writePayment } from "./payables.repository";
import { returnLabel } from "../services/supplier-returns";
import { identifierTaken, insertUnit } from "./inventory-units";
import { phonesInShop, voidedLine, voidPreview, voidPurchase } from "./purchase-void";
import { refText } from "../services/receipt-ref";
import { bogotaToday, isAllowedExpenseDate, toDbDate, fromDbDate } from "../services/expense-dates";
import { repeatedIdentifier } from "../services/inventory-units";
import { averageCost, purchaseLabel, roundHalfUp, shareFreight, supplierKey, supplierName, unitCosts } from "../services/purchases";
import { keepDraftsOnCostChange, lockDraftSales } from "../services/draft-cost";
import {
  createSupplierSchema, purchaseListSchema, PURCHASE_AMOUNT_MAX, registerPurchaseSchema, supplierListSchema, supplierStateSchema, updateSupplierSchema, voidPurchaseSchema,
} from "../schemas/purchase.schema";
import type { z } from "zod";
import { authorIn } from "../config/business-context";

/**
 * Compras F2c-2 (docs/purchases-contract.md): suppliers and purchases, paid in cash, on credit or part and part (F2c-4; what is owed and
 * its payments: payables.repository.ts). Every write is one transaction in the order of Agents.md:
 * account money lock -> (identity lock, when phones with IMEI enter) -> receipt of purchase_operations -> sales in draft of the bought
 * variants (draft-cost.ts) -> supplier -> purchase -> inventory items by id -> units. The receipt keeps ids, states and counts only (S-2).
 */
export { PurchaseError, purchaseCommandHash };
const PAGE = 25;
const INT_MAX = 2147483647;

const supplierView = (s: SupplierRow, figures?: { purchases: number; lastPurchasedOn: string | null }) => ({
  id: s.id, name: s.name, phone: s.phone, note: s.note, active: s.active, version: s.version, createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
  ...(figures ?? {}),
});

export function makePurchaseRepository(database = prisma) {
  const { mutation, read } = purchaseTransactions(database);

  // ---- Suppliers (contract 4.1, 6.10) ----
  async function supplierFigures(tx: Tx, ownerId: string, ids: string[]) {
    if (!ids.length) return new Map<string, { purchases: number; lastPurchasedOn: string | null }>();
    const rows = await tx.$queryRaw<{ supplierId: string; purchases: number; last: Date | null }[]>(Prisma.sql`
      SELECT "supplierId", count(*)::int AS purchases, max("purchasedOn") AS last FROM purchases
       WHERE "ownerId" = ${ownerId} AND status = 'REGISTERED' AND "supplierId" IN (${Prisma.join(ids)}) GROUP BY "supplierId"`);
    const figures = new Map(rows.map(row => [row.supplierId, { purchases: row.purchases, lastPurchasedOn: row.last ? fromDbDate(row.last) : null }]));
    return new Map(ids.map(id => [id, figures.get(id) ?? { purchases: 0, lastPurchasedOn: null }]));
  }
  async function supplierDetail(tx: Tx, ownerId: string, id: string) {
    const supplier = await tx.supplier.findFirst({ where: { id, ownerId } });
    if (!supplier) fail("SUPPLIER_NOT_FOUND");
    return supplierView(supplier!, (await supplierFigures(tx, ownerId, [id])).get(id));
  }
  async function nameFree(tx: Tx, ownerId: string, name: string, exceptId?: string) {
    const taken = await tx.supplier.findFirst({ where: { ownerId, normalizedKey: supplierKey(name), ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true, active: true } });
    if (taken) fail("SUPPLIER_DUPLICATE", { supplierId: taken.id, active: taken.active });
  }
  const supplierRef = (result: { supplier: { id: string; version: number } }) => ({ resourceId: result.supplier.id, supplierId: result.supplier.id, version: result.supplier.version });
  const supplierReplay = (ownerId: string) => async (tx: Tx, ref: Record<string, unknown>) => ({ supplier: await supplierDetail(tx, ownerId, refText(ref as never, "supplierId")) });

  // ---- Purchases (contract 4.3 to 4.5, 6.1 to 6.4, 6.7, 6.8) ----
  async function purchaseDetail(tx: Tx, ownerId: string, id: string) {
    const purchase = await tx.purchase.findFirst({ where: { id, ownerId }, include: {
      supplier: { select: { id: true, name: true, active: true } },
      lines: { orderBy: { position: "asc" }, include: { item: { select: { productId: true, product: { select: { internalUse: true } } } }, units: { orderBy: { position: "asc" }, include: { unit: { select: { id: true, imei1: true, imei2: true, serial: true, status: true } } } } } },
    } });
    if (!purchase) fail("PURCHASE_NOT_FOUND");
    const p = purchase!;
    const balance = (await purchaseBalances(tx, ownerId, [p.id])).get(p.id) ?? 0n;
    // F2c-7: what the credit in favour paid of it, and its returns.
    const credited = (await tx.supplierPaymentAllocation.aggregate({ where: { ownerId, purchaseId: p.id, payment: { fromCredit: true } }, _sum: { amount: true } }))._sum.amount ?? 0n;
    const returns = await tx.supplierReturn.findMany({ where: { ownerId, purchaseId: p.id }, orderBy: { number: "asc" }, include: { lines: { select: { purchaseLineId: true, quantity: true } } } });
    const returned = (lineId: string) => returns.filter(r => r.status === "REGISTERED").flatMap(r => r.lines).filter(l => l.purchaseLineId === lineId).reduce((total, l) => total + l.quantity, 0);
    return {
      id: p.id, number: p.number, label: purchaseLabel(p.number), status: p.status, purchasedOn: fromDbDate(p.purchasedOn),
      supplier: { id: p.supplier.id, name: p.supplier.name, active: p.supplier.active }, supplierNameSnapshot: p.supplierNameSnapshot,
      invoiceReference: p.invoiceReference, note: p.note, subtotal: p.subtotal, freight: p.freight, total: p.total,
      paidAmount: p.paidAmount, paidMethod: p.paidMethod, paidMethodNote: p.paidMethodNote, creditAmount: p.creditAmount, dueDate: p.dueDate ? fromDbDate(p.dueDate) : null,
      /** F2c-4: what is still owed of its credit; 0 when it is paid, was in cash or is voided. */ balance, /** F2c-7 */ paidWithCredit: credited,
      returns: returns.map(r => ({ id: r.id, label: returnLabel(r.number), status: r.status, settlement: r.settlement, value: r.value, amount: r.amount, returnedOn: fromDbDate(r.returnedOn), units: r.lines.reduce((total, l) => total + l.quantity, 0) })),
      voidedAt: p.voidedAt?.toISOString() ?? null, voidReason: p.voidReason, version: p.version, createdAt: p.createdAt.toISOString(),
      lines: p.lines.map(line => ({
        id: line.id, position: line.position, itemId: line.itemId, /** F2c-6: for the link to its ficha. */ productId: line.item.productId, part: line.item.product.internalUse, itemName: line.itemNameSnapshot, sku: line.skuSnapshot, quantity: line.quantity, returned: returned(line.id),
        unitCost: line.unitCost, lineValue: line.lineValue, freightShare: line.freightShare, landedTotal: line.landedTotal, landedUnitCost: roundHalfUp(line.landedTotal, BigInt(line.quantity)),
        stockBefore: line.stockBefore, costBefore: line.costBefore, costAfter: line.costAfter, newSalePrice: line.newSalePrice,
        /** F2c-5: what voiding the purchase did to this line; null while it is registered. */ voided: voidedLine(line),
        units: line.units.map(row => ({ unitId: row.unitId, position: row.position, landedUnitCost: row.landedUnitCost, imei1: row.unit.imei1, imei2: row.unit.imei2, serial: row.unit.serial, status: row.unit.status })),
      })),
    };
  }
  const purchaseRef = (result: { purchase: { id: string; number: number; status: string; lines: unknown[] } }) =>
    ({ resourceId: result.purchase.id, purchaseId: result.purchase.id, number: result.purchase.number, status: result.purchase.status, lines: result.purchase.lines.length });

  return {
    async listSuppliers(ownerId: string, raw: unknown) {
      const query = supplierListSchema.parse(raw);
      return read(ownerId, async tx => {
        const where: Prisma.SupplierWhereInput = { ownerId, ...(query.status === "all" ? {} : { active: query.status === "active" }),
          ...(query.q ? { OR: [{ normalizedKey: { contains: supplierKey(query.q) } }, ...(/\d{3,}/.test(query.q) ? [{ phone: { contains: query.q.replace(/\D/g, "") } }] : [])] } : {}) };
        const rows = await tx.supplier.findMany({ where, orderBy: [{ normalizedKey: "asc" }, { id: "asc" }], skip: (query.page - 1) * 50, take: 51 });
        const figures = await supplierFigures(tx, ownerId, rows.slice(0, 50).map(row => row.id));
        return { items: rows.slice(0, 50).map(row => supplierView(row, figures.get(row.id))), page: query.page, hasMore: rows.length > 50 };
      });
    },
    getSupplier: (ownerId: string, id: string) => read(ownerId, tx => supplierDetail(tx, ownerId, id)),
    createSupplier(ownerId: string, raw: unknown) {
      const input = createSupplierSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_CREATE", ownerId, {}, async tx => {
        const name = supplierName(input.name);
        await nameFree(tx, ownerId, name);
        const supplier = await tx.supplier.create({ data: { ownerId, name, normalizedKey: supplierKey(name), phone: input.phone ?? null, note: input.note ?? null } });
        return { supplier: await supplierDetail(tx, ownerId, supplier.id) };
      }, supplierRef, supplierReplay(ownerId));
    },
    updateSupplier(ownerId: string, id: string, raw: unknown) {
      const input = updateSupplierSchema.parse(raw);
      return mutation(ownerId, input, "SUPPLIER_UPDATE", id, {}, async tx => {
        const current = await lockSupplier(tx, ownerId, id);
        if (current.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        const name = input.name === undefined ? current.name : supplierName(input.name);
        if (input.name !== undefined) await nameFree(tx, ownerId, name, id);
        await tx.supplier.update({ where: { id }, data: { name, normalizedKey: supplierKey(name), ...(input.phone !== undefined ? { phone: input.phone } : {}), ...(input.note !== undefined ? { note: input.note } : {}), version: { increment: 1 } } });
        return { supplier: await supplierDetail(tx, ownerId, id) };
      }, supplierRef, supplierReplay(ownerId));
    },
    /** Inactive: no new purchases (SUPPLIER_INACTIVE); its history and, from F2c-4, its debt and payments stay (contract 6.10). */
    setSupplierActive(ownerId: string, id: string, active: boolean, raw: unknown) {
      const input = supplierStateSchema.parse(raw);
      return mutation(ownerId, input, active ? "SUPPLIER_REACTIVATE" : "SUPPLIER_DEACTIVATE", id, {}, async tx => {
        const current = await lockSupplier(tx, ownerId, id);
        if (current.version !== input.expectedVersion) fail("VERSION_CONFLICT");
        if (current.active === active) fail("INVALID_SUPPLIER_TRANSITION", { active });
        await tx.supplier.update({ where: { id }, data: { active, version: { increment: 1 } } });
        return { supplier: await supplierDetail(tx, ownerId, id) };
      }, supplierRef, supplierReplay(ownerId));
    },

    /**
     * Registers a purchase (F2c-2): number, freight shared by value, an entry with its cost per line (one per phone), the weighted
     * average of each variant with its cost before and after, the phones with their own cost and supplier ↔ variant. The total is paid
     * with the chosen method or, since F2c-4, all or part of it stays on credit (contract 6.4): the debt is derived from creditAmount.
     */
    registerPurchase(ownerId: string, raw: unknown) {
      const input = registerPurchaseSchema.parse(raw);
      // Contract 4.4: one line per variant; the same variant twice is summed in one line.
      const repeatedItems = input.lines.map(line => line.itemId).filter((itemId, index, all) => all.indexOf(itemId) !== index);
      if (repeatedItems.length) fail("DUPLICATE_ITEM", { itemIds: [...new Set(repeatedItems)] });
      const units = input.lines.flatMap(line => line.units ?? []);
      return mutation(ownerId, input, "PURCHASE_REGISTER", input.supplierId, { identity: units.length > 0 }, async tx => {
        if (!isAllowedExpenseDate(input.purchasedOn)) fail("INVALID_PURCHASE_DATE");
        const itemIds = input.lines.map(line => line.itemId).sort();
        const drafts = await lockDraftSales(tx, ownerId, itemIds);
        const supplier = await lockSupplier(tx, ownerId, input.supplierId);
        if (!supplier.active) fail("SUPPLIER_INACTIVE");
        const locked = await tx.$queryRaw<{ id: string; stock: number; damagedStock: number; atSupplierStock: number }[]>(Prisma.sql`
          SELECT id, stock, "damagedStock", "atSupplierStock" FROM inventory_items WHERE "userId" = ${ownerId} AND id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`);
        if (locked.length !== itemIds.length) fail("VARIANT_NOT_FOUND", { itemIds: itemIds.filter(id => !locked.some(row => row.id === id)) });
        const items = new Map((await tx.inventoryItem.findMany({ where: { userId: ownerId, id: { in: itemIds } },
          include: { commercialTerms: true, product: { select: { kind: true, status: true, internalUse: true } } } })).map(item => [item.id, item]));
        const stock = new Map(locked.map(row => [row.id, row]));
        const byLine = (test: (line: (typeof input.lines)[number], item: NonNullable<ReturnType<typeof items.get>>) => boolean) =>
          input.lines.filter(line => test(line, items.get(line.itemId)!)).map(line => line.itemId);

        // The variants: active, not a service, the phones they need and a price (contract 6.7, 6.8).
        const archived = byLine((_, item) => item.archivedAt !== null || item.product.status === "ARCHIVED");
        if (archived.length) fail("VARIANT_ARCHIVED", { itemIds: archived });
        const services = byLine((_, item) => item.product.kind === "SERVICE");
        if (services.length) fail("KIND_NOT_SUPPORTED", { itemIds: services });
        const withoutUnits = byLine((line, item) => item.product.kind === "UNIT" && (line.units?.length ?? 0) !== line.quantity);
        if (withoutUnits.length) fail("UNITS_COUNT_MISMATCH", { itemIds: withoutUnits });
        const extraUnits = byLine((line, item) => item.product.kind !== "UNIT" && (line.units?.length ?? 0) > 0);
        if (extraUnits.length) fail("UNITS_NOT_ALLOWED", { itemIds: extraUnits });
        const partPrice = byLine((line, item) => item.product.internalUse && line.newSalePrice !== undefined);
        if (partPrice.length) fail("PRICE_NOT_FOR_PART", { itemIds: partPrice });
        const priced = byLine((line, item) => item.commercialTerms !== null && line.newSalePrice !== undefined);
        if (priced.length) fail("PRICE_ALREADY_SET", { itemIds: priced });
        const unpriced = byLine((line, item) => item.commercialTerms === null && !item.product.internalUse && line.newSalePrice === undefined);
        if (unpriced.length) fail("PRICE_REQUIRED", { itemIds: unpriced });
        const full = byLine((line, item) => { const row = stock.get(item.id)!; return row.stock + line.quantity > INT_MAX; });
        if (full.length) fail("BUCKET_LIMIT", { itemIds: full });
        if (units.length) {
          const repeated = repeatedIdentifier(units);
          if (repeated) fail(repeated.kind === "IMEI" ? "IMEI_REPEATED" : "SERIAL_REPEATED", repeated.kind === "IMEI" ? { imei: repeated.value } : { serial: repeated.value });
          const taken = await identifierTaken(tx, ownerId, units);
          if (taken) fail(taken.code, taken.details);
        }

        // The money (contract 6.2): values, freight by value, totals; everything computed here.
        const values = input.lines.map(line => BigInt(line.quantity) * BigInt(line.unitCost));
        const freight = BigInt(input.freight);
        const shares = shareFreight(values.map((value, index) => ({ value, quantity: input.lines[index]!.quantity })), freight);
        const subtotal = values.reduce((sum, value) => sum + value, 0n), total = subtotal + freight;
        const tooLarge = values.map((value, index) => value + shares[index]! > PURCHASE_AMOUNT_MAX ? input.lines[index]!.itemId : null).filter(Boolean);
        if (tooLarge.length || total > PURCHASE_AMOUNT_MAX) fail("AMOUNT_TOO_LARGE", { itemIds: tooLarge });
        if (input.expectedTotal !== undefined && BigInt(input.expectedTotal) !== total) fail("TOTAL_CHANGED", { total: total.toString() });
        // Contract 6.4: cash pays the total; otherwise what is paid plus what is on credit must be exactly the total.
        const { payment } = input;
        const paid = payment.paidAmount === undefined ? total : BigInt(payment.paidAmount), owed = payment.creditAmount === undefined ? 0n : BigInt(payment.creditAmount);
        // F2c-7: the credit in favour with this supplier pays its part at once: the purchase is on credit for both and an abono without money lowers it.
        const favour = payment.supplierCreditAmount === undefined ? 0n : BigInt(payment.supplierCreditAmount), credit = owed + favour;
        if (paid > total) fail("PAYMENT_EXCEEDS_TOTAL", { total: total.toString() });
        if (paid + credit !== total) fail("CREDIT_AMOUNT_MISMATCH", { total: total.toString() });
        if (favour > 0n) { const available = await supplierCredit(tx, ownerId, supplier.id); if (favour > available) fail("CREDIT_EXCEEDED", { credit: available.toString() }); }
        if (payment.dueDate !== undefined && payment.dueDate < input.purchasedOn) fail("INVALID_DUE_DATE");

        // The number: the next one of the account, under its lock (contract 15).
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`SELECT coalesce(max(number), 0)::int + 1 AS next FROM purchases WHERE "ownerId" = ${ownerId}`;
        const id = randomUUID(), label = purchaseLabel(next), reason = `Compra ${label}`;
        await tx.purchase.create({ data: { id, ownerId, number: next, supplierId: supplier.id, supplierNameSnapshot: supplier.name, purchasedOn: toDbDate(input.purchasedOn),
          invoiceReference: input.invoiceReference ?? null, note: input.note ?? null, subtotal, freight, total,
          paidAmount: paid, paidMethod: paid > 0n ? payment.method! : null, paidMethodNote: paid > 0n ? payment.methodNote ?? null : null, creditAmount: credit,
          dueDate: payment.dueDate === undefined ? null : toDbDate(payment.dueDate),
          // Written under the lock of the account: the statement of the supplier follows this order.
          operationId: input.operationId, actorUserId: authorIn(ownerId), createdAt: new Date() } });

        // Contract 6.1: for a UNIT variant, the base of the average counts its phones still in the shop (reserved ones too), read before the new ones.
        const phoneIds = input.lines.filter(line => items.get(line.itemId)!.product.kind === "UNIT").map(line => line.itemId);
        const phones = await phonesInShop(tx, ownerId, phoneIds);
        for (const [position, line] of input.lines.entries()) {
          const item = items.get(line.itemId)!, row = stock.get(line.itemId)!, quantity = BigInt(line.quantity);
          const landed = values[position]! + shares[position]!;
          // C8: the base of the average is the three buckets; a phone counts by its status (above).
          const before = item.product.kind === "UNIT" ? phones.get(item.id) ?? 0 : row.stock + row.damagedStock + row.atSupplierStock;
          const costBefore = item.commercialTerms?.referenceUnitCost ?? null;
          const costAfter = averageCost(BigInt(before), costBefore, landed, quantity);
          const lineId = randomUUID();
          await tx.purchaseLine.create({ data: { id: lineId, ownerId, purchaseId: id, supplierId: supplier.id, purchasedOn: toDbDate(input.purchasedOn), position, itemId: item.id,
            itemNameSnapshot: item.name, skuSnapshot: item.sku, quantity: line.quantity, unitCost: BigInt(line.unitCost), lineValue: values[position]!, freightShare: shares[position]!,
            landedTotal: landed, stockBefore: before, costBefore, costAfter, newSalePrice: line.newSalePrice === undefined ? null : BigInt(line.newSalePrice) } });
          let available = row.stock;
          const movement = (values: { quantity: number; unitId?: string; unitCost: bigint; costTotal: bigint; key: string }) => tx.inventoryMovement.create({ data: {
            itemId: item.id, key: values.key, type: "IN", quantity: values.quantity, previousStock: available, resultingStock: available + values.quantity, delta: values.quantity,
            reason, actorUserId: authorIn(ownerId), origin: "PURCHASE", bucket: "AVAILABLE", purchaseId: id, purchaseLineId: lineId, unitId: values.unitId ?? null, unitCost: values.unitCost, costTotal: values.costTotal } });
          if (item.product.kind === "UNIT") {
            // Contract 6.3: each phone with its own cost, the rest on the last one; one entry of 1 per phone.
            const costs = unitCosts(landed, line.quantity);
            for (const [index, entry] of line.units!.entries()) {
              const unit = await insertUnit(tx, ownerId, item.id, { ...entry, condition: entry.condition ?? item.condition, purchaseCost: costs[index]!.toString() },
                { action: "RECEIVED", reason, operationId: input.operationId, actorId: authorIn(ownerId) });
              await tx.purchaseLineUnit.create({ data: { unitId: unit.id, ownerId, lineId, itemId: item.id, position: index, landedUnitCost: costs[index]! } });
              await movement({ quantity: 1, unitId: unit.id, unitCost: costs[index]!, costTotal: costs[index]!, key: `${input.operationId}:${unit.id}` });
              available += 1;
            }
          } else {
            await movement({ quantity: line.quantity, unitCost: roundHalfUp(landed, quantity), costTotal: landed, key: `${input.operationId}:${position}` });
            available += line.quantity;
          }
          await tx.inventoryItem.update({ where: { id: item.id }, data: { stock: available, stockVersion: { increment: 1 } } });
          // The new cost (and, for a variant without terms, its price: contract 6.7; a spare part at 0). Only the cost changes on a variant that
          // had terms: its drafts keep their price and take the new cost (decision of 22/12/2026, draft-cost.ts).
          if (item.commercialTerms) {
            const saved = await tx.itemCommercialTerms.update({ where: { itemId: item.id }, data: { referenceUnitCost: costAfter } });
            await keepDraftsOnCostChange(tx, drafts, item.id, item.commercialTerms.version, saved.version, costAfter);
          } else {
            await tx.itemCommercialTerms.create({ data: { itemId: item.id, userId: ownerId, unitSalePrice: line.newSalePrice === undefined ? 0n : BigInt(line.newSalePrice), referenceUnitCost: costAfter } });
          }
          await tx.$executeRaw`INSERT INTO supplier_items ("ownerId", "supplierId", "itemId", source) VALUES (${ownerId}, ${supplier.id}, ${item.id}, 'PURCHASE') ON CONFLICT DO NOTHING`;
        }
        if (favour > 0n) await writePayment(tx, ownerId, supplier.id, { ...creditPayment({ amount: favour, note: "Saldo a favor", operationId: input.operationId, paidOn: bogotaToday() }), targetPurchaseId: id }, [{ document: { type: "PURCHASE", id }, amount: favour }]);
        return { purchase: await purchaseDetail(tx, ownerId, id) };
      }, purchaseRef, async (tx, ref) => ({ purchase: await purchaseDetail(tx, ownerId, refText(ref as never, "purchaseId")) }));
    },

    /** F2c-5 (contract 6.5 and 19): what voiding would do and, if it cannot be, why; and the void itself, once, whole and with a reason. */
    voidPreview: (ownerId: string, id: string) => read(ownerId, tx => voidPreview(tx, ownerId, id)),
    voidPurchase(ownerId: string, id: string, raw: unknown) {
      const input = voidPurchaseSchema.parse(raw);
      return mutation(ownerId, input, "PURCHASE_VOID", id, {}, async tx => {
        await voidPurchase(tx, ownerId, id, input);
        return { purchase: await purchaseDetail(tx, ownerId, id) };
      }, purchaseRef, async (tx, ref) => ({ purchase: await purchaseDetail(tx, ownerId, refText(ref as never, "purchaseId")) }));
    },

    listPurchases(ownerId: string, raw: unknown) {
      const query = purchaseListSchema.parse(raw);
      return read(ownerId, async tx => {
        const where: Prisma.PurchaseWhereInput = { ownerId, ...(query.supplierId ? { supplierId: query.supplierId } : {}), ...(query.status === "all" ? {} : { status: query.status }),
          ...(query.from || query.to ? { purchasedOn: { ...(query.from ? { gte: toDbDate(query.from) } : {}), ...(query.to ? { lte: toDbDate(query.to) } : {}) } } : {}) };
        const rows = await tx.purchase.findMany({ where, orderBy: [{ purchasedOn: "desc" }, { number: "desc" }], skip: (query.page - 1) * PAGE, take: PAGE + 1,
          include: { supplier: { select: { id: true, name: true, active: true } }, _count: { select: { lines: true } } } });
        // F2c-3: the units of each purchase (Σ quantity of its lines), for the list of the panel. Additive: a panel before it ignores it.
        const shown = rows.slice(0, PAGE);
        const sums = shown.length ? await tx.purchaseLine.groupBy({ by: ["purchaseId"], where: { ownerId, purchaseId: { in: shown.map(p => p.id) } }, _sum: { quantity: true } }) : [];
        const units = new Map(sums.map(row => [row.purchaseId, row._sum.quantity ?? 0]));
        const balances = await purchaseBalances(tx, ownerId, shown.filter(p => p.creditAmount > 0n).map(p => p.id));
        return { items: shown.map(p => ({ id: p.id, number: p.number, label: purchaseLabel(p.number), status: p.status, purchasedOn: fromDbDate(p.purchasedOn),
          supplier: p.supplier, supplierNameSnapshot: p.supplierNameSnapshot, invoiceReference: p.invoiceReference, total: p.total, paidAmount: p.paidAmount, creditAmount: p.creditAmount, balance: balances.get(p.id) ?? 0n,
          lines: p._count.lines, units: units.get(p.id) ?? 0, createdAt: p.createdAt.toISOString() })), page: query.page, hasMore: rows.length > PAGE };
      });
    },
    getPurchase: (ownerId: string, id: string) => read(ownerId, tx => purchaseDetail(tx, ownerId, id)),

    /**
     * «A quién le compro esto» (contract 4.2): per supplier, the latest registered purchase line of this variant (its cost with and without
     * freight and its day) and how many purchases; a supplier linked without registered purchases appears with no cost. Derived from the
     * purchases: nothing is stored.
     */
    variantSuppliers(ownerId: string, itemId: string) {
      return read(ownerId, async tx => {
        if (!await tx.inventoryItem.findFirst({ where: { id: itemId, userId: ownerId }, select: { id: true } })) fail("VARIANT_NOT_FOUND");
        const rows = await tx.$queryRaw<{ supplierId: string; name: string; active: boolean; unitCost: bigint | null; landedTotal: bigint | null; quantity: number | null; purchasedOn: Date | null;
          purchaseId: string | null; number: number | null; purchases: number }[]>`
          SELECT s.id AS "supplierId", s.name, s.active, last."unitCost", last."landedTotal", last.quantity, last."purchasedOn", last."purchaseId", last.number, coalesce(counted.n, 0)::int AS purchases
            FROM supplier_items si JOIN suppliers s ON s.id = si."supplierId" AND s."ownerId" = si."ownerId"
            LEFT JOIN LATERAL (SELECT l."unitCost", l."landedTotal", l.quantity, l."purchasedOn", p.id AS "purchaseId", p.number FROM purchase_lines l
                JOIN purchases p ON p.id = l."purchaseId" AND p.status = 'REGISTERED'
               WHERE l."ownerId" = si."ownerId" AND l."itemId" = si."itemId" AND l."supplierId" = si."supplierId" ORDER BY l."purchasedOn" DESC, p.number DESC LIMIT 1) last ON true
            LEFT JOIN LATERAL (SELECT count(*) AS n FROM purchase_lines l JOIN purchases p ON p.id = l."purchaseId" AND p.status = 'REGISTERED'
               WHERE l."ownerId" = si."ownerId" AND l."itemId" = si."itemId" AND l."supplierId" = si."supplierId") counted ON true
           WHERE si."ownerId" = ${ownerId} AND si."itemId" = ${itemId}
           ORDER BY last."purchasedOn" DESC NULLS LAST, last.number DESC NULLS LAST, s.name`;
        return { itemId, suppliers: rows.map(row => ({ supplierId: row.supplierId, name: row.name, active: row.active, purchases: row.purchases,
          last: row.purchaseId === null ? null : { purchaseId: row.purchaseId, label: purchaseLabel(row.number!), purchasedOn: fromDbDate(row.purchasedOn!), unitCost: row.unitCost,
            landedUnitCost: roundHalfUp(row.landedTotal!, BigInt(row.quantity!)) } })) };
      });
    },
  };
}
export type PurchaseRepository = ReturnType<typeof makePurchaseRepository>;
export type RegisterPurchase = z.input<typeof registerPurchaseSchema>;
