import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lightPhotosStack, sharp } from "./light-photos-stack.mjs";
import { seedBrandStore, SOLD } from "./store-brand-fixture.mjs";

// The store with its own brand and its editor (M-1, docs/catalog-contract.md, 13), in Chrome with the real panel, API and PostgreSQL, at 1440 and 375 px:
// `npm run test:store-brand-browser`, with the URL of the local catalogo_test on stdin and the API compiled. The store is measured against
// docs/diseno/voltinix-tienda.html, opened in the same browser. STORE_BRAND_SHOTS=<folder> keeps the captures, with the design beside the store
// (never Downloads: the stack refuses downloads).
const shots = process.env.STORE_BRAND_SHOTS, passed = [], SIZES = [[1440, 1000], [375, 812]];
// One stack per width: both together go over the requests every 15 minutes of the API.
if (!process.argv[2]) {
  const input = readFileSync(0);
  for (const [width] of SIZES) { const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), String(width)], { input, stdio: ["pipe", "inherit", "inherit"] }); if (run.status !== 0) process.exit(run.status ?? 1); }
  process.exit(0);
}
const [width, height] = SIZES.find(size => String(size[0]) === process.argv[2]), phone = width < 600;
const design = fileURLToPath(new URL("../../docs/diseno/voltinix-tienda.html", import.meta.url));

// The server only downloads photos of our own storage over https (lib/shared-image-source.mjs), and the Storage of the tests is http: while `realStorage` is on,
// the panel receives an address like the real one and its bytes come from the Storage of the tests.
let realStorage = null; const plainFetch = globalThis.fetch, SIGNED = /http:\/\/(?:127\.0\.0\.1|localhost):\d+(?=\/storage\/v1\/object\/sign\/product-images\/)/g;
globalThis.fetch = async (input, init) => {
  const address = String(input?.url ?? input);
  if (!realStorage) return plainFetch(input, init);
  if (address.startsWith("https://ensayo.supabase.co/")) { realStorage.read++; return plainFetch(address.replace("https://ensayo.supabase.co", realStorage.origin)); }
  const response = await plainFetch(input, init); if (!/\/public\/catalogs\//.test(address)) return response;
  const text = await response.text(); realStorage.origin ??= text.match(SIGNED)?.[0]; return new Response(text.replace(SIGNED, "https://ensayo.supabase.co"), { status: response.status, headers: { "Content-Type": "application/json" } });
};

await lightPhotosStack(async ({ db, owner, storage, evaluate, poll, wait, viewport, go, command, errors, folder }) => {
  const js = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${js(selector)}))`), norm = value => value.replace(/\s+/g, " ").trim(), ok = name => passed.push(`${width} px: ${name}`);
  const read = async selector => norm(await evaluate(`document.querySelector(${js(selector)})?.innerText??''`)), count = selector => evaluate(`document.querySelectorAll(${js(selector)}).length`);
  // A button that came in the HTML does nothing until React takes it.
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${js(selector)});return Boolean(e)&&!e.disabled&&Object.keys(e).some(key=>key.startsWith('__reactProps'))})()`), 30000, selector); await evaluate(`document.querySelector(${js(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 30000, selector); await evaluate(`(()=>{const e=document.querySelector(${js(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${js(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); };
  const picture = async (name, whole = false) => { if (!shots) return null; await fs.mkdir(shots, { recursive: true }); await wait(400);
    const size = whole ? await evaluate("({width:innerWidth,height:document.documentElement.scrollHeight})") : null;
    const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: whole, ...(whole ? { clip: { x: 0, y: 0, ...size, scale: 1 } } : {}) }), file = path.join(shots, `${width}-${name}.png`); await fs.writeFile(file, Buffer.from(data, "base64")); return file; };
  const fits = async name => { const page = await evaluate("document.documentElement.scrollWidth-innerWidth"); assert.ok(page <= 0, `${name}: ${page} px de más`); };
  const put = async body => evaluate(`fetch('/api/backend/store/brand',{method:'PUT',headers:{'Content-Type':'application/json'},body:${js(js({ operationId: crypto.randomUUID(), ...body }))}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const store = await seedBrandStore({ db, owner, storage }), url = `/c/${store.catalog.publicId}`, open = (query = "") => go(url + query, "document.querySelector('[data-store-design=TECNOLOGICA]')"), links = selector => evaluate(`[...document.querySelectorAll(${js(selector)})].map(a=>decodeURIComponent(a.href))`);
  await viewport(width, height);

  // The panel of M-1 with the API published before it, while Render and Vercel finish at different times: PREVIOUS_API_ROOT=<catalog-api of that commit, compiled>
  // (`rehearse:previous-api` leaves one). Only this is checked then.
  if (process.env.PREVIOUS_API_ROOT) {
    await go(url, "document.querySelector('[data-product-card]')"); assert.equal(await has("[data-store-design]"), false, "the store is the one of before"); await fits("tienda");
    await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[role=radiogroup]')"); const before = await db.catalog.findUniqueOrThrow({ where: { id: store.catalog.id } });
    await evaluate("[...document.querySelectorAll('[role=radio]')].find(e=>e.innerText.includes('Tecnología Pro')).click()"); await poll(async () => (await read("main")).includes("«Tu marca» se está publicando"), 30000, "notice of Tu marca");
    assert.equal(await has("[data-brand-save]"), false, "nothing to save");
    await evaluate("[...document.querySelectorAll('button')].find(e=>e.innerText==='Reintentar').scrollIntoView({block:'center'})"); await fits("aviso"); await picture("aviso-api-anterior");
    assert.deepEqual(await db.catalog.findUniqueOrThrow({ where: { id: store.catalog.id } }), before, "nothing changed"); assert.deepEqual(errors, []);
    ok("con la API anterior, la tienda sigue igual y «Tu marca» avisa sin guardar nada"); return;
  }

  // The development server compiles a page the first time it is opened, and that reloads the others: each one is opened once before.
  for (const [address, ready] of [["/vista-previa", "[data-store-frame]"], [url, "[data-product-card]"], ["/dashboard/catalogo?seccion=diseno", "[role=radiogroup]"]]) await go(address, `document.querySelector(${js(ready)})`);
  await poll(() => evaluate("Boolean(document.querySelector('[data-store-preview] iframe')?.contentDocument.querySelector('[data-store-frame]'))||innerWidth<1280"), 60000, "warm");

  // ---- Before: the store as it was. The editor turns it into «Tecnología Pro» only on saving. ----
  await go(url, "document.querySelector('[data-product-card]')"); assert.equal(await has("[data-store-design]"), false);
  await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[role=radiogroup]')"); assert.equal(await read("[data-tab=diseno]"), "Apariencia");
  await evaluate("[...document.querySelectorAll('[role=radio]')].find(e=>e.innerText.includes('Tecnología Pro')).click()"); await poll(() => has("[data-brand-editor]"), 30000, "editor"); assert.match(await read("[data-brand-status]"), /Guarda para usar esta plantilla/);
  /** The preview is another page of the panel: it is read inside its frame. On a phone it is in a panel of its own. */
  const frame = expression => evaluate(`(()=>{const d=document.querySelector('[data-store-preview] iframe')?.contentDocument;return d?(${expression}):null})()`), look = async work => { if (!phone) return work(); await press("[data-open-preview]"); await work(); await evaluate("document.querySelector('[role=dialog] [aria-label^=Cerrar]').click()"); await poll(async () => !await has("[data-store-preview]"), 30000, "closed"); };
  const previewHas = (text, message = text) => poll(() => frame(`d.querySelector('[data-store-design]')?.innerText.includes(${js(text)})`), 60000, `vista previa: ${message}`).catch(async error => { console.error((await frame('d.location.href+" "+d.body.innerText.slice(0,400)')) ?? 'sin marco', errors); await picture('fallo'); throw error; });
  await look(() => previewHas("Todo para tu celular")); await press("[data-brand-examples]"); await type('[data-brand-field="identity.name"]', "VOLTINIX"); await type('[data-brand-field="identity.highlight"]', "X"); await type('[data-brand-field="identity.slogan"]', "Tecnología que te conecta.");
  await press('[data-brand-open=cover]'); await type("[data-brand-target='0']", "CATEGORY"); await type('[data-brand-field="cover.buttons.0.categoryId"]', store.categories.Forros); await type('[data-brand-field="cover.buttons.0.text"]', "Ver forros"); await type('[data-brand-field="cover.buttons.1.text"]', "Ofertas de la semana");
  await look(async () => { await previewHas("Protege tu celular"); await previewHas("Ofertas de la semana");
    // Live: nothing is loaded again for a letter or a colour.
    await evaluate("document.querySelector('[data-store-preview] iframe').contentWindow.sameFrame=true"); if (!phone) { await type('[data-brand-field="cover.title"]', "Protege tu equipo"); await previewHas("Protege tu equipo"); await type('[data-brand-field="cover.title"]', "Protege tu celular"); await previewHas("Protege tu celular"); assert.equal(await evaluate("document.querySelector('[data-store-preview] iframe').contentWindow.sameFrame"), true); }
    await picture("editor-vista-celular"); await press("[data-device=computer]"); await previewHas("Protege tu celular", "computador"); assert.equal(await frame("d.defaultView.innerWidth"), 1280); await picture("editor-vista-pc"); });
  await fits("editor"); await go(url, "document.querySelector('[data-product-card]')"); assert.equal(await has("[data-store-design]"), false, "nothing is public before saving");
  ok("la vista previa cambia en vivo, en celular y en computador, y nada se publica antes de guardar");

  // ---- Colours, discard and save ----
  await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[role=radiogroup]')"); await evaluate("[...document.querySelectorAll('[role=radio]')].find(e=>e.innerText.includes('Tecnología Pro')).click()"); await poll(() => has("[data-brand-editor]"), 30000, "editor");
  await type('[data-brand-field="colors.brand"]', "#0A0F1E"); await poll(async () => /muy oscuro/.test(await read("[data-brand-section=colors]")), 30000, "explained"); await picture("editor-color-rechazado");
  await press("[data-brand-save]"); await wait(300); assert.equal((await db.catalog.findUniqueOrThrow({ where: { id: store.catalog.id } })).designTemplate, null, "not saved"); await press("[data-use-suggestion=brand]"); await poll(async () => !/muy oscuro/.test(await read("[data-brand-section=colors]")), 30000, "accepted");
  await press("[data-brand-shortcut=night-mint]"); assert.equal(await evaluate("document.querySelector('[data-brand-field=\"colors.brand\"]').value"), "#5EEAD4"); await press("[data-brand-discard]"); await poll(async () => /Descartaste/.test(await read("[data-brand-status]")), 30000, "discarded"); assert.equal(await evaluate("document.querySelector('[data-brand-field=\"colors.brand\"]').value"), "#2F6BFF");
  await press("[data-brand-examples]"); await type('[data-brand-field="identity.name"]', "VOLTINIX"); await type('[data-brand-field="identity.highlight"]', "X"); await type('[data-brand-field="identity.slogan"]', "Tecnología que te conecta.");
  await type("[data-brand-target='0']", "CATEGORY"); await type('[data-brand-field="cover.buttons.0.categoryId"]', store.categories.Forros); await type('[data-brand-field="cover.buttons.0.text"]', "Ver forros"); await type('[data-brand-field="cover.buttons.1.text"]', "Ofertas de la semana");
  await evaluate("(()=>{const b=document.querySelector('[data-brand-save]');b.click();b.click()})()"); await poll(async () => /Cambios guardados/.test(await read("[data-brand-status]")), 30000, "saved"); await picture("editor-guardado");
  let row = await db.catalog.findUniqueOrThrow({ where: { id: store.catalog.id } }); assert.deepEqual([row.designTemplate, row.template, row.brandVersion], ["TECNOLOGICA", "GRID", 1], "a double click saves once");
  ok("un color que no se vería se explica y se cambia por el sugerido; las paletas son atajos; Descartar vuelve a lo guardado; Guardar publica una sola vez");

  // ---- The store beside the design ----
  // Without the banner nor the rows the design does not have: the same page.
  await db.catalogBanner.updateMany({ where: { catalogId: store.catalog.id }, data: { active: false } }); await open(); await evaluate("document.fonts.ready.then(()=>true)"); await fits("tienda");
  const boxes = list => evaluate(`(()=>{const q=${js(list)};return q.map(s=>{const e=document.querySelector(s);if(!e)return null;const b=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:Math.round(b.x),width:Math.round(b.width),height:Math.round(b.height),font:c.fontSize,weight:c.fontWeight,radius:c.borderRadius,color:c.color,background:c.backgroundColor}})})()`);
  const S = name => `[data-store-section=${name}]`, pairs = { aviso: [S("notice"), ".top"], logo: ["[data-catalog-logo]", ".logo svg"], buscador: ["header label", phone ? ".msearch" : ".search"], carrito: ["[data-catalog-cart-link]", ".cart"], categoria: ["[data-category] span", ".cat"], portada: [S("cover"), ".b1"], titulo: ["#portada-titulo", ".b1 h1"], boton: ["[data-cover-button]", ".btn"], servicio: [S("repair"), ".b2"], tituloServicio: [`${S("repair")} h2`, ".b2 h3"], beneficio: [`${S("benefits")} li`, ".perk"],
    seccion: ["#mas-vendido-titulo", ".sec h2"], tarjeta: ["[data-product-card]", ".card"], foto: ["[data-product-image]", ".img"], nombre: ["[data-product-card] h3", ".card .n"], precio: ["[data-product-price] b", ".pr b"], agregar: ["[data-product-card] a[title]", ".add"], bloque: [S("service"), ".svc"], tituloBloque: ["#servicio-titulo", ".svc h2"] };
  // The room reserved before the letter arrives (lib/text-lines.mjs) is exactly the one that each text takes with it.
  const rooms = await evaluate("[...document.querySelectorAll('[style*=\"--n0\"]')].map(e=>{const kept=e.offsetHeight;e.style.minHeight='0';const real=e.offsetHeight;e.style.minHeight='';return [e.innerText.slice(0,30),kept,real]})"); assert.equal(rooms.length, 5); for (const [text, kept, real] of rooms) assert.equal(kept, real, `room of «${text}»`);
  const mine = await boxes(Object.values(pairs).map(pair => pair[0])), html = await evaluate("document.documentElement.outerHTML"), storeShot = await picture("tienda", true);
  assert.ok(!SOLD.test(html.replace(/[0-9a-f-]{36}/g, "")), "no figure of the sales is in the page"); const order = await evaluate("[...document.querySelectorAll('[data-store-section]')].map(e=>e.dataset.storeSection)");
  assert.deepEqual(order, ["notice", "cover", "repair", "benefits", "phones", "bestSellers", "service", "products", "footer"]);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${S("bestSellers")} h3')].map(e=>e.innerText)`), ["Forro Magnetic-Case", "Vidrio templado 9D", "Cargador carga rápida 25 W", "Audífonos Bluetooth Pro"]);
  const cards = await evaluate(`[...document.querySelectorAll('${S("bestSellers")} [data-product-card]')].map(e=>e.innerText.replace(/\\s+/g,' '))`); assert.match(cards[0], /-20%.*Disponible.*\$36\.000/); assert.match(cards[1], /Últimas unidades/); assert.match(cards[2], /Disponible/); assert.match(cards[3], /Agotado · se puede pedir/); assert.ok(!(await read("body")).includes("Cambio de pantalla $"), "services are not sold here");
  const head = await evaluate("({title:document.title,description:document.querySelector('meta[name=description]').content,image:document.querySelector('meta[property=\"og:image\"]').content,icon:[...document.querySelectorAll('link[rel=icon]')].map(e=>e.getAttribute('href'))})");
  assert.deepEqual([head.title, head.description], ["VOLTINIX | Tecnología que te conecta.", "Forros, vidrios y accesorios para tu modelo. Encuentra el tuyo en segundos."]); assert.ok(head.icon.some(href => href.startsWith(`${url}/icono?v=1`)), js(head.icon));
  const file = async address => evaluate(`fetch(${js(address)}).then(async r=>{const b=new Uint8Array(await r.arrayBuffer());let s='';for(const x of b)s+=String.fromCharCode(x);return {status:r.status,type:r.headers.get('content-type'),data:btoa(s)}})`);
  realStorage = { origin: null, read: 0 };
  const icon = await file(`${url}/icono?v=1`), card = await file(`${url}/og`), sizes = await Promise.all([icon, card].map(async image => { const meta = await sharp(Buffer.from(image.data, "base64")).metadata(); return [image.status, image.type, meta.width, meta.height]; })); assert.deepEqual(sizes, [[200, "image/png", 180, 180], [200, "image/png", 1200, 630]]);
  assert.ok(realStorage.read >= 2, `the logo in the icon and in the card: ${realStorage.read}`); realStorage = null;
  if (shots) { await fs.writeFile(path.join(shots, "compartir.png"), Buffer.from(card.data, "base64")); await fs.writeFile(path.join(shots, "icono.png"), Buffer.from(icon.data, "base64")); }

  // The design in the same browser, with the same letter.
  const page = path.join(folder, "maqueta.html"), letter = (await fs.readFile(fileURLToPath(new URL("../app/fonts/InterVariable.woff2", import.meta.url)))).toString("base64"); await fs.writeFile(page, (await fs.readFile(design, "utf8")).replace("<style>", `<meta name="viewport" content="width=device-width"><style>@font-face{font-family:Inter;src:url(data:font/woff2;base64,${letter});font-weight:100 900}`));
  await command("Page.navigate", { url: `file:///${page.replaceAll("\\", "/")}` }); await poll(() => evaluate("document.readyState==='complete'&&Boolean(document.querySelector('.svc'))"), 30000, "design"); await evaluate("document.fonts.ready.then(()=>true)");
  const theirs = await boxes(Object.values(pairs).map(pair => pair[1])), differences = [];
  const near = (left, right, most) => { const [a, b] = [left, right].map(value => value.match(/[\d.]+/g).map(Number)); return a.slice(0, 3).every((value, at) => Math.abs(value - b[at]) <= most); };
  for (const [index, name] of Object.keys(pairs).entries()) { const a = mine[index], b = theirs[index]; assert.ok(a && b, name);
    if (Math.abs(a.x - b.x) > 4 && !["categoria", "carrito", "agregar"].includes(name)) differences.push(`${name}: x ${a.x} y ${b.x}`); if (Math.abs(a.width - b.width) > 6 && ["portada", "servicio", "beneficio", "tarjeta", "foto", "bloque", "logo", "carrito", "aviso"].includes(name)) differences.push(`${name}: ancho ${a.width} y ${b.width}`);
    for (const key of ["font", "weight", "radius"]) if (a[key] !== b[key] && !(key === "radius" && name === "logo") && !(["logo", "buscador", "carrito", "portada", "servicio", "beneficio", "tarjeta", "foto", "bloque", "agregar"].includes(name) && key !== "radius")) differences.push(`${name}: ${key} ${a[key]} y ${b[key]}`);
    if (!["rgba(0, 0, 0, 0)"].includes(b.background) && !near(a.background, b.background, 3)) differences.push(`${name}: fondo ${a.background} y ${b.background}`); }
  assert.deepEqual(differences, [], "sizes, radii, letters and colours of the design");
  const designShot = await picture("maqueta", true);
  if (shots) { const [left, right] = await Promise.all([designShot, storeShot].map(async image => { const { width: w, height: h } = await sharp(image).metadata(); return { image, w, h }; })), tall = Math.max(left.h, right.h); await sharp({ create: { width: left.w + right.w + 40, height: tall, channels: 3, background: "#ffffff" } }).composite([{ input: left.image, left: 0, top: 0 }, { input: right.image, left: left.w + 40, top: 0 }]).png().toFile(path.join(shots, `${width}-maqueta-y-tienda.png`)); }
  ok("la tienda tiene las medidas, letras, radios y colores de la maqueta, sus secciones en orden y ninguna cifra de ventas; título, descripción, ícono e imagen para compartir de la marca");

  // ---- WhatsApp, phones, offers, categories and the cart ----
  await open(); assert.deepEqual([...new Set(await links("[data-quote-service='true'], [data-quote-service='']"))], ["https://wa.me/573000000000?text=Hola, quiero cotizar una reparación."]); assert.deepEqual(await links("[data-quote-service='Cambio de pantalla']"), ["https://wa.me/573000000000?text=Hola, quiero cotizar una reparación. Servicio: Cambio de pantalla."]);
  const chips = await evaluate("[...document.querySelectorAll('[data-phone-model]')].map(e=>e.innerText)"); assert.equal(chips.length, 6); assert.deepEqual(chips.slice(0, 2), ["iPhone 15 Pro", "iPhone 15"], js(chips)); const names = () => evaluate("[...document.querySelectorAll('#productos h3')].map(e=>e.innerText).sort()");
  // T-3: the title changes at once and the products when the store answers: wait for them, and if they never come, show what there is.
  const listed = async expected => { await poll(async () => js(await names()) === js(expected), 30000, "products").catch(() => undefined); assert.deepEqual(await names(), expected); };
  await press("[data-phone-model='iPhone 15']"); await poll(async () => (await read("#productos-titulo")) === "Para iPhone 15", 30000, "phone"); await listed(["Forro Magnetic-Case", "Vidrio templado 9D"]); assert.equal(await has(S("cover")), false, "the list takes the place of the sections"); assert.ok(await evaluate("document.querySelector('#productos').getBoundingClientRect().top<innerHeight/2"));
  await press("[data-clear-model]"); await poll(() => has(S("cover")), 30000, "back"); await press("[data-all-phones]"); await type(`${S("phones")} input`, "x8c"); await poll(async () => (await count("[data-phone-model]")) === 1, 30000, "found"); await picture("para-que-celular"); await press("[data-phone-model='Honor X8C']"); await poll(async () => (await names()).length === 1, 30000, "fits"); await press("[data-clear-model]");
  await poll(() => has("[data-cover-button=OFFERS]"), 30000, "offers"); await press("[data-cover-button=OFFERS]"); await poll(async () => (await read("#productos-titulo")) === "Ofertas", 30000, "offers"); await listed(["Forro Magnetic-Case"]); await press("[data-clear-offers]"); await poll(() => has("[data-cover-button=CATEGORY]"), 30000, "category");
  await press("[data-cover-button=CATEGORY]"); await poll(async () => (await read("#productos-titulo")) === "Forros", 30000, "category"); assert.match(await evaluate("location.search"), /category=/); assert.equal(await read("[data-category][aria-current=true]"), "Forros"); await picture("categoria"); await press("[data-category='']"); await poll(() => has(S("cover")), 30000, "all");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'/',bubbles:true}))"); assert.equal(await evaluate("document.activeElement?.type"), "search"); await type("header input[type=search]", "a15"); await poll(async () => (await read("#productos-titulo")) === "Resultados", 30000, "search"); await listed(["Vidrio templado 9D"]); await type("header input[type=search]", ""); await poll(() => has(S("bestSellers")), 30000, "sections");
  await press(`${S("bestSellers")} button[aria-label^='Añadir Vidrio']`); await poll(async () => (await read("[data-catalog-cart-count]")) === "1", 30000, "cart"); await press("[data-catalog-cart-link]"); await poll(async () => (await has("[data-cart-theme]")) && /Vidrio templado 9D/.test(await read("main")) && /15\.000/.test(await read("main")), 60000, "cart page"); await fits("carrito"); await picture("carrito");
  await go(`${url}/producto/${store.forro.id}`, "document.querySelector('main h1')"); assert.match(await read("main"), /Forro Magnetic-Case/); assert.equal(await evaluate("getComputedStyle(document.querySelector('main')).backgroundColor"), "rgb(7, 11, 24)"); await fits("ficha"); await picture("ficha");
  ok("cada botón de WhatsApp lleva su mensaje; «iPhone 15» no trae el forro equivocado; ofertas, categorías, buscador, carrito y ficha siguen la marca");

  // ---- Sections on and off, a light page and the photo of the cover ----
  await db.catalogBanner.updateMany({ where: { catalogId: store.catalog.id }, data: { active: true } }); await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[data-brand-editor]')");
  const toggle = name => evaluate(`document.querySelector('[data-brand-section=${name}] [role=switch]').click()`); for (const name of ["notice", "phones", "bestSellers", "service"]) await toggle(name); await press("[data-brand-shortcut=violet]"); await press("[data-brand-open=cover]"); await press("[data-cover-image]:not([data-cover-image=''])"); await press("[data-brand-save]"); await poll(async () => /Cambios guardados/.test(await read("[data-brand-status]")), 30000, "saved again");
  await open(); assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-store-section]')].map(e=>e.dataset.storeSection)"), ["cover", "benefits", "products", "footer"]); assert.ok(await has(`${S("cover")} img`)); assert.equal(await has("[data-catalog-highlights]"), false, "the banner of the cover is not repeated"); assert.equal(await count("[data-quote-service]"), 0); await fits("clara"); await picture("clara", true);
  await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[data-brand-editor]')"); await toggle("bestSellers"); await press("[data-brand-save]"); await poll(async () => /Cambios guardados/.test(await read("[data-brand-status]")), 30000, "on"); await open(); assert.ok(await has(S("bestSellers")));
  ok("cada sección se apaga y se enciende; fondo claro; un banner como imagen de la portada, sin repetirse");

  // ---- Another tab, the server's last word and the way back ----
  row = await db.catalog.findUniqueOrThrow({ where: { id: store.catalog.id } }); await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[data-brand-editor]')"); assert.equal((await put({ expectedVersion: row.brandVersion, brand: { ...row.brand, footer: { enabled: false } } })).status, 200); await toggle("benefits"); await press("[data-brand-save]"); await poll(() => has("[data-brand-reload]"), 30000, "conflict"); assert.match(await read("[data-brand-editor]"), /cambió en otra parte/); await press("[data-brand-reload]"); await poll(async () => /Todo está guardado/.test(await read("[data-brand-status]")), 30000, "reloaded");
  assert.equal((await put({ expectedVersion: row.brandVersion + 1, brand: { ...row.brand, colors: { ...row.brand.colors, accent: "#0A0F1E" } } })).body.error, "BRAND_COLOR_CONTRAST");
  await evaluate("[...document.querySelectorAll('[role=radio]')].find(e=>e.innerText.includes('Ropa')).click()"); await evaluate("[...document.querySelectorAll('button[type=submit]')].find(e=>e.innerText.includes('Guardar cambios')).click()"); await poll(async () => /Cambios guardados/.test(await read("form[aria-label='Plantilla de la tienda']")), 30000, "fashion"); await go(url, "document.querySelector('[data-product-card]')"); assert.equal(await has("[data-store-design]"), false);
  await go("/dashboard/catalogo?seccion=diseno", "document.querySelector('[role=radiogroup]')"); await evaluate("[...document.querySelectorAll('[role=radio]')].find(e=>e.innerText.includes('Tecnología Pro')).click()"); await poll(() => has("[data-brand-editor]"), 30000, "kept"); assert.equal(await evaluate("document.querySelector('[data-brand-field=\"identity.name\"]').value"), "VOLTINIX", "the brand is still there");
  ok("dos pestañas no se pisan; el servidor rechaza el color; otra plantilla se puede elegir y la marca queda guardada");
  assert.deepEqual(errors, []);
}).catch(error => { console.error(`${width} px`, error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
