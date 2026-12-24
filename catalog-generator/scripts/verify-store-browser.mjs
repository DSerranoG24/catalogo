import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// C-6 (docs/catalog-contract.md, 4.6, 4.7b and 5): real Chromium and Next proxy against a simulated API with the rules of the store. The
// wizard, the four tabs of Catálogo, the preview, the draft, the publication, the danger zone and the redirections of the old screens, at
// 1440 and at 375 px. The design is docs/diseno/catalogo.png. Optional screenshots: STORE_SCREENSHOTS=<folder outside the repo>.
const checks = [], mutations = [], unknown = [], receipts = new Map();
class Fail extends Error { constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; } }
const TAKEN = "celulares", day = offset => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(Date.now() + offset * 86400000));
const art = (color, glyph) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="${color}"/><text x="40" y="53" font-size="38" text-anchor="middle">${glyph}</text></svg>`)}`;

let store, business, categories, products, banners, dropNext = false, deployed = true;
const profile = ["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "themePreset", "layoutPreset", "archivedAt"];
// «Mi negocio» (C-7): the store answers the data of the ficha.
const FICHA = ["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl"];
const ficha = data => ({ ...Object.fromEntries(FICHA.map(key => [key, null])), businessName: "", country: "CO", ...data });
function seed() {
  store = null; business = null; banners = []; receipts.clear(); mutations.length = 0;
  categories = ["Celulares", "Accesorios", "Audio", "Repuestos"].map(name => ({ id: randomUUID(), name, hidden: false }));
  const add = (name, category, photo, variants, extra = {}) => ({ id: randomUUID(), name, categoryId: categories.find(c => c.name === category)?.id ?? null, photo, hidden: false, featuredAt: null, variants, ...extra });
  products = [
    add("Forro iPhone 13 Pro", "Accesorios", art("#DDE6FF", "📱"), [{ label: "Transparente", price: 25000, list: 30000 }, { label: "Mármol negro", price: 35000, state: "LOW" }, { label: "Rojo", price: 40000 }, { label: "Azul", price: 45000 }], { featuredAt: 3 }),
    add("Samsung Galaxy A54 128 GB", "Celulares", art("#E9E2FF", "📲"), [{ label: "Nuevo", price: 1299000, list: 1450000 }], { featuredAt: 2 }),
    add("Cargador 20 W USB-C", "Accesorios", art("#DFF3FF", "🔌"), [{ price: 45000, state: "OUT" }]),
    add("Cable USB-C 1 m", "Accesorios", art("#FFF0DC", "🔋"), [{ price: 18000 }]),
    add("Audífonos inalámbricos Pro", "Audio", art("#FFEEDD", "🎧"), [{ label: "Negro", price: 65000 }, { label: "Blanco", price: 65000 }], { hidden: true }),
    add("Vidrio templado 9D", "Accesorios", null, [{ price: 15000 }]),
    add("Xiaomi Redmi Note 13", "Celulares", art("#EAF1FF", "📱"), [{ price: null }]),
    add("Parlante portátil", null, art("#E4F7EC", "🔊"), [{ price: 89000 }]),
  ];
}
const categoryOf = p => categories.find(c => c.id === p.categoryId) ?? null;
/** The rules of store-eligibility.ts and owner-store.ts. */
function view(p) {
  const reasons = [p.hidden && "HIDDEN", categoryOf(p)?.hidden && "CATEGORY_HIDDEN", !p.variants.some(v => v.price) && "NO_PRICE", !p.photo && "NO_PHOTO"].filter(Boolean), visible = !reasons.length;
  const priced = p.variants.filter(v => v.price), prices = priced.map(v => v.price), low = priced.find(v => v.price === Math.min(...prices)), states = p.variants.map(v => v.state ?? "AVAILABLE"), category = categoryOf(p);
  return { id: p.id, name: p.name, category: category && { id: category.id, name: category.name }, imageUrl: p.photo, featured: p.featuredAt !== null, storeHidden: p.hidden, store: { visible, reasons },
    group: visible ? "visible" : reasons.some(r => r === "HIDDEN" || r === "CATEGORY_HIDDEN") ? "hidden" : reasons.includes("NO_PHOTO") ? "noPhoto" : "noPrice", variantCount: p.variants.length, visibleVariants: visible ? priced.length : 0,
    price: low ? { min: String(low.price), max: String(Math.max(...prices)), listPrice: low.list ? String(low.list) : null, offerEndsOn: low.list ? day(7) : null } : null, offerVariants: p.variants.filter(v => v.list).length,
    availability: states.includes("AVAILABLE") ? "AVAILABLE" : states.includes("LOW") ? "LOW" : "OUT", lowVariants: states.filter(s => s === "LOW").length, outVariants: states.filter(s => s === "OUT").length };
}
const rows = () => products.map(view), shownIn = row => row.store.visible;
function listProducts(q) {
  const all = rows(), matches = { all: () => true, offer: r => shownIn(r) && r.offerVariants > 0 }, pick = matches[q.get("filter")] ?? (r => r.group === q.get("filter")), plain = v => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const found = all.filter(r => pick(r) && (!q.get("q") || plain(r.name).includes(plain(q.get("q")))) && (!q.get("categoryId") || (q.get("categoryId") === "none" ? !r.category : r.category?.id === q.get("categoryId"))));
  const count = group => all.filter(r => r.group === group).length;
  return { counts: { all: all.length, visible: count("visible"), hidden: count("hidden"), noPhoto: count("noPhoto"), noPrice: count("noPrice"), offer: all.filter(matches.offer).length, featured: all.filter(r => r.featured).length }, products: found, total: found.length, page: 1, pageSize: 24, hasMore: false };
}
const tally = list => ({ productCount: list.length, visibleCount: list.filter(shownIn).length });
const listCategories = () => ({ categories: categories.map(c => ({ id: c.id, name: c.name, icon: null, hidden: c.hidden, ...tally(rows().filter(r => r.category?.id === c.id)) })), withoutCategory: tally(rows().filter(r => !r.category)) });
const featured = () => products.filter(p => p.featuredAt !== null).sort((a, b) => b.featuredAt - a.featuredAt).map(view);
function storeView() {
  if (!store) return null;
  if (business) { store.name = business.businessName; for (const key of FICHA) store[key] = business[key]; }
  return { ...store, businessSaved: Boolean(business), missing: [!store.name && "NAME", !store.whatsappPhone && "WHATSAPP"].filter(Boolean) };
}
const target = b => { const found = b.linkType === "PRODUCT" ? rows().find(r => r.id === b.linkValue) : b.linkType === "CATEGORY" ? listCategories().categories.find(c => c.id === b.linkValue) : null; return found ? { name: found.name, visible: "store" in found ? found.store.visible : found.visibleCount > 0 } : null; };
/** The answer of the public API: only what is shown, never a number of units. */
function publicCatalog() {
  const shown = rows().filter(shownIn), others = { id: "otros", name: "Otros" }, ids = new Set(shown.map(r => r.id)), list = [...categories.filter(c => shown.some(r => r.category?.id === c.id)).map(({ id, name }) => ({ id, name })), ...(shown.some(r => !r.category) ? [others] : [])];
  const business = Object.fromEntries(Object.entries(store).filter(([key]) => !["id", "published", "active", "nit", "quotationTerms", "archivedAt"].includes(key)));
  return { source: "INVENTORY", ...business, categories: list, featuredProductIds: featured().filter(shownIn).map(r => r.id),
    banners: banners.filter(b => b.active && (b.linkType === "EXTERNAL" || target(b)?.visible)).map((b, position) => ({ id: b.id, title: b.title, subtitle: b.subtitle, imageUrl: b.imageUrl, linkType: b.linkType, linkValue: b.linkValue, position })),
    products: shown.map(r => { const p = products.find(x => x.id === r.id); return { id: r.id, name: r.name, brand: null, description: null, category: r.category ?? others, images: [{ id: r.id, url: r.imageUrl, alt: null }], featured: r.featured, price: r.price, hasOffer: r.offerVariants > 0, availability: r.availability, variantCount: r.variantCount, variantId: p.variants.length === 1 ? randomUUID() : null, variantLabels: p.variants.flatMap(v => v.label ?? []) }; }).filter(r => ids.has(r.id)) };
}
const once = (body, work) => {
  const hash = JSON.stringify({ ...body, requestId: null }), prior = receipts.get(body.operationId);
  if (prior) { if (prior.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { result: { result: prior.result, idempotent: true } }; }
  const result = work(); receipts.set(body.operationId, { hash, result }); return { result: { result, idempotent: false } };
};
function mutate(method, p, body) {
  let m;
  if (method === "POST" && p === "/api/store") return once(body, () => {
    if (store) throw new Fail(409, "STORE_EXISTS");
    if (body.link === TAKEN) throw new Fail(409, "STORE_LINK_TAKEN");
    store = { id: randomUUID(), ...Object.fromEntries(profile.map(key => [key, null])), publicId: body.link, slug: body.link, template: body.template, active: false, published: false };
    if (!business?.businessName && !body.name) throw new Fail(400, "INVALID_STORE_INPUT");
    business = ficha({ ...business, businessName: business?.businessName || body.name, whatsappPhone: business?.whatsappPhone ?? body.whatsappPhone ?? null });
    return { store: storeView() };
  });
  if (method === "PUT" && p === "/api/store/publication") return once(body, () => {
    if (body.published && storeView().missing.length) throw new Fail(409, "STORE_INCOMPLETE", { missing: storeView().missing });
    store.published = store.active = body.published; return { store: storeView() };
  });
  if (method === "PUT" && p === "/api/store/featured") return once(body, () => {
    const found = products.find(x => x.id === body.productId);
    if (body.featured && featured().length >= 5) throw new Fail(409, "FEATURED_LIMIT");
    found.featuredAt = body.featured ? Date.now() : null; return { product: view(found) };
  });
  if (method === "PUT" && p === "/api/store/categories") return once(body, () => {
    if (body.categories.length !== categories.length) throw new Fail(409, "CATEGORY_LIST_CHANGED");
    categories = body.categories.map(({ id, hidden }) => ({ ...categories.find(c => c.id === id), hidden })); return listCategories();
  });
  if (method === "POST" && p === "/api/inventory/products/store-visibility") return once(body, () => {
    const found = body.productIds.map(id => products.find(x => x.id === id)); for (const x of found) x.hidden = body.storeHidden;
    return { products: found.map(x => ({ id: x.id, store: view(x).store, variants: [] })), changed: found.length };
  });
  if (method === "PUT" && store && p === `/api/catalogs/${store.id}`) { Object.assign(store, body); return { success: true, catalog: store }; }
  if (method === "POST" && store && p === `/api/catalogs/${store.id}/delete-permanently`) { store = null; return { success: true }; }
  if (method === "PUT" && store && (m = p.match(/\/banners\/([^/]+)$/))) { Object.assign(banners.find(b => b.id === m[1]), body); return { success: true }; }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } };
  { const ficha = p.match(/^\/api\/inventory\/variants\/([^/]+)\/suppliers$/); if (ficha) return { result: { itemId: ficha[1], suppliers: [] } }; } // «A quién le compro esto» (F2c-3): no purchases here
  if (p === "/api/dashboard/summary") return { success: true, today: { date: day(0), salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" } };
  if (p.startsWith("/api/store") && !deployed) throw new Fail(404, "ROUTE_NOT_FOUND");
  if (p === "/api/business-profile") { if (!deployed) throw new Fail(404, "ROUTE_NOT_FOUND"); return { result: { saved: Boolean(business), version: business ? 1 : 0, profile: business ?? ficha() } }; }
  if (p === "/api/store") return { result: { store: storeView() } };
  if (p === "/api/store/link") return { result: { link: q.get("link"), available: q.get("link") !== TAKEN } };
  if (p === "/api/store/products") return { result: listProducts(q) };
  if (p === "/api/store/featured") return { result: { products: featured(), limit: 5, minimum: 3 } };
  if (p === "/api/store/categories") return { result: listCategories() };
  if (p === "/api/store/preview") return { result: { catalog: publicCatalog() } };
  if (p === "/api/inventory/categories") return { result: { categories: categories.map((c, position) => ({ id: c.id, name: c.name, icon: null, position, version: 1, productCount: 1 })) } };
  if (p === "/api/catalogs") return { catalogs: store ? [store] : [] };
  if (store && p === `/api/catalogs/${store.id}/banners`) return { banners: banners.map((b, position) => ({ ...b, position, target: target(b) })) };
  if (store && p === `/api/catalogs/${store.id}/deletion-preview`) return { preview: { name: store.name, slug: store.slug, products: 0, photos: 0, categories: 0, banners: banners.length, reviews: 0, orders: 2, ordersWithSale: 0 } };
  if (store && p === `/api/orders/catalog/${store.id}`) return { orders: [], nextCursor: null };
  if (p.startsWith("/api/inventory/")) throw new Fail(404, "PRODUCT_NOT_FOUND");
  return null;
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339"), chunks = [];
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    if (req.method === "POST" && store && url.pathname === `/api/catalogs/${store.id}/banners`) {
      const value = name => raw.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^]*?)\\r\\n--`))?.[1];
      banners.push({ id: randomUUID(), title: value("title"), subtitle: value("subtitle") || null, linkType: value("linkType"), linkValue: value("linkValue"), active: value("active") === "true", imageUrl: "https://images.example.invalid/banner.webp" });
      mutations.push({ path: url.pathname, body: { title: value("title"), linkType: value("linkType"), linkValue: value("linkValue") } }); return reply({ success: true }, 201);
    }
    const body = raw ? JSON.parse(raw) : {};
    if (req.method !== "GET") mutations.push({ path: url.pathname, body });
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
    const js = JSON.stringify, norm = value => String(value ?? "").replace(/\s+/g, " ").trim(), product = name => products.find(p => p.name === name), category = name => categories.find(c => c.name === name);
    const text = async (selector = "body") => norm(await evaluate(`document.querySelector(${js(selector)})?.innerText`));
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = (value, selector = "body") => waitFor(`document.querySelector(${js(selector)})?.innerText.replace(/\\s+/g," ").includes(${js(value)})`, `${selector}: ${value}`);
    const gone = selector => waitFor(`!document.querySelector(${js(selector)})`, `sin ${selector}`);
    const press = async selector => { await waitFor(`(()=>{const b=document.querySelector(${js(selector)});return b&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'})()`, `control ${selector}`); await evaluate(`document.querySelector(${js(selector)}).click()`); };
    const button = label => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${js(label)})`;
    const pressText = async label => { await waitFor(`(()=>{const b=${button(label)};return b&&!b.disabled})()`, label); await evaluate(`${button(label)}.click()`); };
    const choose = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${js(selector)});Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${js(value)});e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const exists = selector => evaluate(`Boolean(document.querySelector(${js(selector)}))`);
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: width < 768 ? 812 : 1024, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async (name, full = false, top = true) => {
      const folder = process.env.STORE_SCREENSHOTS; if (!folder) return;
      const width = await evaluate("window.innerWidth"), height = await evaluate("window.innerHeight");
      // The whole page in a taller window, so the preview stays drawn.
      if (full) await command("Emulation.setDeviceMetricsOverride", { width, height: Math.min(await evaluate("document.documentElement.scrollHeight"), 3000), deviceScaleFactor: 1, mobile: width < 768 });
      if (top) await evaluate("window.scrollTo(0,0)"); await new Promise(r => setTimeout(r, 1200));
      const { data } = await command("Page.captureScreenshot", { format: "png" });
      if (full) await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
      fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64"));
    };
    const fits = async label => assert.equal(await evaluate("document.documentElement.scrollWidth > window.innerWidth + 1"), false, `${label}: no horizontal overflow`);
    const touch = async label => assert.deepEqual(await evaluate(`[...document.querySelectorAll('main button, main select, main input:not([type=file]):not([type=radio]):not([type=checkbox])')].filter(e=>e.getClientRects().length&&!e.closest('.sr-only')&&e.getBoundingClientRect().height<43.5).map(e=>e.outerHTML.slice(0,90))`), [], `${label}: controls of 44 px`);
    const go = async to => { await command("Page.navigate", { url: "about:blank" }); await command("Page.navigate", { url: `http://localhost:4338${to}` }); };
    const tab = async id => { await press(`[data-tab="${id}"]`); await waitFor(`document.querySelector('[data-tab="${id}"]').getAttribute('aria-current')==='page'`, `pestaña ${id}`); };
    const figures = async values => waitFor(`[...document.querySelectorAll('[data-figure-value]')].map(e=>e.textContent).join()===${js(values.join())}`, `cifras ${values}`);
    const names = list => waitFor(`[...document.querySelectorAll('[data-store-row]')].map(e=>e.dataset.storeRow).join()===${js(list.map(name => product(name).id).join())}`, `productos ${list}`);
    const row = name => `[data-store-row="${product(name).id}"]`;
    const writes = end => mutations.filter(x => x.path.endsWith(end));
    // The preview is a page of the same origin: its content is read as any other.
    const frame = `document.querySelector('[data-store-preview] iframe')?.contentDocument`;
    const inPreview = value => waitFor(`${frame}?.querySelector('[data-store-frame]')?.innerText.includes(${js(value)})`, `vista previa: ${value}`);
    const notInPreview = value => waitFor(`(()=>{const f=${frame}?.querySelector('[data-store-frame]');return f&&!f.innerText.includes(${js(value)})})()`, `vista previa sin ${value}`);

    for (const width of [1440, 375]) {
      const phone = width < 768, withPreview = async work => { if (phone) { await press("[data-open-preview]"); await waitFor("document.querySelector('[role=dialog] [data-store-preview]')", "vista previa abierta"); } await work(); if (phone) { await evaluate("document.querySelector('[role=dialog] button[aria-label=\"Cerrar\"], [role=dialog] button')?.click()"); await gone("[role=dialog]"); } };
      seed(); await viewport(width);

      // ---- The old screens lead here; a screen published before its API says so.
      deployed = false; await go("/dashboard/catalogos"); await waitText("Esta pantalla se está publicando"); assert.equal(await evaluate("location.pathname"), "/dashboard/catalogo"); deployed = true;
      for (const old of ["/dashboard/catalogos/nuevo", `/dashboard/catalogos/${randomUUID()}`]) { await go(old); await waitFor("location.pathname==='/dashboard/catalogo'&&document.querySelector('[data-store-wizard]')", `redirección de ${old}`); }
      // Without a store, Pedidos offers to create it.
      await go("/dashboard/ventas/pedidos"); await waitText("Todavía no tienes una tienda", "[data-orders-without-store]");
      checks.push(`${width}: the three old addresses redirect; an API not published yet is explained; Pedidos without a store`);

      // ---- The wizard.
      await go("/dashboard/catalogo"); await waitText("Paso 1 de 2", "[data-store-wizard]"); await gone("[data-copy-link]");
      await press("[data-wizard-next]"); await waitFor("document.querySelector('#store-name-error')&&document.querySelector('#store-link-error')", "errores del paso 1");
      await fill("#store-name", "Celulares DSerrano"); await waitFor("document.querySelector('#store-link').value==='celulares-dserrano'", "enlace del nombre");
      await fill("#store-link", "Celulares"); await press("[data-wizard-next]"); await waitText("Ese enlace ya está en uso. Elige otro.", "#store-link-error");
      await fits("wizard 1"); await touch("wizard 1"); await shot(`${width}-asistente-1`);
      await fill("#store-link", "celulares-dserrano"); assert.equal(await exists("[data-wizard-business]"), false); await fill("#store-phone", "601 234 5678"); await press("[data-wizard-next]"); await waitText("Escribe un celular de 10 dígitos", "#store-phone-error");
      await fill("#store-phone", "+57 "); await press("[data-wizard-next]"); await waitText("Paso 2 de 2", "[data-store-wizard]");
      await press("[data-wizard-template=TECH] input"); await fits("wizard 2"); await touch("wizard 2"); await shot(`${width}-asistente-2`, phone);
      // The reply is lost: the same operation answers with the store already created.
      dropNext = true; await press("[data-wizard-create]"); await pressText("Reintentar"); await waitText("Tu tienda está en borrador", "[data-store-draft]");
      const created = writes("/api/store"); assert.equal(created.length, 2); assert.equal(created[0].body.operationId, created[1].body.operationId);
      assert.deepEqual([store.publicId, store.template, business.businessName, business.whatsappPhone, store.published], ["celulares-dserrano", "TECH", "Celulares DSerrano", null, false], "the name is kept in the ficha");
      checks.push(`${width}: the wizard checks name, link (taken) and WhatsApp, and a lost reply does not create two stores`);

      // ---- A draft: what is missing, no public links, the preview works.
      await waitText("Para publicarla falta el WhatsApp.", "[data-store-missing]"); for (const selector of ["[data-publish]", "[data-copy-link]", "[data-view-store]"]) assert.equal(await exists(selector), false, selector);
      await withPreview(() => inPreview("Forro iPhone 13 Pro"));
      await press("[data-complete-store]"); await waitFor("location.pathname==='/dashboard/cuenta/negocio'&&document.querySelector('#business-whatsappPhone')", "Mi negocio");
      Object.assign(business, { whatsappPhone: "+573001234567", address: "Calle 10 # 4-21, Bogotá", businessHours: "Lunes a sábado, 9:00 a. m. a 7:00 p. m.", email: "hola@example.invalid", instagramUrl: "https://instagram.com/dserrano" }); await go("/dashboard/catalogo");
      await waitText("Solo tú la ves.", "[data-store-missing]"); await shot(`${width}-borrador`, phone);
      await press("[data-publish]"); await waitText("Tu tienda ya es pública", "[data-store-notice]"); await gone("[data-store-draft]");
      assert.equal(await evaluate("document.querySelector('[data-view-store]').getAttribute('href')"), "http://localhost:4338/c/celulares-dserrano"); assert.equal(await exists("[data-copy-link]"), true);
      checks.push(`${width}: the draft says what is missing, is previewed by its owner and has no public link until it is published`);

      // ---- Productos.
      await tab("productos"); await figures([5, 1, 1, 1]); await waitText("2 destacados · 2 en oferta", '[data-store-figure="En tienda"]');
      await waitText("$ 25.000 – 45.000", row("Forro iPhone 13 Pro")); await waitText("1 variante en oferta", row("Forro iPhone 13 Pro")); await waitText("últimas unidades en 1 variante", row("Forro iPhone 13 Pro"));
      await waitText("$ 1.450.000", `${row("Samsung Galaxy A54 128 GB")} s`); await waitText("Agotado", row("Cargador 20 W USB-C")); await waitText("se puede pedir", row("Cargador 20 W USB-C"));
      for (const [name, state, on] of [["Audífonos inalámbricos Pro", "Oculto", false], ["Vidrio templado 9D", "Sin foto", true], ["Xiaomi Redmi Note 13", "Sin precio", true]]) { await waitText(state, `${row(name)} [data-row-state]`); assert.equal(await evaluate(`document.querySelector(${js(`${row(name)} [role=switch]`)}).getAttribute('aria-checked')`), String(on), name); }
      assert.equal(await evaluate(`document.querySelector(${js(`${row("Cable USB-C 1 m")} a`)}).getAttribute('href')`), `/dashboard/inventario?producto=${product("Cable USB-C 1 m").id}`);
      // No data of a product is edited here: the only fields are the search and the category.
      assert.deepEqual(await evaluate("[...document.querySelectorAll('main input, main textarea, main select')].filter(e=>e.getClientRects().length).map(e=>e.id)"), ["store-search", "store-category"]);
      await withPreview(() => inPreview("Forro iPhone 13 Pro")); await fits("products"); await touch("products"); await shot(`${width}-productos`, true);
      for (const [chip, list] of [["hidden", ["Audífonos inalámbricos Pro"]], ["noPhoto", ["Vidrio templado 9D"]], ["noPrice", ["Xiaomi Redmi Note 13"]], ["offer", ["Forro iPhone 13 Pro", "Samsung Galaxy A54 128 GB"]]]) { await press(`[data-chip="${chip}"]`); await names(list); }
      await press('[data-chip="all"]'); await choose("#store-category", category("Celulares").id); await names(["Samsung Galaxy A54 128 GB", "Xiaomi Redmi Note 13"]); await choose("#store-category", "");
      await fill("#store-search", "audifonos"); await names(["Audífonos inalámbricos Pro"]);
      const toggle = `${row("Audífonos inalámbricos Pro")} [role=switch]`, state = on => waitFor(`document.querySelector(${js(toggle)})?.getAttribute('aria-checked')==='${on}'`, `interruptor ${on}`);
      await press(toggle); await state(true); await waitText("En tienda", `${row("Audífonos inalámbricos Pro")} [data-row-state]`); await figures([6, 0, 1, 1]); await withPreview(() => inPreview("Audífonos inalámbricos Pro"));
      await press(toggle); await state(false); await figures([5, 1, 1, 1]); await withPreview(() => notInPreview("Audífonos inalámbricos Pro"));
      await fill("#store-search", "no existe"); await waitText("Ningún producto coincide"); await fill("#store-search", "sin valor"); await evaluate("(()=>{const e=document.querySelector('#store-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}))})()"); await names(products.map(p => p.name));
      checks.push(`${width}: Productos with its figures, filters, search, price, what the client sees and the switch, also in the preview; it edits no data`);

      // ---- Diseño: a trial in the preview before saving.
      await tab("diseno"); await waitText("Elige cómo se ve tu tienda"); await evaluate("[...document.querySelectorAll('[role=radiogroup][aria-label=\"Plantilla de la tienda\"] [role=radio]')].find(e=>e.innerText.includes('Glamour')).click()");
      await withPreview(async () => { await waitText("Es una prueba", "[data-store-preview]"); await waitFor(`${frame}?.querySelector('[data-store-frame=GLAMOUR]')`, "plantilla de prueba"); }); assert.equal(store.template, "TECH", "a trial is not saved");
      await fits("design"); await touch("design"); await shot(`${width}-diseno`, true); await pressText("Guardar cambios"); await waitText("Cambios guardados."); assert.equal(store.template, "GLAMOUR");
      // C-7: the data of the business are only a summary, and a save of the design does not carry them.
      await waitText("+57 300 123 4567", "[data-business-summary]"); await waitText("Calle 10 # 4-21, Bogotá", "[data-business-summary]"); assert.equal(await evaluate("document.querySelector('[data-edit-business]').getAttribute('href')"), "/dashboard/cuenta/negocio");
      assert.deepEqual(Object.keys(mutations.findLast(x => x.path === `/api/catalogs/${store.id}`).body).sort(), ["layoutPreset", "template", "themePreset"]); assert.equal(await exists("#business-whatsappPhone, form input[type=tel], form input[type=email], form textarea"), false);
      await evaluate("document.querySelector('[data-business-summary]').scrollIntoView({block:'center'})"); await shot(`${width}-diseno-resumen`, false, false);
      // What is chosen and not saved survives a look at another tab.
      await evaluate(`document.querySelector('input[name="catalog-layout"][value="sidebar"]').click()`); await tab("productos"); await tab("diseno"); assert.equal(await evaluate(`document.querySelector('input[name="catalog-layout"][value="sidebar"]').checked`), true); assert.equal(store.layoutPreset, null);
      // From the preview: a template opens Diseño with it chosen.
      await tab("productos");
      if (phone) await press("[data-open-preview]");
      await press("[data-store-preview] [data-template=TECH]"); await waitFor("[...document.querySelectorAll('[role=radiogroup][aria-label=\"Plantilla de la tienda\"] [role=radio]')].find(e=>e.innerText.includes('Tecnología clásica'))?.getAttribute('aria-checked')==='true'", "Tecnología elegida en Diseño");
      await pressText("Guardar cambios"); await waitText("Cambios guardados."); assert.equal(store.template, "TECH");
      if (!phone) { await press("[data-device=computer]"); await waitFor("document.querySelector('[data-store-preview] iframe').style.width==='1280px'", "vista de computador"); await inPreview("Forro iPhone 13 Pro"); await shot(`${width}-vista-computador`); await press("[data-device=phone]"); }
      checks.push(`${width}: Diseño tries a template in the preview and saves it; the templates of the preview open it`);

      // ---- Banners y destacados.
      await tab("banners"); await waitText("2 de 5", "[data-featured-count]"); await waitText("Ahora hay 2.", "[data-featured-warning]");
      await fill("#featured-search", "cable"); await press(`[data-add-featured="${product("Cable USB-C 1 m").id}"]`); await waitText("3 de 5", "[data-featured-count]"); await gone("[data-featured-warning]");
      assert.equal(await evaluate("document.querySelector('[data-featured]').dataset.featured"), product("Cable USB-C 1 m").id, "the last one goes first");
      for (const name of ["Cargador", "Parlante"]) { await fill("#featured-search", name); await press(`[data-add-featured="${products.find(p => p.name.startsWith(name)).id}"]`); await waitText(`${name} `, '[aria-label="Productos destacados"]'); }
      await waitText("Ya tienes 5 destacados."); await gone("#featured-search");
      await press('[aria-label="Quitar Parlante portátil de destacados"]'); await waitText("4 de 5", "[data-featured-count]");
      banners = [{ id: randomUUID(), title: "Forros desde $ 25.000", subtitle: "Más de 40 diseños", linkType: "PRODUCT", linkValue: product("Forro iPhone 13 Pro").id, active: true, imageUrl: "https://images.example.invalid/a.webp" }, { id: randomUUID(), title: "Audio", subtitle: null, linkType: "CATEGORY", linkValue: category("Audio").id, active: true, imageUrl: "https://images.example.invalid/b.webp" }];
      await tab("productos"); await tab("banners"); await waitText("Lleva a Forro iPhone 13 Pro"); await waitFor("document.querySelectorAll('[data-banner-hidden]').length===1", "un banner sin destino visible");
      await pressText("Agregar banner"); await waitFor("document.querySelector('select[name=linkType]')", "editor de banner"); await choose("select[name=linkType]", "CATEGORY"); await waitFor("document.querySelectorAll('select[name=linkValue] option').length===5", "categorías del inventario");
      await choose("select[name=linkType]", "PRODUCT"); await fill("input[name=productSearch]", "vidrio"); await waitText("Vidrio templado 9D (no sale en la tienda)"); await fill("input[name=productSearch]", "cargador"); await pressText("Cargador 20 W USB-C"); await fill("input[name=title]", "Cargadores");
      await evaluate("(async()=>{const c=document.createElement('canvas');c.width=320;c.height=180;const x=c.getContext('2d');x.fillStyle='#0450e5';x.fillRect(0,0,320,180);const b=await new Promise(r=>c.toBlob(r,'image/png'));const d=new DataTransfer();d.items.add(new File([b],'b.png',{type:'image/png'}));const i=document.querySelector('input[name=image]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()");
      await waitFor("document.querySelector('[data-banner-preview]')", "imagen preparada"); await fits("banner editor"); await pressText("Guardar banner"); await waitText("Banner guardado."); await waitText("Lleva a Cargador 20 W USB-C");
      assert.deepEqual(writes("/banners").at(-1).body, { title: "Cargadores", linkType: "PRODUCT", linkValue: product("Cargador 20 W USB-C").id });
      await withPreview(async () => { await inPreview("Cargadores"); }); await fits("highlights"); await touch("highlights"); await shot(`${width}-banners-destacados`, true);
      checks.push(`${width}: featured up to 5 (shown from 3, the last one first) and banners to the references and categories of the inventory, with the warning when the target is not shown`);

      // ---- Categorías.
      await tab("categorias"); await waitText("1 de 2 productos en tienda", `[data-store-category="${category("Celulares").id}"]`); await waitText("Otros", "[data-store-others]");
      await press('[aria-label="Subir Accesorios"]'); await waitText("Accesorios pasó al puesto 1.", "[data-store-notice]"); assert.deepEqual(categories.map(c => c.name), ["Accesorios", "Celulares", "Audio", "Repuestos"]);
      await press('[aria-label="Mostrar la categoría Celulares"]'); await waitText("Celulares quedó oculta, con sus productos.", "[data-store-notice]"); await figures([4, 3, 1, 0]); await withPreview(() => notInPreview("Samsung"));
      await fits("categories"); await touch("categories"); await shot(`${width}-categorias`, phone);
      // Another tab added a category: nothing is overwritten.
      categories.push({ id: randomUUID(), name: "Nueva", hidden: false }); await press('[aria-label="Mostrar la categoría Audio"]'); await waitText("Las categorías cambiaron"); await pressText("Recargar"); await waitText("Nueva", '[aria-label="Categorías en el orden de la tienda"]');
      await press('[aria-label="Mostrar la categoría Celulares"]'); await waitText("Celulares se muestra en la tienda.", "[data-store-notice]");
      checks.push(`${width}: Categorías hides and orders, its products leave the store and a list changed elsewhere is not overwritten`);

      // ---- Danger zone.
      await tab("diseno"); await press("[data-unpublish]"); await waitText("Tu tienda está en borrador"); await gone("[data-view-store]"); assert.equal(store.published, false);
      await press("[data-delete-store]"); await waitText("Los datos de Mi negocio, tus clientes, tus ventas y tu inventario se conservan.", "[role=alertdialog]"); await fits("delete"); await shot(`${width}-eliminar`);
      await fill("#delete-catalog-name", "Celulares DSerrano"); await pressText("Eliminar definitivamente"); await waitFor("document.querySelector('[data-store-wizard]')", "asistente tras eliminar"); assert.equal(products.length, 8, "the inventory stays");
      // ---- With the ficha, the wizard asks only for what is missing.
      await waitText("Celulares DSerrano · +57 300 123 4567", "[data-wizard-business]"); assert.deepEqual([await exists("#store-name"), await exists("#store-phone"), await evaluate("document.querySelector('#store-link').value")], [false, false, "celulares-dserrano"]);
      await fits("wizard with ficha"); await touch("wizard with ficha"); await shot(`${width}-asistente-con-ficha`);
      business.whatsappPhone = null; await go("/dashboard/catalogo"); await waitFor("document.querySelector('#store-phone')", "pide el WhatsApp"); assert.equal(await exists("#store-name"), false);
      await fill("#store-phone", "300 999 8877"); await press("[data-wizard-next]"); await waitText("Paso 2 de 2", "[data-store-wizard]"); await press("[data-wizard-create]"); await waitFor("document.querySelector('[data-publish]')", "lista para publicar");
      const { name: sentName, whatsappPhone: sentPhone } = writes("/api/store").at(-1).body; assert.deepEqual([sentName, sentPhone, business.whatsappPhone], [undefined, "+573009998877", "+573009998877"]);
      assert.doesNotMatch(await text(), /[A-Z]{4,}_[A-Z]+/);
      checks.push(`${width}: back to draft and deletion from the danger zone; the wizard returns, uses the ficha and asks only for what it lacks`);
    }
  });
  assert.deepEqual(unknown, [], "every call is a known route");
  console.log(JSON.stringify({ success: true, checks }, null, 2));
} catch (error) { console.error(error); console.error(JSON.stringify({ checks, unknown: [...new Set(unknown)] }, null, 2)); process.exitCode = 1; }
