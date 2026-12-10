import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Vender, I-7 (docs/inventory-v2-contract.md 9.8): real Chromium, real Next proxy, simulated API with the I-7 rules: cards by reference
// (GET /inventory/products), search and exact codes (GET /inventory/search), category chips, services (no stock, editable price saved
// next to the list price) and a mixed ticket with a product, a phone by IMEI and a service.
// Optional screenshots: SELL_V2_SCREENSHOTS=<folder outside the repo>. Run from C:\ (uppercase) like the other browser tests.
const now = () => new Date().toISOString();
const checks = [], mutations = [], unknown = [];
class Fail extends Error { constructor(status, code, details) { super(code); this.status = status; this.code = code; this.details = details; } }
const categories = [{ id: randomUUID(), name: "Forros" }, { id: randomUUID(), name: "Cargadores" }, { id: randomUUID(), name: "Celulares" }, { id: randomUUID(), name: "Servicios" }];
const cat = name => categories.find(c => c.name === name);
const PHOTO = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#c7d7fe"/></svg>');
// I-8a: a variant with photos of its own shows them; the others, the general photo of the product (the API sends it as the variant's imageUrl).
const OWN_PHOTO = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#12b76a"/></svg>');
const photoOf = i => i.photo ?? productOf(i).photo;
const products = [], items = [], units = [];
function addProduct(name, kind, category, variants, photo = null) {
  const product = { id: randomUUID(), name, kind, category: cat(category), photo };
  products.push(product);
  for (const v of variants) items.push({ id: randomUUID(), productId: product.id, name: v.label ? `${name} · ${v.label}` : name, label: v.label ?? null, sku: v.sku, barcode: v.barcode ?? null,
    price: v.price, stock: v.stock ?? 0, minimumStock: v.minimumStock ?? 0, condition: v.condition ?? "NEW", photo: v.photo ?? null });
  return product;
}
const forro = addProduct("Forro iPhone 13 Pro", "QUANTITY", "Forros", [
  { label: "Mármol negro", sku: "FOR-13P-MAR", price: "35000", stock: 2, minimumStock: 3, barcode: "7701234567890" },
  { label: "Carbono", sku: "FOR-13P-CAR", price: "30000", stock: 0 }, { label: "Transparente", sku: "FOR-13P-TRA", price: "25000", stock: 12, photo: OWN_PHOTO }], PHOTO);
addProduct("Cargador 20W", "QUANTITY", "Cargadores", [{ sku: "CARG-20W", price: "45000", stock: 25 }]);
const iphone = addProduct("iPhone 13 Pro 128 GB", "UNIT", "Celulares", [{ sku: "IP13P-128", price: "2100000", stock: 2, condition: "USED" }]);
const pantalla = addProduct("Cambio de pantalla", "SERVICE", "Servicios", [{ sku: "SERV-PANT", price: "80000" }]);
addProduct("Diagnóstico", "SERVICE", "Servicios", [{ sku: "SERV-DIAG", price: "20000" }]);
const variantOf = product => items.find(i => i.productId === product.id);
for (const imei of ["356789012345678", "356789012345679"]) units.push({ id: randomUUID(), itemId: variantOf(iphone).id, imei1: imei, imei2: null, serial: null, condition: "USED", purchaseCost: null, status: "AVAILABLE", version: 1 });
const productOf = item => products.find(p => p.id === item.productId);
const byId = id => items.find(i => i.id === id);
const sales = new Map(), receipts = new Map();

const variantView = i => ({ id: i.id, productId: i.productId, name: i.name, sku: i.sku, barcode: i.barcode, attributes: i.label ? [{ name: "Diseño", value: i.label }] : [], condition: i.condition,
  warrantyDays: 0, stock: i.stock, damagedStock: 0, atSupplierStock: 0, minimumStock: i.minimumStock, dataVersion: 1, stockVersion: 1, price: i.price, cost: null, termsVersion: 1, imageUrl: photoOf(i), units: null });
const productView = p => { const vs = items.filter(i => i.productId === p.id).map(variantView);
  return { id: p.id, name: p.name, kind: p.kind, status: "ACTIVE", archivedAt: null, version: 1, brand: null, description: null, category: p.category, primaryImage: p.photo ? { id: "img", imageUrl: p.photo } : null,
    summary: { variantCount: vs.length, stock: vs.reduce((t, v) => t + v.stock, 0) }, variants: vs }; };
const searchVariant = i => ({ id: i.id, name: i.name, sku: i.sku, attributes: variantView(i).attributes, condition: i.condition, price: i.price, minimumStock: i.minimumStock, available: i.stock, damaged: 0, imageUrl: photoOf(i), exact: false });
const compact = value => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");

function totals(s) {
  s.subtotal = s.lines.reduce((t, l) => t + BigInt(l.unitPrice) * BigInt(l.quantity), 0n);
  s.discountTotal = s.lines.reduce((t, l) => t + BigInt(l.unitDiscount) * BigInt(l.quantity), 0n);
  s.total = s.subtotal - s.discountTotal;
  for (const l of s.lines) l.lineTotal = ((BigInt(l.unitPrice) - BigInt(l.unitDiscount)) * BigInt(l.quantity)).toString();
}
const paid = s => s.payments.reduce((t, p) => t + BigInt(p.amount), 0n);
const view = s => ({ id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: s.subtotal.toString(), discountTotal: s.discountTotal.toString(), total: s.total.toString(),
  createdAt: s.createdAt, confirmedAt: s.confirmedAt ?? null, deliveredAt: s.deliveredAt ?? null, cancelledAt: null, returnedAt: null, paymentMode: s.paymentMode, paymentDueDate: null,
  customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null, customerName: null, customerPhone: null, customer: null,
  lines: s.lines.map(l => ({ ...l })), returns: [],
  payments: s.paymentMode === "TRACKED" ? { mode: "TRACKED", creditSalesEnabled: false, total: s.total.toString(), returnedValue: "0", effectiveTotal: s.total.toString(), paid: paid(s).toString(),
    balance: (s.total - paid(s)).toString(), refundDue: "0", stage: "PAID" } : { mode: "LEGACY" } });
const hashOf = body => JSON.stringify(Object.fromEntries(Object.entries(body).filter(([key]) => key !== "requestId")));

function mutate(method, url, body) {
  const p = url.pathname;
  if (method === "POST" && p === "/api/sales") {
    if (receipts.has(body.operationId)) return { status: 200, body: { result: view(sales.get(receipts.get(body.operationId).saleId)) } };
    const s = { id: randomUUID(), status: "DRAFT", version: 1, lines: [], paymentMode: "LEGACY", payments: [], createdAt: now() };
    totals(s); sales.set(s.id, s); receipts.set(body.operationId, { saleId: s.id });
    return { status: 200, body: { result: view(s) } };
  }
  let m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (method === "PATCH" && m) {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    if (receipts.has(body.operationId)) return { status: 200, body: { result: view(s) } };
    if (s.status !== "DRAFT" || s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    // I-7: only a service takes unitPrice (whole pesos 0..1e12); it keeps its list price next to the charged one.
    s.lines = body.lines.map(l => {
      const i = byId(l.inventoryItemId); if (!i) throw new Fail(400, "ITEM_NOT_FOUND");
      const service = productOf(i).kind === "SERVICE";
      if (l.unitPrice !== undefined && !service) throw new Fail(400, "PRICE_NOT_EDITABLE");
      if (l.unitPrice !== undefined && (!/^[0-9]+$/.test(l.unitPrice) || BigInt(l.unitPrice) > 1000000000000n)) throw new Fail(400, "SERVICE_PRICE_OUT_OF_RANGE");
      const price = l.unitPrice ?? i.price;
      if (BigInt(l.unitDiscount) > BigInt(price)) throw new Fail(400, "INVALID_DISCOUNT");
      return { id: randomUUID(), inventoryItemId: i.id, quantity: l.quantity, itemName: i.name, sku: i.sku, unitPrice: price, unitDiscount: l.unitDiscount, lineTotal: "0", unitCost: null,
        listPrice: service ? i.price : null };
    });
    totals(s); s.version++; receipts.set(body.operationId, { saleId: s.id });
    return { status: 200, body: { result: view(s) } };
  }
  m = p.match(/^\/api\/sales\/([^/]+)\/confirm$/);
  if (method === "POST" && m) {
    const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND");
    const prior = receipts.get(body.operationId);
    if (prior) { if (prior.hash !== hashOf(body)) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { status: 200, body: { result: prior.reply } }; }
    if (s.status !== "DRAFT" || s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    // Services skip the stock check and never move stock; a phone needs its units.
    const picks = new Map((body.units ?? []).map(x => [x.inventoryItemId, x.unitIds]));
    for (const l of s.lines) {
      const i = byId(l.inventoryItemId), kind = productOf(i).kind;
      if (kind === "SERVICE") continue;
      if (i.stock < l.quantity) throw new Fail(409, "STOCK_INSUFFICIENT");
      if (kind === "UNIT" && (picks.get(i.id)?.length ?? 0) !== l.quantity) throw new Fail(409, "UNITS_REQUIRED", { lines: [{ inventoryItemId: i.id, quantity: l.quantity, chosen: picks.get(i.id)?.length ?? 0 }] });
    }
    const incoming = (body.payments ?? []).reduce((t, x) => t + BigInt(x.amount), 0n);
    if (incoming > s.total) throw new Fail(409, "PAYMENT_EXCEEDS_BALANCE");
    if (body.deliverImmediately && incoming < s.total) throw new Fail(409, "SALE_BALANCE_DUE");
    for (const l of s.lines) {
      const i = byId(l.inventoryItemId), kind = productOf(i).kind;
      if (kind === "SERVICE") continue;
      i.stock -= l.quantity;
      if (kind === "UNIT") for (const id of picks.get(i.id)) { const u = units.find(x => x.id === id); u.status = "SOLD"; }
    }
    Object.assign(s, { status: body.deliverImmediately ? "DELIVERED" : "CONFIRMED", confirmedAt: now(), deliveredAt: body.deliverImmediately ? now() : null, paymentMode: "TRACKED", payments: body.payments ?? [], version: s.version + 1 });
    const reply = view(s); receipts.set(body.operationId, { hash: hashOf(body), reply });
    return { status: 200, body: { result: reply } };
  }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { emailVerifiedAt: now(), hasLocalPassword: true } };
  if (p === "/api/receivables/settings") throw new Fail(404, "NOT_FOUND");
  if (p === "/api/dashboard/summary") return { success: true, today: { date: now().slice(0, 10), salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" } };
  if (p === "/api/customers") return { success: true, customers: [], hasMore: false, page: 1 };
  if (p === "/api/inventory/categories") return { result: { categories: categories.map(c => ({ ...c, icon: null, position: 0 })) } };
  if (p === "/api/inventory/products") {
    const category = q.get("categoryId");
    return { result: { products: products.filter(x => !category || x.category.id === category).map(productView), page: 1, pageSize: 24, hasMore: false } };
  }
  if (p === "/api/inventory/search") {
    const raw = q.get("q").trim(), code = raw.replace(/[\s-]/g, ""), term = compact(raw);
    const unit = units.find(u => u.imei1 === code);
    let exact = unit ? { productId: byId(unit.itemId).productId, variantId: unit.itemId, matchedBy: "IMEI", unitId: unit.id, unitStatus: unit.status } : null;
    const hits = new Map();
    for (const i of items) {
      const matchedBy = i.sku === raw.toUpperCase() ? "SKU" : i.barcode === raw ? "BARCODE" : null;
      if (matchedBy && !exact) exact = { productId: i.productId, variantId: i.id, matchedBy };
      if (matchedBy || (unit && unit.itemId === i.id) || compact(`${i.name} ${i.label ?? ""}`).includes(term)) hits.set(i.productId, [...(hits.get(i.productId) ?? []), i]);
    }
    return { result: { exact, products: [...hits].map(([id, vs]) => { const x = products.find(pr => pr.id === id);
      return { id, name: x.name, kind: x.kind, category: x.category, brand: null, imageUrl: x.photo, exact: false, relevance: 1, available: true, variantCount: vs.length, variants: vs.map(searchVariant) }; }) } };
  }
  if (p === "/api/inventory/units/lookup") {
    const code = q.get("q").replace(/[\s-]/g, ""), u = units.find(x => x.imei1 === code);
    if (!u) return { result: { unit: null } };
    const v = byId(u.itemId), pr = productOf(v);
    return { result: { unit: { ...u, note: null, createdAt: now(), matchedBy: "IMEI", saleId: null, warranty: null, variant: { id: v.id, name: v.name, sku: v.sku }, product: { id: pr.id, name: pr.name, kind: pr.kind } } } };
  }
  if (p === "/api/inventory/items") {
    const term = (q.get("q") ?? "").toLowerCase();
    return { success: true, result: { items: items.filter(i => !term || i.name.toLowerCase().includes(term) || i.sku.toLowerCase().includes(term)).map(i => ({ id: i.id, name: i.name, sku: i.sku, stock: i.stock, minimumStock: i.minimumStock,
      dataVersion: 1, stockVersion: 1, kind: productOf(i).kind, commercialTerms: { unitSalePrice: i.price, referenceUnitCost: null, currency: "COP", version: 1 }, imageUrl: productOf(i).photo })), total: items.length, page: 1 } };
  }
  const m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (m) { const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND"); return { result: view(s) }; }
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
    return reply(result.body, result.status);
  } catch (error) {
    if (error instanceof Fail) return reply({ success: false, error: error.code, message: error.code, ...(error.details ? { details: error.details } : {}) }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const text = () => evaluate("document.body.innerText");
    const norm = value => value.replace(/\s+/g, " ");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const ticket = `document.querySelector('aside[aria-label="Ticket de la venta"]')`;
    const inTicket = selector => `${ticket}?.querySelector(${JSON.stringify(selector)})`;
    const byLabel = label => `[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const byText = label => `[...document.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s+/g," ").trim()===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const tap = label => click(byLabel(label), label);
    const press = label => click(byText(label), label);
    const total = () => evaluate(`${inTicket("[data-ticket-total]")}?.textContent.replace(/\\s+/g," ")`);
    const waitTotal = async value => { try { await poll(async () => (await total()) === value); } catch { throw new Error(`Total esperado ${value}, en pantalla ${await total()}`); } };
    const saved = () => waitFor(`${inTicket("[data-draft-state]")}?.dataset.draftState==="saved"`, "borrador guardado");
    const charge = `${inTicket("[data-charge]")}`;
    const key = async (name, code, vk) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk }); };
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.SELL_V2_SCREENSHOTS; if (!folder) return; const { data } = await command("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const overflow = () => evaluate("document.documentElement.scrollWidth > window.innerWidth + 1");
    const cards = () => evaluate(`[...document.querySelectorAll('ul[aria-label="Productos"] > li[data-kind]')].map(c=>c.querySelector('h3')?.textContent.trim())`);
    const search = async value => { if (value) { await fill("#sell-search", value); return; }
      await evaluate(`(()=>{const e=document.querySelector('#sell-search');e.focus();e.select()})()`); await key("Backspace", "Backspace", 8); };
    const scan = async value => { await search(value); await evaluate(`document.querySelector('#sell-search').focus()`); await key("Enter", "Enter", 13); };
    const lastSale = () => [...sales.values()].at(-1);
    const patches = () => mutations.filter(x => x.method === "PATCH");

    // Opening: one card per reference with photo and price range; category chips; a service is never out of stock.
    await viewport(1440);
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas" });
    await waitText("El ticket está vacío"); await waitText("Forro iPhone 13 Pro");
    assert.deepEqual(await cards(), ["Forro iPhone 13 Pro", "Cargador 20W", "iPhone 13 Pro 128 GB", "Cambio de pantalla", "Diagnóstico"], "one card per reference");
    const group = `document.querySelector('[data-product-group="${forro.id}"]')`;
    assert.equal(norm(await evaluate(`${group}.innerText`)).includes("3 diseños · 14 disponibles"), true);
    assert.match(norm(await evaluate(`${group}.innerText`)), /\$ 25\.000 – 35\.000/, "price range");
    assert.equal(await evaluate(`${group}.querySelector('img')?.getAttribute('src')?.startsWith('data:image/svg')`), true, "card photo (imageUrl)");
    assert.equal(await evaluate(`document.querySelector('[data-product="SERV-PANT"] [data-availability]')?.dataset.availability`), "service");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-sell-category]')].map(b=>[b.textContent.trim(),b.getAttribute('aria-pressed')])`),
      [["Todos", "true"], ["Forros", "false"], ["Cargadores", "false"], ["Celulares", "false"], ["Servicios", "false"]]);
    assert.equal(await evaluate(`document.querySelector('#sell-search').placeholder`), "Buscar por modelo, nombre, diseño, código o IMEI");
    assert.deepEqual(mutations, [], "opening writes nothing");
    checks.push("Opening 1440 px: one card per reference with its photo (imageUrl) and price range («$ 25.000 – 35.000», «3 diseños · 14 disponibles»), category chips Todos + the owner's categories, services marked «Servicio» (never Agotado); nothing written");

    // Variants: the chips «diseño · precio · disponible»; one tap adds; sold-out chip disabled.
    await click(`${group}.querySelector('[data-open-variants]')`, "Elegir diseño");
    await waitFor(`document.querySelector('[data-variant-chip="FOR-13P-MAR"]')`, "chips de variantes");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-variant-chip]')].map(c=>c.textContent.replace(/\\s+/g," ").replace(/\\s*·\\s*/g," · ").trim())`),
      ["Mármol negro · $ 35.000 · 2 disponibles", "Carbono · $ 30.000 · 0 disponibles", "Transparente · $ 25.000 · 12 disponibles"]);
    assert.equal(await evaluate(`document.querySelector('[data-variant-chip="FOR-13P-CAR"]').disabled`), true, "sold-out variant");
    assert.equal(await evaluate(`document.querySelector('[data-variant-chip="FOR-13P-MAR"]').getAttribute('aria-label').replace(/\\s+/g," ")`),
      "Agregar Forro iPhone 13 Pro · Mármol negro al ticket, $ 35.000, 2 disponibles", "the chip's name says price and stock");
    await shot("1440-variantes");
    await evaluate(`document.querySelector('[data-variant-chip="FOR-13P-TRA"]').click()`);
    await waitTotal("$ 25.000"); await saved();
    assert.equal(lastSale().lines[0].sku, "FOR-13P-TRA");
    assert.equal(await evaluate(`document.querySelector('[data-ticket-line="FOR-13P-TRA"] img')?.getAttribute('src')`), OWN_PHOTO, "I-8a: the ticket shows the variant's own photo, not the general one");
    // A single-variant reference adds directly.
    await tap("Agregar Cargador 20W al ticket");
    await waitTotal("$ 70.000");
    checks.push("Variants: «Elegir diseño» opens chips «diseño · $ precio · disponibles» (sold out disabled), one tap adds that variant; a reference with one variant adds with its + directly");

    // Categories: Servicios shows only services (GET /inventory/products?categoryId), Todos restores.
    await press("Servicios");
    await waitFor(`document.querySelectorAll('ul[aria-label="Productos"] > li[data-kind]').length===2`, "solo servicios");
    assert.deepEqual(await cards(), ["Cambio de pantalla", "Diagnóstico"]);
    await press("Todos");
    await waitFor(`document.querySelectorAll('ul[aria-label="Productos"] > li[data-kind]').length===5`, "todos");
    checks.push("Category chips filter the grid by GET /inventory/products?categoryId (aria-pressed), «Todos» restores");

    // Search by model with GET /search («13pro» finds «13 Pro»).
    await search("13pro");
    await waitFor(`document.querySelectorAll('ul[aria-label="Productos"] > li[data-kind]').length===2`, "búsqueda por modelo");
    assert.deepEqual(await cards(), ["Forro iPhone 13 Pro", "iPhone 13 Pro 128 GB"]);
    await search("");
    await waitFor(`document.querySelectorAll('ul[aria-label="Productos"] > li[data-kind]').length===5`, "búsqueda vacía");
    checks.push("Search with GET /inventory/search: «13pro» finds the cards of model «13 Pro»");

    // Reader: an exact barcode adds its variant without clicks; an IMEI adds that phone; an unknown code says so.
    await scan("7701234567890");
    await waitText("Agregado: Forro iPhone 13 Pro · Mármol negro.");
    await waitTotal("$ 105.000");
    assert.equal(await evaluate(`document.querySelector('#sell-search').value`), "", "the search is cleared after a scan");
    await scan("CARG-20W");
    await waitText("Agregado: Cargador 20W.");
    await waitTotal("$ 150.000");
    await scan("356789012345678");
    await waitText("IMEI 356789012345678");
    await waitTotal("$ 2.250.000");
    assert.equal(await evaluate(`Boolean(${inTicket('[data-line-unit="356789012345678"]')})`), true, "the phone is in the ticket with its IMEI");
    await scan("356789012345678");
    await waitText("ya está en el ticket");
    await scan("999999");
    await waitText("Ningún producto coincide con ese código.");
    await search("");
    checks.push("Reader: Enter with an exact barcode or SKU adds that variant without clicks (search cleared); an IMEI adds that phone with its IMEI; the same IMEI twice is refused; an unknown code says «Ningún producto coincide con ese código.»");

    // Service: editable price with «Precio de lista $X», any quantity; out-of-range blocked in the browser.
    await tap("Agregar Cambio de pantalla al ticket");
    await waitFor(`${inTicket("[data-service-price]")}`, "precio del servicio");
    assert.ok(norm(await evaluate(`${inTicket("[data-service-price]")}.innerText`)).includes("Precio de lista $ 80.000"));
    await waitTotal("$ 2.330.000"); await saved();
    const priceInput = `aside[aria-label="Ticket de la venta"] [data-service-price] input`;
    await fill(priceInput, "95000");
    await waitTotal("$ 2.345.000"); await saved();
    let service = lastSale().lines.find(l => l.sku === "SERV-PANT");
    assert.deepEqual([service.unitPrice, service.listPrice], ["95000", "80000"], "the server keeps the list price next to the charged one");
    assert.equal(patches().at(-1).body.lines.find(l => l.inventoryItemId === variantOf(pantalla).id).unitPrice, "95000");
    assert.ok(patches().every(x => x.body.lines.every(l => l.unitPrice === undefined || l.inventoryItemId === variantOf(pantalla).id)), "only services send unitPrice");
    await fill(priceInput, "2000000000000");
    await waitFor(`${inTicket('[data-service-price] [role="alert"]')}`, "error de rango");
    assert.ok(norm(await evaluate(`${inTicket('[data-service-price] [role="alert"]')}.textContent`)).includes("no puede pasar de"));
    await fill(priceInput, "95000");
    for (let n = 0; n < 4; n++) await tap("Agregar una unidad de Cambio de pantalla");
    await waitTotal("$ 2.725.000"); await saved();
    service = lastSale().lines.find(l => l.sku === "SERV-PANT");
    assert.equal(service.quantity, 5, "a service sells in any quantity");
    checks.push("Service in the ticket: «Precio cobrado» editable with «Precio de lista $ 80.000»; the PATCH sends unitPrice only for the service and the server keeps listPrice 80000 with unitPrice 95000; more than 1e12 shows an error instead of sending; quantity 5 without a stock cap");

    // Mixed ticket (product, phone, service): pay and deliver; the service moves no stock.
    await shot("1440-ticket-mixto");
    await tap("Agregar pago: Efectivo");
    await waitFor(`${inTicket("[data-payment-status]")}?.textContent.includes("Completo")`, "pago completo");
    await click(charge, "Cobrar y entregar");
    await waitText("Venta entregada · $ 2.725.000");
    const sale = lastSale();
    assert.equal(sale.status, "DELIVERED");
    assert.deepEqual(sale.lines.map(l => [l.sku, l.quantity]).sort(), [["CARG-20W", 2], ["FOR-13P-MAR", 1], ["FOR-13P-TRA", 1], ["IP13P-128", 1], ["SERV-PANT", 5]]);
    assert.deepEqual(mutations.filter(x => x.path.endsWith("/confirm")).at(-1).body.units, [{ inventoryItemId: variantOf(iphone).id, unitIds: [units[0].id] }]);
    assert.equal(units[0].status, "SOLD"); assert.equal(variantOf(pantalla).stock, 0, "a service has no stock");
    assert.equal(byId(items.find(i => i.sku === "FOR-13P-MAR").id).stock, 1);
    await shot("1440-venta-mixta");
    checks.push("Mixed ticket (forro by design, cargador, iPhone by IMEI, service at an edited price): one confirm with the phone's unit; products and the phone lower stock, the service none");

    // Restore a draft with a service: the list price stays as the note and the charged price in the field.
    await press("Nueva venta"); await waitText("El ticket está vacío");
    await tap("Agregar Diagnóstico al ticket"); await saved();
    await fill(priceInput, "15000"); await waitTotal("$ 15.000"); await saved();
    await command("Page.reload", {});
    await waitFor(`${inTicket("[data-service-price] input")}?.value==="15.000"`, "precio cobrado restaurado");
    assert.ok(norm(await evaluate(`${inTicket("[data-service-price]")}.innerText`)).includes("Precio de lista $ 20.000"));
    checks.push("Reload: the draft restores the service with its charged price in the field and «Precio de lista $ 20.000»");

    // 375 px: chips, categories and the ticket sheet with the service fit without horizontal overflow.
    await viewport(375);
    await waitFor(`document.querySelector('[data-sell-categories]')`, "categorías en móvil");
    assert.equal(await overflow(), false, "375 px grid");
    await click(`${group}.querySelector('[data-open-variants]')`, "Elegir diseño 375");
    await waitFor(`document.querySelector('[data-variant-chip="FOR-13P-MAR"]')`, "chips 375");
    assert.equal(await overflow(), false, "375 px chips");
    await shot("375-variantes");
    await evaluate(`document.querySelector('[data-variant-chip="FOR-13P-TRA"]').click()`);
    await scan("356789012345679");
    await waitText("IMEI 356789012345679");
    await search("");
    await waitFor(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Ticket ·')&&b.getClientRects().length)`, "barra del ticket");
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Ticket ·')&&b.getClientRects().length).click()`);
    await waitFor(`[...document.querySelectorAll('[role="dialog"] [data-service-price]')].length`, "hoja del ticket con el servicio");
    assert.equal(await evaluate(`(()=>{const d=document.querySelector('[role="dialog"]');return d.scrollWidth<=d.clientWidth+1})()`), true, "375 px ticket sheet");
    assert.equal(await overflow(), false, "375 px sheet");
    await waitFor(`document.querySelector('[role="dialog"] [data-ticket-total]')?.textContent.replace(/\\s+/g," ")==="$ 2.140.000"`, "total del servidor en la hoja");
    await shot("375-ticket-mixto");
    checks.push("375 px: categories, variant chips and the ticket sheet (service with its list price, product, phone with IMEI) fit without horizontal overflow");

    assert.deepEqual(unknown, [], "no unknown routes");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ success: false, error: error.message, checks }, null, 2));
  process.exitCode = 1;
}
