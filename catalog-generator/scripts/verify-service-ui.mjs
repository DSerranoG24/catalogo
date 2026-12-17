// Servicio técnico F4-4 and F4-5 (docs/service-contract.md, 20 and 21): the pure rules of its screens, without a browser.
import assert from "node:assert/strict";
import { advanceInput, deliverBody, emptyWarranty, lastAdvance, moneyOf, warrantyInput, addPoint, ACCESSORIES, CHECKLIST, checklistView, emptyIntake, emptyUnlock, filterOf, FILTERS, historyText, intakeBody, intakeOf, maskImei, maskPhone, MESSAGES, messageFor, orderDate, parseOrder, parseOrders, parseSettings, parseSummary, parseUnlock,
  priceRule, progressOf, quickBody, repairBody, rowTotal, serviceFailure, serviceMessage, settingsBody, shortName, statusView, unlockInput } from "../lib/service-ui.mjs";

const plain = text => text.replace(/[  ]/g, " "), now = new Date("2026-12-16T15:12:00Z");
const IMEI = "356938035643809", SERIAL = "R58X-77", PASSWORD = "Clave-77";
// What the API answers, with everything that a message must never carry.
const raw = { id: "0b2f5a4e-1111-4111-8111-111111111111", number: 142, code: "OS-0142", type: "REPAIR", status: "QUOTED", version: 4, nextStatuses: ["APPROVED", "REJECTED", "NOT_REPAIRABLE", "CANCELLED"], customer: { id: "c1", name: "Laura Martínez", phone: "3001234521" },
  device: { brandId: "b", brand: "Samsung", modelId: "m", model: "A54", color: "Negro", imei: IMEI, serial: SERIAL }, reportedFault: `No carga. IMEI ${IMEI}, 35 693803 564380 9, serial ${SERIAL}`, intakeNotes: `La clave es ${PASSWORD}`, accessories: ["CASE", "SIM"], accessoriesNote: "Forro azul",
  checklist: { powersOn: "OK", charging: "FAIL", moisture: "OK", audio: "NOT_TESTED" }, workDescription: "Se cambia el flex de carga", diagnosticPrice: "30000", repairPrice: "100000", total: null, customerPays: "100000", outcome: null,
  parts: [{ id: "p1", itemId: "i1", name: "Flex A54", sku: "FLX", quantity: 1, unitCost: "25000", amount: "25000", status: "USED", usedAt: now.toISOString(), returnedAt: null, returnReason: null }], costs: { parts: "25000", total: "25000", withoutCost: 0 }, provisionalProfit: "75000",
  approval: null, cancelReason: null, abandonDays: 90, toAbandon: false, hasUnlockCode: true, receipt: { businessName: "Celulares Prueba", businessAddress: "Calle 1 # 2-3", terms: "El diagnóstico se cobra siempre." }, createdAt: now.toISOString(), readyAt: null, history: [], notes: [], photos: [] };
const order = parseOrder({ result: { order: raw } }), with_ = patch => ({ ...order, ...patch });

// The three messages: what they say, and what they never say.
const texts = { received: plain(MESSAGES.received(order, "Celulares Prueba")), quote: plain(MESSAGES.quote(order, "Celulares Prueba")), ready: plain(MESSAGES.ready(with_({ status: "READY", outcome: "REPAIRED" }), "Celulares Prueba")) };
assert.match(texts.received, /^Hola Laura, te escribe Celulares Prueba\. Recibimos tu Samsung A54 con la orden OS-0142\.\nFalla reportada: No carga\. .*\nDiagnóstico estimado: \$ 30\.000\.\nCondiciones: El diagnóstico se cobra siempre\.\nCuando te avisemos que está listo, tienes 90 días para recogerlo\./);
assert.match(texts.quote, /Diagnóstico y trabajo: Se cambia el flex de carga\.\nCon la reparación pagas en total \$ 100\.000; el diagnóstico \(\$ 30\.000\) ya va incluido\.\nSi prefieres no repararlo, solo pagas el diagnóstico: \$ 30\.000\.\n¿Nos confirmas si lo reparamos\?/);
assert.match(texts.ready, /Tu Samsung A54 \(orden OS-0142\) está reparado y listo para recoger\.\nTotal a pagar: \$ 100\.000\.\nTe esperamos en Calle 1 # 2-3\./);
for (const [kind, text] of Object.entries(texts)) for (const secret of [IMEI, "35 693803", "564380", SERIAL, PASSWORD, "clave", "contraseña", "Flex A54", "25.000", "75.000", "Forro azul", "anancia"]) assert.ok(!text.includes(secret), `${kind}: ${secret}`);
assert.match(plain(MESSAGES.ready(with_({ status: "READY", outcome: "NOT_REPAIRED", customerPays: "30000" }), "")), /te escribe el servicio técnico\. .*No se hizo la reparación\.\nTotal a pagar: \$ 30\.000/);
assert.ok(!MESSAGES.quote(with_({ diagnosticPrice: null, workDescription: null }), "X").includes("iagnóstico"));
assert.ok(MESSAGES.received(with_({ receipt: { ...order.receipt, terms: "palabra ".repeat(400) } }), "X").length < 900, "the terms are cut: the PDF has them complete");
const { link, message } = serviceMessage("quote", order, { name: "Otro nombre", country: "CO" });
assert.equal(link, `https://wa.me/573001234521?text=${encodeURIComponent(message)}`); assert.ok(message.includes("Celulares Prueba"), "the name of the day of the order");
assert.equal(serviceMessage("quote", with_({ customer: { ...order.customer, phone: "6011234567" } }), { name: "", country: "CO" }).link, null, "a landline has no WhatsApp");
assert.deepEqual([messageFor(order)?.kind, messageFor(with_({ status: "READY" }))?.kind, messageFor(with_({ status: "IN_REPAIR" })), messageFor(with_({ customer: null }))], ["quote", "ready", null, null]);

// List: status, dates, masks and total.
const ready = days => ({ status: "READY", readyAt: new Date(now.getTime() - days * 86_400_000 - 1000).toISOString(), toAbandon: days >= 90 });
assert.deepEqual([statusView(ready(0), now).label, statusView(ready(1), now).label, statusView(ready(6), now).label, statusView(ready(91), now).label, statusView(order).label], ["Listo", "Listo · 1 día", "Listo · 6 días", "Para abandono · 91 días", "Esperando respuesta"]);
assert.equal(statusView({ status: "ALGO_NUEVO", readyAt: null, toAbandon: false }).label, "Otro estado", "never a raw code");
assert.deepEqual([orderDate("2026-12-16T15:12:00Z", now), orderDate("2026-12-15T15:12:00Z", now), orderDate("2026-12-12T15:12:00Z", now), orderDate("2025-12-12T15:12:00Z", now)], ["Hoy 10:12", "Ayer", "12 dic", "12 dic 2025"]);
assert.equal(orderDate("2026-12-16T04:30:00Z", now), "Ayer", "the day is the one of Bogotá");
assert.deepEqual([shortName("Laura Martínez Ruiz"), shortName("Laura"), maskPhone("+57 300 123 4521"), maskPhone("6011234567"), maskImei(IMEI), maskImei(null)], ["Laura M.", "Laura", "300 ··· 4521", "601 ··· 4567", "···3809", ""]);
assert.deepEqual([order, with_({ customerPays: null }), with_({ customerPays: null, diagnosticPrice: null }), with_({ status: "CANCELLED", customerPays: null })].map(row => plain(rowTotal(row))), ["$ 100.000", "Diag. $ 30.000", "—", "—"]);
assert.deepEqual([filterOf(null).id, filterOf("listas").query, filterOf("x").id, FILTERS.length], ["abiertas", "group=ready", "abiertas", 8]);
assert.deepEqual([progressOf(order).done, progressOf({ type: "QUICK", status: "READY" }), progressOf({ type: "REPAIR", status: "CANCELLED" })], [3, { labels: ["Recibido", "Listo", "Entregado"], done: 2 }, null]);
assert.match(priceRule(order), /se descuenta/); assert.match(priceRule(with_({ status: "REJECTED" })), /solo paga el diagnóstico/); assert.match(priceRule(with_({ status: "READY", outcome: "NOT_REPAIRED" })), /solo paga el diagnóstico/); assert.equal(priceRule(with_({ status: "RECEIVED", customerPays: null, diagnosticPrice: null })), "Falta el presupuesto.");

// Replies: an API before F4-4 has no receipt; something that is not an order is refused.
assert.equal(parseOrder({ result: { order: { ...raw, receipt: undefined } } }).receipt, null); assert.throws(() => parseOrder({ result: {} })); assert.throws(() => parseOrders({ result: { orders: [{}] } })); assert.throws(() => parseSummary({ result: {} })); assert.throws(() => parseUnlock({ result: { unlock: { kind: "X", value: "1" } } }));
assert.equal(parseSettings({ result: { printedTerms: null, reminderDays: 15, abandonDays: 90, version: 1, unlockAvailable: false } }).unlockAvailable, false);

// Reception.
assert.deepEqual([CHECKLIST.length, ACCESSORIES.length], [10, 5]);
assert.deepEqual(checklistView(order.checklist).chips.map(chip => [chip.label, chip.ok]), [["Enciende", true], ["No carga", false], ["Sin humedad", true]]); assert.equal(checklistView(order.checklist).untested.length, 7);
const form = { customer: { id: null, fullName: " Laura ", phone: "300 123 4521" }, model: { brandName: "Samsung", modelName: "A54" }, intake: { ...emptyIntake(), reportedFault: " No carga ", accessories: ["SIM"] }, diagnostic: "30.000", unlock: emptyUnlock() };
assert.deepEqual(repairBody(form).body, { type: "REPAIR", customer: { fullName: "Laura", phone: "300 123 4521" }, device: { brandName: "Samsung", modelName: "A54", color: null, imei: null, serial: null }, reportedFault: "No carga", intakeNotes: null, accessories: ["SIM"], accessoriesNote: null, checklist: {}, diagnosticPrice: "30000" });
assert.deepEqual(Object.keys(repairBody({ ...form, customer: null, model: null, intake: { ...emptyIntake(), imei: "123" }, diagnostic: "x", unlock: { kind: "PATTERN", text: "", pattern: "12" } }).errors).sort(), ["customer", "diagnostic", "imei", "model", "reportedFault", "unlock"]);
assert.deepEqual(Object.keys(repairBody({ ...form, customer: { id: null, fullName: "", phone: "12" } }).errors), ["customerName", "customerPhone"]);
assert.deepEqual(repairBody({ ...form, customer: { id: "c1", fullName: "x", phone: "" } }).body.customerId, "c1");
assert.deepEqual(quickBody({ work: "Quitar cuenta", price: "60.000", customer: null, model: null }).body, { type: "QUICK", workDescription: "Quitar cuenta", price: "60000" }); assert.deepEqual(Object.keys(quickBody({ work: "", price: "", customer: null, model: null }).errors), ["work", "price"]);
assert.equal(intakeBody(order, intakeOf(order)).body, null); assert.equal(intakeBody(order, { ...intakeOf(order), accessories: ["SIM", "CASE"], color: " Negro " }).body, null, "another order is not a change");
assert.deepEqual(intakeBody(order, { ...intakeOf(order), color: "Azul", serial: "", checklist: { ...order.checklist, charging: "OK" } }).body, { color: "Azul", serial: null, checklist: { ...order.checklist, charging: "OK" } });

// Password: PIN, password and pattern.
assert.deepEqual([unlockInput({ kind: "TEXT", text: "0417", pattern: "" }).unlock, unlockInput({ kind: "TEXT", text: " a 1", pattern: "" }).unlock, unlockInput({ kind: "PATTERN", text: "", pattern: "1258" }).unlock, unlockInput(emptyUnlock())], [{ kind: "PIN", value: "0417" }, { kind: "PASSWORD", value: " a 1" }, { kind: "PATTERN", value: "1258" }, {}]);
assert.equal([1, 3, 9, 7].reduce(addPoint, ""), "1236987", "the points in the middle of a jump count"); assert.equal([2, 1, 3].reduce(addPoint, ""), "213", "one that was already used is jumped over"); assert.equal([1, 8, 3, 1].reduce(addPoint, ""), "183"); assert.equal([1, 5, 9].reduce(addPoint, ""), "159");

// Failures: never a raw code.
const shown = error => { const { title, detail } = serviceFailure(error); assert.ok(!/[A-Z]_[A-Z]|undefined|null/.test(title + detail), title + detail); return serviceFailure(error); };
assert.equal(shown({ status: 409, code: "SERVICE_VERSION_CONFLICT", details: { message: "La orden cambió en otra parte." } }).action, "reload");
assert.match(shown({ status: 400, code: "INVALID_SERVICE_INPUT", details: { fields: ["device.imei", "customer.phone", "raro"] } }).detail, /Corrige el IMEI, el teléfono del cliente y/);
assert.equal(shown({ status: 409, code: "SERVICE_NUEVO", details: { message: "SERVICE_NUEVO" } }).action, null); assert.equal(shown({ status: 404, code: "ROUTE_NOT_FOUND" }).title, "Esto se está publicando"); assert.equal(shown(new Error("x")).action, "retry"); assert.equal(shown({ status: 401, code: "AUTH_REQUIRED" }).action, "login");
assert.equal(shown({ status: 503, code: "SERVICE_RECEIPT_BUSY", details: { message: "Se están preparando otros comprobantes." } }).action, "retry"); assert.equal(shown({ status: 503, code: "SERVICE_SECRET_UNAVAILABLE" }).action, null);
assert.equal(historyText({ action: "INTAKE_EDITED", changes: { color: {}, checklist: {} } }), "Corrigió el color, el estado físico"); assert.equal(historyText({ action: "STATUS", fromStatus: null, toStatus: "RECEIVED" }), "Recibió la orden");

// Settings.
assert.deepEqual(settingsBody({ printedTerms: " ", reminderDays: "15", abandonDays: "90" }).body, { printedTerms: null, reminderDays: 15, abandonDays: 90 });
assert.deepEqual([Object.keys(settingsBody({ printedTerms: "", reminderDays: "0", abandonDays: "x" }).errors), Object.keys(settingsBody({ printedTerms: "", reminderDays: "90", abandonDays: "90" }).errors)], [["reminderDays", "abandonDays"], ["reminderDays"]]);

// F4-5: the money. An API before it says nothing of it, and the screen does not either.
assert.deepEqual([order.advances, order.charge, order.availableCredit, order.warranty], [null, null, null, { days: 0, note: null, endsOn: null }]);
const entry = patch => ({ id: "a1", amount: "40000", method: "NEQUI", methodNote: null, reference: null, createdAt: "2026-12-16T03:00:00Z", voided: false, voidReason: null, ...patch });
const advanced = parseOrder({ result: { order: { ...raw, advances: { total: "50000", entries: [entry(), entry({ id: "a2", amount: "10000", method: "CASH" }), entry({ id: "a3", amount: "5", voided: true })] }, availableCredit: "0", charge: null } } });
assert.deepEqual([moneyOf(advanced), moneyOf({ ...advanced, customerPays: "30000" }), moneyOf(order).due, lastAdvance(advanced).id], [{ pays: "100000", applied: "50000", due: "50000", excess: "0" }, { pays: "30000", applied: "30000", due: "0", excess: "20000" }, "100000", "a2"]);
assert.match(plain(MESSAGES.advance(advanced, "X", advanced.advances.entries[0])), /Recibimos tu abono de \$ 40\.000 por Nequi el 15\/12\/2026, para la orden OS-0142 \(Samsung A54\)\.\nEn total has abonado \$ 50\.000\.\nTotal: \$ 100\.000\. Te falta pagar \$ 50\.000\./, "the day is the one of Bogotá");
assert.match(plain(MESSAGES.ready({ ...advanced, status: "READY" }, "X")), /Ya abonaste \$ 50\.000: te falta pagar \$ 50\.000/); assert.match(plain(MESSAGES.received(advanced, "X")), /Abono recibido: \$ 50\.000/);
const given = { ...advanced, status: "DELIVERED", charge: { saleId: "s", status: "DELIVERED", total: "100000", paid: "70000", balance: "30000", returned: "0", dueDate: "2027-01-15", payments: [] }, warranty: { days: 90, note: `Cubre el flex ${SERIAL}`, endsOn: "2027-03-16" } }, bye = plain(MESSAGES.delivered(given, "X"));
assert.match(bye, /Gracias por recoger tu Samsung A54 \(orden OS-0142\)\.\nTotal: \$ 100\.000\. Pagaste \$ 70\.000 y queda un saldo de \$ 30\.000, que vence el 15\/01\/2027\.\nTienes 90 días de garantía, hasta el 16\/03\/2027\. Cubre el flex \(número oculto\)\./);
assert.ok(!/garantía|Total/.test(MESSAGES.delivered({ ...given, charge: null, warranty: order.warranty }, "X")));
const cash = { key: "1", method: "CASH", amount: "20.000", received: "50.000" }, fiado = { key: "2", method: "FIADO", amount: "30.000", received: "" };
assert.deepEqual(deliverBody({ due: "50000", rows: [cash, fiado], term: 15, warranty: { days: "90", note: " flex " } }), { payments: [{ method: "CASH", amount: "20000", cashReceived: "50000" }], creditAmount: "30000", paymentTermDays: 15, warrantyDays: 90, warrantyNote: "flex" });
assert.deepEqual([deliverBody({ due: "0", rows: [cash], term: 15, warranty: emptyWarranty() }), deliverBody({ due: "50000", rows: [fiado], term: null, warranty: emptyWarranty(), confirmLimit: true })], [{}, { payments: [], creditAmount: "30000", confirmCreditLimit: true }]);
assert.deepEqual([advanceInput({ method: "CARD", amount: "40.000" }).advance, Boolean(advanceInput({ method: "CARD", amount: "0" }).error), Boolean(warrantyInput({ days: "9999", note: "" }).error), repairBody({ ...form, advance: { method: "CASH", amount: "20.000" } }).body.advance], [{ method: "CARD", amount: "40000" }, true, true, { method: "CASH", amount: "20000" }]);
const counts = { open: 1, inWorkshop: 1, toDiagnose: 0, waitingApproval: 0, inRepair: 0, ready: 0, toAbandon: 0 }, month = { charged: "160000", returned: "0", costs: "25000", unchargedCosts: "90000", profit: "45000", withoutCost: 0 };
assert.deepEqual([parseSummary({ result: counts }).monthProfit, parseSummary({ result: { ...counts, monthProfit: month } }).monthProfit], [null, month]);
const settings = { printedTerms: null, reminderDays: 15, abandonDays: 90, version: 1 }; assert.deepEqual([settings, { ...settings, allowCredit: false }].map(result => { const { charges, allowCredit } = parseSettings({ result }); return [charges, allowCredit]; }), [[false, false], [true, false]]); assert.equal(settingsBody({ printedTerms: "", reminderDays: "15", abandonDays: "90", allowCredit: true }).body.allowCredit, true);
assert.equal(historyText({ action: "DEVICE_CORRECTED", changes: { brand: { from: "Samsung", to: "Samsung" }, model: { from: "A54", to: "A55" } } }), "Corrigió el equipo: de Samsung A54 a Samsung A55");
assert.equal(shown({ status: 409, code: "SALE_BALANCE_DUE", details: { message: "Los pagos no completan lo que paga el cliente." } }).title, "Falta dinero para entregar");
console.log("Servicio técnico (ayudas): OK");
