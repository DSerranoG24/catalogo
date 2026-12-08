import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Vender, V-1 (docs/sales-contract.md 15): real Chromium, real Next proxy, simulated API with the V-1 rules: a product's price is tapped
// to type its final price; the cut needs its reason (quick chips or «Otro» with a text); a final price above the list price is refused;
// below the reference cost the server accepts it with BELOW_COST. Then Historial shows «Con rebaja» and the detail each cut and reason.
// Optional screenshots: PRICE_CUT_SCREENSHOTS=<folder outside the repo>. Run from C:\ (uppercase) like the other browser tests.
const now = () => new Date().toISOString();
const checks = [], mutations = [], unknown = [];
class Fail extends Error { constructor(status, code, details) { super(code); this.status = status; this.code = code; this.details = details; } }
const LABELS = { NEGOTIATION: "Negociación con el cliente", FREQUENT_CUSTOMER: "Cliente frecuente", PRODUCT_DETAIL: "Producto con detalle" };
const products = [], items = [];
function addProduct(name, kind, sku, price, cost, stock) {
  const product = { id: randomUUID(), name, kind, category: null, photo: null };
  products.push(product);
  items.push({ id: randomUUID(), productId: product.id, name, label: null, sku, barcode: null, price, cost, stock, minimumStock: 0, condition: "NEW" });
  return product;
}
addProduct("Estuche de cuero", "QUANTITY", "ESTUCHE", "65000", "50000", 10);
addProduct("Cable USB-C", "QUANTITY", "CABLE", "18000", null, 10);
addProduct("Diagnóstico", "SERVICE", "SERV-DIAG", "20000", null, 0);
const productOf = item => products.find(p => p.id === item.productId);
const byId = id => items.find(i => i.id === id);
const bySku = sku => items.find(i => i.sku === sku);
const sales = new Map(), receipts = new Map();

const variantView = i => ({ id: i.id, productId: i.productId, name: i.name, sku: i.sku, barcode: null, attributes: [], condition: i.condition, warrantyDays: 0, stock: i.stock, damagedStock: 0, atSupplierStock: 0,
  minimumStock: 0, dataVersion: 1, stockVersion: 1, price: i.price, cost: i.cost, termsVersion: 1, imageUrl: null, units: null });
const productView = p => { const vs = items.filter(i => i.productId === p.id).map(variantView);
  return { id: p.id, name: p.name, kind: p.kind, status: "ACTIVE", archivedAt: null, version: 1, brand: null, description: null, category: null, primaryImage: null,
    summary: { variantCount: vs.length, stock: vs.reduce((t, v) => t + v.stock, 0) }, variants: vs }; };

function totals(s) {
  s.subtotal = s.lines.reduce((t, l) => t + BigInt(l.unitPrice) * BigInt(l.quantity), 0n);
  s.discountTotal = s.lines.reduce((t, l) => t + BigInt(l.unitDiscount) * BigInt(l.quantity), 0n);
  s.total = s.subtotal - s.discountTotal;
  for (const l of s.lines) l.lineTotal = ((BigInt(l.unitPrice) - BigInt(l.unitDiscount)) * BigInt(l.quantity)).toString();
}
const paid = s => s.payments.reduce((t, p) => t + BigInt(p.amount), 0n);
const warnings = s => s.lines.filter(l => l.listPrice === null && l.unitCost !== null && BigInt(l.unitPrice) - BigInt(l.unitDiscount) < BigInt(l.unitCost))
  .map(l => ({ code: "BELOW_COST", saleLineId: l.id, inventoryItemId: l.inventoryItemId, unitCost: l.unitCost, finalUnitPrice: (BigInt(l.unitPrice) - BigInt(l.unitDiscount)).toString() }));
const view = s => ({ id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: s.subtotal.toString(), discountTotal: s.discountTotal.toString(), total: s.total.toString(),
  createdAt: s.createdAt, confirmedAt: s.confirmedAt ?? null, deliveredAt: s.deliveredAt ?? null, cancelledAt: null, returnedAt: null, paymentMode: s.paymentMode, paymentDueDate: null, paymentTermDays: null,
  customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null, customerName: null, customerPhone: null, customer: null, sourceOrderId: null,
  lines: s.lines.map(l => ({ ...l, units: [], warranties: [] })), returns: [], warrantyClaims: [], warnings: warnings(s),
  payments: s.paymentMode === "TRACKED" ? { mode: "TRACKED", creditSalesEnabled: false, total: s.total.toString(), returnedValue: "0", effectiveTotal: s.total.toString(), paid: paid(s).toString(),
    balance: (s.total - paid(s)).toString(), refundDue: "0", stage: "PAID", entries: [] } : { mode: "LEGACY" } });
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
    // V-1: unitDiscount or finalUnitPrice (one of the two); a cut on a product needs its reason; never above the list price.
    s.lines = body.lines.map(l => {
      const i = byId(l.inventoryItemId); if (!i) throw new Fail(400, "ITEM_NOT_FOUND");
      const service = productOf(i).kind === "SERVICE";
      if ((l.unitDiscount === undefined) === (l.finalUnitPrice === undefined)) throw new Fail(400, "INVALID_SALE_INPUT");
      if (service && (l.finalUnitPrice !== undefined || l.discountReason !== undefined)) throw new Fail(400, "DISCOUNT_NOT_FOR_SERVICE");
      const price = l.unitPrice ?? i.price;
      if (l.finalUnitPrice !== undefined && BigInt(l.finalUnitPrice) > BigInt(price)) throw new Fail(400, "PRICE_ABOVE_LIST");
      const discount = l.finalUnitPrice !== undefined ? BigInt(price) - BigInt(l.finalUnitPrice) : BigInt(l.unitDiscount);
      const reason = l.discountReason ?? LABELS[l.discountReasonCode];
      if (!service && discount > 0n && !reason) throw new Fail(400, "DISCOUNT_REASON_REQUIRED");
      if (reason !== undefined && (reason.trim().length < 3 || reason.length > 200)) throw new Fail(400, "INVALID_SALE_INPUT");
      return { id: randomUUID(), inventoryItemId: i.id, quantity: l.quantity, itemName: i.name, sku: i.sku, unitPrice: price, unitDiscount: discount.toString(), lineTotal: "0", unitCost: i.cost,
        listPrice: service ? i.price : null, discountReason: discount > 0n && !service ? reason.trim() : null, discountReasonCode: discount > 0n && !service ? l.discountReasonCode ?? null : null };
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
    // C-3: the price saved in the line must still be the price of today.
    if (s.lines.some(l => (l.listPrice ?? l.unitPrice) !== byId(l.inventoryItemId).price)) throw new Fail(409, "PRICE_CHANGED");
    const incoming = (body.payments ?? []).reduce((t, x) => t + BigInt(x.amount), 0n);
    if (body.deliverImmediately && incoming !== s.total) throw new Fail(409, "SALE_BALANCE_DUE");
    for (const l of s.lines) { const i = byId(l.inventoryItemId); if (productOf(i).kind !== "SERVICE") i.stock -= l.quantity; }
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
  if (p === "/api/inventory/categories") return { result: { categories: [] } };
  if (p === "/api/inventory/products") return { result: { products: products.map(productView), page: 1, pageSize: 24, hasMore: false } };
  if (p === "/api/inventory/items") {
    const term = (q.get("q") ?? "").toLowerCase();
    return { success: true, result: { items: items.filter(i => !term || i.name.toLowerCase().includes(term) || i.sku.toLowerCase().includes(term)).map(i => ({ id: i.id, name: i.name, sku: i.sku, stock: i.stock, minimumStock: 0,
      dataVersion: 1, stockVersion: 1, kind: productOf(i).kind, commercialTerms: { unitSalePrice: i.price, referenceUnitCost: i.cost, currency: "COP", version: 1 }, imageUrl: null })), total: items.length, page: 1 } };
  }
  if (p === "/api/sales") return { result: [...sales.values()].reverse().map(view) };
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
    const norm = value => String(value ?? "").replace(/\s+/g, " ").trim();
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    let root = `document.querySelector('aside[aria-label="Ticket de la venta"]')`;
    const inTicket = selector => `${root}?.querySelector(${JSON.stringify(selector)})`;
    const lineOf = sku => `${root}?.querySelector('[data-ticket-line="${sku}"]')`;
    const inLine = (sku, selector) => `${lineOf(sku)}?.querySelector(${JSON.stringify(selector)})`;
    const byLabel = label => `[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const tap = label => click(byLabel(label), label);
    const total = () => evaluate(`${inTicket("[data-ticket-total]")}?.textContent.replace(/\\s+/g," ")`);
    const waitTotal = async value => { try { await poll(async () => (await total()) === value); } catch { throw new Error(`Total esperado ${value}, en pantalla ${await total()}`); } };
    const saved = () => waitFor(`${inTicket("[data-draft-state]")}?.dataset.draftState==="saved"`, "borrador guardado");
    const lineText = async (sku, selector) => norm(await evaluate(`${inLine(sku, selector)}?.innerText`));
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.PRICE_CUT_SCREENSHOTS; if (!folder) return; const { data } = await command("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const overflow = () => evaluate("document.documentElement.scrollWidth > window.innerWidth + 1");
    const lastSale = () => [...sales.values()].at(-1);
    const patches = () => mutations.filter(x => x.method === "PATCH");
    const openPrice = async sku => { await click(inLine(sku, "[data-price-button]"), `precio de ${sku}`); await waitFor(inLine(sku, "[data-price-editor]"), `editor de ${sku}`); };
    const chip = (sku, code) => click(inLine(sku, `[data-reason-chip="${code}"]`), `motivo ${code}`);
    const apply = sku => click(inLine(sku, "[data-cut-apply]"), "Aplicar");
    const editorAlert = async sku => norm(await evaluate(`${inLine(sku, '[data-price-editor] [role="alert"]')}?.textContent`));
    const ticketScope = () => root.includes('role="dialog"') ? '[role="dialog"]' : 'aside[aria-label="Ticket de la venta"]';
    const final = (sku, value) => fill(`${ticketScope()} [data-ticket-line="${sku}"] [data-price-editor] input`, value);
    const other = (sku, value) => fill(`${ticketScope()} [data-ticket-line="${sku}"] [data-price-editor] textarea`, value);

    // Opening: the product's price is a button; there is no «Descuento por unidad» any more.
    await viewport(1440);
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas" });
    await waitText("El ticket está vacío"); await waitText("Estuche de cuero");
    await tap("Agregar Estuche de cuero al ticket");
    await waitTotal("$ 65.000"); await saved();
    assert.equal(norm(await evaluate(`${inLine("ESTUCHE", "[data-price-button]")}?.textContent`)), "$ 65.000 c/u");
    assert.equal((await text()).includes("Descuento por unidad"), false, "one way only: the old discount field is gone");
    assert.equal(patches().at(-1).body.lines[0].unitDiscount, "0", "a line without a cut still sends unitDiscount 0, as the published API expects");

    // Quick reason: «Precio final» 60.000 with the list price as reference; «Aplicar» without a reason is refused in the browser.
    await openPrice("ESTUCHE");
    const editor = norm(await evaluate(`${inLine("ESTUCHE", "[data-price-editor]")}.innerText`));
    assert.ok(editor.includes("Precio final (c/u)") && editor.includes("Precio de lista $ 65.000"), editor);
    await final("ESTUCHE", "60000");
    await waitFor(inLine("ESTUCHE", "[data-cut-preview]"), "vista previa de la rebaja");
    assert.equal(await lineText("ESTUCHE", "[data-cut-preview]"), "$ 65.000 → $ 60.000 · rebaja $ 5.000");
    assert.deepEqual(await evaluate(`[...${lineOf("ESTUCHE")}.querySelectorAll('[data-reason-chip]')].map(b=>b.textContent.trim())`), ["Negociación con el cliente", "Cliente frecuente", "Producto con detalle", "Otro"]);
    const before = patches().length;
    await apply("ESTUCHE");
    await waitFor(inLine("ESTUCHE", '[data-price-editor] [role="alert"]'), "motivo obligatorio");
    assert.equal(await editorAlert("ESTUCHE"), "Elige el motivo de la rebaja.");
    assert.equal(patches().length, before, "nothing is sent without a reason");
    await shot("1440-editor-rebaja");
    await chip("ESTUCHE", "NEGOTIATION");
    assert.equal(await evaluate(`${inLine("ESTUCHE", '[data-reason-chip="NEGOTIATION"]')}.getAttribute('aria-pressed')`), "true");
    await apply("ESTUCHE");
    await waitTotal("$ 60.000"); await saved();
    assert.equal(await lineText("ESTUCHE", "[data-line-cut]"), "$ 65.000 → $ 60.000 · rebaja $ 5.000");
    assert.equal(await lineText("ESTUCHE", "[data-line-reason]"), "Motivo: Negociación con el cliente");
    assert.deepEqual(patches().at(-1).body.lines[0], { inventoryItemId: bySku("ESTUCHE").id, quantity: 1, finalUnitPrice: "60000", discountReason: "Negociación con el cliente", discountReasonCode: "NEGOTIATION" });
    assert.deepEqual([lastSale().lines[0].unitPrice, lastSale().lines[0].unitDiscount], ["65000", "5000"], "the server turns the final price into the cut");
    assert.equal(norm(await evaluate(`${inTicket("[data-ticket-discount]")}?.textContent`)), "Subtotal $ 65.000 · Rebajas $ 5.000");
    checks.push("Quick reason 1440 px: tapping «$ 65.000 c/u» opens «Precio final (c/u)» with «Precio de lista $ 65.000»; 60.000 previews «$ 65.000 → $ 60.000 · rebaja $ 5.000»; «Aplicar» without a reason says «Elige el motivo de la rebaja.» and sends nothing; with «Negociación con el cliente» the PATCH sends finalUnitPrice 60000 and the reason, the server saves unitDiscount 5000, the line reads the cut and «Motivo: …», the total and «Rebajas» are the server's; «Descuento por unidad» is gone");

    // «Otro»: a typed reason of 3 to 200 characters.
    await tap("Agregar Cable USB-C al ticket");
    await waitTotal("$ 78.000"); await saved();
    await openPrice("CABLE");
    await final("CABLE", "15000");
    await chip("CABLE", "OTHER");
    await waitFor(inLine("CABLE", "[data-price-editor] textarea"), "texto de «Otro»");
    await other("CABLE", "ab");
    await apply("CABLE");
    await waitFor(inLine("CABLE", '[data-price-editor] [role="alert"]'), "motivo corto");
    assert.equal(await editorAlert("CABLE"), "Escribe el motivo de la rebaja (de 3 a 200 caracteres).");
    await other("CABLE", "Le faltaba la caja");
    await apply("CABLE");
    await waitTotal("$ 75.000"); await saved();
    assert.equal(await lineText("CABLE", "[data-line-reason]"), "Motivo: Le faltaba la caja");
    assert.deepEqual([lastSale().lines.find(l => l.sku === "CABLE").discountReason, lastSale().lines.find(l => l.sku === "CABLE").discountReasonCode], ["Le faltaba la caja", "OTHER"]);
    checks.push("«Otro» opens a text: «ab» says «de 3 a 200 caracteres»; «Le faltaba la caja» is saved with OTHER and shown under the line");

    // Above the list price: refused in the browser, nothing sent.
    await openPrice("ESTUCHE");
    const sent = patches().length;
    await final("ESTUCHE", "70000");
    await apply("ESTUCHE");
    await waitFor(inLine("ESTUCHE", '[data-price-editor] [role="alert"]'), "precio sobre la lista");
    assert.match(await editorAlert("ESTUCHE"), /no puede ser mayor que el de lista \(\$ 65\.000\)/);
    assert.equal(patches().length, sent);
    checks.push("A final price above the list price (70.000 > 65.000) is refused in the editor; nothing is sent (the server also answers PRICE_ABOVE_LIST)");

    // Below cost: the orange notice while typing (the cost the server returned) and, once saved, the server's BELOW_COST; it never blocks.
    await final("ESTUCHE", "45000");
    await waitFor(inLine("ESTUCHE", '[data-below-cost="preview"]'), "aviso de costo en el editor");
    assert.equal(await lineText("ESTUCHE", '[data-below-cost="preview"]'), "Por debajo del costo ($ 50.000)");
    await apply("ESTUCHE");
    await waitTotal("$ 60.000"); await saved();
    await waitFor(inLine("ESTUCHE", '[data-below-cost="saved"]'), "aviso de costo del servidor");
    assert.equal(await lineText("ESTUCHE", '[data-below-cost="saved"]'), "Por debajo del costo ($ 50.000)");
    assert.equal(await evaluate(`getComputedStyle(${inLine("ESTUCHE", '[data-below-cost="saved"]')}).color`), "rgb(185, 56, 21)", "orange");
    assert.equal(await lineText("ESTUCHE", "[data-line-reason]"), "Motivo: Negociación con el cliente", "the reason stays");
    assert.equal(await evaluate(`Boolean(${inLine("CABLE", "[data-below-cost]")})`), false, "a product without a cost has no notice");
    assert.equal(await evaluate(`${inTicket("[data-charge]")}.disabled`), true, "only payments block charging");
    await shot("1440-ticket-rebaja");
    checks.push("Below cost: 45.000 shows «Por debajo del costo ($ 50.000)» in orange while typing and, once saved, from the server's BELOW_COST; the reason stays; it does not block");

    // Reload: the draft comes back with its cuts and reasons, already in sync (no new PATCH).
    const beforeReload = patches().length;
    await command("Page.reload", {});
    await waitFor(`${inLine("ESTUCHE", "[data-line-reason]")}`, "rebaja restaurada");
    await saved();
    assert.equal(await lineText("ESTUCHE", "[data-line-cut]"), "$ 65.000 → $ 45.000 · rebaja $ 20.000");
    assert.equal(await lineText("CABLE", "[data-line-reason]"), "Motivo: Le faltaba la caja");
    await waitTotal("$ 60.000");
    assert.equal(patches().length, beforeReload, "the restored ticket is in sync");
    checks.push("Reload: the draft restores each cut and reason, in sync with the server (no new PATCH)");

    // Charge and deliver, then Historial: «Con rebaja» and the detail with each cut and reason.
    await tap("Agregar pago: Efectivo");
    await waitFor(`${inTicket("[data-payment-status]")}?.textContent.includes("Completo")`, "pago completo");
    await click(inTicket("[data-charge]"), "Cobrar y entregar");
    await waitText("Venta entregada · $ 60.000");
    const sold = lastSale();
    await command("Page.navigate", { url: `http://localhost:4338/dashboard/ventas/historial` });
    await waitFor(`document.querySelector('[data-sale-row="${sold.id}"] [data-row-cut]')`, "«Con rebaja» en Historial");
    assert.equal(norm(await evaluate(`document.querySelector('[data-sale-row="${sold.id}"] [data-row-cut]').textContent`)), "Con rebaja");
    await click(`document.querySelector('[data-sale-row="${sold.id}"]')`, "venta");
    await waitFor(`document.querySelector('[data-detail-panel] [data-detail-cut]')`, "detalle con la rebaja");
    const detail = await evaluate(`[...document.querySelectorAll('[data-detail-panel] [data-detail-line]')].map(l=>[l.dataset.detailLine,l.querySelector('[data-detail-cut]')?.textContent.replace(/\\s+/g," "),l.querySelector('[data-detail-reason]')?.textContent])`);
    assert.deepEqual(detail.map(([sku, cut, reason]) => [sku, norm(cut), reason]).sort(), [
      ["CABLE", "$ 18.000 → $ 15.000 · rebaja $ 3.000", "Motivo: Le faltaba la caja"],
      ["ESTUCHE", "$ 65.000 → $ 45.000 · rebaja $ 20.000", "Motivo: Negociación con el cliente"]]);
    await shot("1440-historial-rebaja");
    checks.push("Charged and delivered; Historial marks the sale «Con rebaja» and its detail shows per line «$ 65.000 → $ 45.000 · rebaja $ 20.000 · Motivo: Negociación con el cliente» and «$ 18.000 → $ 15.000 · rebaja $ 3.000 · Motivo: Le faltaba la caja»");

    // C-3: an offer starts with the ticket open. The charge stops, «Actualizar precios» saves the same lines again and the sale goes on.
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas" });
    await waitText("Estuche de cuero");
    await tap("Agregar Estuche de cuero al ticket");
    await waitTotal("$ 65.000"); await saved();
    await tap("Agregar pago: Efectivo");
    await waitFor(`${inTicket("[data-payment-status]")}?.textContent.includes("Completo")`, "pago completo");
    bySku("ESTUCHE").price = "55000";
    await click(inTicket("[data-charge]"), "Cobrar y entregar");
    await waitText("El precio de un artículo cambió");
    const beforeRefresh = patches().length;
    await click(`[...${root}.querySelectorAll('button')].find(b=>b.textContent==='Actualizar precios')`, "Actualizar precios");
    await waitTotal("$ 55.000"); await saved();
    assert.equal(patches().length, beforeRefresh + 1, "the same lines are saved once more");
    assert.equal(norm(await evaluate(`${inLine("ESTUCHE", "[data-price-button]")}?.textContent`)), "$ 55.000 c/u", "the line shows the price of today");
    assert.equal((await text()).includes("El precio de un artículo cambió"), false);
    await openPrice("ESTUCHE");
    assert.ok(norm(await evaluate(`${inLine("ESTUCHE", "[data-price-editor]")}.innerText`)).includes("Precio de lista $ 55.000"), "a cut is measured against it");
    await click(inLine("ESTUCHE", "[data-price-button]"), "cerrar el editor");
    await evaluate(`[...${root}.querySelectorAll('button')].find(b=>/^Quitar pago/.test(b.getAttribute('aria-label')??''))?.click()`);
    await tap("Agregar pago: Efectivo");
    await waitFor(`${inTicket("[data-payment-status]")}?.textContent.includes("Completo")`, "pago completo del precio nuevo");
    await click(inTicket("[data-charge]"), "Cobrar y entregar");
    await waitText("Venta entregada · $ 55.000");
    bySku("ESTUCHE").price = "65000";
    checks.push("PRICE_CHANGED: «Actualizar precios» saves the same ticket again, shows $ 55.000 in the line and the total, and the sale is charged");

    // 375 px: the ticket sheet, the editor with its chips and the cut fit without horizontal overflow.
    await viewport(375);
    await command("Page.navigate", { url: "http://localhost:4338/dashboard/ventas" });
    await waitText("Estuche de cuero");
    await tap("Agregar Estuche de cuero al ticket");
    await waitFor(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Ticket ·')&&b.getClientRects().length)`, "barra del ticket");
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Ticket ·')&&b.getClientRects().length).click()`);
    root = `document.querySelector('[role="dialog"]')`;
    await waitFor(inLine("ESTUCHE", "[data-price-button]"), "precio en la hoja");
    await saved();
    await openPrice("ESTUCHE");
    await final("ESTUCHE", "48000");
    await chip("ESTUCHE", "FREQUENT_CUSTOMER");
    await waitFor(inLine("ESTUCHE", '[data-below-cost="preview"]'), "aviso de costo 375");
    assert.equal(await evaluate(`(()=>{const d=document.querySelector('[role="dialog"]');return d.scrollWidth<=d.clientWidth+1})()`), true, "375 px editor");
    assert.equal(await overflow(), false, "375 px page");
    await shot("375-editor-rebaja");
    await apply("ESTUCHE");
    await waitTotal("$ 48.000"); await saved();
    assert.equal(await lineText("ESTUCHE", "[data-line-cut]"), "$ 65.000 → $ 48.000 · rebaja $ 17.000");
    assert.equal(await lineText("ESTUCHE", "[data-line-reason]"), "Motivo: Cliente frecuente");
    await waitFor(inLine("ESTUCHE", '[data-below-cost="saved"]'), "aviso de costo guardado 375");
    assert.equal(await evaluate(`(()=>{const d=document.querySelector('[role="dialog"]');return d.scrollWidth<=d.clientWidth+1})()`), true, "375 px ticket");
    assert.equal(await overflow(), false, "375 px sheet");
    await shot("375-ticket-rebaja");
    checks.push("375 px: in the ticket sheet the price opens the editor with its chips and the cost notice; «Cliente frecuente» at 48.000 is saved and shown; no horizontal overflow");

    assert.deepEqual(unknown, [], "no unknown routes");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ success: false, error: error.message, checks }, null, 2));
  process.exitCode = 1;
}
