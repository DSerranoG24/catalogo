import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Inventario v2, I-5b (docs/inventory-v2-contract.md 9.6): phones by IMEI in real Chromium and the real Next proxy, against a simulated
// API with the rules of I-5a (9.5): a UNIT product created, phones registered by scanning (repeated, Luhn, taken), the «Equipos» tab with
// status, filter and history, the bucket actions by phone and the supplier's replacement, «Convertir a por unidad» with a refusal, the
// search by IMEI, Vender (scanning an IMEI, the selector of phones, UNIT_NOT_AVAILABLE), an order converted with its phones, the return
// phone by phone and the one of a line sold before the conversion, and 375 px. Optional screenshots: UNITS_SCREENSHOTS=<folder>.
const checks = [], mutations = [], unknown = [];
class Fail extends Error { constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; } }
let clock = Date.parse("2026-12-03T14:00:00.000Z");
const now = () => new Date(clock += 1000).toISOString();
const imeiOf = body => { const base = `35${String(body).padStart(12, "0")}`; for (let d = 0; d < 10; d++) { const imei = `${base}${d}`; let s = 0; for (let i = 0; i < 15; i++) { let x = Number(imei[14 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; } if (s % 10 === 0) return imei; } };
const BAD_LUHN = (() => { const ok = imeiOf(900); return `${ok.slice(0, 14)}${(Number(ok[14]) + 1) % 10}`; })();

// ---- Simulated inventory ----
const products = [], items = [], units = [], receipts = new Map();
let refuseConversion = null, takeOnConfirm = null;
const product = (name, kind, extra = {}) => { const p = { id: randomUUID(), name, kind, status: "ACTIVE", version: 1, brand: null, ...extra }; products.push(p); return p; };
const item = (p, sku, { price, cost = null, stock = 0, condition = "NEW", attributes = [], warrantyDays = 0 }) => {
  const v = { id: randomUUID(), productId: p.id, name: attributes.length ? `${p.name} · ${attributes.map(a => a.value).join(" · ")}` : p.name, sku, barcode: null, attributes, condition, warrantyDays,
    stock, damagedStock: 0, atSupplierStock: 0, minimumStock: 0, dataVersion: 1, stockVersion: 1, price, cost, termsVersion: 1 };
  items.push(v); return v;
};
const unit = (v, imei1, extra = {}) => { const u = { id: randomUUID(), itemId: v.id, imei1, imei2: null, serial: null, condition: v.condition, purchaseCost: null, note: null, status: "AVAILABLE", version: 1, createdAt: now(), events: [{ version: 1, action: "RECEIVED", fromStatus: null, toStatus: "AVAILABLE", reason: "Compra", saleId: null, createdAt: now() }], ...extra }; units.push(u); return u; };
const iphoneP = product("iPhone 13", "UNIT", { brand: "Apple" });
const iphone = item(iphoneP, "IP13-128-N", { price: "2500000", cost: "2000000", attributes: [{ name: "Capacidad", value: "128 GB" }], warrantyDays: 180 });
const [A1, A2, A3, A4, A5] = [1, 2, 3, 4, 5].map(n => unit(iphone, imeiOf(n), n === 1 ? { purchaseCost: "1950000", serial: "F2LX01" } : {}));
const motoP = product("Moto G24", "QUANTITY"); item(motoP, "MOTO-G24", { price: "650000", cost: "500000", stock: 2 });
const cargadorP = product("Cargador 20 W", "QUANTITY"); item(cargadorP, "CRG-20W", { price: "45000", cost: "25000", stock: 5 });
const tabletP = product("Tablet A9", "UNIT"), tablet = item(tabletP, "TAB-A9", { price: "900000", warrantyDays: 180 });
const sync = () => { for (const v of items) { const mine = units.filter(u => u.itemId === v.id); if (products.find(p => p.id === v.productId).kind === "UNIT") { v.stock = mine.filter(u => u.status === "AVAILABLE").length; v.damagedStock = mine.filter(u => ["DAMAGED", "IN_REPAIR"].includes(u.status)).length; v.atSupplierStock = mine.filter(u => u.status === "AT_SUPPLIER").length; } } };
const counts = v => { const mine = units.filter(u => u.itemId === v.id), n = s => mine.filter(u => u.status === s).length;
  return { available: n("AVAILABLE"), reserved: n("RESERVED"), sold: n("SOLD"), damaged: n("DAMAGED"), inRepair: n("IN_REPAIR"), atSupplier: n("AT_SUPPLIER"), writtenOff: n("WRITTEN_OFF") }; };
const variantView = v => { const p = products.find(x => x.id === v.productId); return { id: v.id, productId: v.productId, name: v.name, sku: v.sku, barcode: null, attributes: v.attributes, condition: v.condition, warrantyDays: v.warrantyDays,
  stock: v.stock, damagedStock: v.damagedStock, atSupplierStock: v.atSupplierStock, minimumStock: 0, dataVersion: v.dataVersion, stockVersion: v.stockVersion, price: v.price, cost: v.cost, termsVersion: 1, imageUrl: null, units: p.kind === "UNIT" ? counts(v) : null }; };
const view = p => { sync(); const variants = items.filter(v => v.productId === p.id).map(variantView); const prices = variants.map(v => BigInt(v.price)).sort((a, b) => (a < b ? -1 : 1));
  return { id: p.id, name: p.name, kind: p.kind, status: p.status, archivedAt: null, version: p.version, brand: p.brand, description: null, category: null, primaryImage: null,
    summary: { variantCount: variants.length, stock: variants.reduce((t, v) => t + v.stock, 0), damagedStock: variants.reduce((t, v) => t + v.damagedStock, 0), atSupplierStock: variants.reduce((t, v) => t + v.atSupplierStock, 0),
      minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, withoutPrice: 0, reservedUnits: p.kind === "UNIT" ? variants.reduce((t, v) => t + v.units.reserved, 0) : null }, variants }; };
const unitView = u => ({ id: u.id, imei1: u.imei1, imei2: u.imei2, serial: u.serial, condition: u.condition, purchaseCost: u.purchaseCost, note: u.note, status: u.status, version: u.version, createdAt: u.createdAt, updatedAt: u.createdAt });
const move = (u, to, action, reason, saleId = null) => { u.events.push({ version: u.version + 1, action, fromStatus: u.status, toStatus: to, reason, saleId, createdAt: now() }); u.status = to; u.version++; };
const takenBy = imeis => { const u = units.find(x => imeis.includes(x.imei1) || (x.imei2 && imeis.includes(x.imei2))); if (!u) return null; const v = items.find(x => x.id === u.itemId), p = products.find(x => x.id === v.productId);
  return new Fail(409, "IMEI_TAKEN", { imei: imeis.find(i => i === u.imei1 || i === u.imei2), productId: p.id, productName: p.name, variantId: v.id, variantName: v.name }); };
const writeOnce = (body, work) => {
  const prior = receipts.get(body.operationId), hash = JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId" && k !== "operationId")));
  if (prior) { if (prior.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { status: 200, body: { result: { result: prior.result, idempotent: true } } }; }
  const result = work(); receipts.set(body.operationId, { hash, result }); return { status: 200, body: { result: { result, idempotent: false } } };
};

// ---- Simulated sales ----
const sales = new Map();
const catalog = { id: randomUUID(), publicId: randomUUID(), name: "Tienda de prueba", slug: "prueba", template: "TECH", active: true, archivedAt: null, logoUrl: null };
const order = { id: randomUUID(), customerName: "Comprador de celular", customerPhone: "3000000000", customerEmail: null, customerAddress: null, notes: null, customerConsentAt: null, customerConsentVersion: null,
  anonymizedAt: null, quotationSellerSnapshot: null, status: "PENDING", total: 2500000, createdAt: "2026-12-03T12:00:00.000Z", quotationNumber: null, items: [{ productName: "iPhone 13", quantity: 1, unitPrice: 2500000, subtotal: 2500000 }], convertedSale: null };
const saleLine = (v, quantity, lineUnits = []) => ({ id: randomUUID(), inventoryItemId: v.id, quantity, itemName: v.name, sku: v.sku, unitPrice: v.price, unitDiscount: "0", lineTotal: (BigInt(v.price) * BigInt(quantity)).toString(), unitCost: null,
  units: lineUnits.map(u => ({ unitId: u.id, imei1: u.imei1, imei2: u.imei2, serial: u.serial, releasedAt: null, releaseKind: null, returnId: null })) });
const newSale = (status, lines) => { const total = lines.reduce((t, l) => t + BigInt(l.lineTotal), 0n); const s = { id: randomUUID(), status, version: 2, lines, returns: [], total, paid: status === "DELIVERED" ? total : 0n, createdAt: now(), sourceOrderId: null }; sales.set(s.id, s); return s; };
// A delivered sale with two iPhones (A4, A5) and one of a tablet sold before the tablet was by unit (no phones recorded).
move(A4, "SOLD", "SALE_SOLD", "Venta"); move(A5, "SOLD", "SALE_SOLD", "Venta");
const deliveredPhones = newSale("DELIVERED", [saleLine(iphone, 2, [A4, A5])]);
const legacySale = newSale("DELIVERED", [saleLine(tablet, 1)]);
const saleView = s => { const balance = s.total - s.paid; return { id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: s.total.toString(), discountTotal: "0", total: s.total.toString(), createdAt: s.createdAt,
  confirmedAt: s.status === "DRAFT" ? null : s.createdAt, deliveredAt: ["DELIVERED", "RETURNED"].includes(s.status) ? s.createdAt : null, cancelledAt: null, returnedAt: null, paymentMode: s.status === "DRAFT" ? "LEGACY" : "TRACKED", paymentDueDate: null,
  customerId: null, customerNameSnapshot: null, customerPhoneSnapshot: null, customerEmailSnapshot: null, customerName: null, customerPhone: null, sourceOrderId: s.sourceOrderId, customer: null,
  lines: s.lines.map(l => ({ ...l, units: l.units.map(u => ({ ...u })) })), returns: s.returns,
  payments: s.status === "DRAFT" ? { mode: "LEGACY" } : { mode: "TRACKED", creditSalesEnabled: false, total: s.total.toString(), returnedValue: "0", effectiveTotal: s.total.toString(), paid: s.paid.toString(), balance: (balance > 0n ? balance : 0n).toString(),
    refundDue: "0", stage: s.status === "CONFIRMED" ? (balance > 0n ? "PENDING_ORDER" : "PAID") : "PAID", entries: [], customerCredit: null } }; };
/** I-5a rules of the phones of a confirmation or conversion: one AVAILABLE phone per unit of each UNIT line. */
function takeUnits(s, picks, deliver) {
  const byItem = new Map((picks ?? []).map(p => [p.inventoryItemId, p.unitIds]));
  const missing = s.lines.filter(l => products.find(p => p.id === items.find(v => v.id === l.inventoryItemId).productId).kind === "UNIT" && (byItem.get(l.inventoryItemId)?.length ?? 0) !== l.quantity)
    .map(l => ({ inventoryItemId: l.inventoryItemId, quantity: l.quantity, chosen: byItem.get(l.inventoryItemId)?.length ?? 0 }));
  if (missing.length) throw new Fail(409, "UNITS_REQUIRED", { lines: missing });
  if (takeOnConfirm) { const id = takeOnConfirm; takeOnConfirm = null; const u = units.find(x => x.id === id); if ([...byItem.values()].flat().includes(id)) { move(u, "RESERVED", "SALE_RESERVED", "Otra venta"); throw new Fail(409, "UNIT_NOT_AVAILABLE", { unitIds: [id] }); } }
  const taken = [...byItem.values()].flat().filter(id => units.find(u => u.id === id)?.status !== "AVAILABLE");
  if (taken.length) throw new Fail(409, "UNIT_NOT_AVAILABLE", { unitIds: taken });
  for (const l of s.lines) { const ids = byItem.get(l.inventoryItemId) ?? []; l.units = ids.map(id => { const u = units.find(x => x.id === id); move(u, deliver ? "SOLD" : "RESERVED", deliver ? "SALE_SOLD" : "SALE_RESERVED", "Confirmación", s.id);
    return { unitId: u.id, imei1: u.imei1, imei2: u.imei2, serial: u.serial, releasedAt: null, releaseKind: null, returnId: null }; }); }
}

function mutate(method, p, body) {
  let m;
  // I-8b: «Nuevo producto» sends the quick creation (contract 9.11); a phone is created without stock.
  if (method === "POST" && p === "/api/inventory/skus/suggest") return { status: 200, body: { result: { rows: body.rows.map((r, i) => ({ sku: r.sku ?? `SAM-A15${i ? `-${i + 1}` : ""}`, generated: !r.sku, available: true, reason: null })) } } };
  if (method === "POST" && p === "/api/inventory/products/quick") return writeOnce(body, () => {
    assert.ok(body.variants.every(v => v.initialStock === 0), "a phone starts without stock");
    const created = product(body.product.name, body.product.kind, { brand: body.product.brand ?? null });
    const made = body.variants.map(row => item(created, row.sku.toUpperCase(), { price: row.price ?? "0", cost: row.cost ?? null, condition: row.condition, attributes: row.attributes, warrantyDays: row.warrantyDays }));
    return { product: view(created), variantIds: made.map(v => v.id), entries: [], totals: { variants: made.length, stock: 0, valueAtCost: "0", entriesWithoutCost: 0 } };
  });
  if (method === "POST" && p === "/api/inventory/products") return writeOnce(body, () => {
    const created = product(body.name, body.kind ?? "QUANTITY", { brand: body.brand ?? null });
    const v = item(created, body.variant.sku.toUpperCase(), { price: body.variant.price ?? "0", cost: body.variant.cost ?? null, condition: body.variant.condition, attributes: body.variant.attributes ?? [],
      warrantyDays: body.variant.warrantyDays ?? (created.kind === "UNIT" ? (body.variant.condition === "NEW" ? 180 : 30) : 0) });
    return { product: view(created), variantId: v.id };
  });
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/units$/)) && method === "POST") return writeOnce(body, () => {
    const v = items.find(x => x.id === m[1]); if (products.find(x => x.id === v.productId).kind !== "UNIT") throw new Fail(409, "UNIT_KIND_REQUIRED");
    const imeis = body.units.flatMap(u => [u.imei1, u.imei2].filter(Boolean));
    if (new Set(imeis).size !== imeis.length) throw new Fail(400, "IMEI_REPEATED", { imei: imeis.find((x, i) => imeis.indexOf(x) !== i) });
    const taken = takenBy(imeis); if (taken) throw taken;
    const made = body.units.map(entry => unit(v, entry.imei1, { imei2: entry.imei2 ?? null, serial: entry.serial ?? null, purchaseCost: entry.purchaseCost ?? null, condition: entry.condition ?? v.condition }));
    sync(); return { variant: variantView(v), units: made.map(unitView), movements: [], warnings: [] };
  });
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/buckets$/)) && method === "POST") return writeOnce(body, () => {
    const v = items.find(x => x.id === m[1]);
    if (!body.unitIds) throw new Fail(409, "UNITS_REQUIRED", { quantity: body.quantity });
    assert.equal(body.unitIds.length, body.quantity, "as many units as quantity");
    const from = { DAMAGE: ["AVAILABLE"], REPAIR: ["DAMAGED", "IN_REPAIR"], SEND_TO_SUPPLIER: ["DAMAGED", "IN_REPAIR"], RETURN_FROM_SUPPLIER: ["AT_SUPPLIER"], SUPPLIER_WRITE_OFF: ["AT_SUPPLIER"], WRITE_OFF: ["DAMAGED", "IN_REPAIR"] }[body.action];
    const to = { DAMAGE: "DAMAGED", REPAIR: "AVAILABLE", SEND_TO_SUPPLIER: "AT_SUPPLIER", RETURN_FROM_SUPPLIER: "AVAILABLE", SUPPLIER_WRITE_OFF: "WRITTEN_OFF", WRITE_OFF: "WRITTEN_OFF" }[body.action];
    const chosen = body.unitIds.map(id => units.find(u => u.id === id && u.itemId === v.id));
    if (chosen.some(u => !u)) throw new Fail(404, "UNIT_NOT_FOUND");
    const wrong = chosen.filter(u => !from.includes(u.status)).map(u => u.id); if (wrong.length) throw new Fail(409, "UNIT_WRONG_STATE", { unitIds: wrong });
    let replacement = null, loss = 0n;
    if (body.replacement) { const taken = takenBy([body.replacement.imei1]); if (taken) throw taken; replacement = unit(v, body.replacement.imei1, { purchaseCost: chosen[0].purchaseCost }); replacement.events[0].action = "SUPPLIER_REPLACEMENT"; move(chosen[0], "WRITTEN_OFF", "REPLACED_BY_SUPPLIER", "Reemplazada por el proveedor"); }
    else for (const u of chosen) { if (to === "WRITTEN_OFF") loss += BigInt(u.purchaseCost ?? v.cost ?? "0"); move(u, to, body.action, body.reason); }
    sync(); return { variant: variantView(v), movements: [], loss: to === "WRITTEN_OFF" && !replacement ? { unitCost: null, total: loss.toString() } : null, writeOffWithoutCost: false, units: chosen.map(u => ({ id: u.id, status: u.status, loss: null, replacedBy: replacement?.id ?? null })), replacement: replacement ? unitView(replacement) : null, warnings: [] };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/convert$/)) && method === "POST") return writeOnce(body, () => {
    if (refuseConversion) { const code = refuseConversion; refuseConversion = null; throw new Fail(409, code, { saleIds: [deliveredPhones.id] }); }
    const target = products.find(x => x.id === m[1]);
    for (const entry of body.variants) { const v = items.find(x => x.id === entry.itemId); if (entry.units.length !== v.stock) throw new Fail(409, "UNITS_COUNT_MISMATCH", { variants: [{ itemId: v.id, stock: v.stock, units: entry.units.length }] });
      const taken = takenBy(entry.units.map(u => u.imei1)); if (taken) throw taken; }
    target.kind = "UNIT"; target.version++;
    for (const entry of body.variants) { const v = items.find(x => x.id === entry.itemId); if (!v.warrantyDays) v.warrantyDays = 180; for (const u of entry.units) unit(v, u.imei1, { purchaseCost: u.purchaseCost ?? null }).events[0].action = "CONVERTED"; }
    sync(); return { product: view(target), warnings: [] };
  });
  // Vender: drafts, confirm with phones.
  if (method === "POST" && p === "/api/sales") { const s = newSale("DRAFT", []); s.version = 1; return { status: 200, body: { result: saleView(s) } }; }
  if ((m = p.match(/^\/api\/sales\/([^/]+)$/)) && method === "PATCH") {
    const s = sales.get(m[1]); if (s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    s.lines = body.lines.map(l => saleLine(items.find(v => v.id === l.inventoryItemId), l.quantity)); s.total = s.lines.reduce((t, l) => t + BigInt(l.lineTotal), 0n); s.version++;
    return { status: 200, body: { result: saleView(s) } };
  }
  if ((m = p.match(/^\/api\/sales\/([^/]+)\/confirm$/)) && method === "POST") {
    const s = sales.get(m[1]); if (s.status !== "DRAFT" || s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    takeUnits(s, body.units, body.deliverImmediately);
    const paid = (body.payments ?? []).reduce((t, x) => t + BigInt(x.amount), 0n);
    if (body.deliverImmediately && paid < s.total) throw new Fail(409, "SALE_BALANCE_DUE");
    Object.assign(s, { status: body.deliverImmediately ? "DELIVERED" : "CONFIRMED", paid, version: s.version + 1 }); sync();
    return { status: 200, body: { result: saleView(s) } };
  }
  if ((m = p.match(/^\/api\/sales\/([^/]+)\/returns$/)) && method === "POST") {
    const s = sales.get(m[1]); if (s.status !== "DELIVERED" || s.version !== body.expectedVersion) throw new Fail(409, "INVALID_TRANSITION");
    const ret = { id: randomUUID(), reason: body.reason, createdAt: now(), lines: [] };
    for (const l of body.lines) {
      const line = s.lines.find(x => x.id === l.saleLineId), v = items.find(x => x.id === line.inventoryItemId);
      if (!l.units?.length) throw new Fail(409, "UNITS_REQUIRED", { lines: [{ saleLineId: line.id, quantity: l.receivedQuantity, chosen: 0 }], legacy: line.units.length === 0 });
      for (const entry of l.units) {
        let u;
        if (entry.newUnit) { assert.equal(line.units.length, 0, "a new phone only for a line without phones"); const taken = takenBy([entry.newUnit.imei1]); if (taken) throw taken;
          u = unit(v, entry.newUnit.imei1); u.events[0].saleId = s.id; line.units.push({ unitId: u.id, imei1: u.imei1, imei2: null, serial: null, releasedAt: null, releaseKind: null, returnId: null }); if (entry.disposition === "DAMAGED") move(u, "DAMAGED", "SALE_RETURN_DAMAGED", body.reason, s.id); }
        else { u = units.find(x => x.id === entry.unitId); move(u, entry.disposition === "DAMAGED" ? "DAMAGED" : "AVAILABLE", entry.disposition === "DAMAGED" ? "SALE_RETURN_DAMAGED" : "SALE_RETURN_RESELLABLE", body.reason, s.id); }
        const row = line.units.find(x => x.unitId === u.id); Object.assign(row, { releasedAt: now(), releaseKind: entry.disposition === "DAMAGED" ? "RETURNED_DAMAGED" : "RETURNED_RESELLABLE", returnId: ret.id });
      }
      ret.lines.push({ id: randomUUID(), saleLineId: l.saleLineId, receivedQuantity: l.receivedQuantity, resellableQuantity: l.resellableQuantity, damagedQuantity: l.damagedQuantity });
    }
    s.returns.push(ret); s.version++; sync();
    return { status: 200, body: { result: saleView(s) } };
  }
  if ((m = p.match(/^\/api\/orders\/([^/]+)\/convert-to-sale$/)) && method === "POST") {
    assert.equal(m[1], order.id);
    const s = newSale("DRAFT", [saleLine(iphone, 1)]); sales.delete(s.id);
    takeUnits(s, body.units, false);
    Object.assign(s, { status: "CONFIRMED", sourceOrderId: order.id }); sales.set(s.id, s); sync();
    order.convertedSale = { id: s.id, status: "CONFIRMED", version: 2, total: s.total.toString(), lines: s.lines.map(l => ({ itemName: l.itemName, quantity: l.quantity, unitPrice: l.unitPrice, unitDiscount: "0", lineTotal: l.lineTotal })) };
    return { status: 200, body: { success: true, sale: saleView(s), idempotent: false } };
  }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: now(), hasLocalPassword: true } };
  { const ficha = p.match(/^\/api\/inventory\/variants\/([^/]+)\/suppliers$/); if (ficha) return { result: { itemId: ficha[1], suppliers: [] } }; } // «A quién le compro esto» (F2c-3): no purchases here
  if (p === "/api/catalogs") return { catalogs: [catalog] };
  if (p === `/api/catalogs/${catalog.id}`) return { catalog };
  if (p === `/api/categories/catalog/${catalog.id}`) return { categories: [] };
  if (p.endsWith("/featured")) return { products: [], selectedCount: 0, validCount: 0, visible: false, warning: null };
  if (p.endsWith("/list")) return { products: [], page: 1, pageSize: 24, totalProducts: 0, totalFiltered: 0, totalPages: 1, needsCompletionCount: 0 };
  if (p.endsWith("/suggestions")) return { products: [] };
  if (p === `/api/orders/catalog/${catalog.id}`) return { orders: [order], nextCursor: null };
  if (p === "/api/receivables/settings") throw new Fail(404, "NOT_FOUND");
  if (p === "/api/dashboard/summary") return { success: true, today: { date: "2026-12-03", salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" } };
  if (p === "/api/customers") return { success: true, customers: [], hasMore: false, page: 1 };
  if (p === "/api/sales") return { result: [...sales.values()].filter(s => s.status !== "DRAFT").map(saleView) };
  let m = p.match(/^\/api\/sales\/([^/]+)$/);
  if (m) { const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND"); return { result: saleView(s) }; }
  if (p === "/api/inventory/summary") { sync(); return { result: { products: products.length, variants: items.length, valueAtCost: "0", valueAtPrice: "0", withoutCost: 0, withoutPrice: 0, lowStock: 0, outOfStock: 0,
    damagedUnits: items.reduce((t, v) => t + v.damagedStock, 0), damagedValueAtCost: "0", atSupplierUnits: 0, lossesThisMonth: "0", writeOffsThisMonth: 0, writeOffsWithoutCostThisMonth: 0 } }; }
  if (p === "/api/suppliers") return { result: { items: [], page: 1, hasMore: false } }; // F2c-7: no registered supplier, so the name is typed
  if (p === "/api/inventory/categories") return { result: { categories: [] } };
  if (p === "/api/inventory/products") {
    const kind = q.get("kind"), term = (q.get("q") ?? "").toLowerCase();
    const rows = products.filter(x => (!kind || x.kind === kind) && (!term || x.name.toLowerCase().includes(term))).sort((a, b) => a.name.localeCompare(b.name));
    return { result: { products: rows.map(view), page: 1, pageSize: 24, hasMore: false } };
  }
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)$/))) return { result: { product: view(products.find(x => x.id === m[1])), compatibleModels: [] } };
  if (p === "/api/inventory/search") {
    const text = q.get("q").replace(/[\s-]/g, ""), u = units.find(x => x.imei1 === text || x.imei2 === text);
    if (u) { const v = items.find(x => x.id === u.itemId); return { result: { exact: { productId: v.productId, variantId: v.id, matchedBy: "IMEI", unitId: u.id, unitStatus: u.status }, products: [{ id: v.productId }] } }; }
    return { result: { exact: null, products: [] } };
  }
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/units$/))) {
    sync(); const v = items.find(x => x.id === m[1]), status = q.get("status");
    const rows = units.filter(u => u.itemId === v.id && (!status || u.status === status)).reverse();
    return { result: { variant: { id: v.id, name: v.name, sku: v.sku, productId: v.productId, kind: products.find(x => x.id === v.productId).kind }, counts: counts(v),
      units: rows.map(u => ({ ...unitView(u), saleId: [...sales.values()].find(s => s.lines.some(l => l.units.some(x => x.unitId === u.id && !x.releasedAt)))?.id ?? null })), page: 1, pageSize: 50, hasMore: false } };
  }
  if (p === "/api/inventory/units/lookup") {
    const text = q.get("q").replace(/[\s-]/g, ""), u = units.find(x => x.imei1 === text || x.imei2 === text);
    if (!u) return { result: { unit: null } };
    const v = items.find(x => x.id === u.itemId), pr = products.find(x => x.id === v.productId);
    return { result: { unit: { ...unitView(u), matchedBy: "IMEI", saleId: null, variant: { id: v.id, name: v.name, sku: v.sku }, product: { id: pr.id, name: pr.name, kind: pr.kind } } } };
  }
  if ((m = p.match(/^\/api\/inventory\/units\/([^/]+)$/))) { const u = units.find(x => x.id === m[1]), v = items.find(x => x.id === u.itemId), pr = products.find(x => x.id === v.productId);
    return { result: { unit: { ...unitView(u), variant: { id: v.id, name: v.name, sku: v.sku }, product: { id: pr.id, name: pr.name, kind: pr.kind }, events: u.events, sales: [] } } }; }
  if (p === "/api/inventory/items") {
    sync(); const term = (q.get("q") ?? "").toLowerCase();
    return { success: true, result: { items: items.filter(v => !term || v.name.toLowerCase().includes(term) || v.sku.toLowerCase().includes(term)).map(v => ({ id: v.id, name: v.name, sku: v.sku, stock: v.stock, minimumStock: 0, dataVersion: 1, stockVersion: v.stockVersion,
      kind: products.find(x => x.id === v.productId).kind, commercialTerms: { unitSalePrice: v.price, referenceUnitCost: v.cost, currency: "COP", version: 1 }, imageUrl: null })), total: items.length, page: 1 } };
  }
  if ((m = p.match(/^\/api\/inventory\/items\/([^/]+)\/movements$/))) return { success: true, result: { movements: [], total: 0, page: 1 } };
  if (p.match(/^\/api\/inventory\/items\/[^/]+\/images$/)) return { success: true, result: [] };
  if (p.match(/^\/api\/inventory\/variants\/[^/]+\/images$/)) return { result: { images: [] } }; // I-8a: «Fotos de esta variante»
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
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({ success: true }, 200); }
    return reply(result.body, result.status);
  } catch (error) {
    if (error instanceof Fail) return reply({ success: false, error: error.code, message: error.code, ...error.details }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll }) => {
    const text = () => evaluate("document.body.innerText.replace(/\\s+/g,' ')");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const byText = (label, root = "document") => `[...${root}.querySelectorAll('button,a')].find(b=>b.textContent.replace(/\\s+/g," ").trim()===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const setValue = async (selector, value) => evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length)??document.querySelector(${JSON.stringify(selector)});const proto=i.tagName==='TEXTAREA'?HTMLTextAreaElement:i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.UNITS_SCREENSHOTS; if (!folder) return; await new Promise(r => setTimeout(r, 300)); const { data } = await command("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const go = url => command("Page.navigate", { url: `http://localhost:4338${url}` });
    const dialog = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
    const panel = `(document.querySelector('[data-inventory-panel] [data-inventory-product]')||document.querySelector('[role="dialog"] [data-inventory-product]'))`;
    const tab = async name => { await click(`[...${panel}.querySelectorAll('[role="tab"]')].find(t=>t.textContent===${JSON.stringify(name)})`, `pestaña ${name}`); await waitFor(`${panel}.querySelector('[role="tab"][aria-selected="true"]').textContent===${JSON.stringify(name)}`, `pestaña ${name}`); };
    /** The reader types the IMEI and Enter into a scan field. */
    const scan = async (selector, imei) => { await setValue(selector, imei); await evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length);i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))})()`); };
    const last = suffix => mutations.filter(m => m.path.endsWith(suffix)).at(-1);
    const noOverflow = async label => assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `no horizontal overflow: ${label}`);
    const noRawCodes = async () => { const page = await text(); for (const code of ["UNITS_REQUIRED", "UNIT_NOT_AVAILABLE", "IMEI_TAKEN", "VARIANT_HAS_OPEN_SALES", "UNIT_WRONG_STATE", "RETURN_UNITS_MISMATCH"]) assert.ok(!page.includes(code), `raw ${code}`); };
    const status = u => units.find(x => x.id === u.id).status;

    // 1. Inventario: chips Celulares and Accesorios, a phone row.
    await viewport(1440);
    await go("/dashboard/inventario");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===4`, "lista");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-chip]')].map(c=>c.textContent.trim())`).then(list => list.slice(0, 3)), ["Todos", "Celulares", "Accesorios"]);
    assert.equal(await evaluate(`document.querySelector('#inventory-search').placeholder`), "Busca por modelo («13 pro»), nombre, diseño, código o IMEI");
    await click(`document.querySelector('[data-chip="phones"]')`, "Celulares");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===2`, "solo celulares");
    const row = await evaluate(`document.querySelector('[data-product-row="${iphoneP.id}"]').innerText.replace(/\\s+/g," ")`);
    for (const part of ["Por unidad · IMEI", "3 equipos", "3 IMEI registrados", "128 GB · Nuevo"]) assert.ok(row.includes(part), `${part} in «${row}»`);
    assert.equal(last("/inventory/products")?.method, undefined, "reads only");
    await click(`document.querySelector('[data-chip="accessories"]')`, "Accesorios");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===2&&document.querySelector('[data-product-row="${cargadorP.id}"]')`, "accesorios");
    await click(`document.querySelector('[data-chip="all"]')`, "Todos");
    checks.push("Inventario: chips «Celulares» (kind UNIT) and «Accesorios» (QUANTITY); a phone row says «Por unidad · IMEI», «3 equipos», «3 IMEI registrados» and the condition in its variant chip; the search mentions the IMEI");

    // 2. Agregar producto «Por unidad (IMEI)»: the warranty follows the condition.
    await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
    await waitFor(`document.querySelector('[data-new-product]')`, "formulario");
    await evaluate(`document.querySelector('[data-kind-option="UNIT"] input').click()`);
    await waitFor(`document.querySelector('#common-warranty')?.value==="180"`, "garantía de un equipo nuevo");
    await waitText("Los celulares se crean sin existencias. Después de guardar, usa «Registrar IMEI» para cargar cada equipo.");
    assert.equal(await evaluate(`Boolean(document.querySelector('#common-initial'))`), false, "a phone has no initial stock");
    await setValue("#new-product-name", "Samsung A15"); await setValue("#common-condition", "USED");
    await waitFor(`document.querySelector('#common-warranty').value==="30"`, "garantía de usado");
    await evaluate(`document.querySelector('[data-mode-option="combine"] input').click()`); // I-9: the list is the default
    await setValue("#attribute-0-name", "Capacidad"); await setValue("#attribute-0-values", "128 GB, 256 GB");
    await waitFor(`document.querySelector('#row-1-sku')?.value==="SAM-A15-2"`, "SKU sugeridos");
    await click(`document.querySelector('[data-submit-product]')`, "Crear producto");
    await waitText("Producto creado con 2 variantes. Registra los IMEI de cada equipo en la pestaña Equipos.");
    await waitFor(`location.search.includes("variante=")&&${panel}?.querySelector('#inventory-product-title')?.textContent==="Samsung A15"`, "ficha del celular en Equipos");
    assert.equal(last("/products/quick").body.product.kind, "UNIT");
    assert.deepEqual(items.slice(-2).map(v => [v.warrantyDays, v.condition]), [[30, "USED"], [30, "USED"]], "used: 30 days");
    checks.push("Agregar producto (I-8b form): «Por unidad (IMEI)» hides the initial stock and says to use «Registrar IMEI»; the warranty follows the condition (180 new, 30 used); two capacities create two variants with kind UNIT, no stock, and the ficha opens on the first one");

    // 3. Registrar equipos: a scan per Enter, a repeated IMEI marked before sending, the Luhn warning, an IMEI taken in the account.
    await go(`/dashboard/inventario?producto=${iphoneP.id}`);
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="iPhone 13"`, "ficha");
    assert.deepEqual(await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')].map(t=>t.textContent)`), ["Variantes", "Equipos", "Ficha", "Movimientos"]);
    await tab("Equipos");
    await waitFor(`${panel}.querySelectorAll('[data-unit]').length===5`, "lista de equipos");
    await click(`${panel}.querySelector('[data-open-receive]')`, "Registrar equipos");
    await waitFor(`${dialog}?.querySelector('[data-receive-units]')`, "registrar equipos");
    const newA = imeiOf(101), newB = imeiOf(102);
    for (const imei of [newA, BAD_LUHN, newA]) await scan("[data-unit-scan]", imei);
    await waitFor(`${dialog}.querySelectorAll('[data-unit-row]').length===3`, "tres filas");
    assert.equal(await evaluate(`${dialog}.querySelectorAll('[data-row-error]').length`), 2, "the repeated IMEI marks both rows");
    assert.ok(await evaluate(`Boolean(${dialog}.querySelector('[data-luhn-warning]'))`), "Luhn warning");
    await click(`${dialog}.querySelector('[data-receive-confirm]')`, "Registrar");
    await waitText("Corrige los equipos marcados en rojo antes de registrar.");
    assert.equal(last("/units"), undefined, "nothing sent with a repeated IMEI");
    await shot("1440-registrar-equipos");
    await click(`${dialog}.querySelector('[aria-label="Quitar el equipo 3"]')`, "Quitar");
    await scan("[data-unit-scan]", A1.imei1);
    await click(`${dialog}.querySelector('[data-receive-confirm]')`, "Registrar");
    await waitText(`El IMEI ${A1.imei1} ya está en «iPhone 13 · 128 GB».`);
    await noRawCodes();
    await click(`${dialog}.querySelector('[aria-label="Quitar el equipo 3"]')`, "Quitar el tomado");
    await scan("[data-unit-scan]", newB);
    await click(`${dialog}.querySelector('[data-receive-confirm]')`, "Registrar");
    await waitText("3 equipos registrados en 128 GB.");
    assert.deepEqual(last("/units").body.units.map(u => u.imei1), [newA, BAD_LUHN, newB]);
    checks.push("Registrar equipos: each Enter of the reader adds a row; a repeated IMEI marks both rows and blocks sending; a failing Luhn digit only warns; an IMEI already in the account says which product has it; 3 phones registered");

    // 4. The «Equipos» tab: status, filter and history.
    await waitFor(`${panel}.querySelectorAll('[data-unit]').length===8`, "8 equipos");
    const tabText = await evaluate(`${panel}.querySelector('[data-units-tab]').innerText.replace(/\\s+/g," ")`);
    for (const part of ["Disponibles", "Apartados", "Averiados", "En proveedor", "Vendido", "Disponible", "Costo $ 1.950.000", "Serial F2LX01"]) assert.ok(tabText.includes(part), `${part} in Equipos`);
    await setValue("#units-filter", "SOLD");
    await waitFor(`${panel}.querySelectorAll('[data-unit]').length===2`, "filtro vendidos");
    await setValue("#units-filter", "");
    await waitFor(`${panel}.querySelectorAll('[data-unit]').length===8`, "todos");
    await click(`${panel}.querySelector('[data-unit="${A4.imei1}"] [data-unit-history-open]')`, "Historial");
    await waitFor(`${panel}.querySelector('[data-unit="${A4.imei1}"] [data-unit-history]')?.innerText.includes("Vendido")`, "historial");
    await evaluate(`${panel}.querySelector('[data-unit="${A4.imei1}"]').scrollIntoView({block:"center"})`);
    await shot("1440-pestana-equipos");
    checks.push("«Equipos» tab: figures (Disponibles, Apartados, Averiados, En proveedor), «Registrar equipos», each phone with IMEI, serial, condition, cost and status in Spanish, the status filter and each phone's history");

    // 5. Bucket actions by phone; the supplier's replacement with a new IMEI.
    await click(`${panel}.querySelector('[data-unit-action-open="DAMAGE"]')`, "Marcar averiado");
    await waitFor(`${dialog}?.querySelector('[data-unit-choice="${A3.imei1}"]')`, "equipos disponibles");
    await evaluate(`${dialog}.querySelector('[data-unit-choice="${A3.imei1}"] input').click()`);
    await setValue("#unit-action-reason", "No enciende");
    await click(`${dialog}.querySelector('[data-unit-action-confirm]')`, "Confirmar");
    await waitText("Marcado como averiado: 1 equipo.");
    assert.deepEqual([last("/buckets").body.unitIds, last("/buckets").body.quantity, status(A3)], [[A3.id], 1, "DAMAGED"]);
    await click(`${panel}.querySelector('[data-unit-action-open="SEND_TO_SUPPLIER"]')`, "Enviar al proveedor");
    await waitFor(`${dialog}?.querySelector('[data-unit-choice="${A3.imei1}"]')`, "averiados");
    await evaluate(`${dialog}.querySelector('[data-unit-choice="${A3.imei1}"] input').click()`);
    await setValue("#unit-action-reason", "Garantía de fábrica");
    await click(`${dialog}.querySelector('[data-unit-action-confirm]')`, "Confirmar");
    await waitText("Enviado al proveedor: 1 equipo.");
    await click(`${panel}.querySelector('[data-unit-action-open="RETURN_FROM_SUPPLIER"]')`, "Vuelve del proveedor");
    await waitFor(`${dialog}?.querySelector('[data-unit-choice="${A3.imei1}"]')`, "en proveedor");
    await evaluate(`${dialog}.querySelector('[data-unit-choice="${A3.imei1}"] input').click()`);
    await evaluate(`${dialog}.querySelector('[data-replacement]').click()`);
    await setValue("#unit-action-reason", "El proveedor lo cambió");
    const replacementImei = imeiOf(150);
    await scan("#replacement-scan", replacementImei);
    await click(`${dialog}.querySelector('[data-unit-action-confirm]')`, "Registrar la reposición");
    await waitText(`Reposición registrada: el equipo ${replacementImei} queda disponible`);
    assert.deepEqual([last("/buckets").body.replacement, status(A3)], [{ imei1: replacementImei }, "WRITTEN_OFF"]);
    assert.equal(A3.events.at(-1).reason, "Reemplazada por el proveedor");
    checks.push("Averiados by phone: choose the phone(s) in the right status; «Vuelve del proveedor» as a replacement asks the new IMEI; the old phone is written off «Reemplazada por el proveedor»");

    // 6. «Convertir a por unidad»: a refusal explained, then one IMEI per available unit.
    await go(`/dashboard/inventario?producto=${motoP.id}`);
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Moto G24"`, "ficha Moto");
    await tab("Ficha");
    await click(`${panel}.querySelector('[data-open-convert]')`, "Convertir a por unidad");
    await waitFor(`${dialog}?.querySelector('[data-convert]')`, "asistente");
    await waitText("Necesitas un IMEI por cada unidad disponible de cada variante.");
    await scan(`[id^="convert-"][id$="-scan"]`, imeiOf(201));
    await click(`${dialog}.querySelector('[data-convert-confirm]')`, "Convertir");
    await waitText("Faltan IMEI: Moto G24 (1 de 2).");
    assert.equal(last("/convert"), undefined, "nothing sent with a missing IMEI");
    await scan(`[id^="convert-"][id$="-scan"]`, imeiOf(202));
    refuseConversion = "VARIANT_HAS_OPEN_SALES";
    await click(`${dialog}.querySelector('[data-convert-confirm]')`, "Convertir");
    await waitText("Hay ventas por entregar con este producto");
    await waitText("Ventas por entregar:");
    await noRawCodes();
    await click(`${dialog}.querySelector('[data-convert-confirm]')`, "Convertir de nuevo");
    await waitText("«Moto G24» ahora es por unidad: 2 equipos registrados con su IMEI.");
    assert.deepEqual([motoP.kind, last("/convert").body.variants[0].units.length], ["UNIT", 2]);
    await waitFor(`${panel}.querySelector('[role="tab"][aria-selected="true"]')?.textContent==="Equipos"`, "pestaña Equipos tras convertir");
    checks.push("«Convertir a por unidad»: says what it needs, counts the IMEIs per variant (a missing one never sends), explains a refusal (sales to deliver, with their links) and converts with one IMEI per unit");

    // 7. Search by IMEI: the ficha opens on that phone with its history.
    await go("/dashboard/inventario");
    await waitFor(`document.querySelectorAll('[data-product-row]').length>=4`, "lista");
    await setValue("#inventory-search", A2.imei1);
    await evaluate(`document.querySelector('#inventory-search').form.requestSubmit()`);
    await waitFor(`location.search.includes("equipo=${A2.id}")`, "abre el equipo");
    await waitText("IMEI encontrado.");
    await waitFor(`${panel}?.querySelector('[data-unit="${A2.imei1}"] [data-unit-history]')`, "historial del equipo buscado");
    checks.push("Search by IMEI: an exact IMEI (Enter, what the reader sends) opens the ficha in «Equipos» with that phone's history");

    // 8. Vender: scanning an IMEI, the selector of phones and UNIT_NOT_AVAILABLE.
    await go("/dashboard/ventas");
    await waitText("El ticket está vacío");
    await setValue("#sell-search", A2.imei1);
    await evaluate(`document.querySelector('#sell-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
    await waitText(`Agregado: iPhone 13 · 128 GB · IMEI ${A2.imei1}.`);
    const ticket = `document.querySelector('aside[aria-label="Ticket de la venta"]')`;
    await waitFor(`${ticket}.querySelector('[data-line-unit="${A2.imei1}"]')`, "el equipo en el ticket");
    await setValue("#sell-search", "");
    await click(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Agregar una unidad de iPhone 13 · 128 GB'&&b.getClientRects().length)`, "una unidad más");
    await waitText("Falta elegir 1 equipo");
    await waitFor(`${ticket}.querySelector('[data-draft-state="saved"]')`, "borrador");
    takeOnConfirm = A1.id;
    await click(`${ticket}.querySelector('[data-confirm-later]')`, "Confirmar, entregar después");
    await waitFor(`${dialog}?.querySelector('[data-unit-picker]')`, "selector de equipos");
    await waitFor(`${dialog}.querySelector('[data-pick="${A1.imei1}"]')`, "equipos disponibles");
    await shot("1440-selector-vender");
    await evaluate(`${dialog}.querySelector('[data-pick="${A1.imei1}"] input').click()`);
    assert.equal(await evaluate(`${dialog}.querySelector('[data-pick="${A2.imei1}"] input').checked`), true, "the scanned phone stays chosen");
    await click(`${dialog}.querySelector('[data-picker-confirm]')`, "Usar estos equipos");
    await waitFor(`${dialog}?.querySelector('[data-picker-notice]')`, "otra venta lo tomó");
    await waitText("Uno de los equipos elegidos ya no está disponible");
    await noRawCodes();
    await waitFor(`!${dialog}.querySelector('[data-pick="${A1.imei1}"]')&&${dialog}.querySelector('[data-pick="${newA}"]')`, "A1 ya no aparece");
    await evaluate(`${dialog}.querySelector('[data-pick="${newA}"] input').click()`);
    await click(`${dialog}.querySelector('[data-picker-confirm]')`, "Usar estos equipos");
    await waitText("Venta confirmada");
    const sold = mutations.filter(m => m.path.endsWith("/confirm")).at(-1).body;
    assert.deepEqual(sold.units.map(pick => ({ ...pick, unitIds: [...pick.unitIds].sort() })), [{ inventoryItemId: iphone.id, unitIds: [A2.id, units.find(u => u.imei1 === newA).id].sort() }]);
    assert.deepEqual([status(A2), units.find(u => u.imei1 === newA).status], ["RESERVED", "RESERVED"]);
    checks.push("Vender: scanning an IMEI adds that phone to the ticket; a phone line without its phones opens the selector (IMEI and condition) before confirming; UNIT_NOT_AVAILABLE says so in plain words and asks for another one; the confirmation sends the chosen units");

    // 9. Pedidos: an order with a phone asks for it.
    await go("/dashboard/ventas/pedidos");
    const article = `[...document.querySelectorAll('article')].find(a=>a.textContent.includes("Comprador de celular"))`;
    await waitFor(article, "pedido");
    await evaluate(`[...${article}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Convertir a venta').click()`);
    await waitFor(`${article}.querySelector('select')`, "modo");
    await evaluate(`(()=>{const s=${article}.querySelector('select');s.value='CONFIRMED';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await evaluate(`[...${article}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Confirmar conversión').click()`);
    await waitFor(`${dialog}?.querySelector('[data-unit-picker]')&&${dialog}.querySelector('[data-pick="${newB}"]')`, "selector del pedido");
    await evaluate(`${dialog}.querySelector('[data-pick="${newB}"] input').click()`);
    await click(`${dialog}.querySelector('[data-picker-confirm]')`, "Usar estos equipos");
    await waitFor(`location.pathname==='/dashboard/ventas/historial'`, "venta del pedido");
    const conversions = mutations.filter(m => m.path.endsWith("/convert-to-sale"));
    assert.deepEqual([conversions.length, "units" in conversions[0].body, conversions[1].body.units], [2, false, [{ inventoryItemId: iphone.id, unitIds: [units.find(u => u.imei1 === newB).id] }]]);
    assert.equal(units.find(u => u.imei1 === newB).status, "RESERVED");
    checks.push("Pedidos: converting an order with a phone asks for it in the same selector and sends the conversion again with the unit (RESERVED)");

    // 10. The sale's detail: the IMEIs of each line, the return phone by phone and the one of a line sold before the conversion.
    await go(`/dashboard/ventas/historial?venta=${deliveredPhones.id}`);
    const detail = `document.querySelector('[data-sale-detail="${deliveredPhones.id}"]')`;
    await waitFor(`${detail}?.querySelector('[data-line-imei="${A4.imei1}"]')`, "IMEI en la línea");
    await click(byText("Registrar devolución", detail), "Registrar devolución");
    await waitFor(`${detail}.querySelector('[data-return-unit="${A4.imei1}"]')`, "devolución por equipo");
    await setValue(`[data-return-unit="${A4.imei1}"] select`, "RESELLABLE");
    await setValue(`[data-return-unit="${A5.imei1}"] select`, "DAMAGED");
    await setValue("#return-reason", "Cambió de opinión / pantalla rota");
    await evaluate(`${detail}.querySelector('[data-return-unit="${A4.imei1}"]').scrollIntoView({block:"center"})`);
    await shot("1440-devolucion-por-equipo");
    await click(`${detail}.querySelector('[data-detail-return]')`, "Registrar devolución");
    await waitText("Devolución registrada.");
    assert.deepEqual(last("/returns").body.lines, [{ saleLineId: deliveredPhones.lines[0].id, receivedQuantity: 2, resellableQuantity: 1, damagedQuantity: 1, units: [{ unitId: A4.id, disposition: "RESELLABLE" }, { unitId: A5.id, disposition: "DAMAGED" }] }]);
    assert.deepEqual([status(A4), status(A5)], ["AVAILABLE", "DAMAGED"]);
    await waitFor(`${detail}?.querySelector('[data-line-imei="${A5.imei1}"]')?.textContent.includes("devuelto dañado")`, "estado devuelto");
    await go(`/dashboard/ventas/historial?venta=${legacySale.id}`);
    const legacy = `document.querySelector('[data-sale-detail="${legacySale.id}"]')`;
    await waitFor(legacy, "venta anterior");
    await click(byText("Registrar devolución", legacy), "Registrar devolución");
    await setValue(`[aria-label="Revendibles de Tablet A9"]`, "1");
    await setValue("#return-reason", "Devolución de una venta vieja");
    await click(`${legacy}.querySelector('[data-detail-return]')`, "Registrar devolución");
    await waitFor(`${legacy}.querySelector('[data-return-legacy]')`, "pide el IMEI");
    await waitText("Escribe el IMEI de cada equipo devuelto");
    await noRawCodes();
    const legacyImei = imeiOf(301);
    await setValue(`[data-return-legacy] [data-legacy-row="0"] input`, legacyImei);
    await click(`${legacy}.querySelector('[data-detail-return]')`, "Registrar devolución");
    await waitText("Devolución registrada.");
    assert.deepEqual(last("/returns").body.lines[0].units, [{ newUnit: { imei1: legacyImei }, disposition: "RESELLABLE" }]);
    assert.equal(units.find(u => u.imei1 === legacyImei).status, "AVAILABLE");
    checks.push("Sale detail: each line shows its IMEIs (and whether they came back); the return is marked phone by phone (resellable or damaged); a line sold before the conversion asks the returned phone's IMEI and registers it");

    // 11. 375 px: Registrar equipos, Equipos, the selector and the return, without overflow.
    await viewport(375);
    await go(`/dashboard/inventario?producto=${iphoneP.id}&variante=${iphone.id}`);
    await waitFor(`${panel}?.querySelector('[data-units-tab] [data-unit]')`, "Equipos en móvil");
    await noOverflow("Equipos 375");
    await evaluate(`${panel}.querySelector('[data-unit]').scrollIntoView({block:"start"})`);
    await shot("375-pestana-equipos");
    await click(`${panel}.querySelector('[data-open-receive]')`, "Registrar equipos");
    await waitFor(`${dialog}?.querySelector('[data-receive-units]')`, "registrar en móvil");
    await scan("[data-unit-scan]", imeiOf(401)); await scan("[data-unit-scan]", BAD_LUHN);
    await waitFor(`${dialog}.querySelectorAll('[data-unit-row]').length===2`, "filas en móvil");
    await noOverflow("Registrar equipos 375");
    await shot("375-registrar-equipos");
    await evaluate(`document.querySelector('[role="dialog"] button[aria-label="Cerrar"]').click()`);
    await go("/dashboard/ventas");
    await waitFor(`document.querySelector('[data-product="MOTO-G24"]')`, "productos en móvil");
    await click(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Agregar Moto G24 al ticket'&&b.getClientRects().length)`, "Moto G24");
    await click(`document.querySelector('[data-open-ticket]')`, "ticket");
    await waitFor(`${dialog}?.querySelector('[data-confirm-later]')&&${dialog}.querySelector('[data-draft-state="saved"]')`, "ticket móvil");
    await click(`${dialog}.querySelector('[data-confirm-later]')`, "Confirmar, entregar después");
    await waitFor(`${dialog}?.querySelector('[data-unit-picker] [data-pick]')`, "selector en móvil");
    await noOverflow("selector 375");
    await shot("375-selector-vender");
    await evaluate(`document.querySelector('[role="dialog"] [data-unit-picker]').closest('[role="dialog"]').querySelector('button[aria-label="Cerrar"]').click()`);
    const phoneSale = newSale("DELIVERED", [saleLine(iphone, 1, [A4])]); move(A4, "SOLD", "SALE_SOLD", "Venta", phoneSale.id);
    await go(`/dashboard/ventas/historial?venta=${phoneSale.id}`);
    const mobile = `document.querySelector('[data-sale-detail="${phoneSale.id}"]')`;
    await waitFor(mobile, "detalle móvil");
    await click(byText("Registrar devolución", mobile), "Registrar devolución");
    await waitFor(`${mobile}.querySelector('[data-return-unit="${A4.imei1}"]')`, "devolución móvil");
    await noOverflow("devolución 375");
    await evaluate(`${mobile}.querySelector('[data-return-unit="${A4.imei1}"]').scrollIntoView({block:"center"})`);
    await shot("375-devolucion-por-equipo");
    checks.push("375 px: «Equipos», «Registrar equipos», the selector of phones in Vender and the return phone by phone fit without horizontal overflow");

    assert.deepEqual(unknown.filter(entry => !entry.includes("/expenses/") && !entry.includes("/catalogs/") && !entry.includes("/publications")), [], "no unexpected route");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, error: error instanceof Error ? error.message.slice(0, 3000) : String(error), checks, unknown }, null, 2));
  process.exitCode = 1;
}
