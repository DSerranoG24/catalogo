import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";
import { addDays, bogotaToday, formatDay } from "../lib/fiado-ui.mjs";

// Fiado in Vender and in the sale detail (F2-4a): real Chromium and Next proxy, simulated API with the rules of the F2-2
// API (docs/sales-payments-cartera-contract.md section 20): creditAmount equal to the balance at delivery, a customer
// required, 409 CREDIT_LIMIT_EXCEEDED with its figures unless confirmCreditLimit, receipts by operationId, due dates.
// Optional screenshots: FIADO_SCREENSHOTS=<folder outside the repo>. Run from C:\ (uppercase) like the other browser tests.
const now = () => new Date().toISOString();
const today = bogotaToday();
const checks = [], mutations = [], unknown = [];
const item = (name, sku, price, stock) => ({ id: randomUUID(), name, sku, price, stock });
const items = [item("Cargador 20W", "CARG-20W", "45000", 25), item("Audífonos BT", "AUD-BT", "89000", 18), item("Vidrio templado", "VID-TEMP", "15000", 40)];
const customer = (fullName, phone, creditLimit = null) => ({ id: randomUUID(), fullName, phone, creditLimit });
const customers = [customer("Ana Gómez", "3001234567"), customer("Beto Ruiz", "3009876543", 100000n)];
const [ana, beto] = customers;
const sales = new Map(), receipts = new Map();
let fiadoOn = false, dropNext = null;
class Fail extends Error { constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; } }
const byId = id => items.find(i => i.id === id);
const customerOf = id => customers.find(c => c.id === id) ?? null;
const paidOf = s => s.payments.reduce((t, p) => t + BigInt(p.amount), 0n);
const balanceOf = s => s.total - paidOf(s);
const debtOf = c => [...sales.values()].filter(s => s.customerId === c.id && s.status === "DELIVERED").reduce((t, s) => t + balanceOf(s), 0n);
const dueOf = term => `${addDays(today, term)}T00:00:00.000Z`;
function view(s, detail = false) {
  const c = customerOf(s.customerId), balance = balanceOf(s);
  return { id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: s.total.toString(), discountTotal: "0", total: s.total.toString(), createdAt: s.createdAt,
    confirmedAt: s.confirmedAt ?? null, deliveredAt: s.deliveredAt ?? null, cancelledAt: null, returnedAt: null, paymentMode: s.paymentMode, paymentTermDays: s.paymentTermDays ?? null,
    paymentDueDate: s.paymentDueDate ?? null, customerId: s.customerId, customerNameSnapshot: c?.fullName ?? null, customerPhoneSnapshot: c?.phone ?? null, customerEmailSnapshot: null,
    customerName: c?.fullName ?? null, customerPhone: c?.phone ?? null, sourceOrderId: null,
    customer: c ? { id: c.id, fullName: c.fullName, phone: c.phone, email: null, archivedAt: null, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString() } : null,
    lines: s.lines.map(l => ({ ...l })), returns: [],
    payments: s.paymentMode !== "TRACKED" ? { mode: "LEGACY" } : { mode: "TRACKED", creditSalesEnabled: fiadoOn, total: s.total.toString(), returnedValue: "0", effectiveTotal: s.total.toString(),
      paid: paidOf(s).toString(), balance: balance.toString(), refundDue: "0",
      stage: s.status === "CONFIRMED" ? (balance > 0n ? "PENDING_ORDER" : "PAID") : s.status === "DELIVERED" ? (balance > 0n ? "BALANCE_DUE" : "PAID") : null,
      ...(detail ? { customerCredit: c ? "0" : null, entries: s.payments.map(p => ({ id: p.id, kind: "PAYMENT", amount: p.amount, method: p.method, methodNote: null, reference: null,
        cashReceived: null, change: null, reversesEntryId: null, reason: null, voided: false, operationId: p.operationId, createdAt: p.createdAt })) } : {}) } };
}
const lineOf = (i, quantity = 1) => ({ id: randomUUID(), inventoryItemId: i.id, quantity, itemName: i.name, sku: i.sku, unitPrice: i.price, unitDiscount: "0", lineTotal: (BigInt(i.price) * BigInt(quantity)).toString(), unitCost: null });
/** A sale already in the account (for the detail and Historial scenarios). */
function seed({ status, customerId = null, lines, paid = 0n, term = 30, dueDate = null }) {
  const s = { id: randomUUID(), status, version: 3, lines, total: lines.reduce((t, l) => t + BigInt(l.lineTotal), 0n), customerId, paymentMode: "TRACKED", payments: [], createdAt: now(),
    confirmedAt: now(), deliveredAt: status === "DELIVERED" ? now() : null, paymentTermDays: term, paymentDueDate: dueDate };
  if (paid > 0n) s.payments.push({ id: randomUUID(), method: "CASH", amount: paid.toString(), operationId: randomUUID(), createdAt: now() });
  sales.set(s.id, s); return s;
}
const hashOf = body => JSON.stringify(Object.fromEntries(Object.entries(body).filter(([key]) => key !== "requestId")));
const keyed = (body, work) => {
  const prior = receipts.get(body.operationId);
  if (prior) { if (prior.hash !== hashOf(body)) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return prior.reply; }
  const reply = work(); receipts.set(body.operationId, { hash: hashOf(body), reply }); return reply;
};
/** Payments and fiado of confirm (with delivery) and deliver: the F2-2 rules. Nothing changes before every check passes. */
function charge(s, body, deliver) {
  const payments = body.payments ?? [];
  for (const p of payments) if (!["CASH", "NEQUI", "DAVIPLATA", "BANK_TRANSFER", "CARD", "OTHER"].includes(p.method) || !/^[1-9][0-9]*$/.test(p.amount)) throw new Fail(400, "INVALID_PAYMENT_INPUT");
  if (body.creditAmount !== undefined && !deliver) throw new Fail(400, "INVALID_PAYMENT_INPUT");
  if (body.paymentTermDays !== undefined && !(Number.isInteger(body.paymentTermDays) && body.paymentTermDays >= 0 && body.paymentTermDays <= 365)) throw new Fail(400, "INVALID_PAYMENT_INPUT");
  const incoming = payments.reduce((t, p) => t + BigInt(p.amount), 0n), left = balanceOf(s) - incoming;
  if (left < 0n) throw new Fail(409, "PAYMENT_EXCEEDS_BALANCE");
  const customerId = body.customerId ?? s.customerId;
  if (deliver && body.creditAmount === undefined && left > 0n) throw new Fail(409, "SALE_BALANCE_DUE");
  if (deliver && body.creditAmount !== undefined) {
    const c = customerOf(customerId);
    if (!c) throw new Fail(409, "CUSTOMER_REQUIRED_FOR_CREDIT");
    if (BigInt(body.creditAmount) !== left || left === 0n) throw new Fail(409, "CREDIT_AMOUNT_MISMATCH", { balance: left.toString() });
    const current = debtOf(c), resulting = current + left;
    if (c.creditLimit !== null && resulting > c.creditLimit && body.confirmCreditLimit !== true)
      throw new Fail(409, "CREDIT_LIMIT_EXCEEDED", { creditLimit: c.creditLimit.toString(), currentBalance: current.toString(), resultingBalance: resulting.toString() });
  }
  return () => {
    for (const p of payments) s.payments.push({ id: randomUUID(), method: p.method, amount: p.amount, operationId: body.operationId, createdAt: now() });
    if (body.customerId) s.customerId = body.customerId;
  };
}
function mutate(method, url, body) {
  const p = url.pathname;
  if (method === "POST" && p === "/api/sales") return keyed(body, () => {
    const s = { id: randomUUID(), status: "DRAFT", version: 1, lines: [], total: 0n, customerId: body.customerId ?? null, paymentMode: "LEGACY", payments: [], createdAt: now() };
    sales.set(s.id, s); return { status: 200, body: { result: view(s) } };
  });
  let m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (method === "PATCH" && m) {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (receipts.has(body.operationId)) return { status: 200, body: { result: view(s) } };
    if (s.status !== "DRAFT" || s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (body.customerId !== undefined) s.customerId = body.customerId;
    s.lines = body.lines.map(l => ({ ...lineOf(byId(l.inventoryItemId), l.quantity) }));
    s.total = s.lines.reduce((t, l) => t + BigInt(l.lineTotal), 0n); s.version++;
    receipts.set(body.operationId, { hash: "draft", reply: null });
    return { status: 200, body: { result: view(s) } };
  }
  m = p.match(/^\/api\/sales\/([^/]+)\/confirm$/);
  if (method === "POST" && m) return keyed(body, () => {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (s.status !== "DRAFT" || s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    const commit = charge(s, body, body.deliverImmediately === true);
    commit();
    for (const l of s.lines) byId(l.inventoryItemId).stock -= l.quantity;
    const term = body.paymentTermDays ?? 30;
    Object.assign(s, { status: body.deliverImmediately ? "DELIVERED" : "CONFIRMED", confirmedAt: now(), deliveredAt: body.deliverImmediately ? now() : null, paymentMode: "TRACKED",
      paymentTermDays: term, paymentDueDate: body.deliverImmediately ? dueOf(term) : null, version: s.version + 1 });
    return { status: 200, body: { result: view(s, true) } };
  });
  m = p.match(/^\/api\/sales\/([^/]+)\/deliver$/);
  if (method === "POST" && m) return keyed(body, () => {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (s.status !== "CONFIRMED" || s.version !== body.expectedVersion) throw new Fail(409, "INVALID_TRANSITION");
    if (body.customerId && !customerOf(body.customerId)) throw new Fail(404, "CUSTOMER_NOT_FOUND");
    charge(s, body, true)();
    Object.assign(s, { status: "DELIVERED", deliveredAt: now(), paymentDueDate: dueOf(s.paymentTermDays ?? 30), version: s.version + 1 });
    return { status: 200, body: { result: view(s, true) } };
  });
  m = p.match(/^\/api\/sales\/([^/]+)\/due-date$/);
  if (method === "POST" && m) return keyed(body, () => {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (s.status !== "DELIVERED") throw new Fail(409, "INVALID_PAYMENT_STATE");
    if (s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) || typeof body.reason !== "string" || body.reason.trim().length < 3) throw new Fail(400, "INVALID_PAYMENT_INPUT");
    if (s.paymentDueDate?.slice(0, 10) === body.dueDate) throw new Fail(409, "DUE_DATE_UNCHANGED");
    Object.assign(s, { paymentDueDate: `${body.dueDate}T00:00:00.000Z`, version: s.version + 1 });
    return { status: 200, body: { result: { result: view(s, true), idempotent: false } } };
  });
  m = p.match(/^\/api\/sales\/([^/]+)\/payment-terms$/);
  if (method === "PATCH" && m) return keyed(body, () => {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (s.status !== "CONFIRMED") throw new Fail(409, "INVALID_PAYMENT_STATE");
    if (s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (!Number.isInteger(body.paymentTermDays) || body.paymentTermDays < 0 || body.paymentTermDays > 365) throw new Fail(400, "INVALID_PAYMENT_INPUT");
    Object.assign(s, { paymentTermDays: body.paymentTermDays, version: s.version + 1 });
    return { status: 200, body: { result: { result: view(s, true), idempotent: false } } };
  });
  if (method === "POST" && p === "/api/customers") {
    const c = customer(body.fullName.trim(), body.phone.replace(/[^0-9]/g, "")); customers.push(c);
    return { status: 201, body: { success: true, customer: { id: c.id, fullName: c.fullName, phone: c.phone, email: null, address: null, notes: null, archivedAt: null, creditLimit: null }, warnings: [] } };
  }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { emailVerifiedAt: now(), hasLocalPassword: true } };
  // I-7: this API only knows /inventory/items: Vender's grid by reference (products, categories) gets a 404 and falls back to it.
  if (p === "/api/inventory/products" || p === "/api/inventory/categories") throw new Fail(404, "NOT_FOUND");
  if (p === "/api/receivables/settings") { if (!fiadoOn) throw new Fail(404, "NOT_FOUND"); return { result: { defaultTermDays: 30, version: 0, updatedAt: null } }; }
  if (p === "/api/inventory/items") return { success: true, result: { items: items.map(i => ({ id: i.id, name: i.name, sku: i.sku, stock: i.stock, minimumStock: 0, dataVersion: 1, stockVersion: 1,
    commercialTerms: { unitSalePrice: i.price, referenceUnitCost: null, currency: "COP", version: 1 } })), total: items.length, page: 1 } };
  if (p === "/api/dashboard/summary") return { success: true, today: { date: today, salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" } };
  if (p === "/api/customers") {
    const term = (q.get("q") ?? "").toLowerCase();
    return { success: true, customers: customers.filter(c => !term || c.fullName.toLowerCase().includes(term) || c.phone.includes(term))
      .map(c => ({ id: c.id, fullName: c.fullName, phone: c.phone, email: null, archivedAt: null, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString() })), hasMore: false, page: 1 };
  }
  let m = p.match(/^\/api\/customers\/([^/]+)\/credit$/);
  if (m) return { result: { customerId: m[1], balance: "0", entries: [] } };
  if (p === "/api/sales") return { result: [...sales.values()].filter(s => s.status !== "DRAFT").reverse().map(s => view(s)) };
  m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (m) { const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND"); return { result: view(s, true) }; }
  return null;
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339");
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  let raw = ""; for await (const chunk of req) raw += chunk;
  try {
    if (req.method === "GET") { const result = read(url); if (!result) { unknown.push(`GET ${url.pathname}`); return reply({}, 404); } return reply(result); }
    const body = raw ? JSON.parse(raw) : {};
    mutations.push({ method: req.method, path: url.pathname, body });
    const result = mutate(req.method, url, body);
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({}, 404); }
    if (dropNext && url.pathname.endsWith(dropNext)) { dropNext = null; req.socket.destroy(); return; } // committed, reply lost
    return reply(result.body, result.status);
  } catch (error) {
    if (error instanceof Fail) return reply({ success: false, error: error.code, message: error.code, ...error.details }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const text = () => evaluate("document.body.innerText");
    const norm = value => value.replace(/\s+/g, " ");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const byLabel = label => `[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const byText = label => `[...document.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g," ").trim().startsWith(${JSON.stringify(label)})&&b.getClientRects().length)`;
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const tap = label => click(byLabel(label), label);
    const press = label => click(byText(label), label);
    const setValue = async (selector, value) => evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length);const proto=i.tagName==='TEXTAREA'?HTMLTextAreaElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const key = async (name, code, vk) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk }); };
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.FIADO_SCREENSHOTS; if (!folder) return; const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: !name.startsWith("375") }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const ticket = `document.querySelector('aside[aria-label="Ticket de la venta"]')`;
    const charge = `${ticket}?.querySelector('[data-charge]')`;
    const total = () => evaluate(`${ticket}?.querySelector('[data-ticket-total]')?.textContent.replace(/\\s+/g," ")`);
    const waitTotal = async value => { try { await poll(async () => (await total()) === value); } catch { throw new Error(`Total esperado ${value}, en pantalla ${await total()}`); } };
    const confirms = () => mutations.filter(m => m.path.endsWith("/confirm"));
    const lastSale = () => [...sales.values()].filter(s => s.status !== "DRAFT").at(-1);
    const chooseCustomer = async (prefix, name) => { await fill(`#${prefix}-customer-q`, name); await key("Enter", "Enter", 13);
      await click(`[...document.querySelectorAll('[aria-label="Clientes encontrados"] button')].find(b=>b.textContent.includes(${JSON.stringify(name)})&&b.getClientRects().length)`, name); };
    const noRawCodes = async () => { const page = await text(); for (const code of ["CREDIT_LIMIT_EXCEEDED", "CREDIT_AMOUNT_MISMATCH", "CUSTOMER_REQUIRED_FOR_CREDIT", "SALE_BALANCE_DUE", "INVALID_PAYMENT_INPUT"]) assert.ok(!page.includes(code), `raw ${code}`); };
    const due = days => formatDay(addDays(today, days));

    // 1. Fiado off (API without fiado: GET /receivables/settings answers 404): no «Fiado» button.
    await viewport(1440);
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas" });
    await waitText("El ticket está vacío"); await waitText("Audífonos BT");
    await tap("Agregar Audífonos BT al ticket"); await waitTotal("$ 89.000");
    await waitFor(`${byLabel("Agregar pago: Efectivo")}`, "botones de pago");
    assert.equal(await evaluate(`Boolean(${byLabel("Agregar pago: Fiado")})`), false, "no Fiado while the API does not offer it");
    checks.push("Fiado off: without GET /receivables/settings (API without fiado) the payment box has no «Fiado»");

    // 2. Fiado for the whole ticket: a customer is required (focus to the search), term 30 by default and editable.
    fiadoOn = true;
    await command("Page.reload"); await waitTotal("$ 89.000");
    await tap("Agregar pago: Fiado");
    await waitFor(`${ticket}.querySelector('[data-payment-row="FIADO"] input')?.value==="89.000"`, "fila de fiado con lo que falta");
    await waitFor(`${ticket}.querySelector('[data-fiado-needs-customer]')`, "aviso de cliente");
    assert.equal(await evaluate(`${charge}.disabled`), true, "fiado without a customer cannot be delivered");
    await click(`${ticket}.querySelector('[data-fiado-needs-customer] button')`, "Buscar o crear cliente");
    assert.equal(await evaluate(`document.activeElement?.id`), "desk-customer-q", "the button takes the focus to the customer search");
    await chooseCustomer("desk", "Ana Gómez");
    await waitFor(`!${ticket}.querySelector('[data-fiado-needs-customer]')`, "cliente elegido");
    await waitFor(`${ticket}.querySelector('[data-fiado-due]')?.textContent.replace(/\\s+/g," ")===${JSON.stringify(`Vence el ${due(30)}`)}`, "plazo del negocio: 30 días");
    await setValue("#desk-fiado-term", "15");
    await waitFor(`${ticket}.querySelector('[data-fiado-due]')?.textContent.includes(${JSON.stringify(due(15))})`, "vencimiento con 15 días");
    await waitFor(`${ticket}.querySelector('[data-payment-status]')?.textContent.replace(/\\s+/g," ").includes("Pagado $ 0 · Fiado $ 89.000")`, "estado con el fiado aparte");
    await setValue("#desk-fiado-term", "400");
    await waitText("El plazo va de 0 a 365 días.");
    assert.equal(await evaluate(`${charge}.disabled`), true, "invalid term blocks");
    await setValue("#desk-fiado-term", "15");
    await shot("1440-ticket-fiado");
    await click(charge, "Cobrar y entregar");
    await waitText("Venta entregada · $ 89.000"); await waitText(`Fiado $ 89.000 · vence ${due(15)}`);
    let body = confirms().at(-1).body;
    assert.deepEqual([body.deliverImmediately, body.payments, body.creditAmount, body.paymentTermDays, body.confirmCreditLimit], [true, [], "89000", 15, undefined]);
    assert.deepEqual([lastSale().status, lastSale().customerId], ["DELIVERED", ana.id]);
    await noRawCodes();
    checks.push("Fiado total: «Fiado» proposes the whole 89.000; without a customer delivery is blocked and «Buscar o crear cliente» focuses the search; term 30 → 15 updates «Vence el dd/mm/aaaa»; 400 days is rejected; one confirm with creditAmount 89000 and paymentTermDays 15; summary «Fiado $ 89.000 · vence dd/mm/aaaa»");

    // 3. Mixed: cash + fiado.
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await chooseCustomer("desk", "Ana Gómez");
    await tap("Agregar Cargador 20W al ticket"); await waitTotal("$ 45.000");
    await tap("Agregar pago: Efectivo");
    await fill(`aside[aria-label="Ticket de la venta"] [data-payment-row="CASH"] input:not([id$="-received"])`, "20000");
    await waitText("Registra otro pago, fía el resto o usa «Confirmar, entregar después».");
    await tap("Agregar pago: Fiado");
    await waitFor(`${ticket}.querySelector('[data-payment-row="FIADO"] input')?.value==="25.000"`, "fiado por el resto");
    await click(charge, "Cobrar y entregar");
    await waitText("Venta entregada · $ 45.000"); await waitText(`Fiado $ 25.000 · vence ${due(30)}`);
    body = confirms().at(-1).body;
    assert.deepEqual([body.payments, body.creditAmount, body.paymentTermDays], [[{ method: "CASH", amount: "20000" }], "25000", 30]);
    checks.push("Mixed payment: Efectivo 20.000 and Fiado the remaining 25.000 («fía el resto» explained while incomplete); creditAmount 25000 with the business term");

    // 4. Confirm now, deliver later with a part on credit: no creditAmount, it stays «por cobrar del pedido».
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await chooseCustomer("desk", "Ana Gómez");
    await tap("Agregar Vidrio templado al ticket"); await waitTotal("$ 15.000");
    await tap("Agregar pago: Efectivo");
    await fill(`aside[aria-label="Ticket de la venta"] [data-payment-row="CASH"] input:not([id$="-received"])`, "5000");
    await tap("Agregar pago: Fiado");
    await click(`${ticket}.querySelector('[data-confirm-later]')`, "Confirmar, entregar después");
    await waitText("Venta confirmada · $ 15.000"); await waitText("Por cobrar del pedido $ 10.000");
    body = confirms().at(-1).body;
    assert.deepEqual([body.deliverImmediately, body.payments, body.creditAmount, body.paymentTermDays], [false, [{ method: "CASH", amount: "5000" }], undefined, 30]);
    const pendingSale = lastSale();
    assert.deepEqual([pendingSale.status, pendingSale.paymentDueDate], ["CONFIRMED", null]);
    checks.push("«Confirmar, entregar después» with a part on credit: only the cash is sent (no creditAmount: the debt is born at delivery) with the term; shown as «Por cobrar del pedido $ 10.000»");

    // 5. Credit limit: Beto owes 80.000 with a limit of 100.000. The notice shows the figures; «Volver» writes nothing; «Fiar de todas formas» resends with confirmCreditLimit.
    seed({ status: "DELIVERED", customerId: beto.id, lines: [lineOf(items[1])], paid: 9000n, dueDate: `${addDays(today, -1)}T00:00:00.000Z` });
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await chooseCustomer("desk", "Beto Ruiz");
    await tap("Agregar Audífonos BT al ticket"); await waitTotal("$ 89.000");
    await tap("Agregar pago: Fiado");
    const stockBefore = byId(items[1].id).stock;
    await click(charge, "Cobrar y entregar");
    await waitFor(`${ticket}.querySelector('[data-credit-limit]')`, "aviso de cupo");
    assert.equal(norm(await evaluate(`${ticket}.querySelector('[data-credit-limit-figures]').textContent`)), "Cupo $ 100.000, debe hoy $ 80.000, quedaría debiendo $ 169.000.");
    assert.equal(await evaluate(`${charge}.disabled`), true, "the notice replaces the charge button until the owner decides");
    await noRawCodes();
    await shot("1440-cupo");
    const rejected = confirms().at(-1);
    await click(`[...${ticket}.querySelectorAll('[data-credit-limit] button')].find(b=>b.textContent.trim()==="Volver")`, "Volver");
    await waitFor(`!${ticket}.querySelector('[data-credit-limit]')`, "aviso cerrado");
    assert.equal(byId(items[1].id).stock, stockBefore, "a rejected sale moves nothing");
    await click(charge, "Cobrar y entregar");
    await waitFor(`${ticket}.querySelector('[data-credit-limit-confirm]')`, "aviso de cupo otra vez");
    await click(`${ticket}.querySelector('[data-credit-limit-confirm]')`, "Fiar de todas formas");
    await waitText("Venta entregada · $ 89.000");
    const accepted = confirms().at(-1);
    assert.equal(accepted.body.confirmCreditLimit, true);
    assert.notEqual(accepted.body.operationId, rejected.body.operationId, "another intention: the rejected one wrote nothing and has no receipt");
    assert.equal(byId(items[1].id).stock, stockBefore - 1);
    checks.push("Credit limit: 409 CREDIT_LIMIT_EXCEEDED shows «Supera su cupo de fiado · Cupo $ 100.000, debe hoy $ 80.000, quedaría debiendo $ 169.000» without the raw code; «Volver» writes nothing; «Fiar de todas formas» resends with confirmCreditLimit: true under a new operationId and the sale is delivered");

    // 6. Lost reply after the commit: «Reintentar» resends the same operationId; one sale, stock once.
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await chooseCustomer("desk", "Ana Gómez");
    await tap("Agregar Cargador 20W al ticket"); await waitTotal("$ 45.000");
    await tap("Agregar pago: Fiado");
    const before = byId(items[0].id).stock, delivered = [...sales.values()].filter(s => s.status === "DELIVERED").length;
    dropNext = "/confirm";
    await click(charge, "Cobrar y entregar");
    await waitText("Reintenta: se enviará la misma operación y no se duplicará.");
    await press("Reintentar");
    await waitText("Venta entregada · $ 45.000");
    const [lost, retried] = confirms().slice(-2);
    assert.equal(lost.body.operationId, retried.body.operationId); assert.notEqual(lost.body.requestId, retried.body.requestId);
    assert.equal(byId(items[0].id).stock, before - 1, "stock once");
    assert.equal([...sales.values()].filter(s => s.status === "DELIVERED").length, delivered + 1, "one sale on credit, not two");
    checks.push("Lost reply with fiado: «Reintentar» resends the same operationId with a new requestId; the receipt answers; one delivered sale and stock discounted once");

    // 7. Mobile: the ticket with fiado and the limit notice in the bottom sheet.
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await chooseCustomer("desk", "Beto Ruiz");
    await tap("Agregar Vidrio templado al ticket"); await waitTotal("$ 15.000");
    await viewport(375);
    await click(`document.querySelector('[data-open-ticket]')`, "ver ticket");
    const sheet = `document.querySelector('[role="dialog"]')`;
    await waitFor(`${sheet}?.querySelector('[data-ticket-total]')`, "hoja del ticket");
    await click(`[...${sheet}.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Agregar pago: Fiado')`, "Fiado en la hoja");
    await waitFor(`${sheet}.querySelector('[data-fiado-due]')`, "plazo en la hoja");
    assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, "no overflow at 375 px");
    await evaluate(`${sheet}.querySelector('[data-fiado-term]').scrollIntoView({block:"center"})`);
    await shot("375-ticket-fiado");
    await click(`${sheet}.querySelector('[data-charge]')`, "Cobrar y entregar en la hoja");
    await waitFor(`${sheet}.querySelector('[data-credit-limit]')`, "aviso de cupo en la hoja");
    await evaluate(`${sheet}.querySelector('[data-credit-limit]').scrollIntoView({block:"center"})`);
    await shot("375-cupo");
    await click(`[...${sheet}.querySelectorAll('[data-credit-limit] button')].find(b=>b.textContent.trim()==="Volver")`, "Volver");
    await key("Escape", "Escape", 27);
    await viewport(1440);
    checks.push("Mobile 375 px: the bottom sheet offers «Fiado», shows the term and due date and the limit notice, without horizontal overflow");

    // 8. Detail: «Cobrar y entregar» with fiado for the rest, linking a customer to a sale that has none.
    const noCustomer = seed({ status: "CONFIRMED", lines: [lineOf(items[0]), lineOf(items[2])], paid: 20000n, term: 10 });
    await command("Page.navigate", { url: `http://localhost:4338/dashboard/ventas/historial?venta=${noCustomer.id}` });
    await waitText("Cobrar y entregar · $ 40.000");
    await waitText("Plazo de pago si se fía: 10 días");
    await press("Cobrar y entregar · $ 40.000");
    await tap("Agregar pago: Fiado");
    await waitFor(`document.querySelector('[data-detail-link-customer]')`, "vincular cliente");
    await waitFor(`document.querySelector('[data-fiado-needs-customer]')`, "falta cliente");
    assert.equal(await evaluate(`document.querySelector('[data-detail-charge]').disabled`), true);
    assert.ok(norm(await evaluate(`document.querySelector('[data-fiado-due]').textContent`)).includes(`Vence el ${due(10)}`), "the sale's own term");
    await chooseCustomer("detail", "Ana Gómez");
    await click(`document.querySelector('[data-detail-charge]')`, "Cobrar y entregar");
    await waitText("Venta entregada. Fiado $ 40.000.");
    const deliver = mutations.filter(m => m.path.endsWith("/deliver")).at(-1).body;
    assert.deepEqual([deliver.payments, deliver.creditAmount, deliver.customerId, deliver.expectedVersion], [[], "40000", ana.id, 3]);
    await waitText(`Fiado $ 40.000 · vence ${due(10)}`);
    checks.push("Detail: «Cobrar y entregar · $ 40.000» with Fiado for the rest; the sale had no customer, so the form asks for one and sends customerId with creditAmount; the sale's term (10 days) gives the due date; then «Fiado $ 40.000 · vence dd/mm/aaaa»");

    // 9. Detail: «Cambiar vencimiento» with a reason (recorded by the server).
    await press("Cambiar vencimiento");
    await waitFor(`document.querySelector('#due-date-new')?.value===${JSON.stringify(addDays(today, 10))}`, "fecha actual propuesta");
    await click(`document.querySelector('[data-detail-due-date]')`, "Cambiar vencimiento");
    await waitText("Elige una fecha distinta a la actual.");
    await setValue("#due-date-new", addDays(today, 45));
    await waitText(`Vencerá el ${due(45)}`);
    await click(`document.querySelector('[data-detail-due-date]')`, "Cambiar vencimiento");
    await waitText("Escribe un motivo de 3 a 300 caracteres.");
    await setValue("#due-date-reason", "Acordado con la clienta");
    await click(`document.querySelector('[data-detail-due-date]')`, "Cambiar vencimiento");
    await waitText(`Vencimiento cambiado al ${due(45)}.`); await waitText(`Fiado $ 40.000 · vence ${due(45)}`);
    const changed = mutations.filter(m => m.path.endsWith("/due-date")).at(-1).body;
    assert.deepEqual([changed.dueDate, changed.reason, Boolean(changed.operationId && changed.requestId)], [addDays(today, 45), "Acordado con la clienta", true]);
    await shot("1440-detalle-vencimiento");
    checks.push("Detail: «Cambiar vencimiento» proposes the current date, rejects the same date and a missing reason, sends POST /sales/:id/due-date with the reason and shows the new «vence dd/mm/aaaa»");

    // 10. Detail: term of a confirmed sale (PATCH /sales/:id/payment-terms).
    await command("Page.navigate", { url: `http://localhost:4338/dashboard/ventas/historial?venta=${pendingSale.id}` });
    await waitText("Plazo de pago si se fía: 30 días");
    await press("Cambiar plazo");
    await setValue("#terms-days", "400");
    await click(`document.querySelector('[data-detail-terms]')`, "Guardar plazo");
    await waitText("El plazo va de 0 a 365 días.");
    await setValue("#terms-days", "20");
    await click(`document.querySelector('[data-detail-terms]')`, "Guardar plazo");
    await waitText("Plazo cambiado a 20 días."); await waitText("Plazo de pago si se fía: 20 días");
    const terms = mutations.filter(m => m.path.endsWith("/payment-terms")).at(-1);
    assert.deepEqual([terms.method, terms.body.paymentTermDays], ["PATCH", 20]);
    checks.push("Detail: «Cambiar plazo» on a confirmed sale validates 0–365 and sends PATCH /sales/:id/payment-terms");

    // 11. Historial: sales on credit show their balance and due date; past it, «Vencido» in red.
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas/historial" });
    await waitFor(`document.querySelector('[data-row-overdue]')`, "venta vencida");
    const overdue = await evaluate(`[...document.querySelectorAll('[data-sale-row]')].filter(r=>r.querySelector('[data-row-overdue]')).map(r=>r.innerText.replace(/\\s+/g," "))`);
    assert.equal(overdue.length, 1); assert.ok(overdue[0].includes("Beto Ruiz") && overdue[0].includes(`Saldo $ 80.000 · vence ${due(-1)}`) && overdue[0].includes("Vencido"), overdue[0]);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-row-overdue]')).color`), "rgb(180, 35, 24)", "red");
    assert.ok((await evaluate(`[...document.querySelectorAll('[data-row-due]')].length`)) >= 4, "sales on credit show their due date");
    checks.push("Historial: a delivered sale on credit shows «Saldo $ X · vence dd/mm/aaaa»; past the due date, a red «Vencido» tag");

    // 12. Mobile detail with the due date.
    await viewport(375);
    await command("Page.navigate", { url: `http://localhost:4338/dashboard/ventas/historial?venta=${noCustomer.id}` });
    await waitFor(`document.querySelector('[role="dialog"] [data-sale-fiado]')`, "detalle en la hoja");
    assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, "no overflow at 375 px");
    await evaluate(`document.querySelector('[role="dialog"] [data-sale-fiado]').scrollIntoView({block:"center"})`);
    await shot("375-detalle-vencimiento");
    await viewport(1440);
    checks.push("Mobile 375 px: the detail is a bottom sheet with «Fiado $ X · vence dd/mm/aaaa» and «Cambiar vencimiento»");

    await noRawCodes();
    assert.deepEqual(unknown, [], "every request was expected");
    assert.ok(mutations.filter(m => m.method !== "PATCH" || m.path.endsWith("/payment-terms")).filter(m => /confirm|deliver|due-date|payment-terms/.test(m.path)).every(m => m.body.operationId && m.body.requestId), "money commands carry operationId and requestId");
  });
  console.log(JSON.stringify({ success: true, checks }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, error: error instanceof Error ? error.message.slice(0, 2500) : String(error), checks }, null, 2));
  process.exitCode = 1;
}
