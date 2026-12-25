import "./local-db-test-guard";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createMigratedSchema } from "./local-migrated-schema";
import { storageDouble } from "./local-storage-double";
import { extractPdfText } from "./pdf-text";

/**
 * The estimated value and the only report of an order, F4-8 (docs/service-contract.md, 24), on the real HTTP application and PostgreSQL with every
 * migration: the estimate, its history with its author, the final value above it, the charge that stays the same and the report in its three stages.
 * Usage: '<postgresql://user@127.0.0.1:port/catalogo_test>' | node dist/scripts/verify-service-estimates-postgres.js. Never production.
 */
async function main() {
  const storage = await storageDouble();
  const { db, close } = await createMigratedSchema("service_estimates_api").catch(error => { storage.server.close(); throw error; });
  Object.assign(process.env, { SUPABASE_URL: storage.url, JWT_SECRET: "test-only-integration-secret-with-32-bytes-minimum", SERVICE_SECRET_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}` }); process.env.SUPABASE_SECRET_KEY ||= "integration-test-key";
  let api: Server | undefined, disconnect = async () => {};
  const passed: string[] = [];
  const check = async (name: string, run: () => Promise<void>) => { try { await run(); passed.push(name); } catch (error) { console.error(`FAIL ${name}`); throw error; } };
  try {
    const { default: { default: app } } = await import("../app.js");
    const { prisma } = await import("../config/prisma.js"); disconnect = () => prisma.$disconnect();
    const { generateToken } = await import("../utils/jwt.js");
    api = app.listen(0, "127.0.0.1"); await once(api, "listening");
    const address = api.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}/api`;
    const account = async (name: string) => {
      const user = await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name } });
      return { id: user.id, token: generateToken({ userId: user.id, email: user.email, sessionVersion: 0 } as never) };
    };
    const owner = await account("Dueña"), other = await account("Otra"), worker = await account("Teo Técnico");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers of the API, checked field by field.
    type Json = any;
    type Who = typeof owner & { business?: string };
    const teo: Who = { ...worker, business: owner.id };
    let calls = 0;
    const call = async (method: string, path: string, body?: object, who: Who = owner): Promise<{ status: number; body: Json; bytes: Buffer; name: string | null }> => {
      const response = await fetch(`${base}${path}`, { method, headers: { "x-forwarded-for": `10.0.0.${1 + Math.floor(calls++ / 100)}`, authorization: `Bearer ${who.token}`, ...(who.business ? { "x-business-id": who.business } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const bytes = Buffer.from(await response.arrayBuffer()), text = bytes.toString();
      return { status: response.status, bytes, body: text.startsWith("{") ? JSON.parse(text) : null, name: response.headers.get("content-disposition") };
    };
    const ok = async (method: string, path: string, body?: object, who: Who = owner): Promise<Json> => { const answer = await call(method, path, body, who); assert.ok(answer.status === 200 || answer.status === 201, `${path} ${answer.status} ${JSON.stringify(answer.body)}`); return answer.body.result ?? answer.body; };
    const refused = async (path: string, body: object | undefined, status: number, code: string, who: Who = owner, method = "POST") => { const answer = await call(method, path, body, who); assert.deepEqual([answer.status, answer.body.error], [status, code], `${path} ${JSON.stringify(answer.body)}`); assert.ok(/ /.test(answer.body.message) && !/_/.test(answer.body.message), `raw code: ${answer.body.message}`); return answer.body; };
    const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
    await db.businessMember.create({ data: { businessId: owner.id, userId: worker.id, role: "TECHNICIAN" } });
    const ana = (await db.customer.create({ data: { ownerId: owner.id, fullName: "Ana Ruiz", phone: "3001234567" } })).id;
    const detail = async (id: string) => (await ok("GET", `/service-orders/${id}`)).order;
    const step = async (id: string, path: string, data: object = {}, who: Who = owner) => (await ok("POST", `/service-orders/${id}/${path}`, { ...op(), expectedVersion: (await detail(id)).version, ...data }, who)).order;
    const refusedStep = async (id: string, path: string, data: object, status: number, code: string, who: Who = owner) => refused(`/service-orders/${id}/${path}`, { ...op(), expectedVersion: (await detail(id)).version, ...data }, status, code, who);
    const receive = async (data: object = {}) => (await ok("POST", "/service-orders", { ...op(), type: "REPAIR", customerId: ana, device: { brandName: "Samsung", modelName: "A35", imei: "356938035643809" }, reportedFault: "No enciende", intakeNotes: "Cliente difícil", ...data })).order;
    const report = async (id: string, who: Who = owner) => { const answer = await call("GET", `/service-orders/${id}/report`, undefined, who); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return extractPdfText(answer.bytes).replace(/\s+/g, " "); };
    const money = async () => JSON.stringify([await db.sale.count(), await db.saleLine.count(), await db.salePaymentEntry.count(), await db.customerCreditEntry.count(), await db.inventoryMovement.count(), (await db.sale.aggregate({ _sum: { total: true } }))._sum.total?.toString()]);
    const toReady = async (id: string, price: string) => { await step(id, "diagnose"); await step(id, "quote", { repairPrice: price, workDescription: "Cambio de pantalla" }); await step(id, "approve", { method: "WHATSAPP" }); await step(id, "start"); return step(id, "ready"); };
    const cash = (amount: string) => ({ payments: [{ method: "CASH", amount }] });

    await check("Receiving with an estimated value: it is in the order, in its card and in the report; it creates no debt nor sale, and the customer still pays what the quote says", async () => {
      const was = await money(), body = { ...op(), type: "REPAIR", customerId: ana, device: { brandName: "Samsung", modelName: "A35" }, reportedFault: "No enciende", estimate: { amount: "180000", note: "depende de si la placa está bien" } };
      const made = await ok("POST", "/service-orders", body), order = made.order; assert.deepEqual([(await ok("POST", "/service-orders", body)).order.id, await db.serviceOrderEstimate.count()], [order.id, 1], "the retry does not repeat it");
      assert.deepEqual([order.estimate, order.customerPays, order.total, order.diagnosticPrice], [{ amount: "180000", note: "depende de si la placa está bien", previous: null, needsApproval: false }, null, null, null]);
      assert.deepEqual(order.estimates.map((row: Json) => [row.kind, row.amount, row.reason, row.actorName]), [["ESTIMATE", "180000", null, "Dueña"]]);
      const { orders } = await ok("GET", "/service-orders"); assert.equal(orders.find((row: Json) => row.id === order.id).estimate, "180000"); assert.equal(await money(), was);
      const text = await report(order.id); for (const value of ["$ 180.000", "Valor estimado: puede cambiar tras la revisión.", "depende de si la placa está bien", "Pendiente"]) assert.ok(text.includes(value), `${value}\n${text}`);
      for (const bad of [{ amount: "0" }, { amount: "-1" }, { amount: "1.5" }, {}, { amount: "1000", reason: "x" }]) await refused("/service-orders", { ...body, ...op(), estimate: bad }, 400, "INVALID_SERVICE_INPUT");
      await refused("/service-orders", { ...op(), type: "QUICK", workDescription: "Vidrio", price: "1000", estimate: { amount: "1000" } }, 400, "INVALID_SERVICE_INPUT");
    });
    await check("Changing it asks for a reason; the history keeps each value with its author; the reason is never printed; the same one again and an old version are refused", async () => {
      const order = await receive(); assert.deepEqual([order.estimate, order.estimates], [null, []]); assert.ok(!(await report(order.id)).includes("Valor estimado"));
      const first = await step(order.id, "estimate", { amount: "90000", reason: "no hace falta la primera vez" }); assert.deepEqual(first.estimates.map((row: Json) => row.reason), [null]);
      await refusedStep(order.id, "estimate", { amount: "120000" }, 400, "SERVICE_ESTIMATE_REASON"); await refusedStep(order.id, "estimate", { amount: "120000", reason: "  " }, 400, "SERVICE_ESTIMATE_REASON"); await refusedStep(order.id, "estimate", { amount: "90000", reason: "Lo mismo" }, 409, "SERVICE_ESTIMATE_UNCHANGED");
      await refusedStep(order.id, "estimate", { amount: "120000", reason: "Ajeno", actorId: other.id }, 400, "INVALID_SERVICE_INPUT"); await refused(`/service-orders/${order.id}/estimate`, { ...op(), expectedVersion: order.version, amount: "120000", reason: "Vieja" }, 409, "SERVICE_VERSION_CONFLICT");
      const body = { ...op(), expectedVersion: first.version, amount: "120000", reason: "El módulo también está dañado" }, sent = await ok("POST", `/service-orders/${order.id}/estimate`, body, teo), again = await ok("POST", `/service-orders/${order.id}/estimate`, body, teo);
      assert.deepEqual([sent.idempotent, again.idempotent, sent.order.version, sent.order.status], [false, true, first.version + 1, "RECEIVED"]);
      assert.deepEqual([sent.order.estimate, sent.order.estimates.map((row: Json) => [row.amount, row.reason, row.actorName])], [{ amount: "120000", note: null, previous: "90000", needsApproval: false }, [["90000", null, "Dueña"], ["120000", "El módulo también está dañado", "Teo Técnico"]]]);
      const text = await report(order.id); assert.ok(text.includes("$ 120.000") && text.includes("(antes $ 90.000)"), text); assert.ok(!text.includes("módulo"), text);
      await step(order.id, "cancel", { reason: "Solo era una prueba" }); await refusedStep(order.id, "estimate", { amount: "1", reason: "Tarde" }, 409, "SERVICE_ORDER_FINAL");
      const quick = (await ok("POST", "/service-orders", { ...op(), type: "QUICK", workDescription: "Vidrio", price: "1000" })).order; await refusedStep(quick.id, "estimate", { amount: "1000" }, 409, "SERVICE_ESTIMATE_TYPE");
    });
    await check("A final value above the estimate: refused with both amounts and nothing written until the approval; then it is charged as always and the approval has its author", async () => {
      const order = await receive({ estimate: { amount: "100000" } }), ready = await toReady(order.id, "130000"); assert.deepEqual([ready.estimate.needsApproval, ready.customerPays], [true, "130000"]);
      const was = await money(), body = { ...cash("130000"), pickupName: "Luis, su hermano" }, said = await refusedStep(order.id, "deliver", body, 409, "SERVICE_ESTIMATE_APPROVAL");
      assert.deepEqual([said.estimate, said.total], ["100000", "130000"]); await refusedStep(order.id, "deliver", { ...body, confirmFinalValue: false }, 409, "SERVICE_ESTIMATE_APPROVAL"); assert.equal(await money(), was); assert.equal((await detail(order.id)).status, "READY");
      const sent = { ...op(), expectedVersion: ready.version, ...body, confirmFinalValue: true }, done = (await ok("POST", `/service-orders/${order.id}/deliver`, sent, teo)).order; assert.equal((await ok("POST", `/service-orders/${order.id}/deliver`, sent, teo)).idempotent, true);
      assert.deepEqual([done.status, done.pickupName, done.charge.balance, done.estimate.needsApproval], ["DELIVERED", "Luis, su hermano", "0", false]); assert.deepEqual(done.estimates.map((row: Json) => [row.kind, row.amount, row.actorName]), [["ESTIMATE", "100000", "Dueña"], ["FINAL_APPROVED", "130000", "Teo Técnico"]]);
      const sale = await db.sale.findUniqueOrThrow({ where: { id: done.charge.saleId } }); assert.deepEqual([sale.total, sale.status], [130000n, "DELIVERED"]);
      const text = await report(order.id); for (const value of ["Luis, su hermano", "Valor final", "$ 130.000", "$ 100.000", "El cliente aprobó este valor", "Pagado por completo", "Entregado"]) assert.ok(text.includes(value), `${value}\n${text}`);
    });
    await check("Equal or below asks nothing, and without an estimate neither: the same sale as always. What the products add counts", async () => {
      const charge = async (data: object, price: string) => { const order = await receive(data); await toReady(order.id, price); const done = await step(order.id, "deliver", cash(price)); const sale = await db.sale.findUniqueOrThrow({ where: { id: done.charge.saleId }, include: { lines: true, paymentEntries: true } }); return [String(sale.total), sale.status, sale.lines.length, sale.paymentEntries.map(row => String(row.amount)), done.estimates.length, done.pickupName]; };
      assert.deepEqual([await charge({}, "80000"), await charge({ estimate: { amount: "80000" } }, "80000"), await charge({ estimate: { amount: "90000" } }, "80000")], [0, 1, 1].map(n => ["80000", "DELIVERED", 1, ["80000"], n, null]));
      const glass = (await ok("POST", "/inventory/products/quick", { ...op(), product: { name: "Vidrio templado" }, variants: [{ sku: "V-1", price: "20000", cost: "3000", initialStock: 5 }] })); const item = (await db.inventoryItem.findFirstOrThrow({ where: { sku: "V-1", userId: owner.id } })).id; assert.ok(glass);
      const order = await receive({ estimate: { amount: "80000" } }); await step(order.id, "diagnose"); await step(order.id, "quote", { repairPrice: "80000" }); await step(order.id, "approve", { method: "CALL" }); await step(order.id, "start"); await step(order.id, "products", { itemId: item, quantity: 1, billing: "CHARGED" }); await step(order.id, "ready");
      const said = await refusedStep(order.id, "deliver", cash("100000"), 409, "SERVICE_ESTIMATE_APPROVAL"); assert.equal(said.total, "100000"); await step(order.id, "deliver", { ...cash("100000"), confirmFinalValue: true });
    });
    await check("The report in its three stages: one document that is made again; never the password, the costs, the internal notes nor the reasons; the old addresses answer the same", async () => {
      const order = await receive({ unlock: { kind: "PASSWORD", value: "Clave-9931" }, estimate: { amount: "150000", note: "Sin contar el vidrio" }, advance: { method: "NEQUI", amount: "50000" } }), stages: string[] = [await report(order.id)];
      assert.equal((await call("GET", `/service-orders/${order.id}/report`)).name, `attachment; filename="orden-${order.code}.pdf"`);
      for (const [visibility, body] of [["INTERNAL", "Costó abrirlo"], ["CUSTOMER", "Cuida la pantalla"]]) await ok("POST", `/service-orders/${order.id}/notes`, { ...op(), visibility, body });
      await toReady(order.id, "140000"); stages.push(await report(order.id)); await step(order.id, "deliver", { ...cash("90000"), pickupName: "Ana Ruiz", warrantyDays: 30 }); stages.push(await report(order.id));
      assert.deepEqual(stages.map(text => (text.match(/Pendiente/g) ?? []).length), [2, 1, 0], stages.join("\n\n"));
      for (const text of stages) { for (const value of [`Orden de servicio ${order.code}`, "1. Recepción", "2. Trabajo realizado", "3. Entrega", "Ana Ruiz", "3001234567", "No enciende", "$ 150.000", "Nequi", "$ 50.000", "Firma del cliente al dejar", "Firma del cliente al recoger", "90 días"]) assert.ok(text.includes(value), `${value}\n${text}`); assert.doesNotMatch(text, /Clave|9931|contrase|difícil|Costó/i); }
      for (const value of ["Cambio de pantalla", "Cuida la pantalla", "Valor final", "$ 140.000", "Quién recoge", "30 días, hasta el"]) assert.ok(stages[2]!.includes(value), `${value}\n${stages[2]}`);
      for (const old of ["receipt", "delivery-receipt"]) assert.equal((await call("GET", `/service-orders/${order.id}/${old}`)).status, 200, old);
    });
    await check("Another account sees nothing; without a session, 401; the receipts of the operations keep no texts", async () => {
      const order = await receive({ estimate: { amount: "70000", note: "Secreto del taller" } }), was = await db.serviceOrderEstimate.count();
      await refused(`/service-orders/${order.id}/estimate`, { ...op(), expectedVersion: order.version, amount: "1", reason: "Ajena" }, 404, "SERVICE_ORDER_NOT_FOUND", other); await refused(`/service-orders/${order.id}/report`, undefined, 404, "SERVICE_ORDER_NOT_FOUND", other, "GET");
      assert.equal((await fetch(`${base}/service-orders/${order.id}/report`)).status, 401); assert.equal(await db.serviceOrderEstimate.count(), was);
      assert.deepEqual((await ok("GET", "/service-orders", undefined, other)).orders, []); assert.doesNotMatch(JSON.stringify(await db.compatibilityOperation.findMany({ select: { responseSnapshot: true } })), /Secreto|módulo|placa|Luis|Ana/);
      assert.equal(await db.serviceOrderEstimate.count({ where: { ownerId: { not: owner.id } } }), 0);
    });
    await check("«Anonimizar cliente»: the note, the reason and who took it go; the amounts stay", async () => {
      const { makeCustomerPrivacyService } = await import("../services/customer-privacy.service.js"), zoe = (await db.customer.create({ data: { ownerId: owner.id, fullName: "Zoe Mora", phone: "3009998877" } })).id;
      const order = await receive({ customerId: zoe, estimate: { amount: "50000", note: "Zoe paga aparte" } }); await step(order.id, "estimate", { amount: "60000", note: "Zoe ya sabe", reason: "Zoe trajo otro" }); await toReady(order.id, "60000"); await step(order.id, "deliver", { ...cash("60000"), pickupName: "Zoe Mora" });
      await makeCustomerPrivacyService(db).anonymize(owner.id, zoe, { confirmation: "ANONIMIZAR" }); const after = await detail(order.id);
      assert.doesNotMatch(JSON.stringify(after), /Zoe/); assert.deepEqual(after.estimates.map((row: Json) => [row.amount, row.actorName]), [["50000", "Dueña"], ["60000", "Dueña"]]); assert.doesNotMatch(await report(order.id), /Zoe/);
    });
    for (const name of passed) console.log(`PASS ${name}`);
    console.log(`${passed.length} passed, 0 failed`);
  } finally { api?.closeAllConnections(); api?.close(); storage.server.close(); await disconnect(); await close(); }
}
main().catch(error => { console.error(error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : "ERROR"); process.exitCode = 1; });
