import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express, { type NextFunction, type Response } from "express";
import type { ServiceOrderStatus } from "@prisma/client";
import { makeServiceOrderRouter, SERVICE_ORDER_ERRORS, type ServicePhotoFiles } from "../routes/service-order.routes";
import { addProductSchema, type CreateServiceOrder, intakeServiceOrderSchema, parseCreateServiceOrder, passToStockSchema, priceServiceOrderSchema, serviceOrderListSchema, unlockSchema } from "../schemas/service-order.schema";
import type { AuthenticatedRequest } from "../types/auth.types";
import { serviceOrderWhere, type ServiceOrderService } from "./service-order.service";
import { annullingNoteId, assertTransition, customerPays, intakeChangesView, isToAbandon, linkNotes, nextStatuses, OPEN_STATUSES, orderCode, outcomeFrom, planDeviceChange, planIntakeChange, planPriceChange, ServiceOrderError, serviceTotal, STATUS_GROUPS, WORKSHOP_STATUSES } from "./service-orders";
import { makeServiceSecret, ServiceSecretError } from "./service-secret";

const code = (run: () => unknown) => { try { run(); return "OK"; } catch (error) { assert.ok(error instanceof ServiceOrderError, String(error)); return error.code; } };
const repair = { type: "REPAIR" as const };

test("total (D2): reparada, el mayor; sin reparar, solo el diagnóstico; servicio rápido, su precio; garantía, 0", () => {
  for (const [from, diagnosticPrice, repairPrice, total] of [
    ["IN_REPAIR", 20000n, 100000n, 100000n], ["IN_REPAIR", 50000n, 30000n, 50000n], ["IN_REPAIR", null, 80000n, 80000n], ["IN_REPAIR", 0n, 0n, 0n],
    ["REJECTED", 20000n, 100000n, 20000n], ["REJECTED", null, 100000n, 0n], ["NOT_REPAIRABLE", 20000n, null, 20000n], ["NOT_REPAIRABLE", null, null, 0n],
  ] as const) assert.equal(serviceTotal({ ...repair, outcome: outcomeFrom(from), diagnosticPrice, repairPrice }), total, `${from} ${diagnosticPrice} ${repairPrice}`);
  assert.equal(serviceTotal({ type: "QUICK", outcome: "REPAIRED", diagnosticPrice: null, repairPrice: 10000n }), 10000n);
  assert.equal(serviceTotal({ type: "WARRANTY", outcome: "REPAIRED", diagnosticPrice: null, repairPrice: null }), 0n);
});

test("«Paga el cliente»: desde el presupuesto, lo mismo que será el total; antes o cancelada, nada", () => {
  const of = (status: ServiceOrderStatus, diagnosticPrice: bigint | null, repairPrice: bigint | null, total: bigint | null = null, type: "REPAIR" | "QUICK" | "WARRANTY" = "REPAIR") => customerPays({ type, status, diagnosticPrice, repairPrice, total });
  for (const status of ["RECEIVED", "DIAGNOSING"] as const) assert.equal(of(status, 30000n, null), null, status);
  for (const status of ["QUOTED", "APPROVED", "IN_REPAIR", "AT_COLLEAGUE"] as const) assert.deepEqual([of(status, 30000n, 100000n), of(status, 50000n, 30000n)], [100000n, 50000n], status);
  assert.deepEqual([of("REJECTED", 30000n, 100000n), of("NOT_REPAIRABLE", 30000n, 100000n), of("NOT_REPAIRABLE", null, null)], [30000n, 30000n, 0n]);
  assert.deepEqual([of("READY", 30000n, 100000n, 100000n), of("DELIVERED", 30000n, 100000n, 30000n), of("CANCELLED", 30000n, 100000n)], [100000n, 30000n, null]);
  assert.deepEqual([of("RECEIVED", null, 10000n, null, "QUICK"), of("IN_REPAIR", null, null, null, "WARRANTY")], [10000n, 0n]);
});

test("precio después de aprobado: bajar no pide aprobación, subir vuelve a presupuesto y en «Listo» no sube", () => {
  const order = (status: ServiceOrderStatus, approved = true) => ({ ...repair, status, diagnosticPrice: 20000n, repairPrice: 100000n, approvedAt: approved ? new Date() : null });
  // F4-6: at a colleague it only goes down: raising it sends the order back to QUOTED, and the device is not here.
  assert.equal(planPriceChange(order("AT_COLLEAGUE"), { repairPrice: 90000n }).kind, "LOWER"); assert.equal(code(() => planPriceChange(order("AT_COLLEAGUE"), { repairPrice: 100001n })), "SERVICE_COLLEAGUE_FIRST");
  for (const status of ["APPROVED", "IN_REPAIR"] as const) {
    assert.deepEqual(planPriceChange(order(status), { repairPrice: 90000n }), { kind: "LOWER", diagnosticPrice: 20000n, repairPrice: 90000n }, status);
    assert.equal(planPriceChange(order(status), { repairPrice: 100001n }).kind, "REQUOTE", status);
    assert.equal(planPriceChange(order(status), { repairPrice: 90000n, diagnosticPrice: 30000n }).kind, "REQUOTE", "one of the two goes up");
  }
  assert.equal(planPriceChange(order("READY"), { repairPrice: 1n }).kind, "LOWER");
  assert.equal(planPriceChange(order("READY"), { diagnosticPrice: null }).kind, "LOWER");
  assert.equal(code(() => planPriceChange(order("READY"), { repairPrice: 100001n })), "SERVICE_PRICE_READY");
  assert.equal(code(() => planPriceChange(order("READY"), { diagnosticPrice: 20001n })), "SERVICE_PRICE_READY");
  assert.equal(planPriceChange(order("QUOTED", false), { repairPrice: 500000n }).kind, "EDIT");
  assert.equal(code(() => planPriceChange(order("REJECTED", false), { repairPrice: 1n })), "SERVICE_PRICE_LOCKED");
  assert.equal(code(() => planPriceChange(order("NOT_REPAIRABLE"), { repairPrice: 200000n })), "SERVICE_PRICE_LOCKED");
  assert.equal(planPriceChange(order("REJECTED", false), { diagnosticPrice: 0n }).kind, "LOWER");
  assert.equal(code(() => planPriceChange(order("APPROVED"), { repairPrice: 100000n })), "SERVICE_PRICE_UNCHANGED");
  assert.equal(code(() => planPriceChange({ ...order("DIAGNOSING", false), repairPrice: null }, { repairPrice: 1n })), "SERVICE_QUOTE_FIRST");
  assert.equal(planPriceChange({ ...order("DIAGNOSING", false), repairPrice: null }, { diagnosticPrice: 30000n }).kind, "EDIT");
  assert.equal(code(() => planPriceChange(order("CANCELLED"), { repairPrice: 1n })), "SERVICE_ORDER_FINAL");
  const quick = (status: ServiceOrderStatus) => ({ type: "QUICK" as const, status, diagnosticPrice: null, repairPrice: 10000n, approvedAt: null });
  assert.equal(planPriceChange(quick("RECEIVED"), { repairPrice: 12000n }).kind, "EDIT"); assert.equal(planPriceChange(quick("READY"), { repairPrice: 8000n }).kind, "LOWER");
  assert.equal(code(() => planPriceChange(quick("READY"), { repairPrice: 12000n })), "SERVICE_PRICE_READY"); assert.equal(code(() => planPriceChange(quick("RECEIVED"), { diagnosticPrice: 1n })), "SERVICE_PRICE_LOCKED");
});

test("transiciones: las de esta fase y ninguna más; el mensaje dice los dos estados en español", () => {
  // F4-6: to a colleague only from the repair; as abandoned only when it is ready and its days passed.
  for (const status of OPEN_STATUSES) for (const type of ["REPAIR", "QUICK", "WARRANTY"] as const) {
    assert.equal(nextStatuses(type, status).includes("AT_COLLEAGUE"), type !== "QUICK" && status === "IN_REPAIR", `${type} ${status}`);
    assert.ok(!nextStatuses(type, status).includes("ABANDONED"), `${type} ${status}`); assert.equal(nextStatuses(type, status, true).includes("ABANDONED"), status === "READY", `${type} ${status}`);
  }
  assert.equal(code(() => assertTransition({ ...repair, status: "AT_COLLEAGUE" }, "READY")), "SERVICE_COLLEAGUE_FIRST");
  // A warranty is not quoted.
  assert.deepEqual([...nextStatuses("WARRANTY", "DIAGNOSING")].sort(), ["CANCELLED", "IN_REPAIR", "NOT_REPAIRABLE"]); assert.ok(!nextStatuses("WARRANTY", "IN_REPAIR").includes("QUOTED"));
  // F4-5: from «Listo»; a quick service, also as it is received.
  for (const status of OPEN_STATUSES) assert.deepEqual((["REPAIR", "QUICK"] as const).map(type => nextStatuses(type, status).includes("DELIVERED")), [status === "READY", status === "READY" || status === "RECEIVED"], status);
  assert.equal(code(() => assertTransition({ ...repair, status: "RECEIVED" }, "QUOTED")), "SERVICE_TRANSITION_INVALID");
  assert.equal(code(() => assertTransition({ ...repair, status: "CANCELLED" }, "DIAGNOSING")), "SERVICE_ORDER_FINAL");
  assert.equal(code(() => assertTransition({ type: "QUICK", status: "RECEIVED" }, "DIAGNOSING")), "SERVICE_TRANSITION_INVALID");
  assert.equal(code(() => assertTransition({ ...repair, status: "QUOTED" }, "APPROVED")), "OK");
  try { assertTransition({ ...repair, status: "RECEIVED" }, "APPROVED"); assert.fail(); } catch (error) { assert.equal((error as ServiceOrderError).text, "La orden está en «Recibido» y no puede pasar a «Aprobado»."); }
  assert.deepEqual([orderCode(1), orderCode(142), orderCode(12345)], ["OS-0001", "OS-0142", "OS-12345"]);
});

test("marca y modelo: solo lo que cambia, con antes y después; la vista dice los nombres y ningún id", () => {
  const was = { deviceBrandId: "b1", deviceBrandLabel: "Samsung", deviceModelId: "m1", deviceModelLabel: "A35" };
  const { data, changes } = planDeviceChange(was, { ...was, deviceModelId: "m2", deviceModelLabel: "A36" });
  assert.deepEqual(data, { deviceModelId: "m2", deviceModelLabel: "A36" }); assert.deepEqual(changes, { deviceModelId: { from: "m1", to: "m2" }, deviceModelLabel: { from: "A35", to: "A36" } });
  assert.deepEqual(intakeChangesView(changes), { model: { from: "A35", to: "A36" } });
  assert.equal(code(() => planDeviceChange(was, { ...was })), "SERVICE_INTAKE_UNCHANGED");
});

test("contadores de la maqueta: cada orden abierta en un filtro; «por devolver» en Listas; «para abandono», al cumplir los días de su orden", () => {
  const grouped = Object.values(STATUS_GROUPS).flat(); assert.equal(new Set(grouped).size, grouped.length); assert.deepEqual([...grouped].sort(), [...OPEN_STATUSES].sort());
  assert.deepEqual([...STATUS_GROUPS.ready].sort(), ["NOT_REPAIRABLE", "READY", "REJECTED"]); assert.ok(WORKSHOP_STATUSES.includes("AT_COLLEAGUE") && !(STATUS_GROUPS.inRepair as string[]).includes("AT_COLLEAGUE"));
  assert.equal(OPEN_STATUSES.length, WORKSHOP_STATUSES.length + STATUS_GROUPS.waitingApproval.length + STATUS_GROUPS.ready.length, "En taller + Sin respuesta + Listos = Abiertas");
  const now = new Date("2026-12-16T12:00:00Z"), ago = (ms: number) => new Date(now.getTime() - ms), day = 86_400_000;
  for (const [status, readyAt, abandonDays, late] of [["READY", ago(90 * day), 90, true], ["READY", ago(90 * day - 1), 90, false], ["READY", ago(61 * day), 60, true], ["DELIVERED", ago(200 * day), 90, false], ["REJECTED", null, 90, false]] as const)
    assert.equal(isToAbandon({ status, readyAt, abandonDays }, now), late, `${status} ${abandonDays}`);
});

test("corregir la recepción: solo lo que cambia, con antes y después; nada que corregir, 409; una orden terminada, no", () => {
  const order = { type: "REPAIR" as const, status: "READY" as ServiceOrderStatus, deviceModelId: "m", deviceColor: "Azul", deviceImei: null, deviceSerial: "SN1", accessories: ["SIM", "CHARGER"], accessoriesNote: null, reportedFault: "No enciende", intakeNotes: "Rayón", intakeChecklist: { screen: "OK", powersOn: "FAIL" } };
  const { data, changes } = planIntakeChange(order, { color: "Azul", imei: "356938035643809", serial: null, accessories: ["CHARGER", "SIM"], reportedFault: "No carga", checklist: { powersOn: "FAIL", screen: "OK", touch: undefined } });
  assert.deepEqual(data, { deviceImei: "356938035643809", deviceSerial: null, reportedFault: "No carga" });
  assert.deepEqual(changes, { deviceImei: { from: null, to: "356938035643809" }, deviceSerial: { from: "SN1", to: null }, reportedFault: { from: "No enciende", to: "No carga" } });
  assert.deepEqual(Object.keys(intakeChangesView(changes)!), ["imei", "serial", "reportedFault"]); assert.equal(intakeChangesView(null), null);
  assert.deepEqual(planIntakeChange(order, { checklist: { powersOn: "OK" } }).changes, { intakeChecklist: { from: order.intakeChecklist, to: { powersOn: "OK" } } });
  for (const same of [{}, { color: "Azul" }, { accessories: ["CHARGER", "SIM"] }, { accessoriesNote: null }]) assert.equal(code(() => planIntakeChange(order, same)), "SERVICE_INTAKE_UNCHANGED");
  for (const status of ["CANCELLED", "DELIVERED", "ABANDONED"] as const) assert.equal(code(() => planIntakeChange({ ...order, status }, { color: "Rojo" })), "SERVICE_ORDER_FINAL");
  const quick = { ...order, type: "QUICK" as const, status: "RECEIVED" as const }; assert.deepEqual(planIntakeChange(quick, { color: "Rojo" }).data, { deviceColor: "Rojo" });
  assert.equal(code(() => planIntakeChange(quick, { reportedFault: "No carga" })), "SERVICE_INTAKE_FIELD"); assert.equal(code(() => planIntakeChange({ ...quick, deviceModelId: null }, { color: "Rojo" })), "SERVICE_INTAKE_FIELD");
  const valid = (body: object) => intakeServiceOrderSchema.safeParse({ operationId: randomUUID(), expectedVersion: 1, ...body }).success;
  assert.ok(valid({ color: "", imei: null, intakeNotes: " " })); for (const bad of [{ reportedFault: null }, { reportedFault: "" }, { imei: "12" }, { modelId: randomUUID() }, { customerId: randomUUID() }, { checklist: { otra: "OK" } }, { accessories: ["SIM", "SIM"] }]) assert.ok(!valid(bad), JSON.stringify(bad));
});

test("bitácora: la nota que anula se reconoce por su id, y cada nota se anula una sola vez", () => {
  const first = randomUUID(), second = annullingNoteId(first), third = annullingNoteId(second), alone = randomUUID();
  assert.match(second, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/); assert.equal(second, annullingNoteId(first));
  assert.deepEqual(linkNotes([{ id: first }, { id: second }, { id: third }, { id: alone }]).map(note => [note.annulsId, note.annulledById]), [[null, second], [first, third], [second, null], [null, null]]);
});

const base = { operationId: randomUUID(), type: "REPAIR", customerId: randomUUID(), device: { modelId: randomUUID() }, reportedFault: "No enciende" };
test("datos de entrada: ni total, ni número, ni estado; importes enteros; el cliente, uno y solo uno", () => {
  const valid = (body: object) => { try { parseCreateServiceOrder(body); return true; } catch { return false; } };
  assert.ok(valid(base)); assert.ok(valid({ ...base, device: { brandName: "Samsung", modelName: "Galaxy A36", color: "Azul" } }), "a brand and a model by name");
  for (const extra of [{ total: "1" }, { number: 9 }, { status: "READY" }, { ownerId: randomUUID() }, { diagnosticPrice: 20000 }, { diagnosticPrice: "-1" }, { diagnosticPrice: "1.5" }, { diagnosticPrice: "1000000000001" },
    { accessories: ["CHARGER", "CHARGER"] }, { checklist: { powersOn: "SÍ" } }, { checklist: { otra: "OK" } }, { customerId: undefined }, { customer: { fullName: "Ana", phone: "3001234567" } }, { device: undefined },
    { device: {} }, { device: { brandName: "Samsung" } }, { device: { modelName: "A36" } }, { device: { modelId: randomUUID(), brandName: "Samsung", modelName: "A36" } }, { device: { brandName: "Samsung", modelName: " " } }]) assert.ok(!valid({ ...base, ...extra }), JSON.stringify(extra));
  const parsed = parseCreateServiceOrder({ ...base, customerId: undefined, customer: { fullName: " Ana  Ruiz ", phone: "300 123 4567" }, device: { modelId: randomUUID(), imei: "35-693803 564380 9", serial: "" }, diagnosticPrice: "20000" }) as Exclude<CreateServiceOrder, { type: "WARRANTY" }>;
  assert.deepEqual([parsed.customer?.phone, parsed.device?.imei, parsed.device?.serial, (parsed as { diagnosticPrice: bigint }).diagnosticPrice], ["3001234567", "356938035643809", null, 20000n]);
  assert.ok(valid({ operationId: randomUUID(), type: "QUICK", workDescription: "Pasar música", price: "10000" }), "a quick service without customer");
  assert.ok(!valid({ operationId: randomUUID(), type: "QUICK", workDescription: "Pasar música" }));
  assert.ok(!valid({ ...base, type: "WARRANTY" }));
  // F4-6: a warranty says where it comes from, one and only one; the device and a price never come in it.
  const warranty = { operationId: randomUUID(), type: "WARRANTY", reportedFault: "Volvió a fallar" }, originOrderId = randomUUID(), claimId = randomUUID();
  assert.ok(valid({ ...warranty, originOrderId })); assert.ok(valid({ ...warranty, claimId })); assert.ok(valid({ ...warranty, claimId, customerId: randomUUID() }));
  for (const bad of [{}, { originOrderId, claimId }, { originOrderId, customerId: randomUUID() }, { originOrderId, device: { modelId: randomUUID() } }, { originOrderId, diagnosticPrice: "1" }, { originOrderId, advance: {} }]) assert.ok(!valid({ ...warranty, ...bad }), JSON.stringify(bad));
  const keys = { operationId: randomUUID(), expectedVersion: 1 }, itemId = randomUUID();
  for (const [body, ok] of [[{ itemId, quantity: 1, billing: "INCLUDED" }, true], [{ itemId, quantity: 1, billing: "INCLUDED", finalUnitPrice: "1" }, false], [{ itemId, quantity: 2, billing: "CHARGED", finalUnitPrice: "15000", discountReasonCode: "OTHER", discountReason: "Amigo" }, true],
    [{ itemId, quantity: 1, billing: "CHARGED", unitPrice: "1" }, false], [{ itemId, quantity: 0, billing: "CHARGED" }, false], [{ itemId, quantity: 1 }, false]] as const) assert.equal(addProductSchema.safeParse({ ...keys, ...body }).success, ok, JSON.stringify(body));
  for (const [body, ok] of [[{ mode: "REENTRY" }, true], [{ mode: "REENTRY", itemId }, false], [{ mode: "UNIT" }, false], [{ mode: "UNIT", itemId, imei: "356938035643809" }, true], [{ mode: "UNIT", newProduct: { name: "A36 usado", internalUse: true } }, false], [{ mode: "QUANTITY", newProduct: { name: "A36 para piezas", internalUse: true } }, true],
    [{ mode: "QUANTITY", itemId, newProduct: { name: "A36" } }, false]] as const) assert.equal(passToStockSchema.safeParse({ ...keys, ...body }).success, ok, JSON.stringify(body));
  for (const [unlock, ok] of [[{ kind: "PIN", value: "0000" }, true], [{ kind: "PIN", value: "12a4" }, false], [{ kind: "PATTERN", value: "1258" }, true], [{ kind: "PATTERN", value: "1251" }, false], [{ kind: "PATTERN", value: "125" }, false],
    [{ kind: "PASSWORD", value: " con espacio " }, true], [{ kind: "PASSWORD", value: "x".repeat(81) }, false]] as const) assert.equal(unlockSchema.safeParse(unlock).success, ok, JSON.stringify(unlock));
  // The longest password, with characters that JSON writes twice, fits in what the cipher accepts.
  const secret = makeServiceSecret(() => `k1:${Buffer.alloc(32, 7).toString("base64")}`), worst = JSON.stringify({ k: "PASSWORD", v: "\"".repeat(80) });
  assert.equal(secret.decrypt("a", "b", secret.encrypt("a", "b", worst)), worst);
  assert.ok(!priceServiceOrderSchema.safeParse({ operationId: randomUUID(), expectedVersion: 1 }).success, "a change of price says a price");
});

test("búsqueda: siempre de la cuenta; número, teléfono e IMEI; cada palabra debe estar", () => {
  const where = (q: string) => serviceOrderWhere("cuenta", serviceOrderListSchema.parse({ q })), words = (q: string) => (where(q).AND ?? []) as { OR: object[] }[];
  assert.deepEqual(where(""), { ownerId: "cuenta" });
  for (const q of ["12", "OS-0012", "os12"]) assert.ok(JSON.stringify(words(q)).includes('{"number":12}'), q);
  assert.ok(!JSON.stringify(words("12")).includes("deviceImei"), "two digits are not looked for in phones nor IMEIs");
  assert.equal(words("300 123 4567").length, 1); assert.ok(JSON.stringify(words("300 123 4567")).includes('"customerPhoneSnapshot":{"contains":"3001234567"}'));
  assert.ok(JSON.stringify(words("356938035643809")).includes('"deviceImei":{"contains":"356938035643809"}'));
  assert.equal(words("samsung a36 ana").length, 3); assert.ok(JSON.stringify(words("50%")).includes("50\\\\%"));
  assert.deepEqual(serviceOrderWhere("cuenta", serviceOrderListSchema.parse({ group: "waitingApproval", type: "REPAIR" })), { ownerId: "cuenta", type: "REPAIR", status: { in: ["QUOTED"] } });
  assert.ok(!serviceOrderListSchema.safeParse({ status: "READY", group: "open" }).success); assert.ok(!serviceOrderListSchema.safeParse({ ownerId: "otra" }).success);
});

/** The routes with a service that answers what each case needs. */
async function served(service: Partial<Record<keyof ServiceOrderService, unknown>>, run: (call: (method: string, path: string, body?: object | FormData) => Promise<{ status: number; text: string; body: Record<string, unknown>; cache: string | null }>) => Promise<void>, files: Partial<ServicePhotoFiles> = {}) {
  const app = express(); app.use(express.json());
  const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { req.user = { id: "cuenta" } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
  app.use(makeServiceOrderRouter(service as unknown as ServiceOrderService, auth, { upload: async () => undefined, remove: async () => undefined, sign: async () => new Map(), ...files }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    await run(async (method, path, body) => {
      const form = body instanceof FormData, response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, ...(body ? { body: form ? body : JSON.stringify(body), ...(form ? {} : { headers: { "content-type": "application/json" } }) } : {}) });
      const text = await response.text(); return { status: response.status, text, body: JSON.parse(text), cache: response.headers.get("cache-control") };
    });
  } finally { server.closeAllConnections(); server.close(); }
}

test("rutas: 409 con mensaje para una versión vieja, sin la clave 503, y ningún error en crudo", async () => {
  const order = `/service-orders/${randomUUID()}`, step = { operationId: randomUUID(), expectedVersion: 1 }, lines: string[] = [], error = console.error;
  console.error = (...values: unknown[]) => { lines.push(values.join(" ")); };
  const rejects = (problem: Error) => async () => { throw problem; };
  try {
    await served({
      diagnose: rejects(new ServiceOrderError("SERVICE_VERSION_CONFLICT", { version: 4, status: "QUOTED" })), saveUnlock: rejects(new ServiceSecretError("SERVICE_SECRET_UNAVAILABLE", 503)),
      ready: rejects(new Error('new row violates check constraint "service_orders_total_check" Ana Ruiz 3001234567')), reject: rejects(new Error("Ana Ruiz 3001234567")), start: rejects(new ServiceOrderError("UN_CODIGO_SIN_MENSAJE")),
    }, async call => {
      const old = await call("POST", `${order}/diagnose`, step);
      assert.deepEqual([old.status, old.body.error, old.body.version, old.body.message, old.cache], [409, "SERVICE_VERSION_CONFLICT", 4, "La orden cambió en otra parte. Recárgala para ver cómo está antes de continuar.", "private, no-store"]);
      const locked = await call("PUT", `${order}/unlock`, { ...step, unlock: { kind: "PIN", value: "4821" } });
      assert.deepEqual([locked.status, locked.body.error], [503, "SERVICE_SECRET_UNAVAILABLE"]); assert.match(String(locked.body.message), /^Las contraseñas de los equipos no están disponibles/);
      assert.deepEqual([(await call("POST", `${order}/ready`, step)).body.error, (await call("POST", `${order}/reject`, step)).status, (await call("POST", `${order}/start`, step)).body.error], ["SERVICE_ORDER_REFUSED", 500, "SERVICE_UNAVAILABLE"]);
      for (const path of ["ready", "reject", "start"]) { const answer = await call("POST", `${order}/${path}`, step); assert.ok(!/Ana|300123|violates|_check|UN_CODIGO/.test(answer.text), answer.text); assert.match(String(answer.body.message), / /); }
      const invalid = await call("PUT", `${order}/unlock`, { ...step, unlock: { kind: "PIN", value: "secreto-77" } });
      assert.deepEqual([invalid.status, invalid.body.fields], [400, ["unlock.value"]]); assert.ok(!invalid.text.includes("secreto-77"));
      assert.equal((await call("GET", "/service-orders/otra-cosa")).status, 404); assert.equal((await call("GET", "/service-orders?status=LISTO")).body.error, "INVALID_SERVICE_QUERY");
    });
    assert.ok(lines.length >= 6 && lines.every(line => !/Ana|300123|4821|secreto/.test(line)), lines.join("\n"));
  } finally { console.error = error; }
  for (const [name, [status, message]] of Object.entries(SERVICE_ORDER_ERRORS)) { assert.ok(status >= 400 && message.endsWith(".") && !message.includes("_"), name); }
});

test("fotos: una orden ajena no llega a subir el archivo; si no se guarda, el archivo se retira; la ruta solo lleva ids", async () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"), id = randomUUID(), seen: string[] = [];
  const form = (bytes = PNG) => { const body = new FormData(); body.append("operationId", randomUUID()); body.append("image", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "Ana Ruiz 3001234567.png"); return body; };
  const files = { upload: async (_bytes: Buffer, path: string) => { seen.push(`upload ${path}`); }, remove: async (path: string) => { seen.push(`remove ${path}`); } };
  await served({ photoAllowed: async () => { throw new ServiceOrderError("SERVICE_ORDER_NOT_FOUND"); } }, async call => { assert.equal((await call("POST", `/service-orders/${id}/photos`, form())).status, 404); assert.deepEqual(seen, []); }, files);
  await served({ photoAllowed: async () => undefined, addPhoto: async () => { throw new ServiceOrderError("SERVICE_PHOTO_LIMIT"); } }, async call => {
    const full = await call("POST", `/service-orders/${id}/photos`, form());
    assert.deepEqual([full.status, full.body.message], [409, "La orden ya tiene 8 fotos. Quita una antes de agregar otra."]);
    assert.equal(seen.length, 2); assert.equal(seen[0]!.slice(7), seen[1]!.slice(7)); assert.match(seen[0]!, new RegExp(`^upload cuenta/service/${id}/[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f-]{21}\\.png$`));
    assert.equal((await call("POST", `/service-orders/${id}/photos`, form(Buffer.from("no es una foto")))).body.error, "IMAGE_INVALID"); assert.equal(seen.length, 2);
  }, files);
});

test("F4-8: el valor estimado: el primero sin motivo, un cambio con él, y nada en una orden que no es reparación o ya terminó", async () => {
  const { estimateView, planEstimate, ServiceOrderError } = await import("./service-orders.js");
  const repair = { type: "REPAIR" as const, status: "RECEIVED" as const }, last = { amount: 200000n, note: "Según la placa" };
  const code = (work: () => unknown) => { try { work(); return "OK"; } catch (error) { return error instanceof ServiceOrderError ? error.code : String(error); } };
  assert.deepEqual(planEstimate(repair, null, { amount: 1n, reason: "No hace falta" }), { amount: 1n, note: null, reason: null });
  assert.deepEqual(planEstimate({ ...repair, status: "AT_COLLEAGUE" }, last, { amount: 1n, reason: "Bajó el repuesto" }), { amount: 1n, note: "Según la placa", reason: "Bajó el repuesto" });
  assert.deepEqual(planEstimate(repair, last, { amount: 200000n, note: null, reason: "La placa está bien" }).note, null, "cambiar solo la nota también es un cambio");
  assert.equal(code(() => planEstimate(repair, last, { amount: 1n })), "SERVICE_ESTIMATE_REASON"); assert.equal(code(() => planEstimate(repair, last, { amount: 200000n, reason: "Igual" })), "SERVICE_ESTIMATE_UNCHANGED");
  for (const type of ["QUICK", "WARRANTY"] as const) assert.equal(code(() => planEstimate({ ...repair, type }, null, { amount: 1n })), "SERVICE_ESTIMATE_TYPE");
  for (const status of ["DELIVERED", "CANCELLED", "ABANDONED"] as const) assert.equal(code(() => planEstimate({ ...repair, status }, null, { amount: 1n })), "SERVICE_ORDER_FINAL");
  const row = (amount: bigint, kind = "ESTIMATE", note: string | null = null) => ({ kind, amount, note });
  assert.equal(estimateView([], repair, 1n), null);
  assert.deepEqual(estimateView([row(100n), row(200n), row(200n, "ESTIMATE", "Nota")], repair, 200n), { amount: 200n, note: "Nota", previous: 100n, needsApproval: false });
  assert.equal(estimateView([row(100n)], repair, 101n)!.needsApproval, true); assert.equal(estimateView([row(100n)], repair, null)!.needsApproval, false);
  assert.deepEqual(estimateView([row(100n), row(150n, "FINAL_APPROVED")], { status: "DELIVERED" }, 150n), { amount: 100n, note: null, previous: null, needsApproval: false });
});
