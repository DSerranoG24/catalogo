import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Inventario v2, I-6 (docs/inventory-v2-contract.md 9.7): sold warranties and claims in real Chromium and the real Next proxy, against a
// simulated API with the rules of I-6: the sale detail with «En garantía hasta…», «Garantía vencida» and «Sin garantía» per line and per
// phone; «Reclamo de garantía» in warranty and out of warranty (explicit confirmation and reason); the exchange of a phone (selector of
// the new one, which keeps the end), the exchange of a line by quantity and without stock; the refusal with its reason and closing;
// «Con reclamo abierto» in Historial; a sold phone found by IMEI in Inventario with its sale and warranty; 375 px.
// Optional screenshots: WARRANTY_SCREENSHOTS=<folder outside the repo>.
const checks = [], mutations = [], unknown = [];
class Fail extends Error { constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; } }
let clock = Date.parse("2026-12-04T15:00:00.000Z");
const now = () => new Date(clock += 1000).toISOString();
const bogota = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
const today = bogota.format(new Date());
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ddmmyyyy = day => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

// ---- Inventory ----
const productP = { id: randomUUID(), name: "iPhone 13", kind: "UNIT" }, cargadorP = { id: randomUUID(), name: "Cargador 20 W", kind: "QUANTITY" };
const iphone = { id: randomUUID(), productId: productP.id, name: "iPhone 13", sku: "IP13", stock: 2, damagedStock: 0 };
const cargador = { id: randomUUID(), productId: cargadorP.id, name: "Cargador 20 W", sku: "CRG-20W", stock: 1, damagedStock: 0 };
const forro = { id: randomUUID(), productId: randomUUID(), name: "Forro", sku: "FORRO", stock: 0, damagedStock: 0 };
const vidrio = { id: randomUUID(), productId: randomUUID(), name: "Vidrio templado", sku: "VID", stock: 0, damagedStock: 0 };
const items = [iphone, cargador, forro, vidrio];
const unit = imei1 => ({ id: randomUUID(), itemId: iphone.id, imei1, imei2: null, serial: null, condition: "NEW", purchaseCost: null, note: null, status: "AVAILABLE", version: 1, createdAt: now() });
const P1 = { ...unit("356938035643809"), status: "SOLD" }, P2 = unit("356938035643817"), P3 = unit("356938035643825");
const units = [P1, P2, P3];

// ---- Sales ----
const line = (item, quantity, price, lineUnits = [], warranties = []) => ({ id: randomUUID(), inventoryItemId: item.id, quantity, itemName: item.name, sku: item.sku, unitPrice: String(price), unitDiscount: "0", lineTotal: String(price * quantity), unitCost: null,
  units: lineUnits.map(u => ({ unitId: u.id, imei1: u.imei1, imei2: null, serial: null, releasedAt: null, releaseKind: null, returnId: null })), warranties });
const warranty = (unitId, days, startsOn = today) => ({ unitId, days, startsOn: `${startsOn}T00:00:00.000Z`, endsOn: `${addDays(startsOn, days)}T00:00:00.000Z`, claimId: null });
const sales = new Map();
const addSale = lines => { const total = lines.reduce((t, l) => t + BigInt(l.lineTotal), 0n); const s = { id: randomUUID(), status: "DELIVERED", version: 2, lines, returns: [], total, createdAt: now(), claims: [] }; sales.set(s.id, s); return s; };
const sale = addSale([line(iphone, 1, 2500000, [P1], [warranty(P1.id, 180)]), line(cargador, 2, 45000, [], [warranty(null, 90)]), line(forro, 1, 20000)]);
const oldSale = addSale([line(vidrio, 1, 15000, [], [warranty(null, 30, addDays(today, -40))])]);
const [phoneLine] = sale.lines;
const saleView = s => ({ id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: s.total.toString(), discountTotal: "0", total: s.total.toString(), createdAt: s.createdAt, confirmedAt: s.createdAt,
  deliveredAt: s.createdAt, cancelledAt: null, returnedAt: null, paymentMode: "TRACKED", paymentDueDate: null, customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null,
  customerName: null, customerPhone: null, sourceOrderId: null, customer: null, lines: s.lines.map(l => ({ ...l, units: l.units.map(u => ({ ...u })), warranties: l.warranties.map(w => ({ ...w })) })), returns: [],
  payments: { mode: "TRACKED", creditSalesEnabled: false, total: s.total.toString(), returnedValue: "0", effectiveTotal: s.total.toString(), paid: s.total.toString(), balance: "0", refundDue: "0", stage: "PAID", entries: [], customerCredit: null },
  warrantyClaims: s.claims.map(c => ({ ...c, events: c.events.map(e => ({ ...e })) })) });
const receipts = new Map();
const once = (body, work) => { const hash = JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId"))); const prior = receipts.get(body.operationId);
  if (prior) { if (prior.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return prior.reply; } const reply = work(); receipts.set(body.operationId, { hash, reply }); return reply; };
const step = (c, action, to, reason) => { c.events.push({ version: c.version + 1, action, fromStatus: c.status, toStatus: to, reason, createdAt: now() }); c.status = to; c.version++; };

function mutate(method, p, body) {
  let m;
  if (method === "POST" && (m = p.match(/^\/api\/sales\/([^/]+)\/claims$/))) return once(body, () => {
    const s = sales.get(m[1]); const l = s.lines.find(x => x.id === body.saleLineId); if (!l) throw new Fail(404, "CLAIM_LINE_NOT_FOUND");
    if (l.units.some(u => !u.releasedAt) && !body.unitId) throw new Fail(400, "CLAIM_UNIT_REQUIRED");
    const w = l.warranties.filter(x => (x.unitId ?? null) === (body.unitId ?? null)).at(-1);
    const covered = w && w.endsOn.slice(0, 10) >= today;
    if (!covered && !(body.confirmOutOfWarranty && body.outOfWarrantyReason)) throw new Fail(409, "OUT_OF_WARRANTY_CONFIRMATION_REQUIRED", { endsOn: w ? w.endsOn.slice(0, 10) : null });
    if (s.claims.some(c => c.saleLineId === l.id && (c.unitId ?? null) === (body.unitId ?? null) && c.status === "OPEN")) throw new Fail(409, "CLAIM_ALREADY_OPEN");
    const c = { id: randomUUID(), saleId: s.id, saleLineId: l.id, itemId: l.inventoryItemId, unitId: body.unitId ?? null, warrantyId: null, customerReason: body.customerReason, outOfWarranty: !covered,
      outOfWarrantyReason: covered ? null : body.outOfWarrantyReason, status: "OPEN", resolutionReason: null, replacementUnitId: null, version: 1, resolvedAt: null, closedAt: null, createdAt: now(),
      events: [{ version: 1, action: "OPENED", fromStatus: null, toStatus: "OPEN", reason: body.customerReason, createdAt: now() }] };
    s.claims.push(c); return { result: { result: { claim: c }, idempotent: false } };
  });
  if (method === "POST" && (m = p.match(/^\/api\/sales\/([^/]+)\/claims\/([^/]+)\/(exchange|reject|close)$/))) return once(body, () => {
    const s = sales.get(m[1]), c = s.claims.find(x => x.id === m[2]); if (!c) throw new Fail(404, "CLAIM_NOT_FOUND");
    if (c.version !== body.expectedVersion) throw new Fail(409, "CLAIM_VERSION_CONFLICT");
    const l = s.lines.find(x => x.id === c.saleLineId), item = items.find(x => x.id === c.itemId);
    if (m[3] === "exchange") {
      if (c.status !== "OPEN") throw new Fail(409, "CLAIM_NOT_OPEN");
      if (c.unitId && !body.replacementUnitId) throw new Fail(400, "REPLACEMENT_UNIT_REQUIRED");
      if (item.stock < 1) throw new Fail(409, "EXCHANGE_NO_STOCK", { stock: 0 });
      item.stock--; item.damagedStock++;
      if (c.unitId) { const old = units.find(u => u.id === c.unitId), given = units.find(u => u.id === body.replacementUnitId);
        if (given.status !== "AVAILABLE") throw new Fail(409, "REPLACEMENT_UNIT_NOT_AVAILABLE");
        old.status = "DAMAGED"; given.status = "SOLD"; const row = l.units.find(u => u.unitId === old.id); Object.assign(row, { releasedAt: now(), releaseKind: "WARRANTY_EXCHANGED" });
        l.units.push({ unitId: given.id, imei1: given.imei1, imei2: null, serial: null, releasedAt: null, releaseKind: null, returnId: null });
        const original = l.warranties.find(w => w.unitId === old.id); l.warranties.push({ ...original, unitId: given.id, claimId: c.id }); c.replacementUnitId = given.id; }
      step(c, "EXCHANGED", "EXCHANGED", "Cambio por garantía"); c.resolvedAt = now();
    } else if (m[3] === "reject") { if (c.status !== "OPEN") throw new Fail(409, "CLAIM_NOT_OPEN"); assert.ok(body.reason.trim().length >= 3); c.resolutionReason = body.reason; step(c, "REJECTED", "REJECTED", body.reason); c.resolvedAt = now(); }
    else { if (!["EXCHANGED", "REJECTED"].includes(c.status)) throw new Fail(409, "CLAIM_NOT_RESOLVED"); step(c, "CLOSED", "CLOSED", "Reclamo cerrado"); c.closedAt = now(); }
    return { result: { result: { claim: c }, idempotent: false } };
  });
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: now(), hasLocalPassword: true } };
  { const ficha = p.match(/^\/api\/inventory\/variants\/([^/]+)\/suppliers$/); if (ficha) return { result: { itemId: ficha[1], suppliers: [] } }; } // «A quién le compro esto» (F2c-3): no purchases here
  if (p === "/api/catalogs") return { catalogs: [] };
  if (p === "/api/customers") return { success: true, customers: [], hasMore: false, page: 1 };
  if (p === "/api/receivables/settings") throw new Fail(404, "NOT_FOUND");
  if (p === "/api/sales") { const open = q.get("claim") === "open"; return { result: [...sales.values()].filter(s => !open || s.claims.some(c => c.status === "OPEN")).map(saleView) }; }
  let m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (m) { const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND"); return { result: saleView(s) }; }
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/units$/))) { const v = items.find(x => x.id === m[1]);
    const rows = units.filter(u => u.itemId === v.id && (!q.get("status") || u.status === q.get("status")));
    return { result: { variant: { id: v.id, name: v.name, sku: v.sku, productId: v.productId, kind: "UNIT" }, counts: {}, units: rows.map(u => ({ ...u, saleId: null })), page: 1, pageSize: 50, hasMore: false } }; }
  // Inventario: the search by IMEI of a sold phone.
  if (p === "/api/inventory/summary") return { result: { products: 2, variants: 2, valueAtCost: "0", valueAtPrice: "0", withoutCost: 0, withoutPrice: 0, lowStock: 0, outOfStock: 0 } };
  if (p === "/api/inventory/categories") return { result: { categories: [] } };
  const variantView = v => ({ id: v.id, productId: v.productId, name: v.name, sku: v.sku, barcode: null, attributes: [], condition: "NEW", warrantyDays: 180, stock: v.stock, damagedStock: v.damagedStock, atSupplierStock: 0,
    minimumStock: 0, dataVersion: 1, stockVersion: 1, price: "2500000", cost: null, termsVersion: 1, imageUrl: null, units: { available: units.filter(u => u.status === "AVAILABLE").length, reserved: 0, sold: units.filter(u => u.status === "SOLD").length, damaged: units.filter(u => u.status === "DAMAGED").length, inRepair: 0, atSupplier: 0, writtenOff: 0 } });
  const productView = () => ({ id: productP.id, name: productP.name, kind: "UNIT", status: "ACTIVE", archivedAt: null, version: 1, brand: null, description: null, category: null, primaryImage: null,
    summary: { variantCount: 1, stock: iphone.stock, damagedStock: 0, atSupplierStock: 0, minPrice: "2500000", maxPrice: "2500000", withoutPrice: 0, reservedUnits: 0 }, variants: [variantView(iphone)] });
  if (p === "/api/inventory/products") return { result: { products: [productView()], page: 1, pageSize: 24, hasMore: false } };
  if (p === `/api/inventory/products/${productP.id}`) return { result: { product: productView(), compatibleModels: [] } };
  if (p === "/api/inventory/search") { const u = units.find(x => x.imei1 === q.get("q").trim()); return { result: { exact: u ? { productId: productP.id, variantId: iphone.id, matchedBy: "IMEI", unitId: u.id, unitStatus: u.status } : null, products: [] } }; }
  if (p === "/api/inventory/units/lookup") { const u = units.find(x => x.imei1 === q.get("q").trim()); if (!u) return { result: { unit: null } };
    const w = phoneLine.warranties.filter(x => x.unitId === u.id).at(-1);
    return { result: { unit: { ...u, updatedAt: u.createdAt, matchedBy: "IMEI", saleId: u.status === "SOLD" ? sale.id : null, variant: { id: iphone.id, name: iphone.name, sku: iphone.sku }, product: { id: productP.id, name: productP.name, kind: "UNIT" },
      warranty: w ? { saleId: sale.id, days: 180, startsOn: w.startsOn.slice(0, 10), endsOn: w.endsOn.slice(0, 10), inWarranty: w.endsOn.slice(0, 10) >= today, today } : null } } }; }
  if ((m = p.match(/^\/api\/inventory\/units\/([^/]+)$/))) { const u = units.find(x => x.id === m[1]); return { result: { unit: { ...u, variant: { id: iphone.id, name: iphone.name, sku: iphone.sku }, product: { id: productP.id, name: productP.name, kind: "UNIT" }, events: [{ version: 1, action: "RECEIVED", fromStatus: null, toStatus: "AVAILABLE", reason: "Compra", saleId: null, createdAt: now() }], sales: [] } } }; }
  if (p.match(/^\/api\/inventory\/items\/[^/]+\/movements$/)) return { success: true, result: { movements: [], total: 0, page: 1 } };
  if (p.match(/^\/api\/inventory\/items\/[^/]+\/images$/)) return { success: true, result: [] };
  if ((m = p.match(/^\/api\/inventory\/items\/([^/]+)\/compatibilities$/))) return { success: true, source: { kind: "INVENTORY_ITEM", id: m[1] }, set: null, compatibilities: [], page: 1, pageSize: 25, hasMore: false };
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
    const result = mutate(req.method, url.pathname, body);
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({ success: true }); }
    return reply(result);
  } catch (error) {
    if (error instanceof Fail) return reply({ error: error.code, message: error.code, ...error.details }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll }) => {
    const text = () => evaluate("document.body.innerText.replace(/\\s+/g,' ')");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const setValue = async (selector, value) => evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length)??document.querySelector(${JSON.stringify(selector)});const proto=i.tagName==='TEXTAREA'?HTMLTextAreaElement:i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.WARRANTY_SCREENSHOTS; if (!folder) return; await new Promise(r => setTimeout(r, 300)); const { data } = await command("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const go = url => command("Page.navigate", { url: `http://localhost:4338${url}` });
    const detail = id => `document.querySelector('[data-sale-detail="${id}"]')`;
    const claimsBox = id => `${detail(id)}?.querySelector('[data-warranty-claims]')`;
    const dialog = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
    const last = suffix => mutations.filter(m => m.path.endsWith(suffix)).at(-1);
    const noOverflow = async label => assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `no horizontal overflow: ${label}`);
    const noRawCodes = async () => { const page = await text(); for (const code of ["OUT_OF_WARRANTY", "CLAIM_", "EXCHANGE_NO_STOCK", "REPLACEMENT_UNIT"]) assert.ok(!page.includes(code), `raw ${code}`); };
    const target = async (label) => { const value = await evaluate(`[...document.querySelectorAll('#claim-target option')].find(o=>o.textContent.startsWith(${JSON.stringify(label)}))?.value`); assert.ok(value, label); await setValue("#claim-target", value); };

    // 1. The detail with its warranties.
    await viewport(1440);
    await go(`/dashboard/ventas/historial?venta=${sale.id}`);
    await waitFor(`${detail(sale.id)}?.querySelector('[data-unit-warranty]')`, "garantía por equipo");
    const lines = await evaluate(`${detail(sale.id)}.innerText.replace(/\\s+/g," ")`);
    for (const part of [`En garantía hasta ${ddmmyyyy(addDays(today, 180))}`, `En garantía hasta ${ddmmyyyy(addDays(today, 90))}`, "Sin garantía", "Sin reclamos de garantía.", "Reclamo de garantía"]) assert.ok(lines.includes(part), `${part} in the detail`);
    assert.equal(await evaluate(`${claimsBox(sale.id)}.querySelector('h3').textContent`), "Garantía y reclamos");
    assert.ok(!lines.includes("servicio técnico"), "«Enviar a servicio técnico» hidden until F4");
    checks.push("Detail: «En garantía hasta dd/mm/aaaa» per phone and per line by quantity, «Sin garantía» with 0 days, «Garantía y reclamos» with «Reclamo de garantía»; «Enviar a servicio técnico» hidden");

    // 2. A claim in warranty on the phone; then exchange it choosing the new phone.
    await click(`${claimsBox(sale.id)}.querySelector('[data-open-claim]')`, "Reclamo de garantía");
    await target("iPhone 13 · IMEI");
    await waitText(`En garantía hasta ${ddmmyyyy(addDays(today, 180))}`);
    await setValue("#claim-reason", "No carga");
    await shot("1440-reclamo-abrir");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim-submit]')`, "Abrir reclamo");
    await waitText("Reclamo de garantía abierto.");
    assert.deepEqual(last("/claims").body, { ...last("/claims").body, saleLineId: phoneLine.id, unitId: P1.id, customerReason: "No carga" });
    assert.equal("confirmOutOfWarranty" in last("/claims").body, false);
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim="OPEN"] [data-claim-exchange]')`, "Cambiar por otro igual");
    await waitFor(`${dialog}?.querySelector('[data-pick="${P2.imei1}"]')`, "selector del equipo nuevo");
    await evaluate(`${dialog}.querySelector('[data-pick="${P2.imei1}"] input').click()`);
    await click(`${dialog}.querySelector('[data-picker-confirm]')`, "Usar estos equipos");
    await waitText("Cambio registrado: lo devuelto quedó en averiados y se entregó otro igual sin cobrar.");
    assert.equal(last("/exchange").body.replacementUnitId, P2.id);
    await waitFor(`${detail(sale.id)}.querySelector('[data-line-imei="${P1.imei1}"]')?.textContent.includes("cambiado por garantía")`, "el equipo devuelto sale de la línea");
    await waitFor(`${detail(sale.id)}.querySelector('[data-line-imei="${P2.imei1}"]')?.textContent.includes(${JSON.stringify(`En garantía hasta ${ddmmyyyy(addDays(today, 180))}`)})`, "el nuevo hereda el fin");
    await waitText("El equipo nuevo conserva el fin de garantía original.");
    await evaluate(`${claimsBox(sale.id)}.scrollIntoView({block:"start"})`);
    await shot("1440-detalle-garantia-reclamo");
    checks.push("Phone claim in warranty: just the customer's reason; «Cambiar por otro igual» opens the selector of the new phone; the returned one leaves the line («cambiado por garantía») and the new one keeps the original end");

    // 3. Out of warranty (no warranty registered): the explicit confirmation and its reason; then the refusal and closing.
    await click(`${claimsBox(sale.id)}.querySelector('[data-open-claim]')`, "Reclamo de garantía");
    await target("Forro");
    await waitFor(`${claimsBox(sale.id)}.querySelector('[data-out-of-warranty]')`, "aviso de fuera de plazo");
    await setValue("#claim-reason", "Se despegó");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim-submit]')`, "Abrir reclamo");
    await waitText("Confirma que abres el reclamo aunque la garantía no esté vigente.");
    assert.equal(mutations.filter(m => m.path.endsWith("/claims")).length, 1, "nothing sent without the confirmation");
    await evaluate(`${claimsBox(sale.id)}.querySelector('[data-confirm-out]').click()`);
    await setValue("#claim-out-reason", "Cliente frecuente");
    await evaluate(`${claimsBox(sale.id)}.querySelector('[data-out-of-warranty]').scrollIntoView({block:"center"})`);
    await shot("1440-reclamo-fuera-de-plazo");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim-submit]')`, "Abrir reclamo");
    await waitText("Reclamo de garantía abierto.");
    assert.deepEqual([last("/claims").body.confirmOutOfWarranty, last("/claims").body.outOfWarrantyReason], [true, "Cliente frecuente"]);
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim="OPEN"] [data-claim-reject]')`, "Rechazar");
    await click(`${claimsBox(sale.id)}.querySelector('[data-reject-confirm]')`, "Rechazar reclamo");
    await waitText("Escribe el motivo del rechazo");
    await setValue("#reject-reason", "Daño por mal uso");
    await click(`${claimsBox(sale.id)}.querySelector('[data-reject-confirm]')`, "Rechazar reclamo");
    await waitText("Reclamo rechazado.");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim="REJECTED"] [data-claim-close]')`, "Cerrar reclamo");
    await waitText("Reclamo cerrado.");
    assert.deepEqual(sale.claims.map(c => c.status), ["EXCHANGED", "CLOSED"]);
    checks.push("Out of warranty (none registered): nothing is sent without the explicit confirmation and its reason; the refusal needs its reason; a resolved claim is closed; each claim shows its history");

    // 4. The line by quantity without stock: a clear error; then with stock, the exchange.
    cargador.stock = 0;
    await click(`${claimsBox(sale.id)}.querySelector('[data-open-claim]')`, "Reclamo de garantía");
    await target("Cargador 20 W");
    await setValue("#claim-reason", "No carga rápido");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim-submit]')`, "Abrir reclamo");
    await waitText("Reclamo de garantía abierto.");
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim="OPEN"] [data-claim-exchange]')`, "Cambiar por otro igual");
    await waitText("No hay unidades para el cambio");
    await noRawCodes();
    cargador.stock = 1;
    await click(`${claimsBox(sale.id)}.querySelector('[data-claim="OPEN"] [data-claim-exchange]')`, "Cambiar por otro igual");
    await waitText("Cambio registrado");
    assert.deepEqual([cargador.stock, cargador.damagedStock], [0, 1]);
    checks.push("By quantity: without stock «No hay unidades para el cambio» in plain words; with stock, the exchange (one unit to averiados, another out)");

    // 5. Historial «Con reclamo abierto»: the old sale with an expired warranty, opened out of warranty.
    await go(`/dashboard/ventas/historial?venta=${oldSale.id}`);
    await waitFor(`${detail(oldSale.id)}?.querySelector('[data-line-warranty="out"]')`, "garantía vencida");
    await waitText(`Garantía vencida (${ddmmyyyy(addDays(today, -10))})`);
    await click(`${claimsBox(oldSale.id)}.querySelector('[data-open-claim]')`, "Reclamo de garantía");
    await target("Vidrio templado");
    await waitText("la garantía ya venció");
    await setValue("#claim-reason", "Se rayó"); await evaluate(`${claimsBox(oldSale.id)}.querySelector('[data-confirm-out]').click()`); await setValue("#claim-out-reason", "Gesto comercial");
    await click(`${claimsBox(oldSale.id)}.querySelector('[data-claim-submit]')`, "Abrir reclamo");
    await waitText("Reclamo de garantía abierto.");
    await setValue("#history-status", "OPEN_CLAIM");
    await waitFor(`document.querySelectorAll('[data-sale-row]').length===1`, "solo con reclamo abierto");
    assert.equal(await evaluate(`document.querySelector('[data-sale-row]').getAttribute('data-sale-row')`), oldSale.id);
    checks.push("Historial: «Garantía vencida (dd/mm/aaaa)» on an expired line; «Con reclamo abierto» lists only the sales with a claim in progress");

    // 6. Inventario: a sold phone found by IMEI shows its sale and its warranty.
    await go("/dashboard/inventario");
    await waitFor(`document.querySelector('#inventory-search')`, "inventario");
    await setValue("#inventory-search", P2.imei1);
    await evaluate(`document.querySelector('#inventory-search').form.requestSubmit()`);
    await waitFor(`document.querySelector('[data-sold-unit]')`, "venta y garantía del equipo");
    const soldText = await evaluate(`document.querySelector('[data-sold-unit]').innerText.replace(/\\s+/g," ")`);
    for (const part of [P2.imei1, "Vendido", `En garantía hasta ${ddmmyyyy(addDays(today, 180))}`, "Ver la venta"]) assert.ok(soldText.includes(part), `${part} in «${soldText}»`);
    assert.equal(await evaluate(`document.querySelector('[data-sold-unit] a').getAttribute('href')`), `/dashboard/ventas/historial?venta=${sale.id}`);
    checks.push("Inventario: an IMEI of a sold phone shows «Vendido · En garantía hasta…» and «Ver la venta» (its detail)");

    // 7. 375 px.
    await viewport(375);
    await go(`/dashboard/ventas/historial?venta=${sale.id}`);
    await waitFor(`${claimsBox(sale.id)}`, "reclamos en móvil");
    await noOverflow("detalle 375");
    await click(`${claimsBox(sale.id)}.querySelector('[data-open-claim]')`, "Reclamo de garantía");
    await target("iPhone 13 · IMEI"); await setValue("#claim-reason", "Pantalla parpadea");
    await noOverflow("reclamo 375");
    await evaluate(`${claimsBox(sale.id)}.scrollIntoView({block:"start"})`);
    await shot("375-detalle-garantia-reclamo");
    checks.push("375 px: the detail with its warranties and the claim form fit without horizontal overflow");
    assert.deepEqual(unknown.filter(entry => !entry.includes("/expenses/") && !entry.includes("/publications") && !entry.includes("/dashboard/summary")), [], "no unexpected route");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, error: error instanceof Error ? error.message.slice(0, 3000) : String(error), checks, unknown }, null, 2));
  process.exitCode = 1;
}
