import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { auditThemeContrast } from "./public-theme-contrast.mjs";

/** C-4: the store read from the inventory, with the answers of the API (docs/catalog-contract.md, 4.1) simulated on loopback. */
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CASE = id(1), CABLE = id(2), MARBLE = id(11), RED = id(12), BLUE = id(13), ONLY = id(21);
const templates = ["TECH", "FASHION", "BEAUTY", "GLAMOUR"];
const photo = name => ({ id: `photo-${name}`, url: name === "red" ? "/card-test-portrait.svg" : "/images/img_60.png", alt: null });
const cases = { id: "c1", name: "Forros" }, others = { id: "otros", name: "Otros" };
const day = "2026-12-10";
/** The offer of the marble case ends while the cart is open when a check says so. */
const state = { offer: true, hidden: false, orders: [] };
const variants = () => [
  // I-10: «También sirve para» (names of models only).
  { id: MARBLE, label: "Mármol negro", images: [photo("marble"), photo("red")], price: state.offer ? "40000" : "50000", listPrice: state.offer ? "50000" : null, offerEndsOn: state.offer ? day : null, availability: "AVAILABLE", compatibleModels: ["Galaxy A37", "Galaxy A57"] },
  { id: RED, label: "Rojo", images: [photo("red")], price: "45000", listPrice: null, offerEndsOn: null, availability: "LOW" },
  { id: BLUE, label: "Azul · Reacondicionado con un nombre largo para comprobar el ajuste", images: [photo("blue")], price: "60000", listPrice: null, offerEndsOn: null, availability: "OUT" },
];
const cable = () => ({ id: ONLY, label: null, images: [photo("cable")], price: "20000", listPrice: null, offerEndsOn: null, availability: "LOW" });
const card = (key, name, category, rows) => { const prices = rows.map(row => Number(row.price)), low = rows[prices.indexOf(Math.min(...prices))]; return {
  id: key, name, brand: "Marca", description: "Descripción de ejemplo", category, images: rows[0].images.slice(0, 1), featured: false, price: { min: low.price, max: String(Math.max(...prices)), listPrice: low.listPrice, offerEndsOn: low.offerEndsOn },
  hasOffer: rows.some(row => row.listPrice), availability: rows.some(row => row.availability === "AVAILABLE") ? "AVAILABLE" : rows.some(row => row.availability === "LOW") ? "LOW" : "OUT", variantCount: rows.length, variantId: rows.length === 1 ? rows[0].id : null }; };
/** C-9: references only for the selector of variants (they are not in the list of the store): 8 and 67 models, some sold out. */
export const FEW = id(8), LOTS = id(67);
export const LOTS_LABELS = [
  ...[7, 8, 9, 10, 11, 12, 13, 14, 15].map(n => `Redmi ${n}`), ...[8, 9, 10, 11, 12, 13].flatMap(n => [`Redmi Note ${n}`, `Redmi Note ${n} Pro`]),
  ...["A04", "A05", "A06", "A14", "A15", "A16", "A24", "A25", "A34", "A35", "A36", "A54", "A55", "A56", "S21", "S22", "S23", "S24"].map(n => `Galaxy ${n}`),
  ...[11, 12, 13, 14, 15].flatMap(n => [`iPhone ${n}`, `iPhone ${n} Pro`, `iPhone ${n} Pro Max`]), ...["E14", "E22", "G-14", "G-24", "G-54", "G-84", "Edge 40", "Edge 50"].map(n => `Moto ${n}`),
  "Teléfono básico", "Camón 20", "Spark 10", "Realme C55 · Reacondicionado con un nombre largo para comprobar el ajuste", "Honor X8"];
const LOTS_OUT = new Set([0, 3, 20, 41]);
const models = (labels, out, base) => labels.map((label, n) => ({ id: id(base + n), label, images: [photo(n % 2 ? "red" : "marble")], price: "35000", listPrice: null, offerEndsOn: null, availability: out.has(n) ? "OUT" : n === 5 ? "LOW" : "AVAILABLE", compatibleModels: label === "Galaxy A36" ? ["Galaxy A37"] : [],
  // C-9b: the same model with its alias and its brand.
  modelLabels: label === "Galaxy A36" ? [{ name: "Galaxy A37", labels: ["Galaxy A37", "A37", "Samsung Galaxy A37", "Samsung A37"] }] : [] }));
const selectors = { [FEW]: ["Forro antigolpes de 8 modelos", models(LOTS_LABELS.slice(0, 8), LOTS_OUT, 800)], [LOTS]: ["Forro silicona", models(LOTS_LABELS, LOTS_OUT, 6700)] };
const products = () => [
  { ...card(CASE, "Forro iPhone 13", cases, variants()), modelNames: ["Galaxy A37", "A37", "Galaxy A57"] }, card(CABLE, "Cable", others, [cable()]),
  card(id(3), "Cargador con una oferta en otra variante", others, [{ ...cable(), id: id(31) }, { ...variants()[0], id: id(32), listPrice: "90000", price: "80000" }]),
  card(id(4), "Vidrio agotado", others, [{ ...cable(), id: id(41), availability: "OUT" }]),
];
function business(publicId) {
  const [template, preset] = publicId.split("~"), none = Object.fromEntries(["description", "logoUrl", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl"].map(key => [key, null]));
  return { source: "INVENTORY", publicId, name: "Catálogo local", slug: "demo", ...none, whatsappPhone: "+573000000000", template, themePreset: preset ?? null, layoutPreset: null };
}
function quote(items) {
  const known = new Map([...variants().map(row => [row.id, [CASE, "Forro iPhone 13", cases, row]]), [ONLY, [CABLE, "Cable", others, cable()]],
    ...Object.entries(selectors).flatMap(([key, [name, rows]]) => rows.map(row => [row.id, [key, name, cases, row]]))]);
  const missing = items.filter(item => !known.has(item.inventoryItemId)).map(item => item.inventoryItemId);
  if (missing.length) return { status: 404, body: { success: false, code: "VARIANT_NOT_FOUND", message: "Uno o más productos no existen en esta tienda. Retíralos del carrito para continuar.", inventoryItemIds: missing } };
  const lines = items.map(({ inventoryItemId, quantity, unitPrice }) => {
    const [productId, name, category, row] = known.get(inventoryItemId);
    if (state.hidden && productId === CABLE) return { inventoryItemId, quantity, priceChanged: false, subtotal: null, variant: null };
    return { inventoryItemId, quantity, priceChanged: unitPrice !== undefined && unitPrice !== row.price, subtotal: String(Number(row.price) * quantity), variant: { ...row, images: row.images.slice(0, 1), productId, name: row.label ? `${name} · ${row.label}` : name, category } };
  });
  const answer = { available: lines.every(line => line.variant), priceChanged: lines.some(line => line.priceChanged), total: String(lines.reduce((sum, line) => sum + Number(line.subtotal ?? 0), 0)), lines };
  return answer.priceChanged ? { status: 409, body: { success: false, code: "PRICE_CHANGED", message: "El precio de uno o más productos cambió. Revisa los precios nuevos y confírmalos para continuar.", quote: answer } } : { status: 200, body: { success: true, quote: answer } };
}
/** The API of the store: { status, body }. */
export function storeResponse(method, url, text) {
  const [publicId, kind, key] = url.pathname.split("/public/catalogs/")[1].split("/").map(decodeURIComponent), catalog = business(publicId);
  if (method === "GET" && kind === "products") {
    const selector = selectors[key], rows = selector?.[1] ?? (key === CASE ? variants() : [cable()]);
    const product = selector ? card(key, selector[0], cases, rows) : products().find(row => row.id === key);
    return product ? { status: 200, body: { success: true, catalog, product: { ...product, variants: rows } } } : { status: 404, body: { success: false } };
  }
  if (method === "GET") return { status: 200, body: { success: true, catalog: url.searchParams.get("view") === "store" ? catalog : { ...catalog, categories: [cases, others], products: products(), featuredProductIds: [], banners: [] } } };
  const body = JSON.parse(text);
  if (kind === "quote") return quote(body.items);
  const answer = quote(body.items);
  state.orders.push(body);
  if (answer.status !== 200) return answer;
  if (!answer.body.quote.available) return { status: 409, body: { success: false, code: "VARIANT_UNAVAILABLE", message: "Uno o más productos ya no están disponibles. Retíralos del carrito para continuar.", quote: answer.body.quote } };
  return { status: 201, body: { success: true, order: { id: "abcdef12-0000-4000-8000-000000000000", quotationNumber: "COT-1", quotationUrl: null, total: answer.body.quote.total, items: answer.body.quote.lines.map(line => ({ productName: line.variant.name, quantity: line.quantity, unitPrice: line.variant.price, subtotal: line.subtotal })) } } };
}

export async function verifyPublicStore({ command, evaluate, poll, pause, base, folder, fill, clickText }) {
  const go = async (url, ready) => { await command("Page.navigate", { url: base + url }); await poll(() => evaluate(`location.pathname===${JSON.stringify(new URL(base + url).pathname)}&&document.readyState==='complete'&&Boolean(${ready})`)); await evaluate("document.fonts.ready.then(()=>true)"); };
  const fits = async label => assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"), label + " fits");
  const contrast = async (label, selector = "main") => { const audit = await evaluate(`(${auditThemeContrast.toString()})(${JSON.stringify(selector)},true)`); assert.deepEqual(audit.failures, [], label + " contrast"); return audit.minimum; };
  const shot = async name => fs.writeFileSync(path.join(folder, `store-${name}.png`), Buffer.from((await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).data, "base64"));
  const has = text => evaluate(`document.body.textContent.includes(${JSON.stringify(text)})`);
  const stored = template => evaluate(`JSON.parse(sessionStorage.getItem('catalogo-cart-${template}'))`);
  const results = []; let minimum = 99;
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  // Cards and detail with every palette. Without one, only what C-4 adds is audited: the rest is as it was (see the recorded baselines).
  const presets = ["", "~forest", "~ocean", "~terracotta", "~rose", "~violet", "~graphite", "~night-mint", "~night-amber"];
  for (const template of templates) for (const preset of presets.filter(value => template !== "TECH" || !value || value.startsWith("~night"))) for (const width of [375, 1280]) {
    const publicId = template + preset, label = `${publicId}:${width}`;
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
    await go("/c/" + publicId, "document.querySelectorAll('#productos [data-product-card]').length===4");
    const cards = await evaluate(`[...document.querySelectorAll('#productos [data-product-card]')].map(c=>({price:c.querySelector('[data-product-price]').textContent,all:c.querySelector('[data-product-price]').parentElement.textContent,state:c.querySelector('[data-product-availability]').textContent,action:c.querySelector('button')?.textContent??c.lastElementChild.lastElementChild.textContent,link:c.lastElementChild.querySelector('a')?.getAttribute('href')??null,badge:c.querySelector('[data-product-image] span:last-child')?.textContent??null,height:c.offsetHeight,top:c.getBoundingClientRect().top,touch:c.lastElementChild.lastElementChild.offsetHeight}))`);
    assert.deepEqual(cards.map(c => [c.price, c.all, c.state, c.action, c.link, c.badge]), [
      ["Desde $40.000", "Desde $40.000$50.000", "Disponible", "Ver opciones", `/c/${encodeURIComponent(publicId)}/producto/${CASE}`, "-20%"],
      ["$20.000", "$20.000", "Últimas unidades", "Agregar", null, null],
      ["Desde $20.000", "Desde $20.000", "Disponible", "Ver opciones", `/c/${encodeURIComponent(publicId)}/producto/${id(3)}`, "Oferta"],
      ["$20.000", "$20.000", "Agotado", "Agregar", null, null],
    ], label);
    for (const top of new Set(cards.map(c => c.top))) assert.equal(new Set(cards.filter(c => c.top === top).map(c => c.height)).size, 1, label + " equal heights");
    assert.ok(cards.every(c => c.touch >= 44), label + " touch target");
    assert.ok(!await has("987"), label); await fits(label); for (const part of preset ? ["main"] : ["#productos [data-price-from]", "#productos [data-product-availability]"]) minimum = Math.min(minimum, await contrast(label, part));
    if (!preset) await shot(`cards-${template}-${width}`);
    await go(`/c/${publicId}/producto/${CASE}`, "document.querySelectorAll('[data-variant-picker] input').length===3");
    await fits(label + " detail"); minimum = Math.min(minimum, await contrast(label + " detail", preset ? "main" : "[data-variant-picker]"));
    assert.equal(await has("Calificaciones y comentarios"), false, "no reviews (D15)");
    if (!preset) await shot(`detail-${template}-${width}`);
    results.push(label);
  }

  // I-10 (docs/inventory-v2-contract.md, 9.15): the search finds the forro by a model it also fits (never by SKU), and the detail says
  // «También sirve para» for the chosen variant, at 1440 and 375 px.
  for (const width of [1440, 375]) {
    const template = width === 375 ? "BEAUTY" : "TECH";
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
    await go("/c/" + template, "document.querySelectorAll('#productos [data-product-card]').length===4");
    const names = () => evaluate(`[...document.querySelectorAll('#productos [data-product-card] h3, #productos [data-product-card] h2')].map(h=>h.textContent.trim())`);
    for (const [query, expected] of [["a37", ["Forro iPhone 13"]], ["Galaxy A57", ["Forro iPhone 13"]], ["SKU-FORRO", []]]) {
      await fill('input[type="search"]', query);
      await poll(async () => JSON.stringify(await names()) === JSON.stringify(expected));
      if (query === "a37") { await fits(`search ${width}`); await shot(`busqueda-a37-${width}`); }
    }
    await go(`/c/${template}/producto/${CASE}`, "document.querySelector('[data-also-fits]')");
    assert.equal(await evaluate("document.querySelector('[data-also-fits]').textContent"), "También sirve para: Galaxy A37, Galaxy A57");
    await fits(`also fits ${width}`); await shot(`tambien-sirve-${width}`);
    await evaluate(`document.querySelector('[data-variant-picker] input[value="${RED}"]').click()`);
    await poll(() => evaluate("!document.querySelector('[data-also-fits]')"));
    results.push(`also-fits:${width}`);
  }

  for (const width of [375, 1280]) {
    const template = width === 375 ? "BEAUTY" : "TECH", cart = `/c/${template}/carrito`;
    Object.assign(state, { offer: true, hidden: false, orders: [] });
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
    // The cart of the previous store, in a session that stayed open: its products are not variants.
    await go("/c/" + template, "document.querySelector('[data-catalog-cart-count]')");
    await evaluate(`sessionStorage.setItem('catalogo-cart-${template}',${JSON.stringify(JSON.stringify({ version: 2, items: { [ONLY]: { quantity: 7, unitPrice: 1 } } }))})`);
    await go("/c/" + template, "document.querySelectorAll('#productos [data-product-card]').length===4"); await pause(150);
    assert.equal(await evaluate("document.querySelector('[data-catalog-cart-count]').textContent"), "0");
    // One variant: the card adds it.
    await evaluate("document.querySelectorAll('#productos [data-product-card]')[1].querySelector('button').click()");
    await poll(() => evaluate("document.querySelectorAll('#productos [data-product-card]')[1].querySelector('button').textContent==='Agregar · 1'"));
    assert.deepEqual(await stored(template), { version: 3, items: { [ONLY]: { quantity: 1, unitPrice: 20000 } } });

    // Detail: the variant decides price, offer, state and photos; with the keyboard too.
    await go(`/c/${template}/producto/${CASE}`, "document.querySelectorAll('[data-variant-picker] input').length===3");
    const shown = () => evaluate(`({checked:document.querySelector('[data-variant-picker] input:checked').value,state:document.querySelector('[data-product-availability]').textContent,text:document.querySelector('h1').parentElement.textContent,photos:document.querySelectorAll('button[aria-label^="Ver fotografía"]').length,main:[...document.querySelectorAll('img')].find(i=>i.getBoundingClientRect().width>200)?.getAttribute('src')})`);
    let detail = await shown();
    assert.deepEqual([detail.checked, detail.state, detail.photos, detail.main], [MARBLE, "Disponible", 2, "/images/img_60.png"]);
    for (const part of ["$40.000", "$50.000", "-20%", "Oferta válida hasta el 10 de diciembre de 2026"]) assert.ok(detail.text.includes(part), part);
    await evaluate("document.querySelector('[data-variant-picker] input:checked').focus()");
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }); await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await poll(async () => (await shown()).checked === RED);
    detail = await shown();
    // I-8a: each variant brings its photos (its own, or the general ones of the product); the main photo changes with it.
    assert.deepEqual([detail.state, detail.photos, detail.text.includes("Oferta válida"), detail.main], ["Últimas unidades", 0, false, "/card-test-portrait.svg"]);
    assert.ok(await evaluate("parseFloat(getComputedStyle(document.activeElement.parentElement).outlineWidth)>=2"), "visible focus");
    await evaluate(`document.querySelector('[data-variant-picker] input[value="${BLUE}"]').click()`); await poll(async () => (await shown()).state === "Agotado");
    await clickText("Añadir al pedido+"); await poll(() => evaluate(`location.pathname===${JSON.stringify(cart)}`));
    await go(`/c/${template}/producto/${CASE}`, "document.querySelectorAll('[data-variant-picker] input').length===3");
    await clickText("Añadir al pedido+"); await poll(() => evaluate(`location.pathname===${JSON.stringify(cart)}`));

    // Cart: the variants with their names and states; a sold-out one can be ordered.
    await poll(() => has("Confirmar cotización actual"));
    for (const part of ["Forro iPhone 13 · Mármol negro", "Forro iPhone 13 · Azul", "Cable", "Disponibilidad: Agotado", "Disponibilidad: Últimas unidades", "$120.000"]) assert.ok(await has(part), part);
    await fits("cart " + width); await shot(`cart-${width}`);
    await clickText("Confirmar cotización actual");
    await fill('input[autocomplete="name"]', "Cliente de prueba"); await fill('input[autocomplete="tel"]', "3001234567"); await fill('textarea[autocomplete="street-address"]', "Calle 10 # 20-30");
    await evaluate(`document.querySelector('form input[type="checkbox"]').click()`);

    // The offer ends before sending: the server says the price changed, and the buyer confirms the new one.
    state.offer = false;
    await clickText("Confirmar pedido");
    await poll(() => has("Antes: $40.000"));
    assert.ok(await has("El precio de uno o más productos cambió.")); assert.ok(await has("$130.000"));
    assert.equal(await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Confirmar pedido').disabled"), true);
    assert.equal(await evaluate("/[A-Z]{4,}_[A-Z]+/.test(document.body.innerText)"), false, "no raw codes");
    await shot(`price-changed-${width}`);
    await clickText("Confirmar precios actualizados"); await poll(() => has("Precios actualizados y confirmados."));
    // The cable left the store meanwhile: it is taken out of the cart.
    state.hidden = true;
    await clickText("Confirmar pedido"); await poll(() => has("Producto no disponible"));
    await clickText("Retirar del carrito"); await poll(() => has("Confirmar cotización actual")); await poll(() => evaluate("![...document.querySelectorAll('button')].find(b=>b.textContent==='Confirmar cotización actual')?.disabled"));
    await clickText("Confirmar cotización actual"); await poll(() => evaluate("![...document.querySelectorAll('button')].find(b=>b.textContent==='Confirmar pedido').disabled"));
    await clickText("Confirmar pedido"); await poll(() => has("Pedido registrado"));
    const order = state.orders.at(-1);
    assert.deepEqual([state.orders.length, order.quoteToken, order.items.sort((a, b) => a.inventoryItemId.localeCompare(b.inventoryItemId))], [3, undefined, [{ inventoryItemId: MARBLE, quantity: 1, unitPrice: "50000" }, { inventoryItemId: BLUE, quantity: 1, unitPrice: "60000" }]]);
    const message = await evaluate(`new URL([...document.querySelectorAll('a')].find(a=>a.textContent==='Enviar por WhatsApp').href).searchParams.get('text')`);
    for (const part of ["- 1 x Forro iPhone 13 · Mármol negro: $50.000", "- 1 x Forro iPhone 13 · Azul · Reacondicionado", "Total: $110.000"]) assert.ok(message.includes(part), part);
    assert.equal(await evaluate(`Object.keys(JSON.parse(sessionStorage.getItem('catalogo-cart-${template}')??'{"items":{}}').items).length`), 0);

    // A variant that is not of this store does not close the cart.
    Object.assign(state, { offer: true, hidden: false });
    await evaluate(`sessionStorage.setItem('catalogo-cart-${template}',${JSON.stringify(JSON.stringify({ version: 3, items: { [ONLY]: { quantity: 1, unitPrice: 20000 }, [id(99)]: { quantity: 1, unitPrice: 1 } } }))})`);
    await command("Page.navigate", { url: base + "/login" }); await poll(() => evaluate("location.pathname==='/login'&&document.readyState==='complete'"));
    await go(cart, "document.body.textContent.includes('Producto no disponible')&&document.body.textContent.includes('Cable')");
    results.push(`flow:${width}`);
  }
  return { results, minimumContrast: Number(minimum.toFixed(2)), screenshots: folder };
}
