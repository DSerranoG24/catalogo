import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Response } from "express";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createMigratedSchema } from "./local-migrated-schema";
import { r2Double } from "./local-r2-double";
import { extractPdfText } from "./pdf-text";

/**
 * Servicio técnico F4-2 (docs/service-contract.md): the API of the orders through HTTP, on real PostgreSQL with every migration and with a
 * simulated R2 (its private bucket answers only signed requests). Never production.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-service-orders-postgres.js
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const KEYS = `k1:${Buffer.alloc(32, 7).toString("base64")}`;
// Values that are looked for in every answer, table and log line.
const PASSWORD = "Clave-Única-77 \"x\"", SECOND = "90417263";

async function main() {
  const { db, close } = await createMigratedSchema("service_orders_api"), r2 = await r2Double();
  let disconnect = async () => {}, stop = async () => {};
  const passed: string[] = [], logged: string[] = [], realError = console.error;
  console.error = (...values: unknown[]) => { logged.push(values.map(value => value instanceof Error ? `${value.message} ${value.stack}` : String(value)).join(" ")); };
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { realError(`FAIL ${name}`); throw error; } };
  try {
    // The services read their variables when they load.
    Object.assign(process.env, r2.env, { SERVICE_SECRET_KEYS: KEYS });
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { makeServiceOrderRouter } = await import("../routes/service-order.routes.js");
    const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { closureStorage } = await import("../services/storage.service.js");
    const account = async (name: string) => (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } })).id;
    const owner = await account("Dueña"), other = await account("Otra");
    const modelOf = async (ownerId: string, brand: string, model: string) => db.$transaction(async tx => {
      const who = { ownerId, createdById: ownerId, updatedById: ownerId }, { id: brandId } = await tx.deviceBrand.create({ data: who });
      await tx.deviceBrandName.create({ data: { ownerId, brandId, label: brand, normalizedKey: brand.toLowerCase(), isCanonical: true } });
      const { id } = await tx.deviceModel.create({ data: { ...who, brandId } });
      await tx.deviceModelName.create({ data: { ownerId, brandId, modelId: id, label: model, normalizedKey: model.toLowerCase(), isCanonical: true } });
      return id;
    });
    const a36 = await modelOf(owner, "Samsung", "Galaxy A36"), iphone = await modelOf(owner, "Apple", "iPhone 13"), foreignModel = await modelOf(other, "Xiaomi", "Redmi 12");
    await db.businessProfile.create({ data: { ownerId: owner, businessName: "Celulares Prueba", phone: "6011234567", nit: "900123456-1" } });

    const app = express(); app.use(express.json({ limit: "32kb" }));
    const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: String(req.headers["x-test-user"]) } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
    app.use(makeServiceOrderRouter(undefined, auth));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening"); stop = async () => { server.closeAllConnections(); server.close(); };
    const answers: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    const call = async (method: string, path: string, body?: object, user = owner): Promise<{ status: number; body: any }> => {
      const form = body instanceof FormData;
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, headers: { "x-test-user": user, ...(form ? {} : { "content-type": "application/json" }) }, body: body ? form ? body : JSON.stringify(body) : undefined });
      const text = await response.text(); if (!path.endsWith("/unlock/view")) answers.push(text);
      assert.equal(response.headers.get("cache-control"), "private, no-store", path);
      return { status: response.status, body: JSON.parse(text) };
    };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    const ok = async (method: string, path: string, body?: object) => { const answer = await call(method, path, body); assert.equal(answer.status, 200, `${path} ${JSON.stringify(answer.body)}`); return answer.body.result; };
    const refused = async (path: string, body: object, status: number, code: string, method = "POST") => { const answer = await call(method, path, body); assert.deepEqual([answer.status, answer.body.error], [status, code], `${path} ${JSON.stringify(answer.body)}`); assert.ok(/ /.test(answer.body.message) && !/_/.test(answer.body.message), answer.body.message); return answer.body; };
    const step = async (id: string, path: string, data: object = {}) => {
      const { version } = await db.serviceOrder.findUniqueOrThrow({ where: { id }, select: { version: true } });
      return (await ok("POST", `/service-orders/${id}/${path}`, { ...op(), expectedVersion: version, ...data })).order;
    };
    const received = { type: "REPAIR", device: { modelId: a36, color: "Azul", imei: "35 693803 564380 9", serial: "R58X-77" }, reportedFault: "No enciende", accessories: ["CHARGER", "SIM"], accessoriesNote: "Cable blanco", checklist: { powersOn: "FAIL", screen: "OK" }, intakeNotes: "Rayón en la esquina" };
    const ana = { fullName: "Ana Ruiz", phone: "300 123 4567" };
    const newOrder = async (data: object = {}) => (await ok("POST", "/service-orders", { ...op(), ...received, customerId: anaId, ...data })).order;
    let anaId = "", first = "";

    await check("Receive: a repair with its customer created in the same step, the model of the dictionary, the copy of the business and OS-0001", async () => {
      const body = { ...op(), ...received, customer: ana, diagnosticPrice: "20000", unlock: { kind: "PASSWORD", value: PASSWORD } };
      const { order, warnings, idempotent } = await ok("POST", "/service-orders", body);
      first = order.id; anaId = order.customer.id;
      assert.deepEqual([order.code, order.status, order.version, idempotent, warnings], ["OS-0001", "RECEIVED", 1, false, []]);
      assert.deepEqual([order.customer.name, order.customer.phone, order.device.brand, order.device.model, order.device.imei, order.diagnosticPrice, order.total, order.hasUnlockCode], ["Ana Ruiz", "3001234567", "Samsung", "Galaxy A36", "356938035643809", "20000", null, true]);
      const row = await db.serviceOrder.findUniqueOrThrow({ where: { id: first } });
      assert.deepEqual([row.sellerNameSnapshot, row.sellerPhoneSnapshot, row.sellerNitSnapshot, row.abandonDays], ["Celulares Prueba", "6011234567", "900123456-1", 90]);
      assert.match(row.unlockSecret!, /^v1\.k1\./);
      // The same operation again: the same order, and nothing new.
      const again = await ok("POST", "/service-orders", { ...body, requestId: randomUUID() });
      assert.deepEqual([again.order.id, again.idempotent], [first, true]);
      assert.deepEqual([await db.serviceOrder.count(), await db.customer.count({ where: { ownerId: owner } })], [1, 1]);
      await refused("/service-orders", { ...body, reportedFault: "Otra falla" }, 409, "IDEMPOTENCY_CONFLICT");
      const receiptText = JSON.stringify(await db.compatibilityOperation.findMany({ where: { ownerId: owner } }));
      assert.ok(!/Ana|300123|356938|enciende|Rayón/.test(receiptText), receiptText);
    });
    await check("Receive: warns of a repeated phone and of a wrong IMEI digit; refuses what is of another account and gives the number back", async () => {
      const { order, warnings } = await ok("POST", "/service-orders", { ...op(), ...received, customer: ana, device: { modelId: a36, imei: "356938035643808" } });
      assert.deepEqual([order.code, warnings.map((warning: { code: string }) => warning.code)], ["OS-0002", ["CUSTOMER_PHONE_MATCH", "IMEI_CHECK_DIGIT"]]);
      const foreign = await db.customer.create({ data: { ownerId: other, fullName: "Ajena", phone: "3110000000" } }), archived = await db.customer.create({ data: { ownerId: owner, fullName: "Archivado", phone: "3120000000", archivedAt: new Date() } });
      await refused("/service-orders", { ...op(), ...received, customerId: foreign.id }, 404, "CUSTOMER_NOT_FOUND");
      await refused("/service-orders", { ...op(), ...received, customerId: archived.id }, 409, "CUSTOMER_ARCHIVED");
      await refused("/service-orders", { ...op(), ...received, customer: { fullName: "No queda", phone: "3130000000" }, device: { modelId: foreignModel } }, 404, "MODEL_NOT_FOUND");
      assert.equal(await db.customer.count({ where: { phone: "3130000000" } }), 0, "the customer of an order that fails is not created");
      const { fields } = await refused("/service-orders", { ...op(), ...received }, 400, "INVALID_SERVICE_INPUT"); assert.deepEqual(fields, ["customer"]);
      const numbers = await Promise.all(Array.from({ length: 6 }, async () => (await newOrder()).number)); assert.deepEqual(numbers.sort((x, y) => x - y), [3, 4, 5, 6, 7, 8]);
    });
    await check("A new brand and model with the order, as in I-10b: created once with their events, reused by any spelling, and undone if the order fails", async () => {
      const dictionary = () => Promise.all([db.deviceBrand.count({ where: { ownerId: owner } }), db.deviceModel.count({ where: { ownerId: owner } })]), [brands, models] = await dictionary();
      const body = { ...op(), ...received, customerId: anaId, device: { brandName: "Motorola", modelName: "Moto G84", color: "Gris" } }, { order } = await ok("POST", "/service-orders", body);
      assert.deepEqual([order.device.brand, order.device.model, await dictionary()], ["Motorola", "Moto G84", [brands + 1, models + 1]]);
      assert.deepEqual((await db.compatibilityEvent.findMany({ where: { ownerId: owner, operationId: body.operationId } })).map(row => `${row.entityKind} ${row.eventType}`).sort(), ["BRAND CREATED", "BRAND_NAME CANONICAL_CREATED", "MODEL CREATED", "MODEL_NAME CANONICAL_CREATED"]);
      assert.deepEqual([(await ok("POST", "/service-orders", body)).idempotent, await dictionary()], [true, [brands + 1, models + 1]]);
      const same = await newOrder({ device: { brandName: " motorola ", modelName: "MOTO  g84" } }); assert.deepEqual([same.device.modelId, same.device.model, await dictionary()], [order.device.modelId, "Moto G84", [brands + 1, models + 1]]);
      assert.equal((await newOrder({ device: { brandName: "samsung", modelName: "galaxy a36" } })).device.modelId, a36);
      const both = await Promise.all([newOrder({ device: { brandName: "Nokia", modelName: "G22" } }), newOrder({ device: { brandName: "Nokia", modelName: "G22" } })]); assert.equal(both[0].device.modelId, both[1].device.modelId); assert.deepEqual(await dictionary(), [brands + 2, models + 2]);
      delete process.env.SERVICE_SECRET_KEYS;
      try { await refused("/service-orders", { ...op(), ...received, customerId: anaId, device: { brandName: "Marca perdida", modelName: "X1" }, unlock: { kind: "PIN", value: SECOND } }, 503, "SERVICE_SECRET_UNAVAILABLE"); } finally { process.env.SERVICE_SECRET_KEYS = KEYS; }
      assert.deepEqual(await dictionary(), [brands + 2, models + 2], "nothing left of an order that fails");
      const quick = (await ok("POST", "/service-orders", { ...op(), type: "QUICK", workDescription: "Quitar cuenta", price: "60000", device: { brandName: "Huawei", modelName: "Y9" } })).order; assert.equal(quick.device.model, "Y9"); await step(quick.id, "cancel", { reason: "Solo para probar" });
    });
    await check("Whole path to «Listo»: diagnose, quote, approve, raise, approve again, start, lower, ready, lower; the total is the server's", async () => {
      await refused(`/service-orders/${first}/quote`, { ...op(), expectedVersion: 1, repairPrice: "100000" }, 409, "SERVICE_TRANSITION_INVALID");
      await step(first, "diagnose");
      await refused(`/service-orders/${first}/price`, { ...op(), expectedVersion: 2, repairPrice: "100000" }, 409, "SERVICE_QUOTE_FIRST");
      let order = await step(first, "quote", { repairPrice: "100000", workDescription: "Cambiar el módulo de carga" });
      assert.deepEqual([order.status, order.repairPrice, order.diagnosticPrice, order.total, order.customerPays, order.nextStatuses], ["QUOTED", "100000", "20000", null, "100000", ["APPROVED", "REJECTED", "NOT_REPAIRABLE", "CANCELLED"]]);
      for (const approvedAt of [new Date(Date.now() + 3_600_000), new Date(Date.now() - 3 * 86_400_000)]) await refused(`/service-orders/${first}/approve`, { ...op(), expectedVersion: order.version, method: "WHATSAPP", approvedAt: approvedAt.toISOString() }, 400, "SERVICE_APPROVAL_DATE_INVALID");
      order = await step(first, "approve", { method: "WHATSAPP", note: "Dijo que sí" }); assert.deepEqual([order.status, order.approval.method, order.approval.note], ["APPROVED", "WHATSAPP", "Dijo que sí"]);
      order = await step(first, "price", { repairPrice: "130000", reason: "También la batería" }); assert.deepEqual([order.status, order.approval, order.repairPrice], ["QUOTED", null, "130000"], "up: back to the quote");
      await refused(`/service-orders/${first}/start`, { ...op(), expectedVersion: order.version }, 409, "SERVICE_TRANSITION_INVALID");
      await step(first, "approve", { method: "CALL" }); await step(first, "start");
      order = await step(first, "price", { repairPrice: "120000", reason: "Descuento" }); assert.deepEqual([order.status, order.approval.method, order.repairPrice], ["IN_REPAIR", "CALL", "120000"], "down: still approved");
      order = await step(first, "ready"); assert.deepEqual([order.status, order.outcome, order.total], ["READY", "REPAIRED", "120000"]);
      await refused(`/service-orders/${first}/price`, { ...op(), expectedVersion: order.version, repairPrice: "120001" }, 409, "SERVICE_PRICE_READY");
      order = await step(first, "price", { repairPrice: "15000" }); assert.equal(order.total, "20000", "never less than the diagnosis");
      order = await step(first, "price", { repairPrice: "15000", diagnosticPrice: "0" }); assert.equal(order.total, "15000");
      assert.deepEqual(order.history.map((row: { action: string; toStatus: string | null; repairPrice: string | null }) => `${row.toStatus ?? row.action} ${row.repairPrice ?? "-"}`), ["RECEIVED -", "UNLOCK_SAVED -", "DIAGNOSING -", "QUOTED 100000", "APPROVED 100000",
        "QUOTED 130000", "APPROVED 130000", "IN_REPAIR 130000", "PRICE_LOWERED 120000", "READY 120000", "PRICE_LOWERED 15000", "PRICE_LOWERED 15000"]);
      assert.ok(order.history.every((row: { actorId: string; actorName: string }) => row.actorId === owner && row.actorName === "Dueña"));
      // F4-5 (verify-service-charges-postgres.ts): it is delivered from here, but not without saying how its total is paid.
      await refused(`/service-orders/${first}/deliver`, { ...op(), expectedVersion: (await ok("GET", `/service-orders/${first}`)).order.version }, 409, "SALE_BALANCE_DUE");
      assert.equal((await db.serviceOrder.findUniqueOrThrow({ where: { id: first } })).status, "READY");
    });
    await check("Other ends: rejected and not repairable charge only the diagnosis; a quick service, its price, without customer", async () => {
      const rejected = await newOrder({ diagnosticPrice: "20000" }); await step(rejected.id, "diagnose"); await step(rejected.id, "quote", { repairPrice: "90000" }); assert.equal((await step(rejected.id, "reject", { reason: "Muy caro" })).customerPays, "20000");
      assert.deepEqual([(await step(rejected.id, "ready")).total], ["20000"]);
      const broken = await newOrder(); await step(broken.id, "not-repairable"); const end = await step(broken.id, "ready"); assert.deepEqual([end.total, end.outcome], ["0", "NOT_REPAIRED"]);
      const { order: quick } = await ok("POST", "/service-orders", { ...op(), type: "QUICK", workDescription: "Pasar música", price: "10000" });
      assert.deepEqual([quick.customer, quick.repairPrice, quick.nextStatuses], [null, "10000", ["READY", "DELIVERED", "CANCELLED"]]);
      await refused(`/service-orders/${quick.id}/diagnose`, { ...op(), expectedVersion: 1 }, 409, "SERVICE_TRANSITION_INVALID");
      await step(quick.id, "price", { repairPrice: "12000" }); assert.equal((await step(quick.id, "ready")).total, "12000");
      const lower = await step(quick.id, "price", { repairPrice: "9000" }); assert.deepEqual([lower.total, lower.history.at(-1).action], ["9000", "PRICE_LOWERED"]);
    });
    await check("Version and idempotency: an old version answers 409 with the current one; two changes at once, only one; a repeated step does nothing", async () => {
      const { id } = await newOrder(), body = { ...op(), expectedVersion: 1 };
      const [one, two] = await Promise.all([call("POST", `/service-orders/${id}/diagnose`, body), call("POST", `/service-orders/${id}/cancel`, { ...op(), expectedVersion: 1, reason: "Se fue" })]);
      assert.deepEqual([one.status, two.status].sort(), [200, 409]);
      const conflict = one.status === 409 ? one : two; assert.deepEqual([conflict.body.error, conflict.body.version], ["SERVICE_VERSION_CONFLICT", 2]);
      const other1 = await newOrder(), repeated = { ...op(), expectedVersion: 1 }, path = `/service-orders/${other1.id}/diagnose`;
      assert.deepEqual([(await ok("POST", path, repeated)).idempotent, (await ok("POST", path, repeated)).idempotent, (await ok("POST", path, { ...repeated, requestId: randomUUID() })).idempotent], [false, true, true]);
      assert.equal(await db.serviceOrderEvent.count({ where: { orderId: other1.id } }), 2);
      await refused(path, { ...repeated, reason: "Otra cosa" }, 409, "IDEMPOTENCY_CONFLICT"); await refused(path, { ...op(), expectedVersion: 1 }, 409, "SERVICE_VERSION_CONFLICT");
    });
    await check("Correct the reception: only what changes, with before and after in the history; also in «Listo»; nothing in the receipt; not once finished", async () => {
      const { id } = await newOrder(), path = `/service-orders/${id}/intake`, body = { ...op(), expectedVersion: 1, color: "Negro", imei: "490154203237518", serial: "", reportedFault: "No carga", accessories: ["SIM", "CHARGER"], checklist: { powersOn: "OK" } };
      const { order, warnings, idempotent } = await ok("POST", path, body); assert.deepEqual([order.version, order.status, warnings, idempotent], [2, "RECEIVED", [], false]);
      assert.deepEqual([order.device.color, order.device.imei, order.device.serial, order.reportedFault, order.accessories, order.checklist, order.intakeNotes], ["Negro", "490154203237518", null, "No carga", ["CHARGER", "SIM"], { powersOn: "OK" }, "Rayón en la esquina"]);
      const last = order.history.at(-1); assert.deepEqual([last.action, last.actorId, last.reason], ["INTAKE_EDITED", owner, null]);
      assert.deepEqual(last.changes, { color: { from: "Azul", to: "Negro" }, imei: { from: "356938035643809", to: "490154203237518" }, serial: { from: "R58X-77", to: null }, reportedFault: { from: "No enciende", to: "No carga" }, checklist: { from: { powersOn: "FAIL", screen: "OK" }, to: { powersOn: "OK" } } });
      assert.equal(order.history[0].changes, null); assert.deepEqual([(await ok("POST", path, body)).idempotent, await db.serviceOrderEvent.count({ where: { orderId: id, action: "INTAKE_EDITED" } })], [true, 1]);
      await refused(path, { ...body, color: "Rojo" }, 409, "IDEMPOTENCY_CONFLICT"); await refused(path, { ...op(), expectedVersion: 1, color: "Rojo" }, 409, "SERVICE_VERSION_CONFLICT"); await refused(path, { ...op(), expectedVersion: 2, color: "Negro" }, 409, "SERVICE_INTAKE_UNCHANGED");
      const { fields } = await refused(path, { ...op(), expectedVersion: 2, imei: "123" }, 400, "INVALID_SERVICE_INPUT"); assert.deepEqual(fields, ["imei"]);
      const wrong = await ok("POST", path, { ...op(), expectedVersion: 2, imei: "490154203237519" }); assert.deepEqual(wrong.warnings.map((warning: { code: string }) => warning.code), ["IMEI_CHECK_DIGIT"]);
      assert.deepEqual((await ok("GET", "/service-orders?q=490154203237519")).orders.map((row: { id: string }) => row.id), [id], "found by its corrected IMEI");
      await step(id, "not-repairable"); await step(id, "ready"); assert.equal((await step(id, "intake", { intakeNotes: "Sin rayones" })).intakeNotes, "Sin rayones");
      await step(id, "cancel", { reason: "Se arrepintió" }); const { version } = await db.serviceOrder.findUniqueOrThrow({ where: { id } }); await refused(path, { ...op(), expectedVersion: version, color: "Rojo" }, 409, "SERVICE_ORDER_FINAL");
      const { order: quick } = await ok("POST", "/service-orders", { ...op(), type: "QUICK", workDescription: "Vidrio templado", price: "5000" }); const none = await refused(`/service-orders/${quick.id}/intake`, { ...op(), expectedVersion: 1, color: "Rojo" }, 409, "SERVICE_INTAKE_FIELD"); assert.match(none.message, /no tiene un equipo/);
      await step(quick.id, "cancel", { reason: "Solo para probar" });
    });
    await check("Logbook: internal and customer notes; one is annulled by another, only once; nothing is edited", async () => {
      const wrong = await ok("POST", `/service-orders/${first}/notes`, { ...op(), visibility: "CUSTOMER", body: "Se cambió la pantalla" });
      const fixed = await ok("POST", `/service-orders/${first}/notes`, { ...op(), visibility: "CUSTOMER", body: "Se cambió el módulo de carga", annulsId: wrong.noteId });
      assert.deepEqual(fixed.order.notes.map((note: { id: string; annulsId: string | null; annulledById: string | null; authorName: string }) => [note.id, note.annulsId, note.annulledById, note.authorName]), [[wrong.noteId, null, fixed.noteId, "Dueña"], [fixed.noteId, wrong.noteId, null, "Dueña"]]);
      await refused(`/service-orders/${first}/notes`, { ...op(), visibility: "INTERNAL", body: "Otra vez", annulsId: wrong.noteId }, 409, "SERVICE_NOTE_ANNULLED");
      const { id } = await newOrder(); await refused(`/service-orders/${id}/notes`, { ...op(), visibility: "INTERNAL", body: "De otra orden", annulsId: fixed.noteId }, 404, "SERVICE_NOTE_NOT_FOUND");
      await step(id, "cancel", { reason: "Se arrepintió" }); await refused(`/service-orders/${id}/notes`, { ...op(), visibility: "INTERNAL", body: "Tarde" }, 409, "SERVICE_ORDER_FINAL");
    });
    await check("Password: only «Ver contraseña» answers it, with its event; another account gets 404; cancelling clears it; without the key nothing is saved", async () => {
      const path = `/service-orders/${first}/unlock`, views = () => db.serviceOrderEvent.findMany({ where: { orderId: first, action: "UNLOCK_VIEWED" } });
      assert.deepEqual((await ok("POST", `${path}/view`)).unlock, { kind: "PASSWORD", value: PASSWORD });
      const [seen] = await views(); assert.deepEqual([seen!.actorId, seen!.reason, Math.abs(Date.now() - seen!.createdAt.getTime()) < 60_000], [owner, null, true]);
      const foreign = await call("POST", `${path}/view`, undefined, other); assert.deepEqual([foreign.status, (await views()).length], [404, 1], "no event either");
      const { id } = await newOrder(); await refused(`/service-orders/${id}/unlock/view`, {}, 404, "SERVICE_SECRET_NOT_SAVED");
      const saved = await ok("PUT", `/service-orders/${id}/unlock`, { ...op(), expectedVersion: 1, unlock: { kind: "PIN", value: SECOND } }); assert.deepEqual([saved.order.hasUnlockCode, saved.order.version], [true, 2]);
      assert.deepEqual((await ok("POST", `/service-orders/${id}/unlock/view`)).unlock, { kind: "PIN", value: SECOND });
      const cancelled = await step(id, "cancel", { reason: "Se arrepintió" }); assert.equal(cancelled.hasUnlockCode, false);
      assert.equal((await db.serviceOrder.findUniqueOrThrow({ where: { id } })).unlockSecret, null); await refused(`/service-orders/${id}/unlock/view`, {}, 404, "SERVICE_SECRET_NOT_SAVED");

      const { id: kept } = await newOrder({ unlock: { kind: "PIN", value: SECOND } }), drop = { ...op(), expectedVersion: 1 }, gone = (await ok("POST", `/service-orders/${kept}/unlock/delete`, drop)).order, erased = gone.history.at(-1);
      assert.deepEqual([gone.hasUnlockCode, gone.status, gone.version, erased.action, erased.actorId, erased.reason, erased.changes], [false, "RECEIVED", 2, "UNLOCK_DELETED", owner, null, null], "deleted without cancelling: who and when");
      assert.deepEqual([(await ok("POST", `/service-orders/${kept}/unlock/delete`, drop)).idempotent, (await db.serviceOrder.findUniqueOrThrow({ where: { id: kept } })).unlockSecret], [true, null]);
      await refused(`/service-orders/${kept}/unlock/delete`, { ...op(), expectedVersion: 2 }, 404, "SERVICE_SECRET_NOT_SAVED"); await refused(`/service-orders/${kept}/unlock/view`, {}, 404, "SERVICE_SECRET_NOT_SAVED");
      const { id: stuck } = await newOrder({ unlock: { kind: "PIN", value: SECOND } });

      const before = await db.serviceSettings.findUniqueOrThrow({ where: { ownerId: owner } }); delete process.env.SERVICE_SECRET_KEYS;
      try {
        assert.equal((await ok("GET", "/service-settings")).unlockAvailable, false);
        const off = await refused("/service-orders", { ...op(), ...received, customerId: anaId, unlock: { kind: "PIN", value: SECOND } }, 503, "SERVICE_SECRET_UNAVAILABLE"); assert.match(off.message, /sin ella\.$/);
        await refused(`${path}/view`, {}, 503, "SERVICE_SECRET_UNAVAILABLE"); assert.equal((await views()).length, 1);
        assert.equal((await db.serviceSettings.findUniqueOrThrow({ where: { ownerId: owner } })).lastOrderNumber, before.lastOrderNumber);
        assert.equal((await step(stuck, "unlock/delete")).hasUnlockCode, false, "it can also be deleted without the key");
        assert.equal((await newOrder()).hasUnlockCode, false, "without the password the order is received as always");
      } finally { process.env.SERVICE_SECRET_KEYS = KEYS; }
    });
    const upload = async (id: string, data: { operationId?: string; user?: string; bytes?: Buffer } = {}) => {
      const form = new FormData(), image = data.bytes ?? PNG; form.append("operationId", data.operationId ?? randomUUID());
      form.append("image", new Blob([new Uint8Array(image)], { type: "image/png" }), "Ana Ruiz.png"); form.append("thumbnail", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "mini.png");
      return call("POST", `/service-orders/${id}/photos`, form, data.user);
    };
    await check("Photos: the private bucket with its thumbnail and URLs of ten minutes; 8 at most also at once; deleted with their files while the order is open", async () => {
      const { id } = await newOrder(), operationId = randomUUID(), saved = await upload(id, { operationId }); assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const [photo] = saved.body.result.order.photos, { storagePath } = await db.serviceOrderPhoto.findFirstOrThrow({ where: { orderId: id } });
      assert.match(storagePath, new RegExp(`^${owner}/service/${id}/[0-9a-f-]{36}\\.png$`));
      assert.deepEqual([r2.publicFiles.size, [...r2.privateFiles.keys()].sort()], [0, [storagePath, storagePath.replace(".png", ".thumb.png")].sort()]);
      for (const url of [photo.imageUrl, photo.thumbnailUrl]) { assert.equal(new URL(url).searchParams.get("X-Amz-Expires"), "600"); assert.equal((await fetch(url)).status, 200); assert.equal((await fetch(url.split("?")[0])).status, 403); }
      assert.notEqual(photo.imageUrl.split("?")[0], photo.thumbnailUrl.split("?")[0]); assert.ok(!("storagePath" in photo)); assert.equal((await fetch(`${r2.publicUrl}/${storagePath}`)).status, 404);
      const again = await upload(id, { operationId }); assert.deepEqual([again.body.result.idempotent, again.body.result.photoId, r2.privateFiles.size], [true, saved.body.result.photoId, 2]);
      assert.equal((await upload(id, { user: other })).status, 404); assert.equal(r2.privateFiles.size, 2, "nothing uploaded for another account");
      const many = await Promise.all(Array.from({ length: 10 }, () => upload(id))); assert.equal(many.filter(answer => answer.status === 200).length, 7); assert.ok(many.filter(answer => answer.status !== 200).every(answer => answer.body.error === "SERVICE_PHOTO_LIMIT"));
      assert.equal(r2.privateFiles.size, 16, "the refused ones leave no file");
      const removed = await ok("POST", `/service-orders/${id}/photos/${photo.id}/delete`, op()); assert.equal(removed.order.photos.length, 7);
      // Prisma writes UTC and this local server may have another time zone: the task is made due by hand, as in the other rehearsals.
      await db.$executeRaw`UPDATE product_image_cleanup_tasks SET "nextAttemptAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute'`;
      while (await runProductImageCleanupBatch(closureStorage)); assert.equal(r2.privateFiles.size, 14); assert.ok(!r2.privateFiles.has(storagePath));
      assert.equal((await upload(id)).status, 200, "there is room again"); const left = (await ok("GET", `/service-orders/${id}`)).order.photos;
      await step(id, "cancel", { reason: "Se arrepintió" }); await refused(`/service-orders/${id}/photos/${left[0].id}/delete`, op(), 409, "SERVICE_ORDER_FINAL"); assert.equal((await upload(id)).body.error, "SERVICE_ORDER_FINAL");
      r2.state.failures = 100; const down = await upload(first); r2.state.failures = 0; assert.deepEqual([down.status, down.body.error, await db.serviceOrderPhoto.count({ where: { orderId: first } })], [503, "IMAGE_UPLOAD_FAILED", 0]);
    });
    await check("List: pages, status, group, type; by number, customer, phone, model, IMEI and serial; the counters add up", async () => {
      const beto = (await ok("POST", "/service-orders", { ...op(), ...received, customer: { fullName: "Beto Díaz", phone: "315 555 0199" }, device: { modelId: iphone, imei: "490154203237518" } })).order;
      const codes = async (query: string) => (await ok("GET", `/service-orders?${query}`)).orders.map((row: { code: string }) => row.code);
      for (const q of ["490154203237518", "49-015420 323751 8", "3155550199", "315 555 0199", "0199", "beto", "díaz iphone", "apple 13", beto.code, String(beto.number)]) assert.deepEqual(await codes(`q=${encodeURIComponent(q)}`), [beto.code], q);
      assert.deepEqual(await codes("q=beto%20samsung"), []); assert.ok((await codes("q=R58X-77")).includes("OS-0001"));
      await db.customer.update({ where: { id: beto.customer.id }, data: { fullName: "Roberto Peña" } }); assert.deepEqual(await codes("q=roberto"), [beto.code], "the current name too");
      const summary = await ok("GET", "/service-orders/summary"), rows = await db.serviceOrder.findMany({ where: { ownerId: owner } });
      assert.equal(summary.open, summary.inWorkshop + summary.waitingApproval + summary.ready); assert.equal(summary.inWorkshop, summary.toDiagnose + summary.inRepair + summary.atColleague); assert.equal(summary.toAbandon, 0); assert.equal(summary.open + summary.delivered + summary.abandoned + summary.cancelled, rows.length);
      const back = await newOrder(); await step(back.id, "not-repairable"); const now = await ok("GET", "/service-orders/summary"); assert.deepEqual([now.ready, now.open], [summary.ready + 1, summary.open + 1], "to give back without repairing: in Listas");
      assert.ok((await codes("group=ready")).includes(back.code)); assert.equal((await codes("group=ready")).length, now.ready); await step(back.id, "cancel", { reason: "Solo para contar" }); rows.push(back);
      // As if it had been ready for 89 and for 90 days: the limit of its order is 90.
      const readyFor = (days: number) => db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE service_orders SET "readyAt" = (now() AT TIME ZONE 'UTC') - make_interval(days => ${days}::int) WHERE id = ${first}`]);
      await readyFor(89); assert.deepEqual([await codes("group=toAbandon"), (await ok("GET", "/service-orders/summary")).toAbandon], [[], 0]);
      await readyFor(90); assert.deepEqual([await codes("group=toAbandon"), await codes("group=toAbandon&q=beto"), (await ok("GET", "/service-orders/summary")).toAbandon, (await ok("GET", `/service-orders/${first}`)).order.toAbandon], [["OS-0001"], [], 1, true]);
      assert.equal((await ok("GET", "/service-orders/summary")).ready, summary.ready, "it is still in Listas"); assert.equal((await codes("group=inWorkshop")).length, Math.min(25, summary.inWorkshop)); assert.equal((await codes("group=toDiagnose")).length, summary.toDiagnose); assert.equal((await codes("type=QUICK")).length, 3);
      const all = (await ok("GET", "/service-orders")).orders; assert.ok(all.every((row: { total: string | null; customerPays: string | null; status: string }) => row.total === null ? (row.status !== "CANCELLED" || row.customerPays === null) : row.customerPays === row.total)); assert.equal(all.find((row: { id: string }) => row.id === beto.id).customerPays, null);
      const copies = 60 - rows.length; for (let index = 0; index < copies; index++) await newOrder();
      const pages = [1, 2, 3].map(page => ok("GET", `/service-orders?page=${page}`)), [page1, page2, page3] = await Promise.all(pages); assert.deepEqual([page1, page2, page3].map(page => [page.orders.length, page.hasMore]), [[25, true], [25, true], [10, false]]);
      assert.equal(new Set([...page1.orders, ...page2.orders, ...page3.orders].map(row => row.id)).size, 60);
    });
    await check("Settings: the defaults; a change is for the next orders; an old version answers 409", async () => {
      const current = await ok("GET", "/service-settings"); assert.deepEqual(current, { printedTerms: null, reminderDays: 15, abandonDays: 90, allowCredit: false, version: 1, unlockAvailable: true, estimates: true });
      const body = { printedTerms: "A los 60 días\nel equipo queda para el local.", reminderDays: 10, abandonDays: 60 };
      const { settings } = await ok("PUT", "/service-settings", { ...op(), ...body, expectedVersion: 1 }); assert.deepEqual(settings, { ...body, allowCredit: false, version: 2, unlockAvailable: true, estimates: true });
      await refused("/service-settings", { ...op(), ...body, expectedVersion: 1 }, 409, "SERVICE_SETTINGS_CHANGED", "PUT"); await refused("/service-settings", { ...op(), ...body, expectedVersion: 2, abandonDays: 0 }, 400, "INVALID_SERVICE_INPUT", "PUT");
      const { id, abandonDays } = await newOrder(); assert.deepEqual([abandonDays, (await db.serviceOrder.findUniqueOrThrow({ where: { id } })).termsSnapshot], [60, body.printedTerms]); assert.equal((await ok("GET", `/service-orders/${first}`)).order.abandonDays, 90);
      assert.equal((await call("GET", "/service-settings", undefined, other)).body.result.abandonDays, 90);
      const saved = await call("PUT", "/service-settings", { ...op(), ...body, expectedVersion: 1 }, other); assert.equal(saved.body.result.settings.version, 2, "an account without orders can save them too");
    });
    await check("«Orden de servicio» at the reception: a PDF with the copies of that day and its terms, without the password, the notes or the costs; the panel of before gets the same one; not for another account", async () => {
      const pdf = async (id: string, user = owner, path = "report") => { const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/service-orders/${id}/${path}`, { headers: { "x-test-user": user } }); return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) }; };
      const { id, number } = await newOrder({ diagnosticPrice: "20000", unlock: { kind: "PASSWORD", value: PASSWORD } }), before = await db.serviceOrder.findUniqueOrThrow({ where: { id } });
      // What changes later in Mi negocio or in the settings is not in an order that was already received.
      await db.businessProfile.update({ where: { ownerId: owner }, data: { businessName: "Otro nombre", nit: "111" } }); const { version } = await ok("GET", "/service-settings");
      await ok("PUT", "/service-settings", { ...op(), printedTerms: "Condiciones nuevas", reminderDays: 5, abandonDays: 45, expectedVersion: version });
      const { receipt, abandonDays } = (await ok("GET", `/service-orders/${id}`)).order; assert.deepEqual([receipt, abandonDays], [{ businessName: "Celulares Prueba", businessAddress: null, terms: "A los 60 días\nel equipo queda para el local." }, 60]);
      const { status, headers, bytes } = await pdf(id), code = `OS-${String(number).padStart(4, "0")}`, text = extractPdfText(bytes);
      assert.deepEqual([status, headers.get("content-type"), headers.get("cache-control"), headers.get("content-disposition"), headers.get("x-content-type-options")], [200, "application/pdf", "private, no-store", `attachment; filename="orden-${code}.pdf"`, "nosniff"]);
      for (const value of [code, "Celulares Prueba", "900123456-1", "Ana Ruiz", "Samsung Galaxy A36", "356938035643809", "R58X-77", "Cargador, SIM (Cable blanco)", "No enciende", "20.000", "el equipo queda para el local.", "60 días para", "1. Recepción", "2. Trabajo realizado", "3. Entrega", "Pendiente"]) assert.ok(text.includes(value), `${value}\n${text}`);
      // The password in any way that a PDF could carry it, and what is only for the workshop.
      for (const value of [PASSWORD, "Clave-", "Rayón en la esquina", "Otro nombre", "Condiciones nuevas"]) assert.ok(!text.includes(value) && !bytes.includes(value), value);
      assert.doesNotMatch(text, /contrase|patrón|v1\.k1/i);
      assert.deepEqual(await db.serviceOrder.findUniqueOrThrow({ where: { id } }), before, "reading it writes nothing"); assert.doesNotMatch(text, /corregidos/);
      // A correction of only the internal notes changes nothing printed; one of the device is told with its Bogotá day.
      await step(id, "intake", { intakeNotes: "Otra nota" }); assert.doesNotMatch(extractPdfText((await pdf(id)).bytes), /corregidos|Otra nota/);
      await step(id, "intake", { color: "Verde" }); const fixed = extractPdfText((await pdf(id)).bytes), today = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit" }).format(new Date());
      assert.ok(fixed.includes(`Datos corregidos el ${today}`) && fixed.includes("Verde"), fixed);
      for (const path of ["receipt", "delivery-receipt"]) { const old = await pdf(id, owner, path); assert.deepEqual([old.status, extractPdfText(old.bytes).replace(/Impresa el [^·]+/, "")], [200, fixed.replace(/Impresa el [^·]+/, "")], path); }
      const json = async (id: string, user = owner) => { const { status, bytes } = await pdf(id, user); return [status, JSON.parse(bytes.toString()).error]; };
      const quick = await db.serviceOrder.findFirstOrThrow({ where: { ownerId: owner, type: "QUICK" } });
      assert.deepEqual([await json(id, other), await json(randomUUID()), await json("no-es-id")], [[404, "SERVICE_ORDER_NOT_FOUND"], [404, "SERVICE_ORDER_NOT_FOUND"], [404, "SERVICE_ORDER_NOT_FOUND"]]);
      const small = extractPdfText((await pdf(quick.id)).bytes); assert.ok(small.includes("Orden de servicio") && !small.includes("Falla reportada"), small);
    });
    await check("Another account: 404 in every route of the order, an empty list, and nothing changes", async () => {
      const before = await db.serviceOrder.findUniqueOrThrow({ where: { id: first } }), counts = () => Promise.all([db.serviceOrderEvent.count(), db.serviceOrderNote.count(), db.serviceOrderPhoto.count()]), was = await counts();
      const version = { ...op(), expectedVersion: before.version }, unlock = { kind: "PIN", value: "1234" }, photoId = (await db.serviceOrderPhoto.findFirstOrThrow()).id;
      for (const [method, path, body] of [["GET", ""], ["POST", "/diagnose", version], ["POST", "/quote", { ...version, repairPrice: "1" }], ["POST", "/approve", { ...version, method: "CALL" }], ["POST", "/reject", version], ["POST", "/start", version], ["POST", "/not-repairable", version],
        ["POST", "/ready", version], ["POST", "/cancel", { ...version, reason: "Ajena" }], ["POST", "/price", { ...version, repairPrice: "1" }], ["POST", "/deliver", version], ["POST", "/device", { ...version, modelId: a36 }], ["POST", "/advances", { ...version, advance: { method: "CASH", amount: "1" } }], ["POST", `/advances/${randomUUID()}/void`, { ...version, reason: "Ajena" }], ["GET", "/report", undefined], ["GET", "/receipt", undefined], ["GET", "/delivery-receipt", undefined], ["POST", "/estimate", { ...version, amount: "1" }], ["POST", "/notes", { ...op(), visibility: "INTERNAL", body: "Ajena" }], ["PUT", "/unlock", { ...version, unlock }], ["POST", "/unlock/delete", version], ["POST", "/intake", { ...version, color: "Rojo" }],
        ["POST", "/unlock/view", {}], ["POST", `/photos/${photoId}/delete`, op()]] as [string, string, object?][]) {
        const answer = await call(method, `/service-orders/${first}${path}`, body && "operationId" in body ? { ...body, operationId: randomUUID() } : body, other);
        assert.deepEqual([answer.status, answer.body.error], [404, "SERVICE_ORDER_NOT_FOUND"], `${method} ${path}`);
      }
      assert.deepEqual((await call("GET", "/service-orders", undefined, other)).body.result.orders, []); assert.equal((await call("GET", "/service-orders/summary", undefined, other)).body.result.open, 0);
      assert.deepEqual(await db.serviceOrder.findUniqueOrThrow({ where: { id: first } }), before); assert.deepEqual(await counts(), was);
    });
    await check("«Anonimizar cliente»: blocked with open orders; once they are cancelled, their texts, IMEI and notes go", async () => {
      const privacy = makeCustomerPrivacyService(db), { order } = await ok("POST", "/service-orders", { ...op(), ...received, customer: { fullName: "Carla Mora", phone: "3201112233" } }), customerId = order.customer.id;
      await ok("POST", `/service-orders/${order.id}/notes`, { ...op(), visibility: "INTERNAL", body: "Llamar a Carla" }); await step(order.id, "intake", { reportedFault: "No enciende desde que Carla lo mojó", serial: "CARLA-1" });
      await assert.rejects(privacy.anonymize(owner, customerId, { confirmation: "ANONIMIZAR" }), (error: { code?: string; details?: { openServiceOrders?: number } }) => error.code === "CUSTOMER_HAS_OPEN_DOCUMENTS" && error.details?.openServiceOrders === 1);
      await step(order.id, "cancel", { reason: "Pidió borrar sus datos" }); await privacy.anonymize(owner, customerId, { confirmation: "ANONIMIZAR" });
      const after = (await ok("GET", `/service-orders/${order.id}`)).order; assert.deepEqual([after.customer.name, after.customer.phone, after.device.imei, after.device.serial], ["Cliente anónimo", null, null, null]);
      assert.ok(!/Carla|3201112233|enciende|Pidió|R58X/i.test(JSON.stringify(after)), JSON.stringify(after)); assert.deepEqual(after.history.find((row: { action: string }) => row.action === "INTAKE_EDITED").changes, { serial: { from: null, to: null }, reportedFault: { from: null, to: null } }); await refused("/service-orders", { ...op(), ...received, customerId }, 409, "CUSTOMER_ANONYMIZED");
    });
    await check("The password is in no answer (except «Ver contraseña»), no table and no log; no log line carries data of a customer", async () => {
      assert.ok(answers.length > 100, String(answers.length));
      // As it is written, and as JSON writes it.
      for (const value of [PASSWORD, JSON.stringify(PASSWORD).slice(1, -1), "Clave-", SECOND, "unlockSecret", "v1.k1."]) { assert.ok(answers.every(text => !text.includes(value)), value); assert.ok(logged.every(line => !line.includes(value)), value); }
      assert.ok(logged.every(line => !/Ana|Ruiz|300123|356938|service\//.test(line)), logged.join("\n"));
      const tables = await db.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
      for (const { name } of tables) for (const value of ["Clave-", SECOND]) {
        const [found] = await db.$queryRawUnsafe<{ total: number }[]>(`SELECT count(*)::int AS total FROM "${name}" t WHERE t::text LIKE '%' || $1 || '%'`, value); assert.equal(found!.total, 0, `${name} ${value}`);
      }
      const receipts = JSON.stringify(await db.compatibilityOperation.findMany()); assert.ok(!/Ana|Beto|Carla|Pantalla|pantalla|módulo|300123|315555|356938|490154/.test(receipts));
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { console.error = realError; await stop(); r2.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : "ERROR"); process.exitCode = 1; });
