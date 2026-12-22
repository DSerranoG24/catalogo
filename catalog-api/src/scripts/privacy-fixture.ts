import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { seedPurchases } from "./purchase-fixture";
import { seedServiceOrders } from "./service-fixture";

/**
 * S-3: one account with marked personal data in every module (Ventas, pagos, abonos, deudas iniciales, Garantías, Inventario con IMEI,
 * Gastos, hojas importadas, Servicio técnico desde F4-1, Compras desde F2c-1), plus receipts written before S-2 (the whole answer, with the data) and the events that hang from receipts.
 * Every marked value carries the run's tag or is a number made for this run, so a search by value over the whole database finds
 * any copy left. Only for local rehearsal schemas (createMigratedSchema); import it after the schema exists.
 */
export const json = <T = any>(value: unknown): T => JSON.parse(JSON.stringify(value, (_k, v) => typeof v === "bigint" ? v.toString() : v));
export const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });

export async function privacyServices(db: PrismaClient) {
  const { makeInventoryV2Repository } = await import("../repositories/inventory-v2.repository.js");
  const { makeSaleService } = await import("../services/sale.service.js");
  const { makeSaleMoneyService } = await import("../services/sale-money.service.js");
  const { makeReceivablesService } = await import("../services/receivables.service.js");
  const { makeWarrantyService } = await import("../services/warranty.service.js");
  const { makeExpenseRepository } = await import("../repositories/expense.repository.js");
  const { makeScheduledExpenseRepository } = await import("../repositories/scheduled-expense.repository.js");
  const { imeiCheckDigitValid } = await import("../services/inventory-units.js");
  const { addDays, bogotaToday } = await import("../services/receivables.js");
  return { v2: makeInventoryV2Repository(db), sales: makeSaleService(db), money: makeSaleMoneyService(db), cartera: makeReceivablesService(db),
    claims: makeWarrantyService(db), expenses: makeExpenseRepository(db), scheduled: makeScheduledExpenseRepository(db), imeiCheckDigitValid, addDays, today: bogotaToday(new Date()) };
}
type Services = Awaited<ReturnType<typeof privacyServices>>;

export function markedValues(label: string, imeiCheckDigitValid: (value: string) => boolean | null) {
  const tag = `${label}${randomBytes(4).toString("hex").toUpperCase()}Z`;
  const digits = (n: number) => Array.from(randomBytes(n), b => String(b % 10)).join("");
  const imei = () => { const body = `35${digits(12)}`; return `${body}${[...Array(10).keys()].find(d => imeiCheckDigitValid(`${body}${d}`))}`; };
  return {
    name: `Ana ${tag} Pérez`, phone: `3${digits(9)}`, email: `ana.${tag.toLowerCase()}@correo-test.invalid`, address: `Calle ${tag} # 1-2`, notes: `Nota ${tag} cliente`,
    manualName: `Beto ${tag} Ruiz`, manualPhone: `3${digits(9)}`, imei: imei(), imei2: imei(), imei3: imei(), serial: `SN${tag}`, unitNote: `Rayón ${tag}`,
    replacementImei: imei(), replacementSerial: `SR${tag}`, methodNote: `Nequi ${tag}`, reference: `REF-${tag}`, reason: `Motivo ${tag} del cliente`,
    claimReason: `No enciende ${tag}`, debtNote: `Fiado ${tag}`, expenseNote: `Daviplata ${tag}`, expenseReference: `FAC-${tag}`, supplier: `Proveedor ${tag}`, supplierNote: `Guía ${tag}`, discount: `Rebaja ${tag}`,
    sheet: `Hoja ${tag}`,
    // The owner's own free text (descriptions of expenses, reasons and notes): the closure anonymizes it, «Anonimizar cliente» keeps it.
    ownerText: `Texto ${tag} propio`,
    // Servicio técnico (F4-1): the customer's device and its texts, the colleague (a third party) and the device's password.
    fault: `No carga ${tag} taller`, serviceImei: imei(), serviceSerial: `SV${tag}`, colleague: `Colega ${tag}`, unlock: `clave-${tag}`, sellerPhone: `3${digits(9)}`,
    // Compras (F2c-1): a supplier may be a person. Only the closure of the account reaches these («Anonimizar cliente» is about customers).
    purchaseSupplier: `Distribuidora ${tag}`, purchasePhone: `3${digits(9)}`, purchaseNote: `Llega ${tag} martes`, invoice: `FV-${tag}`, supplierMethodNote: `Pago ${tag} proveedor`,
    supplierReference: `TRF-${tag}`, supplierReason: `Abono ${tag} errado`, supplierDebtNote: `Debía ${tag} antes`, purchaseVoid: `Pedido ${tag} duplicado`,
  };
}
export type Marked = ReturnType<typeof markedValues>;

/** Every row of every table of the schema, as text, that contains one of the values (case ignored). */
export async function findValues(db: PrismaClient, values: string[]) {
  const tables = await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`;
  const found: string[] = [];
  for (const { name } of tables) {
    const rows = await db.$queryRawUnsafe<{ row: string }[]>(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`);
    for (const { row } of rows) { const text = row.toLowerCase(); for (const value of values) if (text.includes(value.toLowerCase())) found.push(`${name}:${value.slice(0, 12)}`); }
  }
  return [...new Set(found)].sort();
}

/** The full account (S-2's operations and more). The customer ends owing the rest of sale 1. */
export async function seedPrivacyAccount(db: PrismaClient, s: Services, marked: Marked) {
  const owner = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña S-3" } })).id;
  const customer = (await db.customer.create({ data: { ownerId: owner, fullName: marked.name, phone: marked.phone, email: marked.email, address: marked.address, notes: marked.notes } })).id;
  const product = async (name: string, sku: string, kind: "UNIT" | "QUANTITY", price: string, warrantyDays: number) =>
    (await s.v2.createProduct(owner, { ...op(), name, kind, variant: { sku, attributes: [], condition: "NEW", minimumStock: 0, price, cost: "1000", warrantyDays } } as never)).result.variantId as string;
  const phone = await product("Teléfono", `TEL-${owner.slice(0, 6)}`, "UNIT", "2500000", 180);
  const charger = await product("Cargador", `CRG-${owner.slice(0, 6)}`, "QUANTITY", "45000", 90);
  await db.$transaction(async tx => {
    await tx.inventoryMovement.create({ data: { itemId: charger, key: randomUUID(), type: "IN", quantity: 20, previousStock: 0, resultingStock: 20, delta: 20, reason: "Compra", actorUserId: owner, origin: "MANUAL" } });
    await tx.inventoryItem.update({ where: { id: charger }, data: { stock: 20 } });
  });
  const draft = async (lines: Record<string, unknown>[], start: Record<string, unknown> = {}) => {
    const created = json(await s.sales.create(owner, { ...op(), ...start } as never));
    return json(await s.sales.updateDraft(owner, created.id, { operationId: randomUUID(), expectedVersion: created.version, lines } as never));
  };
  const lineOf = (sale: any, item: string) => sale.lines.find((line: { inventoryItemId: string }) => line.inventoryItemId === item).id as string;

  // Inventario: two phones (one with both IMEI, serial and a note), one sent to the supplier with its name and replaced.
  const received = json(await s.v2.receiveUnits(owner, phone, { ...op(), units: [{ imei1: marked.imei, imei2: marked.imei2, serial: marked.serial, note: marked.unitNote },
    { imei1: marked.imei3 }] } as never));
  const [unit, toSupplier] = received.result.units.map((row: { id: string }) => row.id);
  await s.v2.bucketAction(owner, phone, { ...op(), action: "DAMAGE", quantity: 1, unitIds: [toSupplier], reason: `Pantalla rota ${marked.ownerText}` } as never);
  await s.v2.bucketAction(owner, phone, { ...op(), action: "SEND_TO_SUPPLIER", quantity: 1, unitIds: [toSupplier], reason: marked.ownerText, supplierName: marked.supplier, supplierNote: marked.supplierNote } as never);
  await s.v2.bucketAction(owner, phone, { ...op(), action: "RETURN_FROM_SUPPLIER", quantity: 1, unitIds: [toSupplier], reason: marked.ownerText,
    replacement: { imei1: marked.replacementImei, serial: marked.replacementSerial, note: marked.unitNote } } as never);

  // Sale 1: the customer, the phone by IMEI and two chargers (one with a price cut and its reason); part paid with a note and a
  // reference, the rest on credit; a return with its reason; a new due date; a warranty claim rejected and closed.
  const sale1Draft = await draft([{ inventoryItemId: phone, quantity: 1, unitDiscount: "0" }, { inventoryItemId: charger, quantity: 2, finalUnitPrice: "40000", discountReason: marked.discount }], { customerId: customer });
  const confirmed = json(await s.sales.confirm(owner, sale1Draft.id, { ...op(), expectedVersion: sale1Draft.version,
    payments: [{ method: "OTHER", amount: "100000", methodNote: marked.methodNote, reference: marked.reference }], units: [{ inventoryItemId: phone, unitIds: [unit] }] } as never));
  const sale1 = sale1Draft.id as string;
  const delivered = json(await s.sales.transition(owner, sale1, { ...op(), expectedVersion: confirmed.version, creditAmount: String(BigInt(confirmed.total) - 100000n), confirmCreditLimit: true } as never));
  let version = delivered.version as number;
  version = json(await s.sales.returnSale(owner, sale1, { ...op(), expectedVersion: version, reason: marked.reason,
    lines: [{ saleLineId: lineOf(delivered, charger), receivedQuantity: 1, resellableQuantity: 1, damagedQuantity: 0 }] } as never)).version;
  version = json(await s.cartera.changeSaleDueDate(owner, sale1, { ...op(), expectedVersion: version, dueDate: s.addDays(s.today, 60), reason: marked.reason } as never)).result.version;
  const opened = json(await s.claims.open(owner, sale1, { operationId: randomUUID(), saleLineId: lineOf(delivered, phone), unitId: unit, customerReason: marked.claimReason } as never));
  const claimId = opened.result.claim.id as string;
  await s.claims.reject(owner, sale1, claimId, { operationId: randomUUID(), expectedVersion: 1, reason: marked.reason } as never);
  await s.claims.close(owner, sale1, claimId, { operationId: randomUUID(), expectedVersion: 2, reason: marked.reason } as never);

  // Abonos: one with a note and a reference (voided, then paid again); an opening debt with its note, a new due date and its void.
  const receipt = json(await s.cartera.receipt(owner, customer, { ...op(), amount: "50000", method: "OTHER", methodNote: marked.methodNote, reference: marked.reference, saleId: sale1 } as never));
  await s.cartera.voidReceipt(owner, customer, receipt.result.receipt.id, { ...op(), reason: marked.reason } as never);
  const debt = json(await s.cartera.createOpeningDebt(owner, customer, { ...op(), amount: "30000", dueDate: s.addDays(s.today, 10), note: marked.debtNote } as never));
  await s.cartera.changeOpeningDebtDueDate(owner, customer, debt.result.id, { ...op(), expectedVersion: 1, dueDate: s.addDays(s.today, 20), reason: marked.reason } as never);
  await s.cartera.voidOpeningDebt(owner, customer, debt.result.id, { ...op(), reason: marked.reason } as never);

  // Sale 2: a buyer typed by hand, then linked to the customer; an advance with a note, voided; cancelled to credit; credit refunded.
  const sale2 = await draft([{ inventoryItemId: charger, quantity: 1, unitDiscount: "0" }], { customerName: marked.manualName, customerPhone: marked.manualPhone });
  let version2 = json(await s.sales.confirm(owner, sale2.id, { ...op(), expectedVersion: sale2.version, payments: [] } as never)).version as number;
  version2 = json(await s.money.advance(owner, sale2.id, { ...op(), expectedVersion: version2, payments: [{ method: "OTHER", amount: "10000", methodNote: marked.methodNote, reference: marked.reference }] } as never)).result.version;
  const advanceEntry = (await db.salePaymentEntry.findFirstOrThrow({ where: { saleId: sale2.id, kind: "PAYMENT" } })).id;
  version2 = json(await s.money.voidPayment(owner, sale2.id, advanceEntry, { ...op(), expectedVersion: version2, reason: marked.reason } as never)).result.version;
  version2 = json(await s.money.advance(owner, sale2.id, { ...op(), expectedVersion: version2, payments: [{ method: "CASH", amount: "10000" }] } as never)).result.version;
  version2 = json(await s.money.linkCustomer(owner, sale2.id, { ...op(), expectedVersion: version2, customerId: customer } as never)).result.version;
  await s.sales.cancel(owner, sale2.id, { ...op(), expectedVersion: version2, reason: marked.reason } as never);
  await s.money.refundCredit(owner, customer, { ...op(), amount: "10000", method: "OTHER", methodNote: marked.methodNote, reference: marked.reference, reason: marked.reason } as never);

  // Gastos: an expense with supplier, note and reference, voided with a replacement; a fixed expense with its supplier; a scheduled
  // payment paid with a note and a reference; another one cancelled. Descriptions and reasons are the owner's own text.
  const seeded = json(await s.expenses.seedCategories(owner, op()));
  const categoryId = seeded.categories[0].id as string;
  const expense = json(await s.expenses.createExpense(owner, { ...op(), expenseDate: s.today, amount: "150000", categoryId, paymentMethod: "OTHER",
    paymentMethodNote: marked.expenseNote, paymentReference: marked.expenseReference, description: `Arriendo ${marked.ownerText}`, supplierName: marked.supplier } as never));
  await s.expenses.voidExpense(owner, expense.expense.id, { ...op(), expectedVersion: expense.expense.version, reason: `Valor equivocado ${marked.ownerText}`,
    replacement: { expenseDate: s.today, amount: "140000", categoryId, paymentMethod: "CASH", description: `Arriendo ${marked.ownerText}`, supplierName: marked.supplier } } as never);
  await s.scheduled.createRecurring(owner, { ...op(), description: `Internet ${marked.ownerText}`, categoryId, paymentMethod: "OTHER", paymentMethodNote: marked.expenseNote,
    supplierName: marked.supplier, estimatedAmount: "50000", frequency: "MONTHLY", interval: 1, anchorDate: s.addDays(s.today, 5) } as never);
  const payment = json(await s.scheduled.createScheduled(owner, { ...op(), dueDate: s.addDays(s.today, 3), plannedAmount: "20000", description: `Servicios ${marked.ownerText}`, categoryId, paymentMethod: "CASH", supplierName: marked.supplier } as never));
  await s.scheduled.payScheduled(owner, payment.payment.id, { ...op(), expectedVersion: payment.payment.version, amount: "21000", expenseDate: s.today, paymentMethod: "OTHER", paymentMethodNote: marked.expenseNote, paymentReference: marked.expenseReference } as never);

  const cancelled = json(await s.scheduled.createScheduled(owner, { ...op(), dueDate: s.addDays(s.today, 4), plannedAmount: "15000", description: `Agua ${marked.ownerText}`, categoryId, paymentMethod: "CASH" } as never));
  await s.scheduled.cancelScheduled(owner, cancelled.payment.id, { ...op(), expectedVersion: cancelled.payment.version, reason: `Ya no aplica ${marked.ownerText}` });

  // Compatibilidades: a rejected compatibility of the charger with the owner's note and reason.
  const [brand, model, set] = [randomUUID(), randomUUID(), randomUUID()];
  await db.$transaction([ // a brand and a model need their canonical name (checked at commit)
    db.$executeRaw`INSERT INTO device_brands (id, "ownerId", "createdById", "updatedById", "updatedAt") VALUES (${brand}, ${owner}, ${owner}, ${owner}, now())`,
    db.$executeRaw`INSERT INTO device_brand_names (id, "ownerId", "brandId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, 'Marca', 'marca', true, now())`,
    db.$executeRaw`INSERT INTO device_models (id, "ownerId", "brandId", "createdById", "updatedById", "updatedAt") VALUES (${model}, ${owner}, ${brand}, ${owner}, ${owner}, now())`,
    db.$executeRaw`INSERT INTO device_model_names (id, "ownerId", "brandId", "modelId", label, "normalizedKey", "isCanonical", "updatedAt") VALUES (${randomUUID()}, ${owner}, ${brand}, ${model}, 'Modelo', 'modelo', true, now())`,
  ]);
  await db.$executeRaw`INSERT INTO compatibility_sets (id, "ownerId", "inventoryItemId", "createdById", "updatedById", "updatedAt") VALUES (${set}, ${owner}, ${charger}, ${owner}, ${owner}, now())`;
  await db.$executeRaw`INSERT INTO item_compatibilities (id, "ownerId", "setId", "modelId", status, "createdById", "updatedById", "updatedAt", note, "reviewReason")
    VALUES (${randomUUID()}, ${owner}, ${set}, ${model}, 'REJECTED', ${owner}, ${owner}, now(), ${`Nota ${marked.ownerText}`}, ${`No encaja ${marked.ownerText}`})`;

  // Servicio técnico: a second claim on the phone goes to the workshop and is closed there; the other orders are of the customer.
  const reopened = json(await s.claims.open(owner, sale1, { operationId: randomUUID(), saleLineId: lineOf(delivered, phone), unitId: unit, customerReason: marked.claimReason } as never));
  const service = await seedServiceOrders(db, owner, customer, charger, { brand, model }, reopened.result.claim.id, marked);

  // Compras (F2c-1, in SQL until F2c-2): a supplier, a purchase on part credit, a voided one, an opening debt, payments and a reversal.
  const purchases = await seedPurchases(db, owner, charger, { supplier: marked.purchaseSupplier, phone: marked.purchasePhone, note: marked.purchaseNote, invoice: marked.invoice,
    methodNote: marked.supplierMethodNote, reference: marked.supplierReference, reason: marked.supplierReason, debtNote: marked.supplierDebtNote, voidReason: marked.purchaseVoid });

  // Receipts written before S-2: the whole answer, with the data.
  const legacy = { receipt: { customer: { fullName: marked.name, phone: marked.phone }, reference: marked.reference } };
  const hash = () => randomBytes(32).toString("hex");
  await db.saleOperation.create({ data: { saleId: sale1, userId: owner, type: "CONFIRM", status: "SUCCEEDED", requestId: randomUUID(), requestHash: hash(),
    responseSnapshot: { id: sale1, customerName: marked.name, customerPhone: marked.phone }, completedAt: new Date() } });
  await db.saleMoneyOperation.create({ data: { ownerId: owner, operationId: randomUUID(), requestId: randomUUID(), kind: "CUSTOMER_RECEIPT", resourceId: customer, requestHash: hash(), responseSnapshot: legacy } });
  const legacyClaim = randomUUID();
  await db.compatibilityOperation.create({ data: { ownerId: owner, operationId: legacyClaim, resourceKind: "WARRANTY_CLAIM_OPEN", resourceId: claimId, requestHash: hash(),
    responseSnapshot: { claim: { id: claimId, customerReason: marked.claimReason } } } });
  await db.compatibilityOperation.create({ data: { ownerId: owner, operationId: randomUUID(), resourceKind: "INVENTORY_UNIT_RECEIVE", resourceId: phone, requestHash: hash(),
    responseSnapshot: { units: [{ imei1: marked.imei, serial: marked.serial }] } } });
  const compatOperation = randomUUID();
  await db.compatibilityOperation.create({ data: { ownerId: owner, operationId: compatOperation, resourceKind: "ITEM_COMPATIBILITY", resourceId: charger, requestHash: hash(), responseSnapshot: { ok: true } } });
  await db.compatibilityEvent.create({ data: { ownerId: owner, operationId: compatOperation, entityKind: "ITEM_COMPATIBILITY", entityId: charger, actorId: owner, eventType: "CREATED", after: { note: "Modelo" } } });
  await db.expenseOperation.create({ data: { ownerId: owner, operationId: randomUUID(), requestId: randomUUID(), kind: "EXPENSE_CREATE", resourceId: expense.expense.id, requestHash: hash(),
    responseSnapshot: { expense: { supplierName: marked.supplier, paymentReference: marked.expenseReference } } } });

  // An imported sheet with the supplier in its values, its plan and receipt; a workbook saved with it.
  const batch = randomUUID();
  await db.inventoryBatch.create({ data: { id: batch, userId: owner, source: "CSV", totalRows: 1, reason: marked.sheet, inputHash: hash(), planHash: hash(),
    plan: { rows: [{ supplier: marked.supplier }] } } });
  await db.inventoryBatchRow.create({ data: { batchId: batch, rowId: "r1", rowNumber: 2, values: { name: "Cargador", supplier: marked.supplier } } });
  await db.inventoryBatchChunkReceipt.create({ data: { batchId: batch, chunkId: "c1", hash: hash(), result: { supplier: marked.supplier } } });
  await db.inventoryWorkbook.create({ data: { userId: owner, snapshot: JSON.stringify({ rows: [[marked.sheet, marked.supplier]] }) } });
  await db.inventoryWorkbookSave.create({ data: { userId: owner, operationId: randomUUID(), hash: hash(), version: 1 } });

  return { owner, customer, phone, charger, unit, toSupplier, sale1, sale2: sale2.id as string, claimId, categoryId, legacyClaim, brand, model, service, purchases };
}
