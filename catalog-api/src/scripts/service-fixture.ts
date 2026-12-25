import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, ServiceOrderStatus } from "@prisma/client";
import { makeServiceSecret } from "../services/service-secret";
import type { Marked } from "./privacy-fixture";

/**
 * Servicio técnico (F4-1): órdenes escritas directamente en la base, como las escribirá la API de F4-2 (número del contador, un evento por
 * cambio de estado, un movimiento por repuesto). Solo para ensayos locales.
 */
type Tx = Prisma.TransactionClient;
export const testSecretKeys = `k1:${Buffer.alloc(32, 7).toString("base64")}`;
export const testSecret = makeServiceSecret(() => testSecretKeys);

export function serviceWriter(db: PrismaClient, ownerId: string) {
  /** Contador y alta en la misma transacción: si el alta falla, el número también vuelve atrás. */
  const create = async (data: Record<string, unknown>, tx?: Tx): Promise<string> => {
    const run = async (t: Tx) => {
      const [counter] = await t.$queryRaw<{ number: number }[]>`INSERT INTO service_settings ("ownerId", "lastOrderNumber", "updatedAt") VALUES (${ownerId}, 1, now())
        ON CONFLICT ("ownerId") DO UPDATE SET "lastOrderNumber" = service_settings."lastOrderNumber" + 1 RETURNING "lastOrderNumber" AS number`;
      const order = await t.serviceOrder.create({ data: { ownerId, createdById: ownerId, number: counter!.number, ...data } as never });
      await t.serviceOrderEvent.create({ data: { ownerId, orderId: order.id, action: "STATUS", statusVersion: 1, toStatus: "RECEIVED", operationId: randomUUID(), actorId: ownerId } });
      return order.id;
    };
    return tx ? run(tx) : db.$transaction(run);
  };
  const move = async (orderId: string, status: ServiceOrderStatus, data: Record<string, unknown> = {}, reason?: string, tx?: Tx) => {
    const run = async (t: Tx) => {
      const before = await t.serviceOrder.findUniqueOrThrow({ where: { id: orderId } });
      const after = await t.serviceOrder.update({ where: { id: orderId }, data: { status, ...data } as never });
      await t.serviceOrderEvent.create({ data: { ownerId, orderId, action: "STATUS", statusVersion: after.statusVersion, fromStatus: before.status, toStatus: status, reason: reason ?? null,
        operationId: randomUUID(), actorId: ownerId } });
      return after;
    };
    return tx ? run(tx) : db.$transaction(run);
  };
  /** Bajar un precio ya aprobado: sin otra aprobación y con su evento, en la misma transacción. */
  const lowerPrice = (orderId: string, data: Record<string, unknown>, reason?: string) => db.$transaction(async t => {
    const after = await t.serviceOrder.update({ where: { id: orderId }, data: data as never });
    await t.serviceOrderEvent.create({ data: { ownerId, orderId, action: "PRICE_LOWERED", reason: reason ?? null, operationId: randomUUID(), actorId: ownerId } });
    return after;
  });
  /** F4-2b: corregir la recepción, con su evento de antes y después; y borrar la contraseña, con el suyo. */
  const editIntake = (orderId: string, data: Record<string, unknown>) => db.$transaction(async t => {
    const before = await t.serviceOrder.findUniqueOrThrow({ where: { id: orderId } }) as Record<string, unknown>;
    await t.serviceOrder.update({ where: { id: orderId }, data: data as never });
    await t.serviceOrderEvent.create({ data: { ownerId, orderId, action: "INTAKE_EDITED", changes: Object.fromEntries(Object.entries(data).map(([key, to]) => [key, { from: before[key] ?? null, to }])) as never, operationId: randomUUID(), actorId: ownerId } });
  });
  const deleteUnlock = (orderId: string) => db.$transaction(async t => {
    await t.serviceOrder.update({ where: { id: orderId }, data: { unlockSecret: null } });
    await t.serviceOrderEvent.create({ data: { ownerId, orderId, action: "UNLOCK_DELETED", operationId: randomUUID(), actorId: ownerId } });
  });
  const stock = async (t: Tx, itemId: string, type: "IN" | "OUT", quantity: number, reason: string, links: Record<string, unknown>) => {
    const item = await t.inventoryItem.findUniqueOrThrow({ where: { id: itemId } }), delta = type === "IN" ? quantity : -quantity;
    await t.inventoryMovement.create({ data: { itemId, key: randomUUID(), type, quantity, previousStock: item.stock, resultingStock: item.stock + delta, delta, reason, actorUserId: ownerId, origin: "SERVICE_ORDER", ...links } as never });
    await t.inventoryItem.update({ where: { id: itemId }, data: { stock: item.stock + delta } });
  };
  const usePart = (orderId: string, itemId: string, quantity: number, unitCost: bigint | null, reason = "Repuesto usado") => db.$transaction(async t => {
    const cost = await t.serviceOrderCost.create({ data: { ownerId, orderId, kind: "PART", itemId, quantity, unitCost, amount: unitCost === null ? null : unitCost * BigInt(quantity), createdById: ownerId } });
    await stock(t, itemId, "OUT", quantity, reason, { serviceOrderId: orderId, serviceOrderCostId: cost.id });
    return cost.id;
  });
  const restock = (costId: string, reason: string) => db.$transaction(async t => {
    const cost = await t.serviceOrderCost.update({ where: { id: costId }, data: { restockedAt: new Date(), restockReason: reason } });
    await stock(t, cost.itemId!, "IN", cost.quantity!, reason, { serviceOrderId: cost.orderId, serviceOrderCostId: costId });
  });
  const colleague = (orderId: string, colleagueName: string, amount: bigint | null) =>
    db.serviceOrderCost.create({ data: { ownerId, orderId, kind: "COLLEAGUE", colleagueName, sentAt: new Date(), amount, createdById: ownerId } });
  const note = (orderId: string, visibility: "INTERNAL" | "CUSTOMER", body: string) => db.serviceOrderNote.create({ data: { ownerId, orderId, visibility, body, authorId: ownerId } });
  const photo = (orderId: string, position: number) =>
    db.serviceOrderPhoto.create({ data: { ownerId, orderId, position, storagePath: `${ownerId}/service/${orderId}/${randomUUID()}.webp`, createdById: ownerId } });
  return { create, move, lowerPrice, editIntake, deleteUnlock, stock, usePart, restock, colleague, note, photo };
}

/** A claim of I-6 in the workshop: OPEN → IN_SERVICE together with its warranty order. */
export async function claimToService(db: PrismaClient, ownerId: string, claimId: string, data: Record<string, unknown>) {
  const w = serviceWriter(db, ownerId);
  return db.$transaction(async tx => {
    await moveClaim(tx, ownerId, claimId, "IN_SERVICE", "SENT_TO_SERVICE", "Enviado al taller");
    return w.create({ type: "WARRANTY", warrantyClaimId: claimId, ...data }, tx);
  });
}
export async function moveClaim(tx: Tx, ownerId: string, claimId: string, toStatus: "IN_SERVICE" | "CLOSED" | "OPEN", action: string, reason: string) {
  const before = await tx.warrantyClaim.findUniqueOrThrow({ where: { id: claimId } });
  const now = new Date();
  const after = await tx.warrantyClaim.update({ where: { id: claimId }, data: { status: toStatus, ...(toStatus === "CLOSED" ? { resolvedAt: now, closedAt: now, resolvedById: ownerId, resolutionReason: reason } : {}) } });
  await tx.warrantyClaimEvent.create({ data: { ownerId, claimId, claimVersion: after.version, action, fromStatus: before.status, toStatus, reason, operationId: randomUUID(), actorId: ownerId } });
}

/**
 * The service orders of seedPrivacyAccount, with marked values in every personal column. All end in a final status:
 *   repair (delivered with 30 days of warranty; parts used and put back, colleague, notes, photos), rejected follow-up in warranty (cancelled),
 *   quick service without customer, and a warranty order of a claim on the sold phone, without a customer of its own.
 * F4-5, through the service: a rejected repair with an advance, another one voided, the model corrected and a part installed, charged with the
 *   diagnosis; and a quick service whose sale is returned.
 * F4-6, through the service: a repair that a colleague did, with a note, and a product charged with a cut and its reason.
 * F4-8, in that same one: an estimated value with its note, changed with its reason, and who took the device, with a final value above it.
 */
export async function seedServiceOrders(db: PrismaClient, owner: string, customer: string, item: string, device: { brand: string; model: string }, claimId: string, marked: Marked) {
  const w = serviceWriter(db, owner);
  const seller = { sellerNameSnapshot: `Negocio ${marked.ownerText}`, sellerPhoneSnapshot: marked.sellerPhone, sellerAddressSnapshot: `Local ${marked.ownerText}`, sellerNitSnapshot: marked.ownerText.slice(0, 30), termsSnapshot: `Condiciones ${marked.ownerText}` };
  const about = { customerId: customer, customerNameSnapshot: marked.name, customerPhoneSnapshot: marked.phone, deviceBrandId: device.brand, deviceModelId: device.model, deviceBrandLabel: "Marca",
    deviceModelLabel: "Modelo", deviceColor: "Negro", deviceImei: marked.serviceImei, deviceSerial: marked.serviceSerial, reportedFault: marked.fault, intakeNotes: marked.fault, accessories: ["CHARGER", "OTHER"],
    accessoriesNote: marked.fault, intakeChecklist: { powersOn: "FAIL", screen: "OK", moisture: "NOT_TESTED" }, ...seller };
  const id = randomUUID();
  // Received with mistakes and corrected at once (F4-2b): the event keeps the values before and after.
  const mistaken = { deviceImei: null, deviceSerial: `${marked.serviceSerial}X`, reportedFault: `Antes ${marked.fault}` };
  const repair = await w.create({ id, type: "REPAIR", ...about, ...mistaken, diagnosticPrice: 20000n, warrantyDays: 30, warrantyNote: marked.fault, unlockSecret: testSecret.encrypt(owner, id, marked.unlock) });
  await db.serviceOrderEvent.create({ data: { ownerId: owner, orderId: repair, action: "UNLOCK_VIEWED", operationId: randomUUID(), actorId: owner } });
  await w.editIntake(repair, { deviceImei: marked.serviceImei, deviceSerial: marked.serviceSerial, reportedFault: marked.fault });
  await w.note(repair, "INTERNAL", `Interna ${marked.fault}`); await w.note(repair, "CUSTOMER", `Para el cliente ${marked.fault}`);
  await w.photo(repair, 0); await w.photo(repair, 1);
  await w.move(repair, "DIAGNOSING");
  await w.move(repair, "QUOTED", { repairPrice: 150000n, workDescription: marked.fault });
  await w.move(repair, "APPROVED", { approvalMethod: "WHATSAPP", approvedAt: new Date(), approvalNote: marked.fault }, `Aprobó ${marked.fault}`);
  await w.move(repair, "IN_REPAIR");
  await w.lowerPrice(repair, { repairPrice: 140000n }, `Rebaja ${marked.fault}`);
  await w.usePart(repair, item, 1, 1000n, `Uso ${marked.fault}`);
  await w.restock(await w.usePart(repair, item, 2, 1000n), `No hizo falta ${marked.fault}`);
  await w.colleague(repair, marked.colleague, 40000n);
  await w.move(repair, "AT_COLLEAGUE"); await w.move(repair, "READY", { total: 140000n }); await w.move(repair, "DELIVERED");

  const followUpId = randomUUID();
  const followUp = await w.create({ id: followUpId, type: "WARRANTY", ...about, originOrderId: repair, outOfWarranty: true, outOfWarrantyReason: marked.fault, unlockSecret: testSecret.encrypt(owner, followUpId, marked.unlock) });
  await w.deleteUnlock(followUp);
  await w.move(followUp, "CANCELLED", { cancelReason: marked.fault }, marked.fault);

  const quick = await w.create({ type: "QUICK", workDescription: `Pasar música ${marked.ownerText}`, repairPrice: 10000n, ...seller });
  await w.move(quick, "DELIVERED", { total: 10000n });

  const claimOrder = await claimToService(db, owner, claimId, { deviceImei: marked.serviceImei, deviceSerial: marked.serviceSerial, reportedFault: marked.fault });
  await w.note(claimOrder, "INTERNAL", marked.fault); await w.photo(claimOrder, 0);
  await w.move(claimOrder, "DIAGNOSING"); await w.move(claimOrder, "IN_REPAIR"); await w.move(claimOrder, "READY", { total: 0n });
  await db.$transaction(async tx => { await w.move(claimOrder, "DELIVERED", {}, undefined, tx); await moveClaim(tx, owner, claimId, "CLOSED", "CLOSED", marked.fault); });
  await db.serviceSettings.update({ where: { ownerId: owner }, data: { printedTerms: `Condiciones ${marked.ownerText}` } });

  const { makeServiceOrderService } = await import("../services/service-order.service.js");
  const { makeSaleService } = await import("../services/sale.service.js");
  const service = makeServiceOrderService(db, testSecret), op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const money = (amount: string) => ({ method: "OTHER" as const, methodNote: marked.methodNote, reference: marked.reference, amount });
  const received = await service.create(owner, { ...op(), type: "REPAIR", customerId: customer, device: { modelId: device.model, imei: marked.serviceImei, serial: marked.serviceSerial }, reportedFault: marked.fault, accessories: [], checklist: {}, diagnosticPrice: 20000n, advance: money("5000") });
  const charged = received.order.id; let version = received.order.version;
  const then = async (work: Promise<{ order: { version: number } }>) => { version = (await work).order.version; };
  const wrong = await service.addAdvance(owner, charged, { ...op(), expectedVersion: version, advance: money("3000") });
  await then(service.voidAdvance(owner, charged, wrong.entryId, { ...op(), expectedVersion: wrong.order.version, reason: marked.reason }));
  await then(service.correctDevice(owner, charged, { ...op(), expectedVersion: version, brandName: "Marca", modelName: "Modelo corregido" }));
  await then(service.diagnose(owner, charged, { ...op(), expectedVersion: version })); await then(service.quote(owner, charged, { ...op(), expectedVersion: version, repairPrice: 90000n }));
  const costId = await w.usePart(charged, item, 1, 1000n);
  await then(service.reject(owner, charged, { ...op(), expectedVersion: version, reason: marked.fault, parts: [{ costId, decision: "INSTALLED" }] }));
  await then(service.ready(owner, charged, { ...op(), expectedVersion: version })); await then(service.deliver(owner, charged, { ...op(), expectedVersion: version, payments: [money("15000")] }));
  const fast = await service.create(owner, { ...op(), type: "QUICK", workDescription: `Vidrio ${marked.ownerText}`, price: 8000n });
  const { saleId } = await service.deliver(owner, fast.order.id, { ...op(), expectedVersion: fast.order.version, payments: [{ method: "CASH", amount: "8000" }] });
  const sale = await db.sale.findUniqueOrThrow({ where: { id: saleId! }, include: { lines: true } });
  await makeSaleService(db).returnSale(owner, sale.id, { ...op(), expectedVersion: sale.version, reason: marked.ownerText, lines: [{ saleLineId: sale.lines[0]!.id, receivedQuantity: 1, resellableQuantity: 0, damagedQuantity: 1 }], refundNow: { method: "CASH" } } as never);
  const helped = (await service.create(owner, { ...op(), type: "REPAIR", customerId: customer, device: { modelId: device.model }, reportedFault: marked.fault, accessories: [], checklist: {}, estimate: { amount: 20000n, note: marked.fault } })).order; version = helped.version;
  await then(service.setEstimate(owner, helped.id, { ...op(), expectedVersion: version, amount: 25000n, note: marked.fault, reason: marked.reason }));
  await then(service.diagnose(owner, helped.id, { ...op(), expectedVersion: version })); await then(service.quote(owner, helped.id, { ...op(), expectedVersion: version, repairPrice: 30000n }));
  await then(service.approve(owner, helped.id, { ...op(), expectedVersion: version, method: "CALL" })); await then(service.start(owner, helped.id, { ...op(), expectedVersion: version }));
  await then(service.sendColleague(owner, helped.id, { ...op(), expectedVersion: version, name: marked.colleague, note: marked.fault }));
  await then(service.returnColleague(owner, helped.id, { ...op(), expectedVersion: version, result: "READY", amount: 10000n }));
  await then(service.addProduct(owner, helped.id, { ...op(), expectedVersion: version, itemId: item, quantity: 1, billing: "CHARGED", finalUnitPrice: 20000n, discountReason: marked.discount }));
  await service.deliver(owner, helped.id, { ...op(), expectedVersion: version, payments: [{ method: "CASH", amount: "50000" }], pickupName: marked.name, confirmFinalValue: true });
  return { repair, followUp, quick, claimOrder, charged, returned: fast.order.id, helped: helped.id };
}
