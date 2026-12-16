import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// C-7 (docs/catalog-contract.md, 4.7): Ajustes → Mi negocio in real Chromium through the Next proxy, against a simulated API with the rules
// of the ficha: proposal, first save, validations, lost reply, version conflict, logo and an API not published yet, at 1440 and at 375 px.
// The wizard and the summary in Diseño are in verify-store-browser. Optional screenshots: STORE_SCREENSHOTS=<folder outside the repo>.
const checks = [], mutations = [], unknown = [], receipts = new Map();
const FIELDS = ["description", "logoUrl", "whatsappPhone", "whatsappMessage", "phone", "email", "address", "businessHours", "mapUrl", "instagramUrl", "facebookUrl", "tiktokUrl", "nit", "quotationTerms"];
const svg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" rx="16" fill="#0450E5"/><text x="40" y="54" font-size="40" font-family="sans-serif" fill="#fff" text-anchor="middle">D</text></svg>')}`;
const proposal = { businessName: "Celulares DSerrano", country: "CO", ...Object.fromEntries(FIELDS.map(key => [key, null])), logoUrl: svg, whatsappPhone: "+573001234567", address: "Calle 10 # 4-21, Bogotá", businessHours: "Lunes a sábado, 9:00 a. m. a 7:00 p. m.", nit: "900.123.456-7" };
let ficha, version, store, dropNext, failLogo, deployed;
const seed = () => { ficha = null; version = 0; store = { ...proposal }; dropNext = failLogo = false; deployed = true; mutations.length = 0; receipts.clear(); };
const view = () => ({ saved: Boolean(ficha), version, profile: ficha ?? store });
class Fail extends Error { constructor(status, code, extra = {}) { super(code); Object.assign(this, { status, code, extra }); } }
function once(body, work) {
  const hash = JSON.stringify({ ...body, requestId: null }), prior = receipts.get(body.operationId);
  if (prior && prior !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT");
  if (!prior) { if (Number(body.expectedVersion) !== version) throw new Fail(409, "VERSION_CONFLICT"); work(); version++; receipts.set(body.operationId, hash); }
  return { result: { result: view(), idempotent: Boolean(prior) } };
}
function handle(method, p, body) {
  if (method === "GET" && p === "/api/me") return { user: { emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } };
  if (method === "GET" && p === "/api/auth/close/preview") return { result: {} };
  if (!p.startsWith("/api/business-profile")) return null;
  if (!deployed) throw new Fail(404, "ROUTE_NOT_FOUND");
  if (method === "GET") return { result: view() };
  if (method === "PUT") {
    const data = Object.fromEntries(Object.entries(body).filter(([key]) => !["operationId", "requestId", "expectedVersion"].includes(key)));
    if (data.email && !data.email.includes("@")) throw new Fail(400, "INVALID_BUSINESS_INPUT", { fields: { email: "Escribe un correo válido, como hola@mitienda.com." } });
    if (!data.whatsappPhone) throw new Fail(409, "BUSINESS_NEEDED_BY_STORE");
    return once(body, () => { ficha = { ...Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value || null])), logoUrl: (ficha ?? store).logoUrl }; });
  }
  if (p === "/api/business-profile/logo") {
    if (failLogo) { failLogo = false; throw new Fail(500, "BUSINESS_UNAVAILABLE"); }
    return once(body, () => { ficha.logoUrl = method === "POST" ? `${svg}#${version}` : null; });
  }
  return null;
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339"), chunks = [], reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks), type = req.headers["content-type"] ?? "";
  const body = type.startsWith("multipart/") ? Object.fromEntries(await new Request("http://localhost", { method: "POST", headers: { "Content-Type": type }, body: bytes }).formData()) : bytes.length ? JSON.parse(bytes) : {};
  if (body.image) body.image = `${body.image.type}:${body.image.size > 0}`;
  if (req.method !== "GET") mutations.push({ method: req.method, path: url.pathname, body });
  try {
    const result = handle(req.method, url.pathname, body);
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({}, 404); }
    if (req.method === "PUT" && dropNext) { dropNext = false; return reply({ success: false }, 503); } // applied, but its reply is lost
    return reply(result);
  } catch (error) { if (error instanceof Fail) return reply({ error: error.code, message: error.code, ...error.extra }, error.status); throw error; }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const js = JSON.stringify, norm = value => String(value ?? "").replace(/\s+/g, " ").trim();
    const text = async (selector = "body") => norm(await evaluate(`document.querySelector(${js(selector)})?.innerText`));
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = (value, selector = "body") => waitFor(`document.querySelector(${js(selector)})?.innerText.replace(/\\s+/g," ").includes(${js(value)})`, `${selector}: ${value}`);
    const exists = selector => evaluate(`Boolean(document.querySelector(${js(selector)}))`), value = name => evaluate(`document.querySelector('#business-${name}').value`);
    const press = async label => { const b = `[...document.querySelectorAll('main button')].find(b=>b.textContent.trim()===${js(label)})`; await waitFor(`(()=>{const b=${b};return b&&!b.disabled})()`, `botón ${label}`); await evaluate(`${b}.click()`); };
    const set = (name, next, prototype = "HTMLInputElement", event = "input") => evaluate(`(()=>{const e=document.querySelector('#business-${name}');Object.getOwnPropertyDescriptor(${prototype}.prototype,'value').set.call(e,${js(next)});e.dispatchEvent(new Event('${event}',{bubbles:true}))})()`);
    const country = code => set("country", code, "HTMLSelectElement", "change");
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: width < 768 ? 812 : 1024, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async (name, full = false) => {
      const folder = process.env.STORE_SCREENSHOTS; if (!folder) return;
      const width = await evaluate("window.innerWidth"), height = await evaluate("window.innerHeight");
      if (full) await command("Emulation.setDeviceMetricsOverride", { width, height: Math.min(await evaluate("document.documentElement.scrollHeight"), 3600), deviceScaleFactor: 1, mobile: width < 768 });
      if (full) await evaluate("window.scrollTo(0,0)");
      await new Promise(r => setTimeout(r, 500));
      const { data } = await command("Page.captureScreenshot", { format: "png" });
      if (full) await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
      fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64"));
    };
    const fits = async label => assert.equal(await evaluate("document.documentElement.scrollWidth > window.innerWidth + 1"), false, `${label}: no horizontal overflow`);
    const touch = async label => assert.deepEqual(await evaluate(`[...document.querySelectorAll('main a, main button, main select, main textarea, main input:not([type=file])')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().height<43.5).map(e=>e.outerHTML.slice(0,90))`), [], `${label}: controls of 44 px`);
    const open = async () => { await command("Page.navigate", { url: "about:blank" }); await command("Page.navigate", { url: "http://localhost:4338/dashboard/cuenta/negocio" }); };
    const pick = (type = "image/png") => evaluate(`(async()=>{const c=document.createElement('canvas');c.width=c.height=120;const x=c.getContext('2d');x.fillStyle='#067647';x.fillRect(0,0,120,120);const b=await new Promise(r=>c.toBlob(r,'image/png'));const d=new DataTransfer();d.items.add(new File([b],'logo',{type:${js(type)}}));const i=document.querySelector('#business-logo-file');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const puts = () => mutations.filter(x => x.method === "PUT"), saved = () => waitText("Datos guardados.", "[data-business-notice]");

    for (const width of [1440, 375]) {
      seed(); await viewport(width);
      // ---- An API not published yet.
      deployed = false; await open(); await waitText("Esta pantalla se está publicando"); deployed = true; await press("Reintentar");

      // ---- Without a ficha: the data of the store, marked as not saved.
      await waitText("todavía no están guardados aquí", "[data-business-proposal]"); assert.deepEqual([await value("businessName"), await value("whatsappPhone"), await value("country"), await value("email")], ["Celulares DSerrano", "+57 300 123 4567", "CO", ""]);
      assert.equal(await evaluate("[...document.querySelectorAll('nav[aria-label=\"Secciones de Ajustes\"] [aria-current=page]')].map(e=>e.textContent).join()"), "Mi negocio");
      assert.deepEqual([mutations.length, ficha], [0, null], "opening it saves nothing"); await fits("proposal"); await touch("proposal"); await shot(`${width}-mi-negocio-propuesta`, true);
      checks.push(`${width}: an API not published yet is explained; without a ficha, the data of the store are a proposal and nothing is written`);

      // ---- Validations: in the page and from the server, beside each field.
      await set("businessName", " "); await fill("#business-whatsappPhone", "601 234 5678"); await press("Guardar"); await waitText("Escribe el nombre comercial.", "#business-businessName-error"); await waitText("Escribe un celular de 10 dígitos", "#business-whatsappPhone-error");
      await waitFor("document.activeElement?.id==='business-businessName'", "primer campo con error enfocado"); assert.equal(mutations.length, 0); await shot(`${width}-mi-negocio-errores`);
      await fill("#business-businessName", "Celulares DSerrano"); await fill("#business-whatsappPhone", "300 123 4567"); await fill("#business-email", "correo"); await press("Guardar"); await waitText("Escribe un correo válido", "#business-email-error"); await waitFor("document.activeElement?.id==='business-email'", "campo del servidor enfocado");
      await fill("#business-email", "hola@example.invalid"); await waitFor("!document.querySelector('#business-email-error')", "el error se va al corregir"); assert.equal(ficha, null);
      // Outside Colombia, a number needs its code.
      await country("MX"); await press("Guardar"); await waitText("Escribe el número con + y el código del país.", "#business-whatsappPhone-error"); await country("CO");
      await fill("#business-whatsappPhone", "300 123 4567");
      checks.push(`${width}: errors in Spanish beside each field, also the ones of the server; a number without code is Colombian only in Colombia`);

      // ---- First save, with its reply lost.
      dropNext = true; await press("Guardar"); await press("Reintentar"); await saved(); await waitFor("!document.querySelector('[data-business-proposal]')", "ya no es propuesta");
      const [first, second] = puts().slice(-2); assert.equal(first.body.operationId, second.body.operationId); assert.deepEqual([first.body.expectedVersion, version, ficha.whatsappPhone, ficha.email, ficha.logoUrl], [0, 1, "+573001234567", "hola@example.invalid", svg]);
      assert.equal(await evaluate("document.querySelector('[data-business-save]').disabled"), true, "nothing left to save"); await shot(`${width}-mi-negocio-guardado`, true);
      checks.push(`${width}: the first save creates the ficha once, although its reply was lost`);

      // ---- Logo: it changes with «Guardar», and a failure does not lose the data.
      await pick("text/plain"); await waitText("Elige una imagen PNG, JPG o WebP", "[data-logo-failure]"); await pick(); await waitText("Se cambia cuando guardes."); await press("Deshacer"); await pick(); await waitText("Tienes cambios sin guardar.", "[data-business-notice]");
      await fill("#business-phone", "601 234 5678"); failLogo = true; await press("Guardar"); await waitText("Los demás datos están guardados, pero el logo no.", "[data-logo-failure]"); assert.deepEqual([ficha.phone, ficha.logoUrl], ["601 234 5678", svg]);
      const before = puts().length; await press("Guardar"); await saved(); const logos = mutations.filter(x => x.path.endsWith("/logo"));
      assert.deepEqual([puts().length, logos.length, logos[0].body.operationId === logos[1].body.operationId, logos[1].body.image, ficha.logoUrl !== svg], [before, 2, true, "image/jpeg:true", true], "only the logo is sent again, as JPEG: it has no transparency (P-1)");
      await press("Quitar"); await press("Guardar"); await saved(); assert.equal(ficha.logoUrl, null); assert.equal(await exists("[data-business-logo] img"), false);
      checks.push(`${width}: the logo is chosen, changed and removed with «Guardar»; its failure keeps the rest and is repeated alone`);

      // ---- Saved elsewhere, and a WhatsApp the public store needs.
      version++; ficha.address = "Carrera 7"; await fill("#business-nit", "901"); await press("Guardar"); await waitText("Los datos cambiaron en otra parte"); assert.equal(ficha.nit, "900.123.456-7"); await press("Recargar"); await waitFor("document.querySelector('#business-address')?.value==='Carrera 7'", "datos actuales"); assert.equal(await value("nit"), "900.123.456-7");
      await set("whatsappPhone", ""); await press("Guardar"); await waitText("Tu tienda necesita el WhatsApp"); assert.equal(ficha.whatsappPhone, "+573001234567");
      await fits("business"); await touch("business"); assert.doesNotMatch(await text(), /[A-Z]{4,}_[A-Z]+/);
      checks.push(`${width}: a ficha changed elsewhere is not overwritten; the WhatsApp of a public store is not removed`);

      // ---- An account without store nor ficha.
      seed(); store = { ...Object.fromEntries(FIELDS.map(key => [key, null])), businessName: "", country: "CO" }; await open(); await waitText("Completa los datos de tu negocio", "[data-business-proposal]");
      await evaluate(`[...document.querySelectorAll('nav[aria-label="Secciones de Ajustes"] a')].find(a=>a.textContent==='Cuenta').click()`); await waitFor("location.pathname==='/dashboard/cuenta'", "Cuenta"); await waitText("Cerrar cuenta"); await fits("account"); await shot(`${width}-cuenta`);
      checks.push(`${width}: an empty ficha says where to start; Cuenta is the other section of Ajustes`);
    }
  });
  assert.deepEqual(unknown, [], "every call is a known route");
  console.log(JSON.stringify({ success: true, checks }, null, 2));
} catch (error) { console.error(error); console.error(JSON.stringify({ checks, unknown: [...new Set(unknown)] }, null, 2)); process.exitCode = 1; }
