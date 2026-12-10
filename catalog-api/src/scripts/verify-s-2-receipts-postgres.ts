import "./local-db-test-guard";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * S-2 (docs/s-1-diagnostico.md, section 6): idempotency receipts without personal data. On real PostgreSQL with every migration, one
 * account runs every operation of Ventas, pagos, abonos de Cartera, Garantías and Gastos with marked personal data (customer name, phone,
 * email, address and notes; a sale's buyer typed by hand; IMEI and serial; reasons, payment notes and references; supplier and
 * description). Then:
 *   1. Guard: no receipt written by these operations contains any of the marked values, and each one is of the S-2 format.
 *   2. Idempotency: repeating each operation (same operationId, new requestId) answers field by field what the pre-S-2 receipt would
 *      have stored: the first answer as plain JSON.
 *   3. Compatibility: a receipt in the pre-S-2 format (the whole answer) still answers the repetition exactly as stored.
 *   4. Logs: a real Prisma validation error carrying the customer's data leaves none of it in the logged line.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-s-2-receipts-postgres.js. Never production.
 */
const json = <T = any>(value: unknown): T => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === "bigint" ? v.toString() : v));
const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
const withoutFlag = (value: any) => { const { idempotent: _flag, ...rest } = value; return rest; };

async function main() {
  const { db, close } = await createMigratedSchema("s_two_receipts");
  let disconnect = async () => {};
  const passed: string[] = [], failures: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed.push(name); }
    catch (error) { failures.push(`${name}: ${error instanceof Error ? (error.message.split("\n")[0] || "ERROR").replace(/\w+:\/\/\S+/g, "[url]").slice(0, 300) : "ERROR"}`); }
  };
  try {
    const { prisma } = await import("../config/prisma.js");
    disconnect = () => prisma.$disconnect();
    const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
    const { makeSaleService } = await import("../services/sale.service.js");
    const { makeSaleMoneyService } = await import("../services/sale-money.service.js");
    const { makeReceivablesService } = await import("../services/receivables.service.js");
    const { makeWarrantyService } = await import("../services/warranty.service.js");
    const { makeExpenseRepository, expenseCommandHash } = await import("../repositories/expense.repository.js");
    const { makeScheduledExpenseRepository } = await import("../repositories/scheduled-expense.repository.js");
    const { moneyCommandHash } = await import("../services/sale-payment.js");
    const { canonicalRequest } = await import("../services/inventory-v2.js");
    const { imeiCheckDigitValid } = await import("../services/inventory-units.js");
    const { addDays, bogotaToday } = await import("../services/receivables.js");
    const { logServerError } = await import("../utils/safe-log.js");
    const v2 = makeInventoryV2Repository(db), sales = makeSaleService(db), money = makeSaleMoneyService(db), cartera = makeReceivablesService(db);
    const claims = makeWarrantyService(db), expenses = makeExpenseRepository(db), scheduled = makeScheduledExpenseRepository(db);
    const today = bogotaToday(new Date());

    // ---- Marked personal data: every value carries the run's tag, or is a number made for this run ----
    const tag = `Q${randomBytes(4).toString("hex").toUpperCase()}Z`;
    const digits = (n: number) => Array.from(randomBytes(n), b => String(b % 10)).join("");
    const imei = () => { const body = `35${digits(12)}`; return `${body}${[...Array(10).keys()].find(d => imeiCheckDigitValid(`${body}${d}`))}`; };
    // A 15-digit IMEI whose check digit fails: accepted with a warning that names it.
    const badImei = () => { const good = imei(); return `${good.slice(0, 14)}${(Number(good[14]) + 1) % 10}`; };
    const marked = {
      name: `Ana ${tag} Pérez`, phone: `3${digits(9)}`, email: `ana.${tag.toLowerCase()}@correo-test.invalid`, address: `Calle ${tag} # 1-2`, notes: `Nota ${tag} cliente`,
      manualName: `Beto ${tag} Ruiz`, manualPhone: `3${digits(9)}`, imei: imei(), serial: `SN${tag}`,
      badImei: badImei(), unitNote: `Rayón ${tag}`, replacementImei: imei(), replacementSerial: `SR${tag}`, convertedImei: badImei(), convertedSerial: `SC${tag}`,
      methodNote: `Nequi ${tag}`, reference: `REF-${tag}`, reason: `Motivo ${tag} del cliente`, claimReason: `No enciende ${tag}`, debtNote: `Fiado ${tag}`,
      supplier: `Proveedor ${tag}`, description: `Arriendo ${tag}`,
    };
    const values = Object.values(marked).map(value => value.toLowerCase());
    const leaks = (value: unknown) => { const text = JSON.stringify(json(value)).toLowerCase(); return values.filter(v => text.includes(v)); };

    // ---- Account, customer, products and stock ----
    const owner = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña S-2" } })).id;
    const customer = (await db.customer.create({ data: { ownerId: owner, fullName: marked.name, phone: marked.phone, email: marked.email, address: marked.address, notes: marked.notes } })).id;
    const product = async (name: string, sku: string, kind: "UNIT" | "QUANTITY", price: string, warrantyDays: number) =>
      (await v2.createProduct(owner, { ...op(), name, kind, variant: { sku, attributes: [], condition: "NEW", minimumStock: 0, price, cost: "1000", warrantyDays } } as never)).result.variantId as string;
    const phone = await product("Teléfono", "TEL-S2", "UNIT", "2500000", 180);
    const charger = await product("Cargador", "CRG-S2", "QUANTITY", "45000", 90);
    await db.$transaction(async tx => {
      const row = await tx.inventoryItem.findUniqueOrThrow({ where: { id: charger } });
      await tx.inventoryMovement.create({ data: { itemId: charger, key: randomUUID(), type: "IN", quantity: 10, previousStock: row.stock, resultingStock: row.stock + 10, delta: 10, reason: "Compra", actorUserId: owner, origin: "MANUAL" } });
      await tx.inventoryItem.update({ where: { id: charger }, data: { stock: row.stock + 10 } });
    });

    // ---- Every operation, run once and repeated with the same operationId and a new requestId ----
    type Repeat = { module: string; kind: string; first: unknown; again: unknown };
    const repeats: Repeat[] = [];
    const twice = async <T>(module: string, kind: string, run: (keys: { operationId: string; requestId: string }) => Promise<T>) => {
      const keys = op();
      const first = await run(keys);
      const again = await run({ operationId: keys.operationId, requestId: randomUUID() });
      repeats.push({ module, kind, first, again });
      return json(first);
    };
    const draft = async (lines: { inventoryItemId: string; quantity: number }[], start: Record<string, unknown> = {}) => {
      const created = json(await sales.create(owner, { ...op(), ...start } as never));
      return json(await sales.updateDraft(owner, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines: lines.map(line => ({ ...line, unitDiscount: "0" })) } as never));
    };
    const lineOf = (sale: any, item: string) => sale.lines.find((line: { inventoryItemId: string }) => line.inventoryItemId === item).id as string;

    // Inventario: phones received (one IMEI fails its check digit, one unit with a note); one sent to the supplier and replaced by a
    // new phone; a QUANTITY reference converted to phones with IMEI.
    const plainImei = imei();
    const received = await twice("Inventario", "INVENTORY_UNIT_RECEIVE", keys => v2.receiveUnits(owner, phone, { ...keys,
      units: [{ imei1: marked.imei, serial: marked.serial }, { imei1: plainImei }, { imei1: marked.badImei, note: marked.unitNote }] } as never));
    assert.equal(received.result.warnings.length, 1, "the bad check digit is warned");
    const [unit, toSupplier] = received.result.units.map((row: { id: string }) => row.id);
    await v2.bucketAction(owner, phone, { ...op(), action: "DAMAGE", quantity: 1, unitIds: [toSupplier], reason: "Pantalla rota" } as never);
    await v2.bucketAction(owner, phone, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 1, unitIds: [toSupplier], reason: "Garantía de fábrica" } as never);
    await twice("Inventario", "INVENTORY_BUCKET_ACTION", keys => v2.bucketAction(owner, phone, { ...keys, action: "RETURN_FROM_SUPPLIER", quantity: 1, unitIds: [toSupplier], reason: "Cambio del proveedor",
      replacement: { imei1: marked.replacementImei, serial: marked.replacementSerial, note: marked.unitNote } } as never));
    const cable = await product("Cable", "CBL-S2", "QUANTITY", "18000", 30);
    await db.$transaction(async tx => {
      await tx.inventoryMovement.create({ data: { itemId: cable, key: randomUUID(), type: "IN", quantity: 1, previousStock: 0, resultingStock: 1, delta: 1, reason: "Compra", actorUserId: owner, origin: "MANUAL" } });
      await tx.inventoryItem.update({ where: { id: cable }, data: { stock: 1 } });
    });
    const cableItem = await db.inventoryItem.findUniqueOrThrow({ where: { id: cable }, include: { product: true } });
    await twice("Inventario", "INVENTORY_PRODUCT_CONVERT", keys => v2.convertProduct(owner, cableItem.productId, { ...keys, expectedVersion: cableItem.product.version, kind: "UNIT",
      variants: [{ itemId: cable, expectedStockVersion: cableItem.stockVersion, units: [{ imei1: marked.convertedImei, serial: marked.convertedSerial }] }] } as never));

    // Sale 1: the customer, a phone by IMEI and two chargers; paid in part with a note and a reference, the rest on credit.
    const sale1Draft = await draft([{ inventoryItemId: phone, quantity: 1 }, { inventoryItemId: charger, quantity: 2 }], { customerId: customer });
    const confirmKeys = op();
    const confirmBody = { expectedVersion: sale1Draft.version, payments: [{ method: "OTHER", amount: "100000", methodNote: marked.methodNote, reference: marked.reference }], units: [{ inventoryItemId: phone, unitIds: [unit] }] };
    const confirmed = json(await sales.confirm(owner, sale1Draft.id, { ...confirmKeys, ...confirmBody } as never));
    repeats.push({ module: "Ventas", kind: "CONFIRM", first: confirmed, again: await sales.confirm(owner, sale1Draft.id, { ...confirmKeys, requestId: randomUUID(), ...confirmBody } as never) });
    const sale1 = sale1Draft.id;
    let version = confirmed.version as number;
    const delivered = await twice("Ventas", "DELIVER", keys => sales.transition(owner, sale1, { ...keys, expectedVersion: version, creditAmount: String(BigInt(confirmed.total) - 100000n), confirmCreditLimit: true } as never));
    version = delivered.version;
    const firstPayment = (await db.salePaymentEntry.findFirstOrThrow({ where: { saleId: sale1, kind: "PAYMENT" } })).id;
    const replaced = await twice("Pagos", "SALE_PAYMENT_REPLACE", keys => money.replacePayment(owner, sale1, firstPayment, { ...keys, expectedVersion: version, reason: marked.reason, payment: { method: "CASH", amount: "100000" } } as never));
    version = replaced.result.version;
    const returned = await twice("Ventas", "RETURN", keys => sales.returnSale(owner, sale1, { ...keys, expectedVersion: version, reason: marked.reason,
      lines: [{ saleLineId: lineOf(delivered, charger), receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] } as never));
    version = returned.version;
    const dueDate = await twice("Abonos", "SALE_DUE_DATE", keys => cartera.changeSaleDueDate(owner, sale1, { ...keys, expectedVersion: version, dueDate: addDays(today, 60), reason: marked.reason } as never));
    version = dueDate.result.version;

    // Warranty: a claim on the phone with the customer's reason, rejected and closed.
    const opened = await twice("Garantías", "WARRANTY_CLAIM_OPEN", keys => claims.open(owner, sale1, { operationId: keys.operationId, saleLineId: lineOf(delivered, phone), unitId: unit, customerReason: marked.claimReason } as never));
    const claimId = opened.result.claim.id as string;
    await twice("Garantías", "WARRANTY_CLAIM_REJECT", keys => claims.reject(owner, sale1, claimId, { operationId: keys.operationId, expectedVersion: 1, reason: marked.reason } as never));
    await twice("Garantías", "WARRANTY_CLAIM_CLOSE", keys => claims.close(owner, sale1, claimId, { operationId: keys.operationId, expectedVersion: 2, reason: marked.reason } as never));

    // Abonos: a receipt with a note and a reference, voided; an opening debt with its note, a new due date and its void.
    const receipt = await twice("Abonos", "CUSTOMER_RECEIPT", keys => cartera.receipt(owner, customer, { ...keys, amount: "50000", method: "OTHER", methodNote: marked.methodNote, reference: marked.reference, saleId: sale1 } as never));
    await twice("Abonos", "CUSTOMER_RECEIPT_VOID", keys => cartera.voidReceipt(owner, customer, receipt.result.receipt.id, { ...keys, reason: marked.reason } as never));
    const debt = await twice("Abonos", "OPENING_DEBT_CREATE", keys => cartera.createOpeningDebt(owner, customer, { ...keys, amount: "30000", dueDate: addDays(today, 10), note: marked.debtNote } as never));
    await twice("Abonos", "OPENING_DEBT_DUE_DATE", keys => cartera.changeOpeningDebtDueDate(owner, customer, debt.result.id, { ...keys, expectedVersion: 1, dueDate: addDays(today, 20), reason: marked.reason } as never));
    await twice("Abonos", "OPENING_DEBT_VOID", keys => cartera.voidOpeningDebt(owner, customer, debt.result.id, { ...keys, reason: marked.reason } as never));

    // Sale 2: a buyer typed by hand, then linked to the customer; an advance with a note, voided; the term; cancelled to credit.
    const sale2 = await draft([{ inventoryItemId: charger, quantity: 1 }], { customerName: marked.manualName, customerPhone: marked.manualPhone });
    let version2 = json(await sales.confirm(owner, sale2.id, { ...op(), expectedVersion: sale2.version, payments: [] } as never)).version as number;
    version2 = (await twice("Pagos", "SALE_ADVANCE", keys => money.advance(owner, sale2.id, { ...keys, expectedVersion: version2, payments: [{ method: "OTHER", amount: "10000", methodNote: marked.methodNote, reference: marked.reference }] } as never))).result.version;
    const advanceEntry = (await db.salePaymentEntry.findFirstOrThrow({ where: { saleId: sale2.id, kind: "PAYMENT" } })).id;
    version2 = (await twice("Pagos", "SALE_PAYMENT_VOID", keys => money.voidPayment(owner, sale2.id, advanceEntry, { ...keys, expectedVersion: version2, reason: marked.reason } as never))).result.version;
    version2 = (await twice("Abonos", "SALE_PAYMENT_TERMS", keys => cartera.changePaymentTerms(owner, sale2.id, { ...keys, expectedVersion: version2, paymentTermDays: 15 } as never))).result.version;
    version2 = (await twice("Pagos", "SALE_ADVANCE", keys => money.advance(owner, sale2.id, { ...keys, expectedVersion: version2, payments: [{ method: "CASH", amount: "10000" }] } as never))).result.version;
    version2 = (await twice("Pagos", "SALE_CUSTOMER", keys => money.linkCustomer(owner, sale2.id, { ...keys, expectedVersion: version2, customerId: customer } as never))).result.version;
    await twice("Ventas", "CANCEL", keys => sales.cancel(owner, sale2.id, { ...keys, expectedVersion: version2, reason: marked.reason } as never));
    await twice("Abonos", "CUSTOMER_CREDIT_APPLY", keys => cartera.applyCredit(owner, customer, { ...keys, amount: "5000" } as never));
    const refund = await twice("Pagos", "CREDIT_REFUND", keys => money.refundCredit(owner, customer, { ...keys, amount: "5000", method: "OTHER", methodNote: marked.methodNote, reference: marked.reference, reason: marked.reason } as never));
    await twice("Pagos", "CREDIT_REFUND_VOID", keys => money.voidCreditRefund(owner, customer, refund.result.entryId, { ...keys, reason: marked.reason } as never));

    // Sale 3: no customer; paid, cancelled, and the money «por devolver» given back with a note.
    const sale3 = await draft([{ inventoryItemId: charger, quantity: 1 }]);
    const confirmed3 = json(await sales.confirm(owner, sale3.id, { ...op(), expectedVersion: sale3.version, payments: [{ method: "CASH", amount: sale3.total }] } as never));
    const cancelled3 = json(await sales.cancel(owner, sale3.id, { ...op(), expectedVersion: confirmed3.version, reason: marked.reason } as never));
    await twice("Pagos", "SALE_REFUND", keys => money.refundSale(owner, sale3.id, { ...keys, expectedVersion: cancelled3.version, amount: sale3.total, method: "OTHER", methodNote: marked.methodNote, reference: marked.reference, reason: marked.reason } as never));

    // Gastos: an expense with supplier, description, note and reference; reclassified; voided with a replacement; a fixed expense
    // created, edited and paused; a scheduled payment edited and paid; another one cancelled with its reason.
    const seeded = json(await expenses.seedCategories(owner, op()));
    const categoryId = seeded.categories[0].id as string;
    const expense = await twice("Gastos", "EXPENSE_CREATE", keys => expenses.createExpense(owner, { ...keys, expenseDate: today, amount: "150000", categoryId, paymentMethod: "OTHER",
      paymentMethodNote: marked.methodNote, paymentReference: marked.reference, description: marked.description, supplierName: marked.supplier } as never));
    const reclassified = await twice("Gastos", "EXPENSE_RECLASSIFY", keys => expenses.reclassifyExpense(owner, expense.expense.id, { ...keys, expectedVersion: expense.expense.version, description: `${marked.description} bis` } as never));
    await twice("Gastos", "EXPENSE_VOID", keys => expenses.voidExpense(owner, expense.expense.id, { ...keys, expectedVersion: reclassified.expense.version, reason: marked.reason,
      replacement: { expenseDate: today, amount: "140000", categoryId, paymentMethod: "CASH", description: marked.description, supplierName: marked.supplier } } as never));
    const template = await twice("Gastos", "RECURRING_CREATE", keys => scheduled.createRecurring(owner, { ...keys, description: marked.description, categoryId, paymentMethod: "CASH",
      supplierName: marked.supplier, estimatedAmount: "50000", frequency: "MONTHLY", interval: 1, anchorDate: addDays(today, 5) } as never));
    const edited = await twice("Gastos", "RECURRING_UPDATE", keys => scheduled.updateRecurring(owner, template.template.id, { ...keys, expectedVersion: template.template.version, supplierName: `${marked.supplier} SAS` } as never));
    await twice("Gastos", "RECURRING_PAUSE", keys => scheduled.setRecurringState(owner, template.template.id, "pause", { ...keys, expectedVersion: edited.template.version }));
    const payment = await twice("Gastos", "SCHEDULED_CREATE", keys => scheduled.createScheduled(owner, { ...keys, dueDate: addDays(today, 3), plannedAmount: "20000", description: marked.description, categoryId, paymentMethod: "CASH", supplierName: marked.supplier } as never));
    const paymentEdited = await twice("Gastos", "SCHEDULED_UPDATE", keys => scheduled.updateScheduled(owner, payment.payment.id, { ...keys, expectedVersion: payment.payment.version, description: `${marked.description} ter` } as never));
    await twice("Gastos", "SCHEDULED_PAY", keys => scheduled.payScheduled(owner, payment.payment.id, { ...keys, expectedVersion: paymentEdited.payment.version, amount: "21000", expenseDate: today, paymentMethod: "OTHER", paymentMethodNote: marked.methodNote, paymentReference: marked.reference } as never));
    const other = json(await scheduled.createScheduled(owner, { ...op(), dueDate: addDays(today, 4), description: marked.description, categoryId, paymentMethod: "CASH" } as never));
    await twice("Gastos", "SCHEDULED_CANCEL", keys => scheduled.cancelScheduled(owner, other.payment.id, { ...keys, expectedVersion: other.payment.version, reason: marked.reason }));

    // ---- 1. Guard ----
    const receipts = {
      Ventas: (await db.saleOperation.findMany({ where: { userId: owner, } })).filter(row => row.responseSnapshot !== null).map(row => ({ kind: row.type, snapshot: row.responseSnapshot })),
      "Pagos y abonos": (await db.saleMoneyOperation.findMany({ where: { ownerId: owner } })).map(row => ({ kind: row.kind, snapshot: row.responseSnapshot })),
      Garantías: (await db.compatibilityOperation.findMany({ where: { ownerId: owner, resourceKind: { startsWith: "WARRANTY_CLAIM" } } })).map(row => ({ kind: row.resourceKind, snapshot: row.responseSnapshot })),
      Gastos: (await db.expenseOperation.findMany({ where: { ownerId: owner } })).map(row => ({ kind: row.kind, snapshot: row.responseSnapshot })),
      Inventario: (await db.compatibilityOperation.findMany({ where: { ownerId: owner, resourceKind: { in: ["INVENTORY_UNIT_RECEIVE", "INVENTORY_BUCKET_ACTION", "INVENTORY_PRODUCT_CONVERT"] } } }))
        .map(row => ({ kind: row.resourceKind, snapshot: row.responseSnapshot })),
    };
    for (const [module, rows] of Object.entries(receipts)) {
      await check(`Guard ${module}: ${rows.length} receipts, none with a name, phone, email, address, notes, reason, note, reference, IMEI, serial, supplier or description`, async () => {
        assert.ok(rows.length >= 3, `${module}: receipts written`);
        if (module === "Inventario") assert.deepEqual(new Set(rows.map(row => row.kind)).size, 3, "the three kinds with units");
        for (const row of rows) {
          assert.deepEqual(leaks(row.snapshot), [], `${module} ${row.kind}: personal data in the receipt`);
          assert.equal((row.snapshot as { receiptFormat?: unknown }).receiptFormat, 2, `${module} ${row.kind}: S-2 format`);
        }
      });
    }
    await check("Guard has teeth: the answers themselves carry the marked data the receipts leave out", async () => {
      const answers = repeats.map(r => r.first);
      for (const value of [marked.name, marked.manualName, marked.imei, marked.serial, marked.claimReason, marked.methodNote, marked.supplier, marked.description, marked.reason,
        marked.badImei, marked.unitNote, marked.replacementImei, marked.replacementSerial, marked.convertedImei])
        assert.ok(answers.some(answer => leaks(answer).includes(value.toLowerCase())), `an answer shows ${value.slice(0, 3)}…`);
    });

    // ---- 2. Idempotency: the repetition equals, field by field, the answer a pre-S-2 receipt stored ----
    for (const module of ["Ventas", "Pagos", "Abonos", "Garantías", "Gastos", "Inventario"]) {
      const rows = repeats.filter(r => r.module === module);
      await check(`Idempotency ${module}: ${rows.map(r => r.kind).join(", ")} repeat field by field`, async () => {
        assert.ok(rows.length);
        for (const { kind, first, again } of rows) {
          const a = json(first), b = json(again);
          if (module === "Ventas") assert.deepEqual(b, a, kind);
          else if (module === "Gastos") { assert.equal(b.idempotent, true, kind); assert.deepEqual(withoutFlag(b), withoutFlag(a), kind); }
          else { assert.equal(b.idempotent, true, kind); assert.deepEqual(b.result, a.result, kind); }
        }
      });
    }
    await check("Idempotency: no repetition wrote anything (one receipt per operation, one sale per draft, stock and money unchanged)", async () => {
      const count = (modules: string[]) => repeats.filter(r => modules.includes(r.module)).length;
      assert.equal(await db.saleMoneyOperation.count({ where: { ownerId: owner } }), count(["Pagos", "Abonos"]));
      assert.equal(await db.compatibilityOperation.count({ where: { ownerId: owner, resourceKind: { startsWith: "WARRANTY_CLAIM" } } }), count(["Garantías"]));
      assert.equal(await db.compatibilityOperation.count({ where: { ownerId: owner, resourceKind: { in: ["INVENTORY_UNIT_RECEIVE", "INVENTORY_BUCKET_ACTION", "INVENTORY_PRODUCT_CONVERT"] } } }), count(["Inventario"]) + 2, "plus DAMAGE and SEND_TO_SUPPLIER, run once");
      assert.equal(await db.inventoryUnit.count({ where: { ownerId: owner } }), 5, "3 received, 1 replacement, 1 converted");
      // Plus the category seed and the scheduled payment created once to be cancelled.
      assert.equal(await db.expenseOperation.count({ where: { ownerId: owner } }), count(["Gastos"]) + 2);
      assert.equal(await db.saleOperation.count({ where: { userId: owner, type: { in: ["CONFIRM", "DELIVER", "RETURN", "CANCEL"] } } }), 7);
      assert.equal(await db.customerReceipt.count({ where: { ownerId: owner } }), 1);
      assert.equal(await db.expense.count({ where: { ownerId: owner } }), 3);
      assert.equal(await db.warrantyClaim.count({ where: { ownerId: owner } }), 1);
    });

    // ---- 3. Compatibility: receipts written before S-2 (the whole answer) are replayed as stored ----
    await check("Compatibility Ventas: a pre-S-2 CONFIRM receipt answers the stored sale (CONFIRMED) although the sale has moved on", async () => {
      await db.saleOperation.update({ where: { id: confirmKeys.operationId }, data: { responseSnapshot: confirmed } });
      const replay = json(await sales.confirm(owner, sale1, { ...confirmKeys, requestId: randomUUID(), ...confirmBody } as never));
      assert.deepEqual(replay, confirmed); assert.equal(replay.status, "CONFIRMED");
      assert.notEqual((await db.sale.findUniqueOrThrow({ where: { id: sale1 } })).status, "CONFIRMED");
    });
    await check("Compatibility Pagos y abonos: a pre-S-2 receipt (SALE_PAYMENT_TERMS and CUSTOMER_RECEIPT) answers exactly what it stored", async () => {
      const terms = { ...op(), expectedVersion: 1, paymentTermDays: 7 };
      const legacyTerms = json(dueDate.result);
      await db.saleMoneyOperation.create({ data: { ownerId: owner, operationId: terms.operationId, requestId: terms.requestId, kind: "SALE_PAYMENT_TERMS", resourceId: sale2.id,
        requestHash: moneyCommandHash("SALE_PAYMENT_TERMS", sale2.id, terms), responseSnapshot: legacyTerms } });
      const replay = json(await cartera.changePaymentTerms(owner, sale2.id, { ...terms, requestId: randomUUID() } as never));
      assert.equal(replay.idempotent, true); assert.deepEqual(replay.result, legacyTerms);
      const abono = { ...op(), amount: "1000", method: "CASH" };
      await db.saleMoneyOperation.create({ data: { ownerId: owner, operationId: abono.operationId, requestId: abono.requestId, kind: "CUSTOMER_RECEIPT", resourceId: customer,
        requestHash: moneyCommandHash("CUSTOMER_RECEIPT", customer, abono), responseSnapshot: json(receipt.result) } });
      const again = json(await cartera.receipt(owner, customer, { ...abono, requestId: randomUUID() } as never));
      assert.deepEqual(again.result, json(receipt.result)); assert.equal(await db.customerReceipt.count({ where: { ownerId: owner } }), 1);
    });
    await check("Compatibility Garantías: a pre-S-2 WARRANTY_CLAIM_CLOSE receipt answers the stored claim", async () => {
      const input = { operationId: randomUUID(), expectedVersion: 9, reason: "Cierre anterior" };
      const legacy = json(opened.result);
      const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind: "WARRANTY_CLAIM_CLOSE", resourceId: claimId, input })).digest("hex");
      await db.compatibilityOperation.create({ data: { ownerId: owner, operationId: input.operationId, resourceKind: "WARRANTY_CLAIM_CLOSE", resourceId: claimId, requestHash, responseSnapshot: legacy } });
      const replay = json(await claims.close(owner, sale1, claimId, input as never));
      assert.equal(replay.idempotent, true); assert.deepEqual(replay.result, legacy); assert.equal(replay.result.claim.status, "OPEN");
    });
    await check("Compatibility Gastos: a pre-S-2 EXPENSE_RECLASSIFY receipt answers the stored expense", async () => {
      const input = { ...op(), expectedVersion: 99, description: "Descripción anterior" };
      const legacy = withoutFlag(json(expense));
      await db.expenseOperation.create({ data: { ownerId: owner, operationId: input.operationId, requestId: input.requestId, kind: "EXPENSE_RECLASSIFY", resourceId: expense.expense.id,
        requestHash: expenseCommandHash("EXPENSE_RECLASSIFY", expense.expense.id, input), responseSnapshot: legacy } });
      const replay = json(await expenses.reclassifyExpense(owner, expense.expense.id, { ...input, requestId: randomUUID() } as never));
      assert.equal(replay.idempotent, true); assert.deepEqual(withoutFlag(replay), legacy);
    });

    await check("Compatibility Inventario: a pre-S-2 INVENTORY_UNIT_RECEIVE receipt (with the IMEI) answers exactly what it stored", async () => {
      const input = { ...op(), units: [{ imei1: imei() }] };
      const legacy = json(received.result);
      const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind: "INVENTORY_UNIT_RECEIVE", resourceId: phone, input })).digest("hex");
      await db.compatibilityOperation.create({ data: { ownerId: owner, operationId: input.operationId, resourceKind: "INVENTORY_UNIT_RECEIVE", resourceId: phone, requestHash, responseSnapshot: legacy } });
      const units = await db.inventoryUnit.count({ where: { ownerId: owner } });
      const replay = json(await v2.receiveUnits(owner, phone, { ...input, requestId: randomUUID() } as never));
      assert.equal(replay.idempotent, true); assert.deepEqual(replay.result, legacy);
      assert.equal(await db.inventoryUnit.count({ where: { ownerId: owner } }), units, "nothing received again");
    });

    // ---- 4. Logs ----
    await check("Logs: a real Prisma validation error with the customer's data is logged without it (class, route pattern and id only)", async () => {
      const error = await db.customer.create({ data: { ownerId: owner, fullName: marked.name, phone: 3001234567 as never, email: marked.email, notes: marked.notes } }).then(() => null, (reason: unknown) => reason);
      assert.ok(error instanceof Error && error.constructor.name === "PrismaClientValidationError");
      assert.ok(leaks((error as Error).message).length > 0, "the error's message carries the query's arguments");
      const lines: string[] = [], original = console.error;
      console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
      let errorId: string;
      try { errorId = logServerError("unhandled_error", error, { method: "POST", baseUrl: "/api/customers", route: { path: "/" } }); }
      finally { console.error = original; }
      assert.equal(lines.length, 1); assert.deepEqual(leaks(lines[0]), []);
      assert.deepEqual(JSON.parse(lines[0]), { event: "unhandled_error", errorId: errorId!, name: "PrismaClientValidationError", code: null, method: "POST", route: "/api/customers/" });
    });
  } catch (error) {
    failures.push(`SETUP: ${error instanceof Error ? (error.message.split("\n")[0] || "ERROR").replace(/\w+:\/\/\S+/g, "[url]").slice(0, 300) : "ERROR"}`);
  } finally {
    await disconnect().catch(() => undefined);
    await close();
  }
  for (const name of passed) console.log(`PASS ${name}`);
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log(`${passed.length} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

void main();
