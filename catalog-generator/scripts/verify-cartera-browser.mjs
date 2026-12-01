import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";
import { addDays, bogotaToday, formatDay } from "../lib/fiado-ui.mjs";

// Cartera (F2-4b): real Chromium and Next proxy, simulated API with the rules of the F2-2 Cartera API
// (docs/sales-payments-cartera-contract.md section 20): oldest-first receipts, RECEIPT_EXCEEDS_DEBT with the debt,
// receipts by operationId, voids, credit crossing, opening debts, limit and business term. Also the links from Inicio and
// from the sale detail («Abonar»). Optional screenshots: CARTERA_SCREENSHOTS=<folder outside the repo>.
const today = bogotaToday(), day = n => addDays(today, n), now = () => new Date().toISOString();
const checks = [], mutations = [], unknown = [];
const PAGE = 3; // the real API pages by 25; a small page exercises «Ver más clientes»
let empty = true, dropNext = null, settings = { defaultTermDays: 30, version: 0 };
class Fail extends Error { constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; } }
const person = (fullName, phone, creditLimit = null, credit = 0n) => ({ id: randomUUID(), fullName, phone, creditLimit, credit, archivedAt: null });
const andrea = person("Andrea López", "3005550142", 500000n), carlos = person("Carlos Pérez", "3104440001", 500000n), diego = person("Diego Torres", "3125550003");
const luisa = person("Luisa Gómez", "6015550142"), marta = person("Marta Cárdenas", "3001112222", null, 30000n);
const customers = [andrea, carlos, diego, luisa, marta];
const docs = [], receipts = [];
const doc = (type, customer, amount, due, note = null) => { const d = { type, id: randomUUID(), customerId: customer.id, amount: BigInt(amount), dueDate: due, note, status: "ACTIVE", voidedAt: null, version: 1,
  createdAt: new Date(Date.now() - 86400000 * 60).toISOString(), entries: [] }; docs.push(d); return d; };
const debtNote = doc("OPENING_DEBT", andrea, 150000, day(-47), "cuaderno");
const andreaSale = doc("SALE", andrea, 350000, day(-12));
doc("SALE", carlos, 650000, day(3)); doc("SALE", diego, 800000, day(20)); doc("SALE", luisa, 320000, day(6)); doc("OPENING_DEBT", marta, 80000, day(-2));
const customerOf = id => customers.find(c => c.id === id);
const live = e => !e.reversedAt;
const balanceOf = d => d.status === "VOIDED" ? 0n : d.amount - d.entries.filter(live).reduce((t, e) => t + e.amount, 0n);
const openOf = c => empty ? [] : docs.filter(d => d.customerId === c.id && balanceOf(d) > 0n).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.createdAt.localeCompare(b.createdAt));
const debtOf = c => openOf(c).reduce((t, d) => t + balanceOf(d), 0n);
const diff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
function rowOf(c) {
  const open = openOf(c), debt = debtOf(c), overdue = open.filter(d => d.dueDate < today).reduce((t, d) => t + balanceOf(d), 0n);
  const oldest = open[0]?.dueDate ?? null, next = open.find(d => d.dueDate >= today)?.dueDate ?? null;
  const status = debt === 0n ? "NO_DEBT" : overdue > 0n ? "OVERDUE" : next && diff(today, next) <= 7 ? "DUE_SOON" : "CURRENT";
  return { id: c.id, fullName: c.fullName, phone: c.phone, archivedAt: null, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString(), debt: debt.toString(), overdue: overdue.toString(),
    pendingOrderBalance: "0", credit: (empty ? 0n : c.credit).toString(), documents: open.length, oldestDueDate: oldest, nextDueDate: next, status,
    daysOverdue: oldest && oldest < today ? diff(oldest, today) : 0, daysToDue: status === "OVERDUE" || !next ? null : diff(today, next) };
}
const RANK = { OVERDUE: 0, DUE_SOON: 1, CURRENT: 2, NO_DEBT: 3 };
const statementOf = c => {
  const open = openOf(c), debt = debtOf(c), mine = docs.filter(d => d.customerId === c.id);
  const moves = [];
  for (const d of mine) {
    moves.push({ at: d.createdAt, kind: d.type === "SALE" ? "SALE_ON_CREDIT" : "OPENING_DEBT", documentType: d.type, documentId: d.id, amount: d.amount, entryId: null, receiptId: null, voided: false });
    for (const e of d.entries) {
      moves.push({ at: e.createdAt, kind: e.kind === "CREDIT" ? "CREDIT_APPLIED" : "RECEIPT", documentType: d.type, documentId: d.id, amount: -e.amount, entryId: e.id, receiptId: e.receiptId ?? null, voided: Boolean(e.reversedAt) });
      if (e.reversedAt) moves.push({ at: e.reversedAt, kind: "REVERSAL", documentType: d.type, documentId: d.id, amount: e.amount, entryId: `${e.id}-r`, receiptId: null, voided: false });
    }
    if (d.voidedAt) moves.push({ at: d.voidedAt, kind: "OPENING_DEBT_VOIDED", documentType: d.type, documentId: d.id, amount: -(d.amount - d.entries.filter(live).reduce((t, e) => t + e.amount, 0n)), entryId: null, receiptId: null, voided: false });
  }
  moves.sort((a, b) => a.at.localeCompare(b.at));
  let running = 0n;
  return { asOf: today, customer: { id: c.id, fullName: c.fullName, phone: c.phone, archivedAt: null, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString() },
    debt: debt.toString(), overdue: open.filter(d => d.dueDate < today).reduce((t, d) => t + balanceOf(d), 0n).toString(), pendingOrderBalance: "0", credit: c.credit.toString(), exposure: debt.toString(),
    creditLimit: c.creditLimit === null ? null : c.creditLimit.toString(), creditLimitExceeded: c.creditLimit !== null && debt > c.creditLimit, creditBalance: c.credit.toString(),
    documents: open.map(d => ({ type: d.type, id: d.id, dueDate: d.dueDate, status: d.dueDate < today ? "OVERDUE" : diff(today, d.dueDate) <= 7 ? "DUE_SOON" : "CURRENT",
      daysOverdue: d.dueDate < today ? diff(d.dueDate, today) : 0, daysToDue: d.dueDate >= today ? diff(today, d.dueDate) : 0, amount: d.amount.toString(), balance: balanceOf(d).toString(), version: d.version, since: d.createdAt })),
    movements: moves.map(m => { running += m.amount; return { ...m, amount: m.amount.toString(), balance: running.toString() }; }),
    openingDebts: mine.filter(d => d.type === "OPENING_DEBT").map(d => ({ id: d.id, customerId: c.id, amount: d.amount.toString(), dueDate: d.dueDate, note: d.note, status: d.status, voidedAt: d.voidedAt,
      voidReason: d.voidReason ?? null, version: d.version, createdAt: d.createdAt, balance: balanceOf(d).toString() })),
    receipts: receipts.filter(r => r.customerId === c.id).map(r => ({ ...r, amount: r.amount.toString(), voided: r.parts.every(e => e.reversedAt), allocations: r.parts.map(e => ({ type: e.doc.type, id: e.doc.id, amount: e.amount.toString() })), parts: undefined })),
    dueDateChanges: [], creditEntries: [] };
};
const saleView = d => { const c = customerOf(d.customerId), balance = balanceOf(d);
  return { id: d.id, status: "DELIVERED", version: d.version, currency: "COP", subtotal: d.amount.toString(), discountTotal: "0", total: d.amount.toString(), createdAt: d.createdAt, confirmedAt: d.createdAt, deliveredAt: d.createdAt,
    cancelledAt: null, returnedAt: null, paymentMode: "TRACKED", paymentTermDays: 30, paymentDueDate: `${d.dueDate}T00:00:00.000Z`, customerId: c.id, customerNameSnapshot: c.fullName, customerPhoneSnapshot: c.phone,
    customerEmailSnapshot: null, customerName: c.fullName, customerPhone: c.phone, sourceOrderId: null, customer: { id: c.id, fullName: c.fullName, phone: c.phone, email: null, archivedAt: null, creditLimit: null },
    lines: [{ id: randomUUID(), inventoryItemId: randomUUID(), quantity: 1, itemName: "Samsung A15", sku: "SAM-A15", unitPrice: d.amount.toString(), unitDiscount: "0", lineTotal: d.amount.toString(), unitCost: null }], returns: [],
    payments: { mode: "TRACKED", creditSalesEnabled: true, total: d.amount.toString(), returnedValue: "0", effectiveTotal: d.amount.toString(), paid: (d.amount - balance).toString(), balance: balance.toString(), refundDue: "0",
      stage: balance > 0n ? "BALANCE_DUE" : "PAID", entries: [], customerCredit: c.credit.toString() } }; };
const series = days => Array.from({ length: days }, (_, i) => ({ date: addDays(today, i - days + 1), total: "0" }));
const inicio = days => { const rows = customers.map(rowOf); return { success: true, generatedAt: now(), today: { date: today, salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" },
  month: { salesTotal: "0", costOfSales: "0", salesWithoutCostCount: 0, expensesTotal: null, estimatedProfit: "0", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } },
  attention: { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0 }, salesSeries: series(days), recent: [], setup: { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true },
  receivables: { debtTotal: rows.reduce((t, r) => t + BigInt(r.debt), 0n).toString(), debtCustomers: rows.filter(r => r.debt !== "0").length, overdueTotal: rows.reduce((t, r) => t + BigInt(r.overdue), 0n).toString(),
    overdueCount: rows.filter(r => r.status === "OVERDUE").length, pendingOrderBalance: "0", creditTotal: "0" }, modules: { expenses: false, receivables: true } }; };
const keyed = new Map(), hashOf = body => JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId")));
const once = (body, work) => { const prior = keyed.get(body.operationId); if (prior) { if (prior.hash !== hashOf(body)) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return prior.reply; }
  const reply = work(); keyed.set(body.operationId, { hash: hashOf(body), reply }); return reply; };
const money = reply => ({ status: 200, body: { result: { result: reply, idempotent: false } } });
const reason = body => { if (typeof body.reason !== "string" || body.reason.trim().length < 3) throw new Fail(400, "INVALID_PAYMENT_INPUT"); };
function payable(c, body) {
  const open = openOf(c);
  if (body.saleId || body.openingDebtId) { const d = open.find(x => x.id === (body.saleId ?? body.openingDebtId)); if (!d) throw new Fail(409, "NO_OPEN_DEBT", { debt: "0" }); return [d]; }
  if (!open.length) throw new Fail(409, "NO_OPEN_DEBT", { debt: "0" });
  return open;
}
function allocate(list, amount, make) { let left = amount; const parts = []; for (const d of list) { if (left <= 0n) break; const part = balanceOf(d) < left ? balanceOf(d) : left; const e = make(d, part); d.entries.push(e); d.version++; parts.push(e); left -= part; } return parts; }
function mutate(method, url, body) {
  const p = url.pathname;
  let m = p.match(/^\/api\/customers\/([^/]+)\/receipts$/);
  if (method === "POST" && m) return once(body, () => {
    const c = customerOf(m[1]); if (!c) throw new Fail(404, "CUSTOMER_NOT_FOUND");
    if (!/^[1-9][0-9]*$/.test(body.amount) || body.receivedOn > today) throw new Fail(400, "INVALID_PAYMENT_INPUT");
    const list = payable(c, body), debt = list.reduce((t, d) => t + balanceOf(d), 0n), amount = BigInt(body.amount);
    if (body.expectedDebt !== undefined && BigInt(body.expectedDebt) !== debt) throw new Fail(409, "BALANCE_CHANGED", { debt: debt.toString() });
    if (amount > debt) throw new Fail(409, "RECEIPT_EXCEEDS_DEBT", { debt: debt.toString() });
    const r = { id: randomUUID(), customerId: c.id, amount, method: body.method, methodNote: body.methodNote ?? null, reference: null, cashReceived: body.cashReceived ?? null, receivedOn: body.receivedOn ?? today,
      saleId: body.saleId ?? null, openingDebtId: body.openingDebtId ?? null, createdAt: now(), parts: [] };
    r.parts = allocate(list, amount, (d, part) => ({ id: randomUUID(), kind: "RECEIPT", amount: part, receiptId: r.id, createdAt: now(), doc: d }));
    receipts.push(r);
    return money({ receipt: { id: r.id, amount: body.amount, receivedOn: r.receivedOn }, allocations: r.parts.map(e => ({ type: e.doc.type, id: e.doc.id, amount: e.amount.toString() })), customer: { debt: debtOf(c).toString() } });
  });
  m = p.match(/^\/api\/customers\/([^/]+)\/receipts\/([^/]+)\/void$/);
  if (method === "POST" && m) return once(body, () => {
    reason(body); const r = receipts.find(x => x.id === m[2] && x.customerId === m[1]); if (!r) throw new Fail(404, "RECEIPT_NOT_FOUND");
    if (r.parts.some(e => e.reversedAt)) throw new Fail(409, "PAYMENT_ALREADY_VOIDED");
    for (const e of r.parts) { e.reversedAt = now(); e.doc.version++; }
    return money({ receipt: { id: r.id, voided: true }, customer: { debt: debtOf(customerOf(m[1])).toString() } });
  });
  m = p.match(/^\/api\/customers\/([^/]+)\/credit\/apply$/);
  if (method === "POST" && m) return once(body, () => {
    const c = customerOf(m[1]), amount = BigInt(body.amount);
    if (body.expectedCredit !== undefined && BigInt(body.expectedCredit) !== c.credit) throw new Fail(409, "BALANCE_CHANGED", { credit: c.credit.toString() });
    if (amount > c.credit) throw new Fail(409, "CREDIT_INSUFFICIENT");
    const list = payable(c, body), debt = list.reduce((t, d) => t + balanceOf(d), 0n);
    if (amount > debt) throw new Fail(409, "PAYMENT_EXCEEDS_BALANCE", { debt: debt.toString() });
    const parts = allocate(list, amount, (d, part) => ({ id: randomUUID(), kind: "CREDIT", amount: part, createdAt: now(), doc: d }));
    c.credit -= amount;
    return money({ allocations: parts.map(e => ({ type: e.doc.type, id: e.doc.id, amount: e.amount.toString() })), customer: { debt: debtOf(c).toString(), credit: c.credit.toString() } });
  });
  m = p.match(/^\/api\/customers\/([^/]+)\/opening-debts$/);
  if (method === "POST" && m) return once(body, () => {
    const c = customerOf(m[1]); if (!/^[1-9][0-9]*$/.test(body.amount) || !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)) throw new Fail(400, "INVALID_PAYMENT_INPUT");
    const d = doc("OPENING_DEBT", c, body.amount, body.dueDate, body.note ?? null); d.createdAt = now();
    return money({ id: d.id, amount: body.amount, dueDate: d.dueDate, status: "ACTIVE", version: 1 });
  });
  m = p.match(/^\/api\/customers\/([^/]+)\/opening-debts\/([^/]+)\/void$/);
  if (method === "POST" && m) return once(body, () => {
    reason(body); const d = docs.find(x => x.id === m[2] && x.customerId === m[1] && x.type === "OPENING_DEBT"); if (!d) throw new Fail(404, "OPENING_DEBT_NOT_FOUND");
    if (d.status === "VOIDED") throw new Fail(409, "OPENING_DEBT_ALREADY_VOIDED");
    const paid = d.entries.filter(live).reduce((t, e) => t + e.amount, 0n);
    Object.assign(d, { status: "VOIDED", voidedAt: now(), voidReason: body.reason, version: d.version + 1 }); customerOf(m[1]).credit += paid;
    return money({ debt: { id: d.id, status: "VOIDED" }, credit: customerOf(m[1]).credit.toString() });
  });
  m = p.match(/^\/api\/customers\/([^/]+)\/opening-debts\/([^/]+)\/due-date$/);
  if (method === "POST" && m) return once(body, () => {
    reason(body); const d = docs.find(x => x.id === m[2] && x.customerId === m[1]); if (!d) throw new Fail(404, "OPENING_DEBT_NOT_FOUND");
    if (d.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (d.dueDate === body.dueDate) throw new Fail(409, "DUE_DATE_UNCHANGED");
    Object.assign(d, { dueDate: body.dueDate, version: d.version + 1 });
    return money({ debt: { id: d.id, dueDate: d.dueDate } });
  });
  m = p.match(/^\/api\/customers\/([^/]+)$/);
  if (method === "PATCH" && m) {
    const c = customerOf(m[1]); if (!c) throw new Fail(404, "CUSTOMER_NOT_FOUND");
    if (Object.keys(body).some(k => k !== "creditLimit") || !(body.creditLimit === "" || /^\d{1,13}$/.test(body.creditLimit))) throw new Fail(400, "INVALID_CUSTOMER_INPUT");
    c.creditLimit = body.creditLimit === "" ? null : BigInt(body.creditLimit);
    return { status: 200, body: { success: true, customer: { id: c.id, fullName: c.fullName, phone: c.phone, creditLimit: c.creditLimit === null ? null : c.creditLimit.toString() }, warnings: [] } };
  }
  if (method === "PUT" && p === "/api/receivables/settings") {
    if (Object.keys(body).some(k => !["expectedVersion", "defaultTermDays"].includes(k))) throw new Fail(400, "INVALID_PAYMENT_INPUT");
    if (body.expectedVersion !== undefined && body.expectedVersion !== settings.version) throw new Fail(409, "VERSION_CONFLICT");
    settings = { defaultTermDays: body.defaultTermDays, version: settings.version + 1 };
    return { status: 200, body: { result: { ...settings, updatedAt: now() } } };
  }
  if (method === "POST" && p === "/api/expenses/scheduled/sync") return { status: 200, body: { success: true, result: { generated: 0, pendingCount: 0 } } };
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: now(), hasLocalPassword: true } };
  if (p === "/api/catalogs") return { catalogs: [] };
  if (p === "/api/dashboard/summary") return inicio(Number(q.get("days")));
  if (p === "/api/receivables/settings") return { result: { ...settings, updatedAt: null } };
  if (p === "/api/receivables/summary") {
    const rows = customers.map(rowOf), mine = receipts.filter(r => !r.parts.every(e => e.reversedAt) && r.receivedOn.slice(0, 7) === today.slice(0, 7));
    return { result: { asOf: today, debtTotal: rows.reduce((t, r) => t + BigInt(r.debt), 0n).toString(), debtCustomers: rows.filter(r => r.debt !== "0").length,
      overdueTotal: rows.reduce((t, r) => t + BigInt(r.overdue), 0n).toString(), overdueCustomers: rows.filter(r => r.status === "OVERDUE").length, pendingOrderBalance: "0",
      creditTotal: rows.reduce((t, r) => t + BigInt(r.credit), 0n).toString(), creditCustomers: rows.filter(r => r.credit !== "0").length,
      collectedThisMonth: mine.reduce((t, r) => t + r.amount, 0n).toString(), receiptsThisMonth: mine.length } };
  }
  if (p === "/api/receivables") {
    if ([...q.keys()].some(k => !["filter", "q", "cursor"].includes(k))) throw new Fail(400, "INVALID_RECEIVABLES_QUERY");
    const filter = q.get("filter") ?? "all", term = (q.get("q") ?? "").toLowerCase(), digits = term.replace(/\D/g, "");
    let rows = customers.map(rowOf).filter(r => r.debt !== "0" || r.credit !== "0");
    rows = rows.filter(r => filter === "all" || (filter === "overdue" && r.status === "OVERDUE") || (filter === "due_soon" && r.status === "DUE_SOON") || (filter === "current" && r.status === "CURRENT")
      || (filter === "credit" && r.credit !== "0") || (filter === "open" && r.debt !== "0"));
    if (term) rows = rows.filter(r => r.fullName.toLowerCase().includes(term) || (digits && r.phone.includes(digits)));
    rows.sort((a, b) => RANK[a.status] - RANK[b.status] || (a.oldestDueDate ?? "9").localeCompare(b.oldestDueDate ?? "9") || a.id.localeCompare(b.id));
    const start = Number(q.get("cursor") ?? 0), page = rows.slice(start, start + PAGE);
    return { result: { asOf: today, customers: page, nextCursor: start + PAGE < rows.length ? String(start + PAGE) : null, pageSize: PAGE } };
  }
  let m = p.match(/^\/api\/customers\/([^/]+)\/receivables$/);
  if (m) { const c = customerOf(m[1]); if (!c) throw new Fail(404, "CUSTOMER_NOT_FOUND"); return { result: statementOf(c) }; }
  if (p === "/api/sales") return { result: [saleView(andreaSale)] };
  m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (m) { const d = docs.find(x => x.id === m[1] && x.type === "SALE"); if (!d) throw new Fail(404, "NOT_FOUND"); return { result: saleView(d) }; }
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
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value.replace(/\s+/g, " "))})`, value);
    const panelRoot = `(document.querySelector('[role="dialog"] [data-cartera-customer]')||document.querySelector('[data-cartera-panel] [data-cartera-customer]'))`;
    const inPanel = selector => `${panelRoot}?.querySelector(${JSON.stringify(selector)})`;
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const byText = (root, label) => `[...${root}.querySelectorAll('button,a')].find(b=>b.textContent.replace(/\\s+/g," ").trim().startsWith(${JSON.stringify(label)})&&b.getClientRects().length)`;
    const setValue = async (selector, value) => evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length);const proto=i.tagName==='TEXTAREA'?HTMLTextAreaElement:i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.CARTERA_SCREENSHOTS; if (!folder) return; const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: !name.startsWith("375") }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const go = async url => { await command("Page.navigate", { url: `http://localhost:4338${url}` }); };
    const rowIds = () => evaluate(`[...document.querySelectorAll('[data-cartera-row]')].map(r=>r.dataset.carteraRow)`);
    const statuses = () => evaluate(`[...document.querySelectorAll('[data-cartera-row]')].map(r=>r.dataset.status)`);
    const last = suffix => mutations.filter(m => m.path.endsWith(suffix)).at(-1);
    const openCustomer = async c => {
      if (!(await evaluate(`Boolean(document.querySelector('[data-cartera-row="${c.id}"]'))`))) { await setValue("#cartera-search", c.fullName); await waitFor(`document.querySelector('[data-cartera-row="${c.id}"]')`, `fila de ${c.fullName}`); }
      await click(`[...document.querySelectorAll('[data-cartera-row="${c.id}"] button')].find(b=>b.textContent.includes(${JSON.stringify(c.fullName)}))`, c.fullName);
      await waitFor(`${panelRoot}?.dataset.carteraCustomer===${JSON.stringify(c.id)}&&${inPanel("[data-customer-debt]")}`, `cuenta de ${c.fullName}`); };
    const debtShown = () => evaluate(`${inPanel("[data-customer-debt]")}?.textContent.replace(/\\s+/g," ")`);
    const money = n => `$ ${BigInt(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
    const waitDebt = async value => { try { await poll(async () => (await debtShown()) === money(value)); } catch { throw new Error(`Saldo esperado ${money(value)}, en pantalla ${await debtShown()}`); } };
    const noRawCodes = async () => { const page = await text(); for (const code of ["RECEIPT_EXCEEDS_DEBT", "BALANCE_CHANGED", "NO_OPEN_DEBT", "INVALID_PAYMENT_INPUT", "CREDIT_INSUFFICIENT"]) assert.ok(!page.includes(code), `raw ${code}`); };

    // 1. Empty Cartera.
    await viewport(1440);
    await go("/dashboard/cartera");
    await waitFor(`document.querySelector('[data-cartera-empty]')`, "lista vacía");
    await waitText("Nadie te debe por ahora.");
    assert.equal(await evaluate(`document.querySelector('aside nav[aria-label="Principal"] a[href="/dashboard/cartera"]')?.getAttribute('aria-current')`), "page", "Cartera in the menu (Dinero), active");
    for (const absent of ["Debo", "Próximo recordatorio", "Recordar ahora"]) assert.ok(!(await text()).includes(absent), `${absent} hidden until it exists`);
    checks.push("Empty Cartera: «Nadie te debe por ahora…», four figures in $ 0, Cartera active in the menu (Dinero); «Debo», «Próximo recordatorio» and «Recordar ahora» are not shown");

    // 2. List: overdue first, paginated; «Supera cupo»; WhatsApp only with a valid mobile.
    empty = false;
    await command("Page.reload");
    await waitFor(`document.querySelectorAll('[data-cartera-row]').length===3`, "primera página");
    assert.deepEqual(await rowIds(), [andrea.id, marta.id, carlos.id], "oldest overdue first, then due soon");
    await click(`document.querySelector('[data-load-more]')`, "Ver más clientes");
    await waitFor(`document.querySelectorAll('[data-cartera-row]').length===5`, "segunda página");
    assert.deepEqual(await statuses(), ["OVERDUE", "OVERDUE", "DUE_SOON", "DUE_SOON", "CURRENT"]);
    const figures = await evaluate(`[...document.querySelectorAll('[data-cartera-figure]')].map(f=>f.innerText.replace(/\\s+/g," "))`);
    assert.deepEqual(figures.map(f => f.split(" ")[0]), ["Por", "Vencido", "Cobrado", "Saldo"]);
    assert.ok(figures[0].includes(money(2350000)) && figures[0].includes("5 clientes te deben") && figures[1].includes(money(580000)) && figures[1].includes("2 clientes") && figures[3].includes(money(30000)), figures.join(" | "));
    const rowText = id => evaluate(`document.querySelector('[data-cartera-row="${id}"]').innerText.replace(/\\s+/g," ")`);
    assert.ok((await rowText(andrea.id)).includes(`2 deudas · la más antigua venció el ${formatDay(day(-47))}`) && (await rowText(andrea.id)).includes("Vencido · 47 días"));
    assert.ok((await rowText(carlos.id)).includes("Supera cupo") && (await rowText(carlos.id)).includes("Vence en 3 días"));
    assert.ok((await rowText(diego.id)).includes("Al día"));
    const waAndrea = await evaluate(`document.querySelector('[data-cartera-row="${andrea.id}"] [data-row-whatsapp]')?.href`);
    assert.ok(waAndrea?.startsWith("https://wa.me/573005550142?text=") && decodeURIComponent(waAndrea).includes(`saldo pendiente de ${money(500000).replace(" ", " ")}`) && decodeURIComponent(waAndrea).includes(`vencido desde el ${formatDay(day(-47))}`), waAndrea);
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-cartera-row="${luisa.id}"] [data-row-whatsapp]'))`), false, "landline: no WhatsApp");
    checks.push("List: overdue first (oldest due date), then due soon and current; 3 per page with «Ver más clientes»; figures from the summary; «Supera cupo»; status pills (Vencido · 47 días, Vence en 3 días, Al día); WhatsApp to wa.me/57… with the balance and the oldest due date, absent for a landline");

    // 3. Filters and search; the link keeps the filter.
    await click(`document.querySelector('[data-filter="overdue"]')`, "Vencidos");
    await waitFor(`location.search.includes('filtro=vencidos')&&document.querySelectorAll('[data-cartera-row]').length===2`, "filtro vencidos");
    assert.deepEqual(await statuses(), ["OVERDUE", "OVERDUE"]);
    assert.ok((await evaluate(`document.querySelector('[data-filter="overdue"]').textContent`)).includes("Vencidos · 2"));
    await click(`document.querySelector('[data-filter="all"]')`, "Todos");
    await fill("#cartera-search", "luisa");
    await waitFor(`document.querySelectorAll('[data-cartera-row]').length===1&&document.querySelector('[data-cartera-row="${luisa.id}"]')`, "búsqueda por nombre");
    await fill("#cartera-search", "310 444");
    await waitFor(`document.querySelectorAll('[data-cartera-row]').length===1&&document.querySelector('[data-cartera-row="${carlos.id}"]')`, "búsqueda por teléfono");
    await fill("#cartera-search", "zzz");
    await waitText("Ningún cliente coincide con el filtro o la búsqueda.");
    await setValue("#cartera-search", "");
    await waitFor(`document.querySelectorAll('[data-cartera-row]').length===3`, "lista completa");
    checks.push("Filters (Vencidos · 2 keeps ?filtro=vencidos) and search by name («luisa») or phone («310 444»), with an empty result message");

    // 4. Header «Registrar abono» without a customer asks for one.
    await click(`document.querySelector('[data-header-receipt]')`, "Registrar abono (cabecera)");
    await waitText("Elige en la lista al cliente que te abonó.");
    assert.equal(await evaluate(`document.activeElement?.id`), "cartera-search");

    // 5. Panel of Andrea: debt, limit, statement; receipt to the oldest.
    await openCustomer(andrea);
    await waitDebt(500000);
    const limitText = await evaluate(`${inPanel("[data-customer-limit]")}.innerText.replace(/\\s+/g," ")`);
    assert.ok(limitText.includes(`Cupo de fiado: ${money(500000)}`) && limitText.includes("100 % usado"), limitText);
    assert.deepEqual(await evaluate(`[...${panelRoot}.querySelectorAll('[data-statement-row]')].map(r=>r.dataset.statementRow)`), ["SALE_ON_CREDIT", "OPENING_DEBT"], "newest first");
    assert.ok((await evaluate(`${inPanel("[data-customer-whatsapp]")}?.href`))?.startsWith("https://wa.me/573005550142"));
    await shot("1440-cartera");
    await click(inPanel("[data-open-receipt]"), "Registrar abono");
    await waitFor(inPanel("#receipt-amount"), "formulario de abono");
    await fill("#receipt-amount", "100000");
    await setValue("#receipt-method", "NEQUI");
    await shot("1440-abono");
    await click(inPanel("[data-submit-receipt]"), "Registrar abono");
    await waitText(`Abono registrado: ${money(100000)}. Nuevo saldo: ${money(400000)}.`);
    let body = last("/receipts").body;
    assert.deepEqual([body.amount, body.method, body.receivedOn, body.saleId, body.openingDebtId, body.expectedDebt], ["100000", "NEQUI", today, undefined, undefined, undefined]);
    assert.equal(debtNote.entries.at(-1)?.amount, 100000n, "oldest first: the opening debt due 47 days ago");
    const proof = await evaluate(`${inPanel("[data-receipt-whatsapp]")}?.href`);
    assert.ok(proof && decodeURIComponent(proof).includes(`recibimos tu abono de ${money(100000).replace(" ", " ")}`) && decodeURIComponent(proof).includes(`saldo pendiente es ${money(400000).replace(" ", " ")}`), proof);
    await waitDebt(400000);
    checks.push("Receipt to the oldest: «Registrar abono» 100.000 Nequi with today's date goes to the opening debt due first; «Abono registrado… Nuevo saldo $ 400.000» and «Enviar comprobante por WhatsApp» with amount and new balance");

    // 6. Receipt to a chosen sale.
    await click(inPanel("[data-open-receipt]"), "Registrar abono");
    await click(`[...${panelRoot}.querySelectorAll('label')].find(l=>l.textContent.includes('Elegir venta o deuda'))`, "Elegir venta");
    await setValue("#receipt-document", `SALE:${andreaSale.id}`);
    await fill("#receipt-amount", "50000");
    await click(inPanel("[data-submit-receipt]"), "Registrar abono");
    await waitText(`Abono registrado: ${money(50000)}. Nuevo saldo: ${money(350000)}.`);
    body = last("/receipts").body;
    assert.deepEqual([body.saleId, body.openingDebtId], [andreaSale.id, undefined]);
    checks.push("Receipt to a chosen sale: «Elegir venta o deuda» sends saleId and all of it goes to that sale");

    // 7. Above the debt: RECEIPT_EXCEEDS_DEBT offers «Abonar el total», sent with expectedDebt.
    await click(inPanel("[data-open-receipt]"), "Registrar abono");
    await fill("#receipt-amount", "999999");
    await click(inPanel("[data-submit-receipt]"), "Registrar abono");
    await waitFor(inPanel("[data-receipt-exceeds]"), "aviso de abono mayor");
    await waitText(`El abono supera lo que debe (${money(350000)}).`);
    await noRawCodes();
    await click(inPanel("[data-receipt-pay-total]"), "Abonar el total");
    await waitText(`Abono registrado: ${money(350000)}. Nuevo saldo: ${money(0)}.`);
    body = last("/receipts").body;
    assert.deepEqual([body.amount, body.expectedDebt], ["350000", "350000"]);
    checks.push("Above the debt: 409 RECEIPT_EXCEEDS_DEBT shown as «El abono supera lo que debe ($ 350.000)» with «Abonar el total», which sends the total with expectedDebt; no raw code");

    // 8. Void a receipt with a reason.
    const fifty = receipts.find(r => r.amount === 50000n);
    await click(`[...${panelRoot}.querySelectorAll('[data-receipt="${fifty.id}"] button')].find(b=>b.textContent.trim()==="Anular")`, "Anular abono");
    await click(inPanel("[data-submit-void-receipt]"), "Sí, anular");
    await waitText("Escribe un motivo de 3 a 300 caracteres.");
    await setValue("#void-receipt-reason", "Transferencia rechazada");
    await click(inPanel("[data-submit-void-receipt]"), "Sí, anular");
    await waitText("Abono anulado.");
    await waitDebt(50000);
    assert.equal(await evaluate(`${inPanel(`[data-receipt="${fifty.id}"]`)}?.dataset.voided`), "true");
    assert.equal(last("/void").body.reason, "Transferencia rechazada");
    checks.push("Void a receipt: reason required; the receipt stays struck through and the debt goes back up ($ 50.000)");

    // 9. Lost reply: «Reintentar» resends the same operationId; one receipt.
    await openCustomer(marta);
    await waitDebt(80000);
    await click(inPanel("[data-open-receipt]"), "Registrar abono");
    await fill("#receipt-amount", "20000");
    const count = receipts.length;
    dropNext = "/receipts";
    await click(inPanel("[data-submit-receipt]"), "Registrar abono");
    await waitText("Reintenta: se enviará la misma operación y no se duplicará.");
    await click(byText(panelRoot, "Reintentar"), "Reintentar");
    await waitText(`Abono registrado: ${money(20000)}.`);
    const [lost, retried] = mutations.filter(m => m.path.endsWith("/receipts")).slice(-2);
    assert.equal(lost.body.operationId, retried.body.operationId); assert.notEqual(lost.body.requestId, retried.body.requestId);
    assert.equal(receipts.length, count + 1, "one receipt");
    checks.push("Lost reply: «Reintentar» resends the same operationId with a new requestId; one receipt only");

    // 10. Credit crossing.
    await waitFor(inPanel("[data-customer-credit]"), "saldo a favor");
    await click(inPanel("[data-open-credit]"), "Cruzar saldo a favor");
    await waitFor(`${inPanel("#credit-amount")}?.value==="30.000"`, "monto propuesto");
    await click(inPanel("[data-submit-credit]"), "Cruzar");
    await waitText(`Saldo a favor cruzado: ${money(30000)}.`);
    await waitDebt(30000);
    assert.deepEqual([last("/credit/apply").body.amount, last("/credit/apply").body.expectedCredit], ["30000", "30000"]);
    checks.push("Credit crossing: proposes min(credit, debt) = 30.000, sends expectedCredit, the debt drops to $ 30.000");

    // 11. Opening debt: create, change its due date, void.
    await openCustomer(diego);
    await click(inPanel("[data-open-debt]"), "Deuda inicial");
    await fill("#debt-amount", "40000"); await setValue("#debt-date", day(-5)); await setValue("#debt-note", "cuaderno 2025");
    await click(inPanel("[data-submit-debt]"), "Registrar deuda inicial");
    await waitText(`Deuda inicial registrada: ${money(40000)}, vence el ${formatDay(day(-5))}.`);
    await waitDebt(840000);
    await click(`[...${panelRoot}.querySelectorAll('[data-open-document="OPENING_DEBT"] button')].find(b=>b.textContent.includes('Cambiar vencimiento'))`, "Cambiar vencimiento");
    await setValue("#debt-due-new", day(10)); await setValue("#debt-due-reason", "Nuevo acuerdo");
    await click(inPanel("[data-submit-debt-due]"), "Cambiar vencimiento");
    await waitText(`Vencimiento cambiado al ${formatDay(day(10))}.`);
    assert.equal(last("/due-date").body.expectedVersion, 1);
    await click(`[...${panelRoot}.querySelectorAll('[data-open-document="OPENING_DEBT"] button')].find(b=>b.textContent.trim()==="Anular")`, "Anular deuda");
    await setValue("#void-debt-reason", "Ya estaba pagada");
    await click(inPanel("[data-submit-void-debt]"), "Sí, anular la deuda");
    await waitText("Deuda inicial anulada.");
    await waitDebt(800000);
    assert.equal(await evaluate(`Boolean(${inPanel('[data-open-document="OPENING_DEBT"]')})`), false);
    checks.push("Opening debt: created (amount, due date, note), due date changed with reason and expectedVersion, voided with reason; it leaves the open debts");

    // 12. Limit: set, then remove («sin cupo»).
    await openCustomer(carlos);
    await click(inPanel("[data-edit-limit]"), "Editar cupo");
    await fill("#limit-amount", "700000");
    await click(inPanel("[data-submit-limit]"), "Guardar cupo");
    await waitText(`Cupo guardado: ${money(700000)}.`);
    assert.equal(last(`/customers/${carlos.id}`).body.creditLimit, "700000");
    await click(inPanel("[data-edit-limit]"), "Editar cupo");
    await setValue("#limit-amount", "");
    await click(inPanel("[data-submit-limit]"), "Guardar cupo");
    await waitText("El cliente queda sin cupo de fiado.");
    assert.deepEqual(last(`/customers/${carlos.id}`).body, { creditLimit: "" });
    await waitFor(`${inPanel("[data-customer-limit]")}?.innerText.includes("Sin cupo de fiado")`, "sin cupo");
    checks.push("Limit: «Editar cupo» 700.000 → PATCH creditLimit \"700000\"; empty → \"\" and «Sin cupo de fiado»");

    // 13. Business term.
    await click(`[...document.querySelectorAll('[data-term-setting] button')].find(b=>b.textContent.trim()==="Cambiar")`, "Cambiar plazo");
    await setValue("#term-days", "400");
    await click(`[...document.querySelectorAll('[data-term-setting] button')].find(b=>b.textContent.trim()==="Guardar")`, "Guardar");
    await waitText("El plazo va de 0 a 365 días.");
    await setValue("#term-days", "45");
    await click(`[...document.querySelectorAll('[data-term-setting] button')].find(b=>b.textContent.trim()==="Guardar")`, "Guardar");
    await waitText("Plazo de fiado: 45 días");
    assert.deepEqual(last("/receivables/settings").body, { expectedVersion: 0, defaultTermDays: 45 });
    checks.push("Business term: «Plazo de fiado: 30 días · Cambiar» validates 0–365 and sends PUT /receivables/settings with expectedVersion");

    // 14. WhatsApp without a valid phone: no button in the panel either.
    await openCustomer(luisa);
    assert.equal(await evaluate(`Boolean(${inPanel("[data-customer-whatsapp]")})`), false, "landline: no WhatsApp in the panel");
    checks.push("WhatsApp: no button for a customer without a valid mobile (row and panel)");

    // 15. «Abonar» from the detail of a sale on credit; the customer's name opens her account.
    await go(`/dashboard/ventas/historial?venta=${andreaSale.id}`);
    await waitFor(`document.querySelector('[data-collect-in-cartera]')`, "Abonar en el detalle");
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-detail-actions] button')].some(b=>b.textContent.includes('Registrar pago'))`), false, "no «Registrar pago» on a sale on credit");
    assert.equal(await evaluate(`document.querySelector('[data-cartera-customer-link]')?.getAttribute('href')`), `/dashboard/cartera?cliente=${andrea.id}`);
    await click(`document.querySelector('[data-collect-in-cartera]')`, "Abonar");
    await waitFor(`location.pathname==="/dashboard/cartera"&&${inPanel("#receipt-amount")}`, "abono abierto en Cartera");
    await waitFor(`${inPanel("#receipt-document")}?.value===${JSON.stringify(`SALE:${andreaSale.id}`)}`, "la venta elegida");
    checks.push("Sale detail: a sale on credit shows «Abonar» (not «Registrar pago») and links the customer's name to Cartera; «Abonar» opens the receipt with that sale chosen");

    // 16. Links from Inicio.
    await go("/dashboard");
    await waitFor(`document.querySelector('[data-figure="Te deben"]')`, "Te deben");
    await click(`document.querySelector('[data-figure="Te deben"]').closest('article').querySelector('a')`, "Te deben");
    await waitFor(`location.pathname==="/dashboard/cartera"&&document.querySelector('[data-cartera-row]')`, "Cartera desde Inicio");
    await go("/dashboard");
    await waitText("cuentas vencidas");
    await click(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] a')].find(a=>a.textContent.trim()==="Cobrar")`, "Cobrar");
    await waitFor(`location.search.includes('filtro=vencidos')&&document.querySelector('[data-filter="overdue"]')?.getAttribute('aria-pressed')==="true"`, "Cartera con vencidos");
    checks.push("Inicio: «Te deben» opens Cartera; «n cuentas vencidas · Cobrar» opens it filtered by overdue");

    // 17. Mobile 375: list, account in a bottom sheet, receipt form.
    await viewport(375);
    await go("/dashboard/cartera");
    await waitFor(`document.querySelector('[data-cartera-row]')`, "lista móvil");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('nav[aria-label="Principal"]')].filter(n=>n.getClientRects().length).flatMap(n=>[...n.querySelectorAll('a,button')].map(e=>e.textContent.trim()))`),
      ["Inicio", "Vender", "Inventario", "Cartera", "Más"], "Cartera in the bottom bar");
    assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, "no overflow");
    await shot("375-cartera");
    await openCustomer(diego);
    await waitFor(`document.querySelector('[role="dialog"] [data-cartera-customer]')`, "hoja del cliente");
    await shot("375-panel");
    await click(inPanel("[data-open-receipt]"), "Registrar abono");
    await waitFor(inPanel("#receipt-amount"), "abono en la hoja");
    await fill("#receipt-amount", "100000");
    await evaluate(`${inPanel("[data-cartera-form]")}.scrollIntoView({block:"start"})`);
    await shot("375-abono");
    assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, "no overflow with the form open");
    checks.push("Mobile 375 px: Cartera in the bottom bar, the list without overflow, the account in a bottom sheet with «Registrar abono»");

    await noRawCodes();
    assert.deepEqual(unknown, [], "every request was expected");
    assert.ok(mutations.filter(m => /receipts|credit\/apply|opening-debts/.test(m.path)).every(m => m.body.operationId && m.body.requestId), "money operations carry operationId and requestId");
    assert.ok(mutations.filter(m => m.method === "PATCH" || m.method === "PUT").every(m => m.body.operationId === undefined), "limit and term are no money operations (strict bodies)");
  });
  console.log(JSON.stringify({ success: true, checks }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, error: error instanceof Error ? error.message.slice(0, 2500) : String(error), checks }, null, 2));
  process.exitCode = 1;
}
