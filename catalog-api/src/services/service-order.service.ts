import { createHash, randomUUID } from "node:crypto";
import { Prisma, type ServiceOrder, type ServiceOrderStatus } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma";
import { lockAccountForMoney } from "../repositories/account-lock";
import { datosDelNegocio } from "../repositories/business-profile.repository";
import { enqueueStoredFiles } from "../repositories/product-image-cleanup.repository";
import { SERVICE_PAGE_SIZE, type advanceServiceOrderSchema, type approveServiceOrderSchema, type deliverServiceOrderSchema, type estimateServiceOrderSchema, type quickSaleSchema, type deviceServiceOrderSchema, type voidAdvanceSchema, type cancelServiceOrderSchema, type abandonSchema, type addProductSchema, type colleagueCostSchema, type passToStockSchema, type reminderSchema, type returnColleagueSchema, type sendColleagueSchema, type CreateServiceOrder, type deleteUnlockSchema, type rejectServiceOrderSchema, type returnPartSchema, type usePartSchema, type intakeServiceOrderSchema, type priceServiceOrderSchema, type quoteServiceOrderSchema, type serviceNoteSchema,
  type ServiceOrderListQuery, type serviceSettingsSchema, type stepServiceOrderSchema, type unlockServiceOrderSchema } from "../schemas/service-order.schema";
import { imeiCheckDigitValid } from "./inventory-units";
import { canonicalRequest } from "./inventory-v2";
import { isReceiptRef, jsonSafe, receiptRef, refText } from "./receipt-ref";
import { lockInventoryWrite, writeDictionaryEvents } from "../repositories/inventory-v2.repository";
import { findOrCreateModel, type EventDraft } from "../repositories/item-compatibilities.repository";
import { bogotaToday } from "./receivables";
import { annullingNoteId, assertOpen, assertTransition, customerPays, estimateView, intakeChangesView, isFinal, isToAbandon, linkNotes, nextStatuses, OPEN_STATUSES, orderCode, outcomeFrom, planDeviceChange, planIntakeChange, planPriceChange, productsPay, ServiceOrderError, servicePays, serviceTotal, STATUS_GROUPS, WORKSHOP_STATUSES } from "./service-orders";
import { backFromColleague, correctColleagueCost, sendToColleague } from "./service-order-colleague";
import { REMINDER_DAYS, toAbandonSql, toRemindSql, waitingView } from "./service-order-pending";
import { addProduct, productOptions } from "./service-order-products";
import { passToStock, stockOptions } from "./service-order-stock";
import { type ClaimDecision, claimToWorkshop, endClaim, lockOrderClaim, warrantyInclude, warrantySource } from "./service-order-warranty";
import { costsView, partOptions, returnPart, settleParts, touch, usePart, type PartDecision } from "./service-order-parts";
import { chargeOrder, methodLabel, moneyView, monthProfit, recordAdvance, voidAdvance } from "./service-order-charge";
import { approveFinalValue, writeEstimate } from "./service-order-estimates";
import type { ServiceReport } from "./service-receipt-pdf";
import { serviceSecret, type makeServiceSecret } from "./service-secret";
import { authorIn } from "../config/business-context";

/**
 * Servicio técnico (docs/service-contract.md): the owner's orders. Receive, statuses, price, logbook, private photos, password of the device,
 * settings of the workshop and, since F4-5, advances and the delivery with its charge (service-order-charge.ts).
 *
 * - Every write: account money lock → receipt (compatibility_operations, resourceKind SERVICE_*) → customer → order FOR UPDATE, in one
 *   transaction and idempotent by operationId. Receipts keep ids, status and version only (S-2); a repetition reads the order again.
 * - The database sets versions, dates and outcome, and refuses what service-orders.ts already refused with a clear answer.
 * - The password of a device is never in an answer, receipt, hash or log, except in the answer of viewUnlock.
 */
type Tx = Prisma.TransactionClient;
const fail = (code: string, details?: Record<string, unknown>, text?: string): never => { throw new ServiceOrderError(code, details, text); };
const amount = (value: bigint | null) => value === null ? null : value.toString();
const iso = (value: Date | null) => value?.toISOString() ?? null;
const PHOTO_LIMIT = 8;
/** Version 1 is an account that never saved its settings (it may have no row, or the one its first order created for the numbers). */
const SETTINGS_DEFAULTS = { printedTerms: null as string | null, reminderDays: REMINDER_DAYS, abandonDays: 90, allowCredit: false, version: 1 };

type Step = z.infer<typeof stepServiceOrderSchema>;
type Operation = { operationId: string; requestId?: string };

const imeiWarning = (imei: string | null | undefined, done: string) => imei && imeiCheckDigitValid(imei) === false ? [{ code: "IMEI_CHECK_DIGIT", message: `El último dígito del IMEI no coincide. Revísalo en el equipo; ${done}.` }] : [];

export function makeServiceOrderService(database = prisma, secret: ReturnType<typeof makeServiceSecret> = serviceSecret) {
  /** One idempotent write. `input` is what the hash covers: never the password of a device (a PIN is guessed from its hash). */
  async function write(ownerId: string, resourceKind: string, resourceId: string, input: Operation, work: (tx: Tx, dictionary: EventDraft[]) => Promise<Record<string, unknown>>, locks: "account" | "money" | "money-group" = "account") {
    const requestHash = createHash("sha256").update(canonicalRequest({ resourceKind, resourceId, input: jsonSafe(input) })).digest("hex");
    return database.$transaction(async tx => {
      // A brand or a model by name: also the locks of the dictionary, in the order of Inventario (Agents.md), before the receipt. With an IMEI that enters: the one of the identities.
      if (locks === "account") await lockAccountForMoney(tx, ownerId); else await lockInventoryWrite(tx, ownerId, locks);
      const prior = await tx.compatibilityOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId: input.operationId } } });
      if (prior) {
        if (prior.requestHash !== requestHash || prior.resourceKind !== resourceKind || prior.resourceId !== resourceId || !isReceiptRef(prior.responseSnapshot)) return fail("IDEMPOTENCY_CONFLICT");
        return { ref: prior.responseSnapshot, idempotent: true };
      }
      const dictionary: EventDraft[] = [], ref = receiptRef(await work(tx, dictionary));
      await tx.compatibilityOperation.create({ data: { ownerId, operationId: input.operationId, resourceKind, resourceId, requestHash, responseSnapshot: ref as Prisma.InputJsonObject } });
      await writeDictionaryEvents(tx, ownerId, input.operationId, dictionary);
      return { ref, idempotent: false };
    }, { timeout: 30000 });
  }
  async function lockOrder(tx: Tx, ownerId: string, id: string, expectedVersion?: number) {
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM service_orders WHERE id = ${id} AND "ownerId" = ${ownerId} FOR UPDATE`;
    if (!row) return fail("SERVICE_ORDER_NOT_FOUND");
    const order = await tx.serviceOrder.findUniqueOrThrow({ where: { id } });
    if (expectedVersion !== undefined && order.version !== expectedVersion) fail("SERVICE_VERSION_CONFLICT", { version: order.version, status: order.status });
    return order;
  }
  /** An operation with the money of the customer: its row goes before the one of the order (Agents.md). The customer of an order never changes. */
  async function lockWithCustomer(tx: Tx, ownerId: string, id: string, expectedVersion: number) {
    const found = await tx.serviceOrder.findFirst({ where: { id, ownerId }, select: { customerId: true } });
    if (!found) return fail("SERVICE_ORDER_NOT_FOUND");
    if (found.customerId) await tx.$queryRaw`SELECT id FROM customers WHERE id = ${found.customerId} AND "ownerId" = ${ownerId} FOR UPDATE`;
    return lockOrder(tx, ownerId, id, expectedVersion);
  }
  /** The end of an order: also the sale and the claim of a warranty, between the customer and the order (Agents.md). */
  async function lockToEnd(tx: Tx, ownerId: string, id: string, expectedVersion: number) {
    const found = await tx.serviceOrder.findFirst({ where: { id, ownerId }, select: { customerId: true, warrantyClaimId: true } });
    if (!found) return fail("SERVICE_ORDER_NOT_FOUND");
    if (found.customerId) await tx.$queryRaw`SELECT id FROM customers WHERE id = ${found.customerId} AND "ownerId" = ${ownerId} FOR UPDATE`;
    const claim = await lockOrderClaim(tx, ownerId, found.warrantyClaimId);
    return { order: await lockOrder(tx, ownerId, id, expectedVersion), claim };
  }
  const event = (tx: Tx, ownerId: string, orderId: string, operationId: string, data: Pick<Prisma.ServiceOrderEventUncheckedCreateInput, "action" | "statusVersion" | "fromStatus" | "toStatus" | "reason" | "changes">) =>
    tx.serviceOrderEvent.create({ data: { ...data, ownerId, orderId, operationId, actorId: authorIn(ownerId) } });
  const receipt = (order: Pick<ServiceOrder, "id" | "status" | "version">) => ({ orderId: order.id, status: order.status, version: order.version });

  /** A change of status with its event. The total of READY (and of a quick service delivered at once) is calculated here, never received. */
  async function move(tx: Tx, order: ServiceOrder, to: ServiceOrderStatus, operationId: string, data: Prisma.ServiceOrderUncheckedUpdateInput = {}, reason: string | null = null) {
    const total = to === "READY" || (to === "DELIVERED" && order.status !== "READY") ? { total: serviceTotal({ ...order, outcome: outcomeFrom(order.status) }) } : {};
    const after = await tx.serviceOrder.update({ where: { id: order.id }, data: { ...data, ...total, status: to } });
    await event(tx, order.ownerId, order.id, operationId, { action: "STATUS", statusVersion: after.statusVersion, fromStatus: order.status, toStatus: to, reason });
    return after;
  }
  async function step(ownerId: string, id: string, kind: string, to: ServiceOrderStatus, input: Step, data: (order: ServiceOrder) => Prisma.ServiceOrderUncheckedUpdateInput = () => ({}), settle?: { parts: PartDecision[]; reason: string }) {
    const { idempotent } = await write(ownerId, `SERVICE_ORDER_${kind}`, id, input, async tx => {
      const { order, claim } = to === "CANCELLED" ? await lockToEnd(tx, ownerId, id, input.expectedVersion) : { order: await lockOrder(tx, ownerId, id, input.expectedVersion), claim: null };
      assertTransition(order, to);
      // F4-3: before the change of status: a cancelled order takes no more movements.
      if (settle) await settleParts(tx, order, input.operationId, settle.parts, settle.reason);
      const after = await move(tx, order, to, input.operationId, data(order), input.reason ?? null);
      await endClaim(tx, after, claim, input.operationId);
      return receipt(after);
    });
    return { order: await detail(ownerId, id), idempotent };
  }

  /** One snapshot for the order and its money: a delivery between two readings would give an order with half of it. */
  const detail = (ownerId: string, id: string) => database.$transaction(tx => read(tx, ownerId, id), { isolationLevel: "RepeatableRead", timeout: 15000 });
  async function read(tx: Tx, ownerId: string, id: string) {
    const order = await tx.serviceOrder.findFirst({ where: { id, ownerId }, include: {
      events: { orderBy: [{ createdAt: "asc" }, { orderVersion: "asc" }, { id: "asc" }], include: { actor: { select: { user: { select: { name: true } } } } } },
      notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { author: { select: { user: { select: { name: true } } } } } },
      photos: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      estimates: { orderBy: { position: "asc" }, include: { actor: { select: { user: { select: { name: true } } } } } },
      costs: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { item: { select: { name: true, sku: true } } } },
      ...warrantyInclude, stockItem: { select: { id: true, name: true, productId: true } }, followUps: { where: { type: "WARRANTY" }, orderBy: { number: "desc" }, select: { id: true, number: true, status: true } },
    } });
    if (!order) return fail("SERVICE_ORDER_NOT_FOUND");
    const reminderDays = (await settingsRow(tx, ownerId))?.reminderDays ?? SETTINGS_DEFAULTS.reminderDays, claim = order.warrantyClaim, pays = customerPays(order, productsPay(order.costs)), estimate = estimateView(order.estimates, order, pays);
    return {
      id: order.id, number: order.number, code: orderCode(order.number), type: order.type, status: order.status, version: order.version, nextStatuses: nextStatuses(order.type, order.status, isToAbandon(order)),
      customer: order.customerId ? { id: order.customerId, name: order.customerNameSnapshot, phone: order.customerPhoneSnapshot } : null,
      device: { brandId: order.deviceBrandId, brand: order.deviceBrandLabel, modelId: order.deviceModelId, model: order.deviceModelLabel, color: order.deviceColor, imei: order.deviceImei, serial: order.deviceSerial },
      reportedFault: order.reportedFault, intakeNotes: order.intakeNotes, accessories: order.accessories, accessoriesNote: order.accessoriesNote, checklist: order.intakeChecklist, workDescription: order.workDescription,
      diagnosticPrice: amount(order.diagnosticPrice), repairPrice: amount(order.repairPrice), total: amount(order.total), customerPays: amount(pays), outcome: order.outcome,
      // F4-8: the estimate in force, and every one with who wrote it and why. It is never part of what the customer pays.
      estimate: estimate && { ...estimate, amount: estimate.amount.toString(), previous: amount(estimate.previous) }, pickupName: order.pickupName,
      estimates: order.estimates.map(row => ({ id: row.id, kind: row.kind, amount: row.amount.toString(), note: row.note, reason: row.reason, actorName: row.actor.user.name, createdAt: iso(row.createdAt) })),
      // F4-3: the costs are only for the owner: nothing of this is for the customer's receipt.
      ...costsView(order, order.costs),
      // F4-5: the advances, what was charged (null without a charge) and the credit of the customer that is not reserved.
      ...await moneyView(tx, order),
      warranty: { days: order.warrantyDays, note: order.warrantyNote, endsOn: order.warrantyEndsOn?.toISOString().slice(0, 10) ?? null },
      // F4-6: where a warranty comes from, the ones this repair had, how long the device has been waiting and the product it became.
      origin: order.originOrder ? { orderId: order.originOrder.id, code: orderCode(order.originOrder.number), warrantyEndsOn: order.originOrder.warrantyEndsOn?.toISOString().slice(0, 10) ?? null } : null,
      claim: claim ? { id: claim.id, saleId: claim.saleId, status: claim.status, version: claim.version, itemId: claim.itemId, unitId: claim.unitId, product: claim.saleLine.itemName } : null,
      outOfWarranty: order.outOfWarranty, outOfWarrantyReason: order.outOfWarrantyReason, followUps: order.followUps.map(row => ({ id: row.id, code: orderCode(row.number), status: row.status, open: !isFinal(row.status) })),
      waiting: waitingView(order, reminderDays), stock: order.stockItem ? { itemId: order.stockItem.id, productId: order.stockItem.productId, unitId: order.stockUnitId, name: order.stockItem.name } : null,
      approval: order.approvedAt ? { method: order.approvalMethod, approvedAt: iso(order.approvedAt), note: order.approvalNote } : null,
      cancelReason: order.cancelReason, abandonDays: order.abandonDays, toAbandon: isToAbandon(order), hasUnlockCode: order.unlockSecret !== null,
      // F4-4: what the receipt and the messages say of the business: the copy of the day of the reception.
      receipt: { businessName: order.sellerNameSnapshot, businessAddress: order.sellerAddressSnapshot, terms: order.termsSnapshot },
      createdAt: iso(order.createdAt), readyAt: iso(order.readyAt), deliveredAt: iso(order.deliveredAt), abandonedAt: iso(order.abandonedAt), cancelledAt: iso(order.cancelledAt),
      history: order.events.map(row => ({ id: row.id, action: row.action, fromStatus: row.fromStatus, toStatus: row.toStatus, diagnosticPrice: amount(row.diagnosticPrice), repairPrice: amount(row.repairPrice),
        reason: row.reason, changes: intakeChangesView(row.changes), actorId: row.actorId, actorName: row.actor.user.name, createdAt: iso(row.createdAt) })),
      notes: linkNotes(order.notes).map(row => ({ id: row.id, visibility: row.visibility, body: row.body, annulsId: row.annulsId, annulledById: row.annulledById, authorId: row.authorId, authorName: row.author.user.name, createdAt: iso(row.createdAt) })),
      // `storagePath` stays in the API: the route changes it for two URLs of ten minutes.
      photos: order.photos.map(row => ({ id: row.id, storagePath: row.storagePath, createdAt: iso(row.createdAt) })),
    };
  }

  /** An existing customer of the account, or a new one in this same transaction. */
  async function customerFor(tx: Tx, ownerId: string, input: Pick<CreateServiceOrder, "customer" | "customerId">, kept = false) {
    if (input.customer) {
      const { fullName, phone, email, address, notes } = input.customer;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"customer-phone-v1:" + ownerId}), hashtext(${phone}))`;
      const repeated = await tx.customer.findFirst({ where: { ownerId, phone }, select: { id: true } });
      return { customer: await tx.customer.create({ data: { ownerId, fullName, phone, email, address, notes } }), repeated: repeated !== null };
    }
    if (!input.customerId) return { customer: null, repeated: false };
    await tx.$queryRaw`SELECT id FROM customers WHERE id = ${input.customerId} AND "ownerId" = ${ownerId} FOR UPDATE`;
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, ownerId } });
    if (!customer) return fail("CUSTOMER_NOT_FOUND");
    if (customer.anonymizedAt) fail("CUSTOMER_ANONYMIZED");
    if (customer.archivedAt && !kept) fail("CUSTOMER_ARCHIVED");
    return { customer, repeated: false };
  }
  /** F4-6: the customer of a warranty is the one of the repair or of the sale, also if it was archived since. */
  async function warrantyCustomer(tx: Tx, ownerId: string, input: Extract<CreateServiceOrder, { type: "WARRANTY" }>) {
    const from = input.originOrderId ? await tx.serviceOrder.findFirst({ where: { id: input.originOrderId, ownerId }, select: { customerId: true } })
      : await tx.sale.findFirst({ where: { userId: ownerId, warrantyClaims: { some: { id: input.claimId!, ownerId } } }, select: { customerId: true } });
    if (from?.customerId && (input.customerId || input.customer)) fail("SERVICE_WARRANTY_CUSTOMER");
    return from?.customerId ? customerFor(tx, ownerId, { customerId: from.customerId }, true) : customerFor(tx, ownerId, input);
  }
  /** The model of the dictionary, with a copy of its names: renaming it later does not change the order. */
  async function deviceFor(tx: Tx, ownerId: string, device: Exclude<CreateServiceOrder, { type: "WARRANTY" }>["device"], dictionary: EventDraft[]) {
    if (!device) return {};
    let modelId = device.modelId;
    if (!modelId) {
      const found = await findOrCreateModel(tx, ownerId, { brandName: device.brandName!, modelName: device.modelName! }, (code, details) => fail(code, details));
      modelId = found.modelId; dictionary.push(...found.events);
    }
    const names = { where: { isCanonical: true, retiredAt: null }, take: 1, select: { label: true } };
    const model = await tx.deviceModel.findFirst({ where: { id: modelId, ownerId }, include: { names, brand: { include: { names } } } });
    if (!model) return fail("MODEL_NOT_FOUND");
    const label = model.names[0]?.label, brand = model.brand.names[0]?.label;
    if (model.retiredAt || model.brand.retiredAt || !label || !brand) return fail("DEVICE_RETIRED");
    return { deviceBrandId: model.brandId, deviceBrandLabel: brand, deviceModelId: model.id, deviceModelLabel: label, deviceColor: device.color ?? null, deviceImei: device.imei ?? null, deviceSerial: device.serial ?? null };
  }
  /** A new order and its first event, inside the write that holds the locks. Shared by «Recibir» and by the quick service of Vender (F4-7). */
  async function newOrder(tx: Tx, ownerId: string, input: CreateServiceOrder, unlock: { kind: string; value: string } | null, dictionary: EventDraft[], warnings: { code: string; message: string }[]) {
    const { customer, repeated } = input.type === "WARRANTY" ? await warrantyCustomer(tx, ownerId, input) : await customerFor(tx, ownerId, input);
    // F4-6: the device of a warranty is the one that was repaired or sold.
    const source = input.type === "WARRANTY" ? await warrantySource(tx, ownerId, input) : null, device = input.type === "WARRANTY" ? source!.data : await deviceFor(tx, ownerId, input.device, dictionary);
    const business = await datosDelNegocio(ownerId, tx), id = randomUUID();
    // In the same transaction: if the order fails, its number goes back.
    const [counter] = await tx.$queryRaw<{ number: number; abandonDays: number; printedTerms: string | null }[]>`INSERT INTO service_settings ("ownerId", "lastOrderNumber", "updatedAt") VALUES (${ownerId}, 1, CURRENT_TIMESTAMP)
      ON CONFLICT ("ownerId") DO UPDATE SET "lastOrderNumber" = service_settings."lastOrderNumber" + 1 RETURNING "lastOrderNumber" AS number, "abandonDays", "printedTerms"`;
    const order = await tx.serviceOrder.create({ data: {
      id, ownerId, createdById: authorIn(ownerId), number: counter!.number, type: input.type, ...device,
      ...(customer ? { customerId: customer.id, customerNameSnapshot: customer.fullName, customerPhoneSnapshot: customer.phone } : {}),
      ...(input.type !== "QUICK"
        ? { reportedFault: input.reportedFault, intakeNotes: input.intakeNotes ?? null, accessories: input.accessories, accessoriesNote: input.accessoriesNote ?? null, intakeChecklist: input.checklist,
          diagnosticPrice: input.type === "REPAIR" ? input.diagnosticPrice ?? null : null, unlockSecret: unlock ? sealed(ownerId, id, unlock) : null }
        : { workDescription: input.workDescription, repairPrice: input.price }),
      abandonDays: counter!.abandonDays, termsSnapshot: counter!.printedTerms,
      sellerNameSnapshot: business.name.slice(0, 100) || null, sellerPhoneSnapshot: (business.phone ?? business.whatsappPhone)?.slice(0, 30) ?? null, sellerAddressSnapshot: business.address?.slice(0, 250) ?? null, sellerNitSnapshot: business.nit?.slice(0, 30) ?? null,
    } });
    await event(tx, ownerId, id, input.operationId, { action: "STATUS", statusVersion: 1, toStatus: "RECEIVED" });
    if (unlock) await event(tx, ownerId, id, input.operationId, { action: "UNLOCK_SAVED" });
    if (source?.claim) await claimToWorkshop(tx, order, source.claim, input.operationId);
    if (input.type === "REPAIR" && input.advance) await recordAdvance(tx, order, input.operationId, input.advance);
    if (input.type === "REPAIR" && input.estimate) await writeEstimate(tx, order, input.operationId, input.estimate);
    if (repeated) warnings.push({ code: "CUSTOMER_PHONE_MATCH", message: "Ya existe otro cliente con este teléfono. Revisa la coincidencia; la orden se creó." });
    if (input.type !== "WARRANTY") warnings.push(...imeiWarning(input.device?.imei, "la orden se creó"));
    return order;
  }
  const sealed = (ownerId: string, id: string, unlock: { kind: string; value: string }) => secret.encrypt(ownerId, id, JSON.stringify({ k: unlock.kind, v: unlock.value }));

  const settingsRow = (reader: Pick<Tx, "serviceSettings">, ownerId: string) => reader.serviceSettings.findUnique({ where: { ownerId }, select: { printedTerms: true, reminderDays: true, abandonDays: true, allowCredit: true, version: true } });
  /** `unlockAvailable` false: SERVICE_SECRET_KEYS is missing or wrong in the server, and the panel disables the field. */
  /** `estimates` (F4-8) tells the panel that this API takes the estimated value: the API of before refuses a body with it. */
  const getSettings = async (ownerId: string) => ({ ...(await settingsRow(database, ownerId) ?? SETTINGS_DEFAULTS), unlockAvailable: secret.available(), estimates: true });

  return {
    detail,
    /** F4-8: the data of «Orden de servicio», one by one and as they are now: the password, the internal notes, the costs and the colleague are not even read. `logo`: the current one, as in the quotations. */
    async reportData(ownerId: string, id: string): Promise<{ report: ServiceReport; logo: string | null }> {
      return database.$transaction(async tx => {
        const order = await tx.serviceOrder.findFirst({ where: { id, ownerId }, select: { id: true, ownerId: true, customerId: true, type: true, status: true, outcome: true, number: true, createdAt: true, deliveredAt: true, pickupName: true, sellerNameSnapshot: true, sellerPhoneSnapshot: true, sellerAddressSnapshot: true, sellerNitSnapshot: true,
          termsSnapshot: true, abandonDays: true, customerNameSnapshot: true, customerPhoneSnapshot: true, deviceBrandLabel: true, deviceModelLabel: true, deviceColor: true, deviceImei: true, deviceSerial: true, accessories: true, accessoriesNote: true, intakeChecklist: true, reportedFault: true,
          workDescription: true, diagnosticPrice: true, repairPrice: true, total: true, warrantyDays: true, warrantyNote: true, warrantyEndsOn: true, ...warrantyInclude,
          events: { where: { action: { in: ["INTAKE_EDITED", "DEVICE_CORRECTED"] } }, orderBy: { createdAt: "desc" }, select: { createdAt: true, changes: true } },
          estimates: { orderBy: { position: "asc" }, select: { kind: true, amount: true, note: true } },
          costs: { where: { kind: { in: ["PART", "PRODUCT"] }, restockedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { billing: true, quantity: true, unitPrice: true, unitDiscount: true, restockedAt: true, item: { select: { name: true } } } },
          notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, visibility: true } } } });
        if (!order) return fail("SERVICE_ORDER_NOT_FOUND");
        // The internal notes are not printed, so a correction of only them leaves the document as it was.
        const corrected = order.events.find(row => Object.keys((row.changes ?? {}) as object).some(field => field !== "intakeNotes"));
        const shown = linkNotes(order.notes).filter(note => note.visibility === "CUSTOMER" && !note.annulledById).map(note => note.id);
        const notes = await tx.serviceOrderNote.findMany({ where: { id: { in: shown }, ownerId, visibility: "CUSTOMER" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { body: true } });
        const { charge, advances } = await moneyView(tx, order), products = productsPay(order.costs), estimate = estimateView(order.estimates, order, null), name = deviceName(order);
        return { logo: (await datosDelNegocio(ownerId, tx)).logoUrl, report: {
          number: order.number, type: order.type, status: order.status, outcome: order.outcome, printedAt: new Date(), receivedAt: order.createdAt, correctedAt: corrected?.createdAt ?? null,
          seller: { name: order.sellerNameSnapshot, phone: order.sellerPhoneSnapshot, address: order.sellerAddressSnapshot, nit: order.sellerNitSnapshot }, terms: order.termsSnapshot, abandonDays: order.abandonDays,
          customer: order.customerId ? { name: order.customerNameSnapshot, phone: order.customerPhoneSnapshot } : null, warrantyOf: warrantyOf(order), device: name || order.type !== "QUICK" ? { name, color: order.deviceColor, imei: order.deviceImei, serial: order.deviceSerial } : null,
          accessories: order.accessories, accessoriesNote: order.accessoriesNote, checklist: (order.intakeChecklist ?? {}) as Record<string, string>, reportedFault: order.reportedFault, diagnosticPrice: order.diagnosticPrice,
          estimate: estimate && { amount: estimate.amount, note: estimate.note, previous: estimate.previous }, workDescription: order.workDescription, notes: notes.map(note => note.body),
          advances: advances.entries.filter(entry => !entry.voided).map(entry => ({ label: methodLabel(entry.method, entry.methodNote), amount: BigInt(entry.amount), at: new Date(entry.createdAt) })),
          included: order.costs.filter(row => row.billing !== "CHARGED").map(row => ({ name: row.item!.name, quantity: row.quantity! })),
          products: order.costs.filter(row => row.billing === "CHARGED").map(row => ({ name: row.item!.name, quantity: row.quantity!, total: productsPay([row]) })),
          service: servicePays(order), total: customerPays(order, products),
          delivery: order.status !== "DELIVERED" ? null : { at: order.deliveredAt!, pickupName: order.pickupName, finalApproved: order.estimates.some(row => row.kind === "FINAL_APPROVED"),
            payments: charge?.payments.map(row => ({ label: row.label, amount: BigInt(row.amount), at: new Date(row.createdAt) })) ?? [], balance: BigInt(charge?.balance ?? 0), dueDate: charge?.dueDate ?? null, returned: charge?.status === "RETURNED",
            warranty: order.warrantyEndsOn ? { days: order.warrantyDays, endsOn: order.warrantyEndsOn.toISOString().slice(0, 10), note: order.warrantyNote } : null } } };
      }, { isolationLevel: "RepeatableRead", timeout: 15000 });
    },
    async list(ownerId: string, query: ServiceOrderListQuery) {
      // Each order has its own days, so the ones past them are asked first.
      const waiting = query.group === "toAbandon" ? toAbandonSql : query.group === "toRemind" ? toRemindSql : null;
      const late = waiting && (await database.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT o.id FROM service_orders o WHERE o."ownerId" = ${ownerId} AND ${waiting}`)).map(row => row.id);
      const reminderDays = (await settingsRow(database, ownerId))?.reminderDays ?? SETTINGS_DEFAULTS.reminderDays;
      const rows = await database.serviceOrder.findMany({
        where: { ...serviceOrderWhere(ownerId, query), ...(late ? { id: { in: late } } : {}) }, orderBy: { number: "desc" }, skip: (query.page - 1) * SERVICE_PAGE_SIZE, take: SERVICE_PAGE_SIZE + 1,
        // Named one by one: the password is not even read for a list.
        select: { id: true, number: true, type: true, status: true, version: true, customerId: true, customerNameSnapshot: true, customerPhoneSnapshot: true, deviceBrandLabel: true, deviceModelLabel: true, deviceColor: true,
          reportedFault: true, workDescription: true, diagnosticPrice: true, repairPrice: true, total: true, createdAt: true, readyAt: true, abandonDays: true, lastReminderAt: true, ...warrantyInclude, estimates: { where: { kind: "ESTIMATE" }, orderBy: { position: "desc" }, take: 1, select: { amount: true } },
          costs: { where: { OR: [{ billing: "CHARGED", restockedAt: null }, { kind: "COLLEAGUE", returnedAt: null }] }, select: { billing: true, quantity: true, unitPrice: true, unitDiscount: true, restockedAt: true, colleagueName: true } } },
      });
      return {
        orders: rows.slice(0, SERVICE_PAGE_SIZE).map(row => ({ id: row.id, number: row.number, code: orderCode(row.number), type: row.type, status: row.status, version: row.version,
          customer: row.customerId ? { id: row.customerId, name: row.customerNameSnapshot, phone: row.customerPhoneSnapshot } : null, device: { brand: row.deviceBrandLabel, model: row.deviceModelLabel, color: row.deviceColor },
          // F4-6: the product of a claim, who has the device and how long it has been waiting.
          estimate: amount(row.estimates[0]?.amount ?? null), product: row.warrantyClaim?.saleLine.itemName ?? null, colleague: row.status === "AT_COLLEAGUE" ? row.costs.find(cost => cost.colleagueName)?.colleagueName ?? null : null, waiting: waitingView(row, reminderDays),
          reportedFault: row.reportedFault, workDescription: row.workDescription, diagnosticPrice: amount(row.diagnosticPrice), repairPrice: amount(row.repairPrice), total: amount(row.total), customerPays: amount(customerPays(row, productsPay(row.costs))), createdAt: iso(row.createdAt), readyAt: iso(row.readyAt), toAbandon: isToAbandon(row) })),
        page: query.page, pageSize: SERVICE_PAGE_SIZE, hasMore: rows.length > SERVICE_PAGE_SIZE,
      };
    },
    /** The cards and filters of the design. `toAbandon` and `toRemind` are part of `ready`, and `atColleague` of `inWorkshop`. `monthProfit`: «Ganancia del mes», with the same rules as Inicio. */
    async summary(ownerId: string) {
      const rows = await database.$queryRaw<{ status: ServiceOrderStatus; total: number; late: number; remind: number }[]>(Prisma.sql`SELECT o.status::text AS status, count(*)::int AS total,
        (count(*) FILTER (WHERE ${toAbandonSql}))::int AS late, (count(*) FILTER (WHERE ${toRemindSql}))::int AS remind FROM service_orders o WHERE o."ownerId" = ${ownerId} GROUP BY o.status`);
      const of = (list: readonly ServiceOrderStatus[]) => rows.filter(row => list.includes(row.status)).reduce((total, row) => total + row.total, 0);
      const { toDiagnose, waitingApproval, inRepair, atColleague, ready } = STATUS_GROUPS;
      return { open: of(OPEN_STATUSES), inWorkshop: of(WORKSHOP_STATUSES), atColleague: of(atColleague), toDiagnose: of(toDiagnose), waitingApproval: of(waitingApproval), inRepair: of(inRepair),
        ready: of(ready), toAbandon: rows.reduce((total, row) => total + row.late, 0), toRemind: rows.reduce((total, row) => total + row.remind, 0), delivered: of(["DELIVERED"]), abandoned: of(["ABANDONED"]), cancelled: of(["CANCELLED"]), monthProfit: await monthProfit(database, ownerId) };
    },

    async create(ownerId: string, input: CreateServiceOrder) {
      const unlock = input.type !== "QUICK" ? input.unlock ?? null : null, warnings: { code: string; message: string }[] = [];
      const hashed = { ...input, ...(input.type === "QUICK" ? {} : { unlock: unlock !== null }) } as Operation;
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_CREATE", ownerId, hashed, async (tx, dictionary) => receipt(await newOrder(tx, ownerId, input, unlock, dictionary, warnings)),
        input.type !== "WARRANTY" && input.device && !input.device.modelId ? "money-group" : "account");
      return { order: await detail(ownerId, refText(ref, "orderId")), warnings, idempotent };
    },

    diagnose: (ownerId: string, id: string, input: Step) => step(ownerId, id, "DIAGNOSE", "DIAGNOSING", input),
    /** The single price the customer sees, and the diagnosis. Afterwards the price changes with changePrice. */
    quote: (ownerId: string, id: string, input: z.infer<typeof quoteServiceOrderSchema>) => step(ownerId, id, "QUOTE", "QUOTED", input, () => ({
      repairPrice: input.repairPrice, ...(input.diagnosticPrice !== undefined ? { diagnosticPrice: input.diagnosticPrice } : {}), ...(input.workDescription ? { workDescription: input.workDescription } : {}) })),
    approve: (ownerId: string, id: string, input: z.infer<typeof approveServiceOrderSchema>) => step(ownerId, id, "APPROVE", "APPROVED", input, order => {
      const now = new Date(), approvedAt = input.approvedAt ? new Date(input.approvedAt) : now;
      // Five minutes for a clock that is not exact.
      if (approvedAt.getTime() > now.getTime() + 300_000 || bogotaToday(approvedAt) < bogotaToday(order.createdAt)) fail("SERVICE_APPROVAL_DATE_INVALID");
      return { approvalMethod: input.method, approvedAt, approvalNote: input.note ?? null };
    }),
    reject: (ownerId: string, id: string, input: z.infer<typeof rejectServiceOrderSchema>) => step(ownerId, id, "REJECT", "REJECTED", input, undefined, { parts: input.parts ?? [], reason: "Presupuesto rechazado" }),
    start: (ownerId: string, id: string, input: Step) => step(ownerId, id, "START", "IN_REPAIR", input),
    notRepairable: (ownerId: string, id: string, input: Step) => step(ownerId, id, "NOT_REPAIRABLE", "NOT_REPAIRABLE", input),
    ready: (ownerId: string, id: string, input: Step) => step(ownerId, id, "READY", "READY", input),
    /** The database also clears the password of the device. */
    cancel: (ownerId: string, id: string, input: z.infer<typeof cancelServiceOrderSchema>) => step(ownerId, id, "CANCEL", "CANCELLED", input, () => ({ cancelReason: input.reason }), { parts: input.parts ?? [], reason: "Orden cancelada" }),

    /** One route for every change of price: planPriceChange says if it just changes, goes down with its event or has to be approved again. */
    async changePrice(ownerId: string, id: string, input: z.infer<typeof priceServiceOrderSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_PRICE", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        const { kind, ...prices } = planPriceChange(order, input);
        if (kind === "REQUOTE") return receipt(await move(tx, order, "QUOTED", input.operationId, prices, input.reason ?? null));
        const after = await tx.serviceOrder.update({ where: { id }, data: { ...prices, ...(order.status === "READY" ? { total: serviceTotal({ ...order, ...prices, outcome: order.outcome! }) } : {}) } });
        if (kind === "LOWER") await event(tx, ownerId, id, input.operationId, { action: "PRICE_LOWERED", reason: input.reason ?? null });
        return receipt(after);
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    /** F4-8: the estimated value, the first one or a change with its reason. The price, the diagnosis and the quote stay as they are. */
    async setEstimate(ownerId: string, id: string, input: z.infer<typeof estimateServiceOrderSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_ESTIMATE", id, input, async tx => {
        const row = await writeEstimate(tx, await lockOrder(tx, ownerId, id, input.expectedVersion), input.operationId, input);
        return { ...receipt(await touch(tx, id)), estimateId: row.id };
      });
      return { order: await detail(ownerId, id), estimateId: refText(ref, "estimateId"), idempotent };
    },

    /** F4-2b: corrects the reception while the order is open. The event keeps each value before and after, and the receipt none. */
    async editIntake(ownerId: string, id: string, input: z.infer<typeof intakeServiceOrderSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_INTAKE", id, input, async tx => {
        const { data, changes } = planIntakeChange(await lockOrder(tx, ownerId, id, input.expectedVersion), input);
        const after = await tx.serviceOrder.update({ where: { id }, data });
        await event(tx, ownerId, id, input.operationId, { action: "INTAKE_EDITED", changes: changes as Prisma.InputJsonObject });
        return receipt(after);
      });
      return { order: await detail(ownerId, id), warnings: idempotent ? [] : imeiWarning(input.imei, "el cambio se guardó"), idempotent };
    },

    /** F4-5: the brand and the model written wrong, with both in the event. The color, the IMEI and the serial stay. */
    async correctDevice(ownerId: string, id: string, input: z.infer<typeof deviceServiceOrderSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_DEVICE", id, input, async (tx, dictionary) => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        if (!order.deviceModelId) fail("SERVICE_INTAKE_FIELD", { field: "device" }, "Esta orden no tiene un equipo que corregir.");
        const { deviceBrandId, deviceBrandLabel, deviceModelId, deviceModelLabel } = await deviceFor(tx, ownerId, input, dictionary) as Required<Awaited<ReturnType<typeof deviceFor>>>;
        const { data, changes } = planDeviceChange(order, { deviceBrandId, deviceBrandLabel, deviceModelId, deviceModelLabel });
        const after = await tx.serviceOrder.update({ where: { id }, data });
        await event(tx, ownerId, id, input.operationId, { action: "DEVICE_CORRECTED", changes: changes as Prisma.InputJsonObject });
        return receipt(after);
      }, input.modelId ? "account" : "money-group");
      return { order: await detail(ownerId, id), idempotent };
    },

    // ---- F4-5: advances ----
    /** Money received before the delivery: credit of the customer that is only for this order while it is open. */
    async addAdvance(ownerId: string, id: string, input: z.infer<typeof advanceServiceOrderSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_ADVANCE", id, input, async tx => {
        const order = await lockWithCustomer(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        const entry = await recordAdvance(tx, order, input.operationId, input.advance);
        return { ...receipt(await touch(tx, id)), entryId: entry.id };
      });
      return { order: await detail(ownerId, id), entryId: refText(ref, "entryId"), idempotent };
    },
    async voidAdvance(ownerId: string, id: string, entryId: string, input: z.infer<typeof voidAdvanceSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_ADVANCE_VOID", entryId, input, async tx => {
        const order = await lockWithCustomer(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        await voidAdvance(tx, order, entryId, input.operationId, input.reason);
        return { ...receipt(await touch(tx, id)), entryId };
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    // ---- F4-3: parts (service-order-parts.ts) ----
    async partOptions(ownerId: string, id: string, q: string) {
      return database.$transaction(async tx => partOptions(tx, await tx.serviceOrder.findFirst({ where: { id, ownerId } }) ?? fail("SERVICE_ORDER_NOT_FOUND"), q), { isolationLevel: "RepeatableRead" });
    },
    async usePart(ownerId: string, id: string, input: z.infer<typeof usePartSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_PART", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        const { after, costId } = await usePart(tx, order, input);
        return { ...receipt(after), costId };
      });
      return { order: await detail(ownerId, id), costId: refText(ref, "costId"), idempotent };
    },
    /** A part that was not installed. The reason stays with the cost, not in the receipt. */
    async returnPart(ownerId: string, id: string, costId: string, input: z.infer<typeof returnPartSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_PART_RETURN", costId, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        return { ...receipt(await returnPart(tx, order, costId, input.reason)), costId };
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    // ---- F4-6: products of the inventory (service-order-products.ts) ----
    async productOptions(ownerId: string, id: string, q: string) {
      return database.$transaction(async tx => productOptions(tx, await tx.serviceOrder.findFirst({ where: { id, ownerId } }) ?? fail("SERVICE_ORDER_NOT_FOUND"), q), { isolationLevel: "RepeatableRead" });
    },
    async addProduct(ownerId: string, id: string, input: z.infer<typeof addProductSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_PRODUCT", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        const { after, costId } = await addProduct(tx, order, input);
        return { ...receipt(after), costId };
      });
      return { order: await detail(ownerId, id), costId: refText(ref, "costId"), idempotent };
    },
    async returnProduct(ownerId: string, id: string, costId: string, input: z.infer<typeof returnPartSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_PRODUCT_RETURN", costId, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        return { ...receipt(await returnPart(tx, order, costId, input.reason, "PRODUCT")), costId };
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    // ---- F4-6: a colleague (service-order-colleague.ts) ----
    async sendColleague(ownerId: string, id: string, input: z.infer<typeof sendColleagueSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_COLLEAGUE", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertTransition(order, "AT_COLLEAGUE");
        await sendToColleague(tx, order, input);
        return receipt(await move(tx, order, "AT_COLLEAGUE", input.operationId));
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    /** It comes back ready, to go on with it here, or without repair; with what they charged, also if they could not repair it. */
    async returnColleague(ownerId: string, id: string, input: z.infer<typeof returnColleagueSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_COLLEAGUE_RETURN", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        if (order.status !== "AT_COLLEAGUE") fail("SERVICE_COLLEAGUE_NOT_FOUND");
        await backFromColleague(tx, order, input);
        return receipt(await move(tx, order, input.result, input.operationId, {}, input.reason ?? null));
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    async colleagueCost(ownerId: string, id: string, costId: string, input: z.infer<typeof colleagueCostSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_COLLEAGUE_COST", costId, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        const reason = await correctColleagueCost(tx, order, costId, input);
        const after = await touch(tx, id);
        await event(tx, ownerId, id, input.operationId, { action: "COLLEAGUE_COST", reason });
        return { ...receipt(after), costId };
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    // ---- F4-6: devices that nobody picks up ----
    /** The owner sent the message from their WhatsApp: it stays in the history and the days of the next one count from now. */
    async remind(ownerId: string, id: string, input: z.infer<typeof reminderSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_REMINDER", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        if (order.status !== "READY" || !order.customerPhoneSnapshot) fail("SERVICE_REMINDER_UNAVAILABLE");
        const after = await tx.serviceOrder.update({ where: { id }, data: { lastReminderAt: new Date() } });
        await event(tx, ownerId, id, input.operationId, { action: "REMINDER_SENT" });
        return receipt(after);
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    /** After the days of the order, and only because the owner says so. The database clears the password; an advance stays as credit of the customer. */
    async abandon(ownerId: string, id: string, input: z.infer<typeof abandonSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_ABANDON", id, input, async tx => {
        const { order, claim } = await lockToEnd(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        if (!isToAbandon(order)) fail("SERVICE_ABANDON_EARLY", { abandonOn: waitingView(order, REMINDER_DAYS)?.abandonOn ?? null });
        await settleParts(tx, order, input.operationId, input.parts ?? [], "Equipo abandonado", ["PRODUCT"]);
        const after = await move(tx, order, "ABANDONED", input.operationId);
        await endClaim(tx, after, claim, input.operationId);
        return receipt(after);
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    async stockOptions(ownerId: string, id: string, query: Parameters<typeof stockOptions>[2]) {
      return database.$transaction(async tx => stockOptions(tx, await tx.serviceOrder.findFirst({ where: { id, ownerId } }) ?? fail("SERVICE_ORDER_NOT_FOUND"), query), { isolationLevel: "RepeatableRead" });
    },
    async toStock(ownerId: string, id: string, input: z.infer<typeof passToStockSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_STOCK", id, input, async tx => {
        const { after, name } = await passToStock(tx, await lockOrder(tx, ownerId, id, input.expectedVersion), input);
        await event(tx, ownerId, id, input.operationId, { action: "PASSED_TO_STOCK", reason: name.slice(0, 300) });
        return receipt(after);
      }, "money");
      return { order: await detail(ownerId, id), idempotent };
    },

    async addNote(ownerId: string, id: string, input: z.infer<typeof serviceNoteSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_NOTE", id, input, async tx => {
        assertOpen(await lockOrder(tx, ownerId, id));
        if (input.annulsId) {
          if (!await tx.serviceOrderNote.findFirst({ where: { id: input.annulsId, orderId: id, ownerId }, select: { id: true } })) fail("SERVICE_NOTE_NOT_FOUND");
          if (await tx.serviceOrderNote.findUnique({ where: { id: annullingNoteId(input.annulsId) }, select: { id: true } })) fail("SERVICE_NOTE_ANNULLED");
        }
        const note = await tx.serviceOrderNote.create({ data: { id: input.annulsId ? annullingNoteId(input.annulsId) : randomUUID(), ownerId, orderId: id, visibility: input.visibility, body: input.body, authorId: authorIn(ownerId) } });
        return { orderId: id, noteId: note.id };
      });
      return { order: await detail(ownerId, id), noteId: refText(ref, "noteId"), idempotent };
    },

    /** The hash leaves the password out, so a repetition with another one answers the first: the panel uses a new operationId for each value. */
    async saveUnlock(ownerId: string, id: string, { unlock, ...hashed }: z.infer<typeof unlockServiceOrderSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_UNLOCK", id, hashed, async tx => {
        assertOpen(await lockOrder(tx, ownerId, id, hashed.expectedVersion));
        const after = await tx.serviceOrder.update({ where: { id }, data: { unlockSecret: sealed(ownerId, id, unlock) } });
        await event(tx, ownerId, id, hashed.operationId, { action: "UNLOCK_SAVED" });
        return receipt(after);
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    /** F4-2b: without the password, also when the server has no key for it. Its event says who and when. */
    async deleteUnlock(ownerId: string, id: string, input: z.infer<typeof deleteUnlockSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_UNLOCK_DELETE", id, input, async tx => {
        const order = await lockOrder(tx, ownerId, id, input.expectedVersion);
        assertOpen(order);
        if (!order.unlockSecret) fail("SERVICE_SECRET_NOT_SAVED");
        const after = await tx.serviceOrder.update({ where: { id }, data: { unlockSecret: null } });
        await event(tx, ownerId, id, input.operationId, { action: "UNLOCK_DELETED" });
        return receipt(after);
      });
      return { order: await detail(ownerId, id), idempotent };
    },
    /** «Ver contraseña»: the only answer with the value. Its event and the reading are one transaction: without the event there is no value. */
    async viewUnlock(ownerId: string, id: string) {
      return database.$transaction(async tx => {
        await lockAccountForMoney(tx, ownerId);
        const order = await lockOrder(tx, ownerId, id);
        if (!order.unlockSecret) return fail("SERVICE_SECRET_NOT_SAVED");
        const { k: kind, v: value } = JSON.parse(secret.decrypt(ownerId, id, order.unlockSecret)) as { k: string; v: string };
        await event(tx, ownerId, id, randomUUID(), { action: "UNLOCK_VIEWED" });
        return { kind, value };
      });
    },

    /** Before uploading a file: the order is of this account, it is open and it has room. addPhoto asks again with the order locked. */
    async photoAllowed(ownerId: string, id: string, operationId: string) {
      const order = await database.serviceOrder.findFirst({ where: { id, ownerId }, select: { status: true, _count: { select: { photos: true } } } });
      if (!order) return fail("SERVICE_ORDER_NOT_FOUND");
      // A repetition of one already saved gets its answer.
      if (await database.compatibilityOperation.findUnique({ where: { ownerId_operationId: { ownerId, operationId } }, select: { operationId: true } })) return;
      assertOpen(order);
      if (order._count.photos >= PHOTO_LIMIT) fail("SERVICE_PHOTO_LIMIT");
    },
    async addPhoto(ownerId: string, id: string, input: Operation & { fileHash: string }, storagePath: string) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_PHOTO", id, input, async tx => {
        assertOpen(await lockOrder(tx, ownerId, id));
        const used = new Set((await tx.serviceOrderPhoto.findMany({ where: { orderId: id }, select: { position: true } })).map(photo => photo.position));
        const position = Array.from({ length: PHOTO_LIMIT }, (_, index) => index).find(index => !used.has(index));
        if (position === undefined) return fail("SERVICE_PHOTO_LIMIT");
        const photo = await tx.serviceOrderPhoto.create({ data: { ownerId, orderId: id, storagePath, position, createdById: authorIn(ownerId) } });
        return { orderId: id, photoId: photo.id };
      });
      return { order: await detail(ownerId, id), photoId: refText(ref, "photoId"), idempotent };
    },
    /** The row goes now; its file and its thumbnail, through the cleanup queue. */
    async deletePhoto(ownerId: string, id: string, photoId: string, input: Operation) {
      const { idempotent } = await write(ownerId, "SERVICE_ORDER_PHOTO_DELETE", photoId, input, async tx => {
        const order = await lockOrder(tx, ownerId, id);
        const photo = await tx.serviceOrderPhoto.findFirst({ where: { id: photoId, orderId: id, ownerId } });
        if (!photo) return fail("SERVICE_PHOTO_NOT_FOUND");
        assertOpen(order);
        await tx.serviceOrderPhoto.delete({ where: { id: photoId } });
        await enqueueStoredFiles(tx, [photo.storagePath]);
        return { orderId: id, photoId };
      });
      return { order: await detail(ownerId, id), idempotent };
    },

    /**
     * F4-5: the device goes and the order is charged, in one transaction: the order ends (the database clears the password and sets the last day
     * of the warranty) and its sale is born delivered, with the advances and the payments. The refusals of the money are the ones of Ventas.
     */
    async deliver(ownerId: string, id: string, input: z.infer<typeof deliverServiceOrderSchema>) {
      const { ref, idempotent } = await write(ownerId, "SERVICE_ORDER_DELIVER", id, input, async tx => {
        const { order, claim } = await lockToEnd(tx, ownerId, id, input.expectedVersion);
        assertTransition(order, "DELIVERED");
        if (input.claim && !claim) fail("SERVICE_CLAIM_NONE");
        if (input.warrantyDays && (order.outcome ?? outcomeFrom(order.status)) !== "REPAIRED") fail("SERVICE_WARRANTY_NOT_REPAIRED");
        const after = await move(tx, order, "DELIVERED", input.operationId, { ...(input.warrantyDays === undefined ? {} : { warrantyDays: input.warrantyDays }), ...(input.warrantyNote === undefined ? {} : { warrantyNote: input.warrantyDays ? input.warrantyNote : null }), pickupName: input.pickupName ?? null });
        // F4-8: before the money, so that nothing is charged above the estimate without the yes of the customer.
        await approveFinalValue(tx, after, after.total! + productsPay(await tx.serviceOrderCost.findMany({ where: { orderId: id, ownerId } })), input.operationId, input.confirmFinalValue === true);
        const saleId = await chargeOrder(tx, after, input);
        // F4-6: the claim of a product sold never stays in the workshop without an open order.
        await endClaim(tx, after, claim, input.operationId, input.claim as ClaimDecision | undefined);
        return { ...receipt(after), saleId };
      });
      return { order: await detail(ownerId, id), saleId: typeof ref.saleId === "string" ? ref.saleId : null, idempotent };
    },

    /**
     * F4-7: «Servicio rápido» of Vender, in one operation: the quick order, the products of the ticket charged in it, and its delivery with the payments.
     * With a draft of Vender its lines are the products, with the price, the cut and the reason that the server saved, and the draft becomes the sale.
     * A phone with IMEI is not a product of an order (F4-6): that ticket is charged in Vender and the service apart.
     */
    async quickSale(ownerId: string, input: z.infer<typeof quickSaleSchema>) {
      const warnings: { code: string; message: string }[] = [];
      const { ref, idempotent } = await write(ownerId, "SERVICE_QUICK_SALE", ownerId, input, async (tx, dictionary) => {
        const { draft, payments, customerCreditAmount, creditAmount, confirmCreditLimit, paymentTermDays, ...rest } = input;
        let order = await newOrder(tx, ownerId, { ...rest, type: "QUICK" }, null, dictionary, warnings);
        // The draft is the sale: locked after the customer (Agents.md). The order is new, so nobody else can hold it.
        if (draft) {
          const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Sale" WHERE id = ${draft.saleId} AND "userId" = ${ownerId} FOR UPDATE`;
          const sale = row && await tx.sale.findUniqueOrThrow({ where: { id: row.id }, include: { lines: { orderBy: { id: "asc" } } } });
          if (!sale) return fail("SALE_NOT_FOUND");
          if (sale.status !== "DRAFT" || sale.version !== draft.expectedVersion || (sale.customerId !== null && sale.customerId !== order.customerId)) fail("SERVICE_QUICK_DRAFT_CHANGED");
          if (sale.sourceOrderId) fail("SERVICE_QUICK_DRAFT_ORDER");
          for (const line of sale.lines) {
            if (!line.inventoryItemId || line.listPrice !== null) fail("SERVICE_QUICK_DRAFT_SERVICE");
            const cut = line.unitDiscount > 0n;
            order = (await addProduct(tx, order, { operationId: input.operationId, expectedVersion: order.version, itemId: line.inventoryItemId!, quantity: line.quantity, billing: "CHARGED", expectedPrice: line.unitPrice,
              ...(cut ? { finalUnitPrice: line.unitPrice - line.unitDiscount, discountReason: line.discountReason ?? undefined, discountReasonCode: (line.discountReasonCode ?? undefined) as never } : {}) })).after;
          }
          await tx.saleLine.deleteMany({ where: { saleId: sale.id } });
        }
        const after = await move(tx, order, "DELIVERED", input.operationId);
        const saleId = await chargeOrder(tx, after, { operationId: input.operationId, requestId: input.requestId, payments, customerCreditAmount, creditAmount, confirmCreditLimit, paymentTermDays }, draft?.saleId);
        return { ...receipt(after), saleId };
      }, input.device && !input.device.modelId ? "money-group" : "account");
      return { order: await detail(ownerId, refText(ref, "orderId")), saleId: typeof ref.saleId === "string" ? ref.saleId : null, warnings, idempotent };
    },

    getSettings,
    /** New terms and days are for the orders received from now on: each order keeps the ones of its day. */
    async saveSettings(ownerId: string, input: z.infer<typeof serviceSettingsSchema>) {
      const { idempotent } = await write(ownerId, "SERVICE_SETTINGS", ownerId, input, async tx => {
        const version = (await settingsRow(tx, ownerId))?.version ?? SETTINGS_DEFAULTS.version;
        if (version !== input.expectedVersion) fail("SERVICE_SETTINGS_CHANGED", { version });
        const data = { printedTerms: input.printedTerms ?? null, reminderDays: input.reminderDays, abandonDays: input.abandonDays, ...(input.allowCredit === undefined ? {} : { allowCredit: input.allowCredit }), version: version + 1 };
        await tx.serviceSettings.upsert({ where: { ownerId }, create: { ownerId, ...data }, update: data });
        return { version: version + 1 };
      });
      return { settings: await getSettings(ownerId), idempotent };
    },
  };
}
export type ServiceOrderService = ReturnType<typeof makeServiceOrderService>;

type Named = Pick<ServiceOrder, "deviceBrandLabel" | "deviceModelLabel"> & { originOrder: { number: number } | null; warrantyClaim: { saleLine: { itemName: string } } | null };
/** The device of the order or, in the warranty of a product sold, that product. */
const deviceName = (order: Named) => [order.deviceBrandLabel, order.deviceModelLabel].filter(Boolean).join(" ") || (order.warrantyClaim?.saleLine.itemName ?? "");
const warrantyOf = (order: Named) => order.originOrder ? `la reparación ${orderCode(order.originOrder.number)}` : order.warrantyClaim ? `${order.warrantyClaim.saleLine.itemName}, comprado en este negocio` : null;

const groupStatuses = (group: NonNullable<ServiceOrderListQuery["group"]>): ServiceOrderStatus[] =>
  group === "open" ? OPEN_STATUSES : group === "inWorkshop" ? WORKSHOP_STATUSES : group === "toAbandon" || group === "toRemind" ? ["READY"] : STATUS_GROUPS[group];

/**
 * Every word must be in the order: «samsung a36 ana». A whole number (12, OS-0012) is the number of an order; from 4 digits, also a part of the
 * phone, the IMEI or the serial. The current name and phone of the customer count too, not only the copy of the day of the reception.
 */
export function serviceOrderWhere(ownerId: string, query: Pick<ServiceOrderListQuery, "q" | "status" | "group" | "type">): Prisma.ServiceOrderWhereInput {
  const contains = (value: string) => ({ contains: value.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const });
  const matches = (word: string): Prisma.ServiceOrderWhereInput => {
    const number = word.match(/^(?:os-?)?0*([1-9]\d{0,8})$/i)?.[1], digits = /^\+?[\d().-]+$/.test(word) ? word.replace(/\D/g, "") : "", text = contains(word);
    return { OR: [
      ...(number ? [{ number: Number(number) }] : []),
      ...(digits.length >= 4 ? [{ customerPhoneSnapshot: { contains: digits } }, { customer: { phone: { contains: digits } } }, { deviceImei: { contains: digits } }] : []),
      ...(digits && digits.length < 4 ? [] : [{ deviceSerial: text }]),
      { customerNameSnapshot: text }, { customer: { fullName: text } }, { deviceModelLabel: text }, { deviceBrandLabel: text }, { warrantyClaim: { is: { saleLine: { is: { itemName: text } } } } },
    ] };
  };
  // A phone or an IMEI written with spaces («300 123 4567») is one word.
  const numeric = /^\+?[\d\s().-]+$/.test(query.q) && query.q.replace(/\D/g, "").length >= 7;
  const words = !query.q ? [] : numeric ? [query.q.replace(/\s/g, "")] : query.q.split(" ");
  return {
    ownerId, ...(query.type ? { type: query.type } : {}),
    ...(query.status ? { status: query.status } : query.group ? { status: { in: groupStatuses(query.group) } } : {}),
    ...(words.length ? { AND: words.map(matches) } : {}),
  };
}
