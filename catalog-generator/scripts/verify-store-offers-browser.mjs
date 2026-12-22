import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// C-5 (docs/catalog-contract.md, 4.3 to 4.5): real Chromium and Next proxy against a simulated API with the rules of the store and of the
// offers. Inventario shows and hides references (several from the list, one from the ficha) and manages the offer of each variant, with its
// four states and the warning before a price pauses it; Vender shows the offer and its list price; Pedidos says that the sale keeps the
// price of the order. Each part runs at 1440 and at 375 px. Optional screenshots: STORE_OFFERS_SCREENSHOTS=<folder outside the repo>.
const checks = [], mutations = [], unknown = [], receipts = new Map(), sales = new Map();
class Fail extends Error { constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; } }
const now = () => new Date().toISOString();
const bogota = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
const day = (offset = 0) => bogota.format(new Date(Date.now() + offset * 86400000));
const shown = value => { const [y, m, d] = value.split("-"); return y === day().slice(0, 4) ? `${d}/${m}` : `${d}/${m}/${y}`; };

let products, items, orders, dropNext = false;
const catalog = { id: randomUUID(), publicId: randomUUID(), name: "Tienda de prueba", slug: "prueba", template: "TECH", active: true, archivedAt: null, logoUrl: null };
const bySku = sku => items.find(i => i.sku === sku), named = name => products.find(p => p.name === name), variantsOf = p => items.filter(i => i.productId === p.id);
const productOf = i => products.find(p => p.id === i.productId);
function seed() {
  products = []; items = []; mutations.length = 0; receipts.clear(); sales.clear();
  const add = (name, variants, extra = {}) => {
    const p = { id: randomUUID(), name, kind: "QUANTITY", hidden: true, photo: true, categoryHidden: false, version: 1, ...extra }; products.push(p);
    for (const v of variants) items.push({ id: randomUUID(), productId: p.id, name: v.label ? `${name} · ${v.label}` : name, stock: 8, cost: null, offer: null, termsVersion: 1, dataVersion: 1, photo: false, ...v });
  };
  add("Forro iPhone 13 Pro", [{ sku: "FORRO-TR", label: "Transparente", price: "50000" }, { sku: "FORRO-MN", label: "Mármol negro", price: "60000" }]);
  add("Cargador 20 W", [{ sku: "CARGADOR", price: "45000" }]);
  add("Cable USB-C", [{ sku: "CABLE", price: "18000" }], { photo: false });
  add("Vidrio templado", [{ sku: "VIDRIO", price: null, termsVersion: null }]);
  add("Audífonos", [{ sku: "AUDIFONOS", price: "90000" }], { hidden: false, categoryHidden: true });
  add("Cambio de pantalla", [{ sku: "SERV-PANTALLA", price: "80000", stock: 0 }], { kind: "SERVICE", hidden: false, photo: false });
  orders = [{ id: randomUUID(), customerName: "Compradora de prueba", customerPhone: "", customerEmail: null, customerAddress: null, customerConsentAt: null, customerConsentVersion: null, anonymizedAt: null, quotationSellerSnapshot: null, notes: null,
    status: "PENDING", total: "75000", createdAt: now(), quotationNumber: 1, convertedSale: null, items: [
      { productName: "Forro iPhone 13 Pro · Transparente", quantity: 1, unitPrice: "30000", subtotal: "30000", item: bySku("FORRO-TR") }, { productName: "Cargador 20 W", quantity: 1, unitPrice: "45000", subtotal: "45000", item: bySku("CARGADOR") }] }];
}
/** The rules of precioVigente (catalog-api/src/services/current-price.ts). */
function priced(i) {
  const o = i.offer, status = o && (day() < o.startsOn ? "SCHEDULED" : day() > o.endsOn ? "EXPIRED" : BigInt(o.price) < BigInt(i.price) ? "ACTIVE" : "PAUSED");
  return { currentPrice: status === "ACTIVE" ? o.price : i.price, offerApplied: status === "ACTIVE", offer: o && { ...o, status } };
}
/** The rules of store-eligibility.ts. */
const reasonsOf = (p, i) => [p.hidden && "HIDDEN", p.kind === "SERVICE" && "SERVICE", p.categoryHidden && "CATEGORY_HIDDEN", !i.price && "NO_PRICE", !p.photo && !i.photo && "NO_PHOTO"].filter(Boolean);
function storeOf(p) { const all = variantsOf(p).map(i => reasonsOf(p, i)), visible = all.some(r => !r.length); return { visible, reasons: visible ? [] : [...new Set(all.flat())] }; }
const variantView = i => ({ id: i.id, productId: i.productId, name: i.name, sku: i.sku, barcode: null, attributes: i.label ? [{ name: "Diseño", value: i.label }] : [], condition: "NEW", warrantyDays: 0, stock: i.stock, damagedStock: 0, atSupplierStock: 0,
  minimumStock: 0, dataVersion: i.dataVersion, stockVersion: 1, price: i.price, cost: i.cost, termsVersion: i.termsVersion, imageUrl: null, units: null, ...priced(i), store: { eligible: !reasonsOf(productOf(i), i).length, reasons: reasonsOf(productOf(i), i) } });
function productView(p) {
  const vs = variantsOf(p).map(variantView), prices = vs.map(v => v.price).filter(Boolean).map(BigInt).sort((a, b) => (a < b ? -1 : 1));
  return { id: p.id, name: p.name, kind: p.kind, status: "ACTIVE", archivedAt: null, version: p.version, brand: null, description: null, category: null, primaryImage: null, store: storeOf(p),
    summary: { variantCount: vs.length, stock: vs.reduce((t, v) => t + v.stock, 0), minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, withoutPrice: vs.filter(v => !v.price).length }, variants: vs };
}
function saleView(s) {
  const subtotal = s.lines.reduce((t, l) => t + BigInt(l.unitPrice) * BigInt(l.quantity), 0n), discount = s.lines.reduce((t, l) => t + BigInt(l.unitDiscount) * BigInt(l.quantity), 0n);
  return { id: s.id, status: s.status, version: s.version, currency: "COP", subtotal: subtotal.toString(), discountTotal: discount.toString(), total: (subtotal - discount).toString(), createdAt: s.createdAt, paymentMode: "LEGACY", customerId: null,
    customerNameSnapshot: null, customerName: null, customer: null, lines: s.lines, returns: [], warnings: [], payments: { mode: "LEGACY" } };
}
const once = (body, work) => {
  const hash = JSON.stringify({ ...body, requestId: null }), prior = receipts.get(body.operationId);
  if (prior) { if (prior.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { result: { result: prior.result, idempotent: true } }; }
  const result = work(); receipts.set(body.operationId, { hash, result }); return { result: { result, idempotent: false } };
};
const termsOf = (id, version) => { const i = items.find(x => x.id === id); if (!i) throw new Fail(404, "VARIANT_NOT_FOUND"); if (i.termsVersion !== version) throw new Fail(409, "TERMS_VERSION_CONFLICT"); return i; };

function mutate(method, p, body) {
  let m;
  if (method === "POST" && p === "/api/inventory/products/store-visibility") return once(body, () => {
    const found = body.productIds.map(id => products.find(x => x.id === id));
    if (found.some(x => !x)) throw new Fail(404, "PRODUCT_NOT_FOUND");
    const changed = found.filter(x => x.hidden !== body.storeHidden).length;
    for (const x of found) x.hidden = body.storeHidden;
    return { products: found.map(x => ({ id: x.id, store: storeOf(x), variants: [] })), changed };
  });
  if (method === "PUT" && (m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/offer$/))) return once(body, () => {
    const i = termsOf(m[1], body.expectedTermsVersion);
    if (body.endsOn < body.startsOn) throw new Fail(400, "OFFER_DATES_INVALID");
    if (BigInt(body.price) >= BigInt(i.price)) throw new Fail(409, "OFFER_NOT_BELOW_LIST_PRICE");
    i.offer = { price: body.price, startsOn: body.startsOn, endsOn: body.endsOn }; i.termsVersion++;
    return { variant: variantView(i) };
  });
  if (method === "POST" && (m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/offer\/remove$/))) return once(body, () => { const i = termsOf(m[1], body.expectedTermsVersion); i.offer = null; i.termsVersion++; return { variant: variantView(i) }; });
  if (method === "PATCH" && (m = p.match(/^\/api\/inventory\/variants\/([^/]+)$/))) return once(body, () => {
    const i = items.find(x => x.id === m[1]);
    if (i.dataVersion !== body.expectedDataVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (body.terms) { if (i.price) termsOf(i.id, body.terms.expectedVersion); i.price = body.terms.price; i.cost = body.terms.cost; i.termsVersion = (i.termsVersion ?? 0) + 1; } else i.dataVersion++;
    return { product: productView(productOf(i)) };
  });
  if (method === "POST" && p === "/api/inventory/prices") return once(body, () => { for (const x of body.items) { const i = termsOf(x.itemId, x.expectedTermsVersion); i.price = body.change.price; i.termsVersion++; } return { changed: body.items.length }; });
  if (method === "POST" && p === "/api/sales") { const s = { id: randomUUID(), status: "DRAFT", version: 1, lines: [], createdAt: now() }; sales.set(s.id, s); return { result: saleView(s) }; }
  if (method === "PATCH" && (m = p.match(/^\/api\/sales\/([^/]+)$/))) {
    const s = sales.get(m[1]);
    if (s.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    s.lines = body.lines.map(l => {
      const i = items.find(x => x.id === l.inventoryItemId), service = productOf(i).kind === "SERVICE", { currentPrice, offerApplied } = priced(i), price = l.unitPrice ?? currentPrice;
      if (l.finalUnitPrice !== undefined && BigInt(l.finalUnitPrice) > BigInt(price)) throw new Fail(400, "PRICE_ABOVE_LIST");
      const discount = l.finalUnitPrice !== undefined ? BigInt(price) - BigInt(l.finalUnitPrice) : BigInt(l.unitDiscount);
      return { id: randomUUID(), inventoryItemId: i.id, quantity: l.quantity, itemName: i.name, sku: i.sku, unitPrice: price, unitDiscount: discount.toString(), lineTotal: ((BigInt(price) - discount) * BigInt(l.quantity)).toString(), unitCost: i.cost,
        offerApplied, listPrice: service ? currentPrice : null, discountReason: l.discountReason ?? null, discountReasonCode: l.discountReasonCode ?? null, units: [], warranties: [] };
    });
    s.version++;
    return { result: saleView(s) };
  }
  if (method === "POST" && (m = p.match(/^\/api\/orders\/([^/]+)\/convert-to-sale$/))) {
    const order = orders.find(x => x.id === m[1]), different = order.items.filter(x => x.unitPrice !== priced(x.item).currentPrice);
    if (different.length && !body.acceptPriceDifference) throw new Fail(409, "PRICE_DIFFERENCE_REQUIRES_CONFIRMATION", { lines: different.map(x => ({ productName: x.productName, quantity: x.quantity, orderPrice: x.unitPrice, currentPrice: priced(x.item).currentPrice })) });
    const s = { id: randomUUID(), status: "DRAFT", version: 1, createdAt: now(), lines: order.items.map(x => ({ id: randomUUID(), inventoryItemId: x.item.id, quantity: x.quantity, itemName: x.item.name, sku: x.item.sku, unitPrice: x.unitPrice, unitDiscount: "0", lineTotal: x.subtotal })) };
    sales.set(s.id, s);
    return { sale: saleView(s), idempotent: false };
  }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  let m;
  if (p === "/api/me") return { user: { emailVerifiedAt: now(), hasLocalPassword: true } };
  { const ficha = p.match(/^\/api\/inventory\/variants\/([^/]+)\/suppliers$/); if (ficha) return { result: { itemId: ficha[1], suppliers: [] } }; } // «A quién le compro esto» (F2c-3): no purchases here
  if (p === "/api/receivables/settings" || p === "/api/inventory/summary") throw new Fail(404, "NOT_FOUND");
  if (p === "/api/dashboard/summary") return { success: true, today: { date: day(), salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" } };
  if (p === "/api/customers") return { success: true, customers: [], hasMore: false, page: 1 };
  if (p === "/api/inventory/categories") return { result: { categories: [] } };
  if (p === "/api/inventory/products") {
    const filter = { visible: x => storeOf(x).visible, hidden: x => x.kind !== "SERVICE" && x.hidden, missing: x => x.kind !== "SERVICE" && !x.hidden && !storeOf(x).visible }[q.get("store")] ?? (() => true);
    return { result: { products: products.filter(filter).map(productView), page: 1, pageSize: 24, hasMore: false } };
  }
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)$/))) { const found = products.find(x => x.id === m[1]); if (!found) throw new Fail(404, "PRODUCT_NOT_FOUND"); return { result: { product: productView(found), compatibleModels: [] } }; }
  if (/^\/api\/inventory\/items\/[^/]+\/(images|compatibilities)$/.test(p)) return { result: [] };
  if (/^\/api\/inventory\/variants\/[^/]+\/images$/.test(p)) return { result: { images: [] } }; // I-8a: «Fotos de esta variante»
  if (p === "/api/inventory/items") return { result: { page: 1, total: 1, items: items.filter(i => i.sku === q.get("q")).map(i => ({ id: i.id, name: i.name, sku: i.sku, stock: i.stock, minimumStock: 0, kind: productOf(i).kind,
    commercialTerms: i.price ? { unitSalePrice: i.price } : null, ...priced(i), imageUrl: null })) } };
  if ((m = p.match(/^\/api\/sales\/([^/]+)$/))) { const s = sales.get(m[1]); if (!s) throw new Fail(404, "NOT_FOUND"); return { result: saleView(s) }; }
  if (p === "/api/catalogs") return { catalogs: [catalog] };
  if (p === `/api/catalogs/${catalog.id}`) return { catalog };
  if (p === `/api/categories/catalog/${catalog.id}`) return { categories: [] };
  if (p.endsWith("/featured")) return { products: [], selectedCount: 0, validCount: 0, visible: false, warning: null };
  if (p.endsWith("/list")) return { products: [], page: 1, pageSize: 24, totalProducts: 0, totalFiltered: 0, totalPages: 1, needsCompletionCount: 0 };
  if (p.endsWith("/suggestions")) return { products: [] };
  if (p === `/api/orders/catalog/${catalog.id}`) return { orders, nextCursor: null };
  return null;
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339");
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  let raw = ""; for await (const chunk of req) raw += chunk;
  try {
    const body = raw ? JSON.parse(raw) : {};
    if (req.method !== "GET") mutations.push({ method: req.method, path: url.pathname, body });
    const result = req.method === "GET" ? read(url) : mutate(req.method, url.pathname, body);
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({}, 404); }
    if (req.method !== "GET" && dropNext) { dropNext = false; return reply({ success: false }, 503); } // applied, but its reply is lost
    return reply(result);
  } catch (error) {
    if (error instanceof Fail) return reply({ success: false, error: error.code, code: error.code, message: error.code, ...error.extra }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const js = JSON.stringify, norm = value => String(value ?? "").replace(/\s+/g, " ").trim();
    const text = async (selector = "body") => norm(await evaluate(`document.querySelector(${js(selector)})?.innerText`));
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = (value, selector = "body") => waitFor(`document.querySelector(${js(selector)})?.innerText.replace(/\\s+/g," ").includes(${js(value)})`, `${selector}: ${value}`);
    const gone = selector => waitFor(`!document.querySelector(${js(selector)})`, `sin ${selector}`);
    const press = async selector => { await waitFor(`(()=>{const b=document.querySelector(${js(selector)});return b&&!b.disabled})()`, `control ${selector}`); await evaluate(`document.querySelector(${js(selector)}).click()`); };
    const button = label => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${js(label)})`;
    const pressText = async label => { await waitFor(`(()=>{const b=${button(label)};return b&&!b.disabled})()`, label); await evaluate(`${button(label)}.click()`); };
    const setValue = async (selector, value) => {
      await waitFor(`document.querySelector(${js(selector)})`, selector);
      await evaluate(`(()=>{const e=document.querySelector(${js(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${js(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`);
    };
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: width < 768 ? 812 : 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async (name, selector) => {
      const folder = process.env.STORE_OFFERS_SCREENSHOTS; if (!folder) return;
      if (selector) await evaluate(`document.querySelector(${js(selector)})?.scrollIntoView({block:'center'})`);
      await new Promise(r => setTimeout(r, 300));
      const { data } = await command("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64"));
    };
    const fits = async label => assert.equal(await evaluate("document.documentElement.scrollWidth > window.innerWidth + 1"), false, `${label}: no horizontal overflow`);
    const go = async to => { await command("Page.navigate", { url: "about:blank" }); await command("Page.navigate", { url: `http://localhost:4338${to}` }); };
    const row = name => `[data-product-row="${named(name).id}"]`;
    const waitTag = (name, value) => waitFor(`document.querySelector(${js(`${row(name)} [data-store-tag]`)})?.lastChild.textContent===${js(value)}`, `${name}: ${value}`);
    const exists = selector => evaluate(`Boolean(document.querySelector(${js(selector)}))`);
    const writes = end => mutations.filter(x => x.path.endsWith(end));
    const message = value => waitText(value, "[data-panel-message]");

    for (const width of [1440, 375]) {
      seed(); await viewport(width);
      await go("/login"); await waitFor("location.hostname==='localhost'&&document.readyState==='complete'", "inicio"); await evaluate("localStorage.removeItem('vitrinaya-sell-draft')");

      // ---- The list: labels, filters, several at once.
      await go("/dashboard/inventario"); await waitTag("Forro iPhone 13 Pro", "Oculto"); await waitTag("Audífonos", "Categoría oculta");
      assert.equal(await exists(`${row("Cambio de pantalla")} [data-store-tag]`), false, "a service has no label");
      for (const name of ["Forro iPhone 13 Pro", "Cargador 20 W", "Cable USB-C", "Vidrio templado", "Cambio de pantalla"]) await press(`${row(name)} input[type=checkbox]`);
      await waitText("5 productos seleccionados", "[data-group-bar]"); await fits("selection"); await shot(`${width}-lista-seleccion`);
      assert.equal(await evaluate(`(()=>{const b=document.querySelector('[data-group-bar]').getBoundingClientRect();return b.left>=0&&b.right<=innerWidth&&b.bottom<=innerHeight&&[...document.querySelectorAll('[data-group-bar] button')].every(e=>e.getBoundingClientRect().height>=44&&e.scrollWidth<=e.clientWidth+1)})()`), true, "the actions fit and can be touched");
      // The reply is lost: «Reintentar» sends the same operation.
      dropNext = true; await press('[data-store-action="show"]'); await pressText("Reintentar");
      await waitText("2 productos salen en la tienda. 2 productos se mostrarán cuando tengan foto y precio. 1 servicio no cambió", "[data-store-result]");
      const sent = writes("/store-visibility"); assert.equal(sent.length, 2); assert.equal(sent[0].body.operationId, sent[1].body.operationId);
      assert.deepEqual([sent[0].body.productIds.length, sent[0].body.storeHidden], [4, false], "the service is not sent");
      for (const [name, label] of [["Forro iPhone 13 Pro", "En tienda"], ["Cargador 20 W", "En tienda"], ["Cable USB-C", "Sin foto"], ["Vidrio templado", "Sin precio"]]) await waitTag(name, label);
      await gone("[data-group-bar]"); await fits("list"); await shot(`${width}-lista`, row("Cable USB-C"));
      const filter = async (chip, names) => { await press(`[data-chip="${chip}"]`); await waitFor(`[...document.querySelectorAll('[data-product-row]')].map(r=>r.dataset.productRow).join()===${js(names.map(name => named(name).id).join())}`, `filtro ${chip}`); };
      await filter("storeMissing", ["Cable USB-C", "Vidrio templado", "Audífonos"]); await filter("inStore", ["Forro iPhone 13 Pro", "Cargador 20 W"]);
      await press("[data-select-page] input"); await waitText("2 productos seleccionados", "[data-group-bar]"); await press('[data-store-action="hide"]');
      await waitText("2 productos ocultos de la tienda.", "[data-store-result]"); await waitFor("document.querySelector('[data-inventory-empty]')", "no queda ninguno en tienda");
      await filter("storeHidden", ["Forro iPhone 13 Pro", "Cargador 20 W"]);
      checks.push(`${width}: list labels, the three filters, show and hide several, a lost reply retried with the same operationId, services left out`);

      // ---- The ficha: the switch.
      const toggle = "[data-store-switch] [role=switch]", state = value => waitFor(`document.querySelector(${js(toggle)})?.getAttribute('aria-checked')==='${value}'`, `interruptor ${value}`);
      await go(`/dashboard/inventario?producto=${named("Cable USB-C").id}`); await waitText("No sale en la tienda. Le falta foto.", "[data-store-detail]");
      await state(true); await press(toggle); await message("Producto oculto de la tienda."); await state(false);
      await press(toggle); await message("Se mostrará cuando tenga foto y precio."); await state(true);
      await go(`/dashboard/inventario?producto=${named("Cambio de pantalla").id}`); await waitText("Los servicios no salen en la tienda."); await gone(toggle);
      await go(`/dashboard/inventario?producto=${named("Forro iPhone 13 Pro").id}`); await waitText("Oculto: tus clientes no lo ven.", "[data-store-detail]");
      await press(toggle); await message("El producto ya sale en la tienda."); await waitText("Sale en la tienda.", "[data-store-detail]");
      checks.push(`${width}: the switch of the ficha with its reason; a service has none`);

      // ---- The offer: create, change, every state.
      const tr = bySku("FORRO-TR"), mn = bySku("FORRO-MN"), forro = `/dashboard/inventario?producto=${named("Forro iPhone 13 Pro").id}`;
      const offer = value => waitFor(`document.querySelector('[data-offer-section] [data-offer-state]')?.innerText.replace(/\\s+/g," ").trim()===${js(value)}`, value);
      const saveOffer = async (price, from, to) => { await fill("#offer-price", price); await setValue("#offer-starts", from); await setValue("#offer-ends", to); await press("[data-offer-save]"); };
      await press("#tab-card"); await waitFor("document.querySelector('#offer-title')?.textContent==='Oferta · Transparente'", "sección Oferta");
      assert.equal(await evaluate("document.querySelector('#offer-starts').value"), day(), "it starts today in Bogotá");
      await press("[data-offer-save]"); await waitText("Escribe el precio de oferta en pesos, mayor que cero.", "[data-offer-errors]"); await waitText("Elige la fecha de fin.", "[data-offer-errors]");
      await saveOffer("50000", day(), day(5)); await waitText("La oferta debe ser menor que el precio de lista ($ 50.000).", "[data-offer-errors]");
      assert.equal(writes("/offer").length, 0, "nothing was sent with errors");
      await saveOffer("40000", day(), day(5)); await message("Oferta guardada."); await offer(`Activa (hasta ${shown(day(5))})`);
      assert.deepEqual(tr.offer, { price: "40000", startsOn: day(), endsOn: day(5) }); await fits("offer"); await shot(`${width}-ficha-oferta`, "[data-offer-section]");
      // An unsaved change of the variant survives saving the offer.
      await fill("#card-sku", "SIN-GUARDAR"); await saveOffer("42000", day(2), day(9)); await offer(`Programada (desde ${shown(day(2))})`);
      assert.equal(await evaluate("document.querySelector('#card-sku').value"), "SIN-GUARDAR"); await shot(`${width}-oferta-programada`, "[data-offer-section]");
      tr.offer = { price: "42000", startsOn: day(-9), endsOn: day(-2) };
      await go(forro); await waitText("Oferta vencida", `[data-variant-row="${tr.id}"]`); await press("#tab-card"); await offer("Vencida"); await shot(`${width}-oferta-vencida`, "[data-offer-section]");
      await press("[data-offer-save]"); await waitText("La fecha de fin ya pasó", "[data-offer-errors]");
      await saveOffer("42000", day(-1), day(9)); await offer(`Activa (hasta ${shown(day(9))})`);

      // ---- Lowering the list price warns first; the offer is paused, not deleted, and comes back.
      await gone("[data-offer-pause]"); await fill("#card-price", "42000"); await waitText("la oferta de $ 42.000 quedará en pausa", "[data-offer-pause]"); await shot(`${width}-aviso-pausa`, "[data-offer-pause]");
      await press("[data-save-variant]"); await message("Variante guardada."); await offer("En pausa: el precio de lista es igual o menor que la oferta");
      await waitText("No se borró: volverá a aplicar si subes el precio de lista por encima de $ 42.000 y sigue en fecha", "[data-offer-current]"); await gone("[data-offer-pause]"); await shot(`${width}-oferta-en-pausa`, "[data-offer-section]");
      assert.deepEqual([tr.price, tr.offer.price], ["42000", "42000"], "a paused offer is kept");
      await fill("#card-price", "50000"); await press("[data-save-variant]"); await offer(`Activa (hasta ${shown(day(9))})`);
      // The other variant, from the selector; then an error of the API, in Spanish: the price changed in another tab.
      await setValue("#card-variant", mn.id); await waitFor("document.querySelector('#offer-title')?.textContent==='Oferta · Mármol negro'", "otra variante");
      await saveOffer("55000", day(), day(3)); await offer(`Activa (hasta ${shown(day(3))})`);
      mn.termsVersion++; await saveOffer("54000", day(), day(3)); await waitText("El precio cambió"); assert.doesNotMatch(await text(), /[A-Z]{4,}_[A-Z]+/, "no raw code");
      await pressText("Recargar"); await waitFor(`!${button("Recargar")}&&!document.body.innerText.includes('Actualizando…')`, "ficha recargada"); assert.equal(mn.offer.price, "55000");
      checks.push(`${width}: an offer created, changed, scheduled, expired, paused and back; the warning before the price pauses it; API errors in Spanish`);

      // ---- The bulk price warns per row and above; then the offer is removed.
      await press("#tab-variants"); for (const i of [tr, mn]) await press(`[data-variant-row="${i.id}"] input`);
      await waitText("$ 42.000", `[data-variant-row="${tr.id}"]`); await shot(`${width}-ficha-variantes`, "#panel-variants");
      await press("[data-open-bulk]"); await fill("#bulk-value", "50000"); await press("[data-bulk-review]"); await waitText("1 oferta quedará en pausa", "[data-bulk-pause]");
      assert.equal(await text(`[data-preview-row="${mn.id}"] [data-row-pause]`), "La oferta de $ 55.000 quedará en pausa"); assert.equal(await exists(`[data-preview-row="${tr.id}"] [data-row-pause]`), false);
      await fits("bulk"); await shot(`${width}-precio-masivo`, "[data-bulk-pause]"); await press("[data-bulk-confirm]"); await message("Precio cambiado en 2 variantes."); await waitText("Oferta en pausa", `[data-variant-row="${mn.id}"]`);
      await press(`[data-variant-row="${mn.id}"] button`); await press("#tab-card"); await press("[data-offer-remove]"); await message("Oferta quitada."); await gone("[data-offer-current]"); assert.equal(mn.offer, null);
      checks.push(`${width}: the bulk price warns which offers it pauses; the offer is removed`);

      bySku("CARGADOR").offer = { price: "40000", startsOn: day(), endsOn: day(1) }; await go("/dashboard/inventario"); await waitText("Oferta $ 40.000", `${row("Cargador 20 W")} [data-row-offer]`); bySku("CARGADOR").offer = null;

      // ---- Vender: «Oferta» and the list price crossed out; a cut is measured against the offer.
      const phone = width < 1024, root = phone ? "[role=dialog]" : 'aside[aria-label="Ticket de la venta"]', line = sku => `${root} [data-ticket-line="${sku}"]`, chip = '[data-variant-chip="FORRO-TR"]';
      const openTicket = async () => { if (!phone) return; const ticket = `[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Ver ticket|^Ticket|Cobrar/.test(b.innerText.trim())&&!b.closest('[role=dialog]'))`; await waitFor(ticket, "abrir el ticket"); await evaluate(`${ticket}.click()`); };
      await go("/dashboard/ventas"); await press(`[data-product-group="${named("Forro iPhone 13 Pro").id}"] [data-open-variants]`);
      await waitText("$ 42.000", chip); await waitText("Oferta", chip); await waitText("$ 50.000", `${chip} s`); assert.equal(await exists('[data-variant-chip="FORRO-MN"] [data-offer-tag]'), false);
      await fits("sell"); await shot(`${width}-vender-productos`, chip);
      await press(chip); await press('[data-product="CARGADOR"] button'); await openTicket();
      await waitText("$ 87.000", `${root} [data-ticket-total]`); // 42.000 + 45.000 (F4-7: Vender shows no services)
      assert.equal(await exists('[data-product="SERV-PANTALLA"]'), false, "no service card in Vender");
      await waitText("$ 42.000 c/u", line("FORRO-TR")); await waitText("Oferta", line("FORRO-TR")); await waitText("$ 50.000", `${line("FORRO-TR")} s`);
      assert.equal(await exists(`${line("CARGADOR")} [data-offer-tag]`), false);
      await fits("ticket"); await shot(`${width}-vender-oferta`, line("FORRO-TR"));
      const editor = `${line("FORRO-TR")} [data-price-editor]`;
      await press(`${line("FORRO-TR")} [data-price-button]`); await waitText("Precio de oferta $ 42.000 · de lista $ 50.000", editor);
      await fill(`${editor} input`, "45000"); await press(`${line("FORRO-TR")} [data-cut-apply]`); await waitText("no puede ser mayor que el de oferta ($ 42.000)", editor);
      await fill(`${editor} input`, "40000"); await press(`${line("FORRO-TR")} [data-reason-chip=NEGOTIATION]`); await press(`${line("FORRO-TR")} [data-cut-apply]`);
      await waitText("$ 42.000 → $ 40.000 · rebaja $ 2.000", line("FORRO-TR")); await waitText("$ 85.000", `${root} [data-ticket-total]`);
      await waitFor(`document.querySelector(${js(`${root} [data-draft-state]`)})?.dataset.draftState==='saved'`, "borrador guardado");
      // A saved ticket keeps its labels after a reload.
      await go("/dashboard/ventas"); await waitText("Cargador 20 W"); await openTicket(); await waitText("rebaja $ 2.000", line("FORRO-TR")); await waitText("Oferta", line("FORRO-TR")); await waitText("$ 50.000", `${line("FORRO-TR")} s`);
      checks.push(`${width}: Vender labels the offer and crosses out the list price (product, restored ticket; no service card since F4-7); the cut is measured against the offer`);

      // ---- Pedidos: the sale keeps the price of the order.
      await go("/dashboard/ventas/pedidos"); await pressText("Convertir a venta"); await waitText("Se respeta el precio del pedido, el que vio el cliente."); await pressText("Confirmar conversión");
      await waitText("La venta respeta el precio del pedido.", "[data-price-confirmation]");
      assert.equal(await text("[data-price-differences]"), "Forro iPhone 13 Pro · Transparente Precio del pedido: $ 30.000 · Precio de hoy: $ 42.000", "only the product whose price changed, with both prices");
      assert.doesNotMatch(await text(), /ficha comercial vigente|precios actuales/); await fits("order"); await shot(`${width}-pedido-precio`, "[data-price-confirmation]");
      await pressText("Convertir con el precio del pedido"); await waitText("Venta creada"); await waitFor(`document.body.innerText.includes('Total actual: $75.000 COP')`, "total del pedido");
      assert.deepEqual(writes("/convert-to-sale").map(x => x.body.acceptPriceDifference), [false, true]);
      checks.push(`${width}: the order says the sale keeps its price and shows both`);
    }
  });
  assert.deepEqual(unknown, [], "every call is a known route");
  console.log(JSON.stringify({ success: true, checks }, null, 2));
} catch (error) { console.error(error); console.error(JSON.stringify({ checks, unknown: [...new Set(unknown)] }, null, 2)); process.exitCode = 1; }
