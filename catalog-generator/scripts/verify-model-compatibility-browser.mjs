import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Inventario I-10c (docs/inventory-v2-contract.md, 9.17): «Compatibilidades por modelo» in a real browser through the Next proxy, with the API
// simulated on loopback. The whole flow at 1440 and 375 px: the model, the list with a product and two variants unticked, the filters, the
// new model, the limit of 30 (10 before I-14), the summary and the result; then 250 variants in 3 batches with a reply lost, a reload and «Continuar».
// The rule that says which variants are of a model is checked in the API (model-match.test.ts). Screenshots: COMPAT_SCREENSHOTS=<folder outside the repo>.
const checks = [], writes = [], unknown = [], receipts = new Map();
let models, variants, dropNext = false, gone = null;
const forros = { id: randomUUID(), name: "Forros" }, vidrios = { id: randomUUID(), name: "Vidrios" };
const addModel = (brand, name) => { const model = { modelId: randomUUID(), name, brand }; models.push(model); return model; };
function seed(many) {
  models = []; variants = []; receipts.clear(); writes.length = 0;
  const a36 = addModel("Samsung", "A36"), a56 = addModel("Samsung", "A56"), others = Array.from({ length: 30 }, (_, n) => addModel("Motorola", `G${n}`));
  const product = (name, category, values, fits = () => []) => { const id = randomUUID(); values.forEach((value, n) => variants.push({ id: randomUUID(), name: `${name} · ${value}`, sku: `${name.replace(/[^A-Za-z]/g, "").slice(0, 6).toUpperCase()}-${n}`, stock: 3,
    attributes: [{ name: "Modelo", value }], product: { id, name }, category, reasons: /A36 5G/i.test(value) ? ["NAME_5G"] : /A ?36/i.test(value) ? ["NAME"] : [], fits: fits(value, n) })); };
  if (many) for (let n = 0; n < 5; n++) product(`Forro diseño ${n + 1}`, forros, Array.from({ length: 50 }, (_, at) => `A36 Color ${at + 1}`));
  else {
    product("Forro Mariposa", forros, ["A36 Rosado", "A36 Azul", "A36 Lila"]);
    product("Forros Silicona", forros, ["A36", "Galaxy A36", "samsung a36", "A 36 Transparente"], (_value, n) => n === 1 ? [others[0], addModel("Samsung", "A37")] : n === 2 ? others : []);
    product("Forro MagSafe", forros, ["A36 Negro", "A36 Blanco"]);
    product("Vidrio templado con un nombre largo para comprobar el ajuste", vidrios, ["A56"], () => [a36]);
    product("Estuche", null, ["A36 Café"]);
  }
  return { a36, a56 };
}
class Fail extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
const view = model => ({ ...model, pending: false });
function read(url) {
  const q = url.searchParams, p = url.pathname;
  if (p === "/api/inventory/device-models/suggest") {
    const words = q.get("q").trim().split(/\s+/), flat = words.join("").toLowerCase();
    return { models: models.filter(model => `${model.brand}${model.name}`.toLowerCase().includes(flat)).map(model => ({ ...model, alias: null })), proposal: { brand: words.length > 1 ? words[0] : "", model: words.slice(words.length > 1 ? 1 : 0).join(" "), brandExists: words[0] === "Samsung" } };
  }
  if (p === "/api/inventory/compatibilities/candidates") {
    const model = q.get("modelId") ? models.find(row => row.modelId === q.get("modelId")) : { modelId: null, brand: q.get("brandName"), name: q.get("modelName") }, page = Number(q.get("page")), size = 120;
    if (!model) throw new Fail(404, "MODEL_NOT_FOUND");
    const having = q.get("having") === "true";
    const all = having ? variants.filter(v => v.id !== gone && v.fits.some(fit => fit.modelId === model.modelId)).map(v => ({ ...v, reasons: ["COMPATIBLE"] })) : variants.filter(v => v.id !== gone).map(v => ({ ...v, reasons: [...(model.name === "A36" ? v.reasons : []), ...(v.fits.some(fit => fit.modelId === model.modelId) ? ["COMPATIBLE"] : [])] })).filter(v => v.reasons.length);
    return { model, variants: all.slice((page - 1) * size, page * size).map(({ fits, ...v }) => ({ ...v, compatibleModels: fits.map(view) })), total: all.length, page, pageSize: size, hasMore: all.length > page * size };
  }
  // I-12: none with its own model here (test:own-model-browser covers it with the real API).
  if (p === "/api/inventory/compatibilities/own-model") return { total: 0, models: [] };
  // The inventory list behind the link, enough to open it.
  if (p === "/api/inventory/categories") return { categories: [] };
  if (p === "/api/inventory/products") return { products: [], page: 1, hasMore: false };
  if (p === "/api/inventory/summary") throw new Fail(404, "NOT_FOUND");
  return null;
}
function takeOut(body) {
  const kept = receipts.get(body.operationId), hash = JSON.stringify([body.itemIds, body.modelId]);
  if (kept) { if (kept.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { result: kept.result, idempotent: true }; }
  if (body.itemIds.some(id => id === gone || !variants.some(v => v.id === id))) throw new Fail(404, "VARIANT_NOT_FOUND");
  const notThere = [];
  for (const id of body.itemIds) { const v = variants.find(row => row.id === id), at = v.fits.findIndex(fit => fit.modelId === body.modelId); if (at < 0) notThere.push(id); else v.fits.splice(at, 1); }
  const result = { model: models.find(row => row.modelId === body.modelId), removed: body.itemIds.length - notThere.length, notThere }; receipts.set(body.operationId, { hash, result });
  return { result, idempotent: false };
}
function apply(body) {
  const kept = receipts.get(body.operationId), hash = JSON.stringify([body.itemIds, body.model]);
  if (kept) { if (kept.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { result: kept.result, idempotent: true }; }
  if (body.itemIds.length > 100) throw new Fail(400, "COMPATIBILITY_LIMIT");
  if (body.itemIds.some(id => id === gone || !variants.some(v => v.id === id))) throw new Fail(404, "VARIANT_NOT_FOUND");
  let model = body.model.modelId ? models.find(row => row.modelId === body.model.modelId) : models.find(row => row.brand === body.model.brandName && row.name === body.model.modelName); const created = !model;
  model ??= addModel(body.model.brandName, body.model.modelName);
  let added = 0, alreadyThere = 0; const overLimit = [];
  for (const id of body.itemIds) { const v = variants.find(row => row.id === id); if (v.fits.some(fit => fit.modelId === model.modelId)) alreadyThere++; else if (v.fits.length >= 30) overLimit.push(id); else { v.fits.push(model); added++; } }
  const result = { model: view(model), created: { brand: false, model: created }, added, alreadyThere, overLimit, variants: [] }; receipts.set(body.operationId, { hash, result });
  return { result, idempotent: false };
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339"), chunks = []; for await (const chunk of req) chunks.push(chunk);
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  try {
    if (url.pathname === "/api/me") return reply({ user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } });
    if (url.pathname === "/api/expenses/scheduled/sync") return reply({ success: true });
    if (req.method === "GET") { const result = read(url); if (!result) { unknown.push(url.pathname); return reply({}, 404); } return reply({ result }); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (url.pathname === "/api/inventory/compatibilities/own-model-check") return reply({ result: { models: body.models.map(() => ({ itemIds: [] })) } });
    if (url.pathname === "/api/inventory/device-models/resolve") return reply({ result: { rows: body.names.map(name => { const words = name.split(" "), model = models.find(row => `${row.brand} ${row.name}`.toLowerCase() === name.toLowerCase()) ?? null; return { name, model, proposal: { brand: words.length > 1 ? words[0] : "", model: words.slice(words.length > 1 ? 1 : 0).join(" "), brandExists: true } }; }) } });
    if (url.pathname === "/api/inventory/compatibilities" || url.pathname === "/api/inventory/compatibilities/remove") {
      writes.push(body); const result = url.pathname.endsWith("/remove") ? takeOut(body) : apply(body);
      if (dropNext && writes.length === dropNext) { dropNext = 0; req.socket.destroy(); return; } // applied, the answer lost
      await new Promise(resolve => setTimeout(resolve, 80)); return reply({ result });
    }
    unknown.push(`${req.method} ${url.pathname}`); return reply({}, 404);
  } catch (error) { if (error instanceof Fail) return reply({ error: error.code, message: error.code }, error.status); throw error; }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const screen = () => evaluate("document.body.innerText.replace(/\\s+/g,' ')");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n${(await screen()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const one = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const pick = async (selector, label) => { await waitFor(one(selector), label); await evaluate(`${one(selector)}.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); };
    const choose = (selector, text) => evaluate(`(()=>{const s=${one(selector)},o=[...s.options].find(o=>o.textContent.startsWith(${JSON.stringify(text)}));Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,o.value);s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const textOf = selector => evaluate(`(${one(selector)}?.innerText??'').replace(/\\s+/g,' ').trim()`);
    const row = name => `[...document.querySelectorAll('[data-candidate=${JSON.stringify(name)}] input')][0]`;
    const product = name => `${one(`[data-candidate-product="${name}"] input`)}`;
    const viewport = (width, height = 900) => command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    const go = async url => { await command("Page.navigate", { url: `http://localhost:4338${url}` }); };
    const shot = async name => { const folder = process.env.COMPAT_SCREENSHOTS; if (!folder) return; fs.mkdirSync(folder, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const noOverflow = async label => assert.ok(await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"), `no horizontal overflow: ${label}`);
    const targets = async label => assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-model-compatibility] button,[data-model-compatibility] select,[data-model-compatibility] li label,[data-model-compatibility] a')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().height<36).map(e=>e.textContent.slice(0,30))"), [], `touch targets: ${label}`);

    for (const width of [1440, 375]) {
      const tag = String(width), { a36 } = seed(false); await viewport(width);
      await go("/dashboard/inventario"); await click(one("[data-open-model-compatibility]"), "Compatibilidades por modelo");
      await waitFor(one("#origin-model"), "paso 1"); assert.equal(await evaluate("location.pathname"), "/dashboard/inventario/compatibilidades");
      await fill("#origin-model", "samsung a36"); await pick(`[data-model-option="${a36.modelId}"]`, "Samsung A36"); await waitText("Son 11 variantes de 5 productos");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-candidate-product]')].map(g=>[g.dataset.candidateProduct,g.querySelectorAll('[data-candidate]').length])"), [["Forro Mariposa", 3], ["Forros Silicona", 4], ["Forro MagSafe", 2], ["Vidrio templado con un nombre largo para comprobar el ajuste", 1], ["Estuche", 1]]);
      assert.equal(await textOf("[data-chosen]"), "11 de 11 marcadas", "all ticked at the start");
      assert.ok((await textOf('[data-candidate="A56"]')).includes("ya compatible") && (await textOf('[data-candidate="A36"]')).includes("nombre"), "each row says why");
      await noOverflow(`${tag} list`); await targets(tag);

      // One whole product and two loose variants out; the filters only change what is shown.
      await click(product("Forro Mariposa"), "desmarcar Forro Mariposa"); await click(row("A36 Negro"), "desmarcar A36 Negro"); await click(row("A 36 Transparente"), "desmarcar A 36 Transparente");
      await waitFor(`${one("[data-chosen]")}.textContent==='6 de 11 marcadas'`, "seis marcadas");
      assert.deepEqual(await evaluate(`[${product("Forro Mariposa")}.checked,${product("Forro MagSafe")}.indeterminate,${product("Forros Silicona")}.indeterminate,${product("Estuche")}.checked]`), [false, true, true, true]);
      await choose("[data-filter-category]", "Vidrios"); await waitText("6 de 11 marcadas (5 fuera del filtro)"); assert.equal(await evaluate("document.querySelectorAll('[data-candidate]').length"), 1);
      await click(one("[data-untick-all]"), "desmarcar las del filtro"); await waitText("5 de 11 marcadas (5 fuera del filtro)"); await click(one("[data-tick-all]"), "marcar las del filtro"); await waitText("6 de 11 marcadas (5 fuera del filtro)");
      await choose("[data-filter-category]", "Sin categoría"); await waitFor("document.querySelectorAll('[data-candidate]').length===1", "sin categoría"); await choose("[data-filter-category]", "Todas"); await choose("[data-filter-product]", "Forro MagSafe"); await waitFor("document.querySelectorAll('[data-candidate]').length===2", "por producto"); await choose("[data-filter-product]", "Todos");
      await shot(`${tag}-1-lista`);

      // The model to add: one it has, one full (30 models), and a new one.
      await fill("#target-models", "samsung a37"); await pick(`[data-model-option="${models.find(m => m.name === "A37").modelId}"]`, "Samsung A37");
      await waitText("Se agregará Samsung A37 a 4 variantes de 4 productos. 1 ya lo tiene."); await waitText("1 variante queda fuera: con esto pasaría de 30 modelos en «También sirve para». Máximo 30 modelos por variante.");
      assert.ok((await textOf('[data-candidate="Galaxy A36"]')).includes("Ya lo tiene") && (await textOf('[data-candidate="samsung a36"]')).includes("Queda fuera: tendría 31 modelos. Máximo 30 modelos por variante."));
      await fill("#target-models", "Samsung A57"); await pick('[data-model-option="create"]', "Crear Samsung A57"); await click(one("[data-create-confirm]"), "Crear");
      await waitText("Se agregará Samsung A57 a 5 variantes de 4 productos."); await waitText("Modelo nuevo: Samsung A57.");
      await noOverflow(`${tag} summary`); await targets(`${tag} summary`); await shot(`${tag}-2-resumen`);
      const before = writes.length; assert.equal(before, 0, "nothing is written before confirming");
      await click(one("[data-apply]"), "Agregar"); await waitFor(one('[data-plan="done"]'), "listo");
      await waitText("Se agregó Samsung A37 a 4 variantes de 4 productos. 1 ya lo tenía."); await waitText("Se agregó Samsung A57 a 5 variantes de 4 productos. Es un modelo nuevo."); await waitText("1 variante quedó fuera");
      assert.equal(await evaluate("document.activeElement.id"), "plan-title", "the focus goes to the result");
      assert.ok(writes.every(body => body.operationId && body.requestId && body.skipOverLimit === true)); assert.equal(writes.length, 2);
      const with37 = variants.filter(v => v.fits.some(fit => fit.name === "A37")).map(v => v.name).sort(), out = variants.filter(v => v.product.name === "Forro Mariposa" || ["A36 Negro", "A 36 Transparente"].includes(v.attributes[0].value));
      assert.deepEqual(with37, ["Estuche · A36 Café", "Forro MagSafe · A36 Blanco", "Forros Silicona · A36", "Forros Silicona · Galaxy A36", "Vidrio templado con un nombre largo para comprobar el ajuste · A56"]);
      assert.equal(out.length, 5); assert.ok(out.every(v => !v.fits.some(fit => ["A37", "A57"].includes(fit.name))), "the unticked ones stay as they were");
      await noOverflow(`${tag} result`); await shot(`${tag}-3-resultado`);
      checks.push(`${tag} px: 11 variants of 5 products with their reason, a whole product and two loose ones unticked, filters, A37 and a new A57, one that had it, one left out by the limit, summary, 2 operations and the result`);
    }

    // A model that the account does not have: looked for by its name, nothing created; and none found.
    seed(false); models.splice(0, 1); await go("/dashboard/inventario/compatibilidades"); await fill("#origin-model", "Samsung A36"); await pick('[data-model-option="create"]', "Buscar Samsung A36"); await waitText("Son 10 variantes de 4 productos"); assert.equal(models.some(m => m.name === "A36"), false);
    await click("[...document.querySelectorAll('[data-step=\"1\"] button')].find(b=>b.textContent==='Cambiar')", "Cambiar"); await fill("#origin-model", "Nokia 3310"); await pick('[data-model-option="create"]', "Buscar Nokia 3310"); await waitText("No encontramos variantes de Nokia 3310");
    checks.push("A model that the account does not have is looked for by name without creating it; without results it says where it looked");

    // «A36 5G»: listed with its own reason and unticked; ticked by hand it stays so when the list is read again.
    for (const width of [1440, 375]) {
      const { a36 } = seed(false); variants.push({ ...variants[0], id: randomUUID(), name: "Estuche · A36 5G", sku: "EST-5G", attributes: [{ name: "Modelo", value: "A36 5G" }], product: variants.at(-1).product, category: null, reasons: ["NAME_5G"], fits: [] });
      await viewport(width); await go("/dashboard/inventario/compatibilidades"); await fill("#origin-model", "a36"); await pick(`[data-model-option="${a36.modelId}"]`, "Samsung A36"); await waitText("Son 12 variantes de 5 productos");
      await waitFor(`${one("[data-chosen]")}.textContent==='11 de 12 marcadas'`, "la 5G desmarcada"); assert.equal(await evaluate(`${row("A36 5G")}.checked`), false); assert.ok((await textOf('[data-candidate="A36 5G"]')).includes("nombre (5G)")); await waitFor(one("[data-doubtful]"), "aviso 5G");
      await noOverflow(`${width} 5G`); await shot(`${width}-6-5g`); await click(row("A36 5G"), "marcar A36 5G"); await waitFor(`${one("[data-chosen]")}.textContent==='12 de 12 marcadas'`, "marcada a mano");
      await fill("#target-models", "samsung a56"); await pick(`[data-model-option="${models.find(m => m.name === "A56").modelId}"]`, "Samsung A56"); await waitFor(one("[data-apply]"), "confirmar");
      gone = variants[0].id; await click(one("[data-apply]"), "Agregar"); await click(one("[data-review]"), "Revisar de nuevo"); gone = null; await waitFor(`/^\\d+ de \\d+ marcadas$/.test(${one("[data-chosen]")}?.textContent??'')`, "lista de nuevo"); assert.equal(await evaluate(`${row("A36 5G")}.checked`), true, "what the owner ticked stays");
    }
    checks.push("«A36 5G» is listed as «nombre (5G)» and unticked, with a note; ticked by hand it stays ticked");

    // 250 variants: 3 batches; the answer of the second is lost, the page is reloaded and it goes on from there.
    for (const width of [1440, 375]) {
      const tag = String(width), { a36 } = seed(true); await viewport(width); await go("/dashboard/inventario/compatibilidades");
      await fill("#origin-model", "a36"); await pick(`[data-model-option="${a36.modelId}"]`, "Samsung A36"); await waitFor(one("#target-models"), "lista completa"); assert.equal(await textOf("[data-chosen]"), "250 de 250 marcadas", "every page");
      await fill("#target-models", "Samsung A37"); await pick('[data-model-option="create"]', "Crear Samsung A37"); await click(one("[data-create-confirm]"), "Crear"); await waitText("Se agregará Samsung A37 a 250 variantes de 5 productos.");
      dropNext = 2; await click(one("[data-apply]"), "Agregar a 250"); await waitFor(one('[data-plan="stopped"]'), "cortado"); await waitText("100 de 250 listas · lote 2 de 3"); await shot(`${tag}-4-a-medias`);
      assert.equal(variants.filter(v => v.fits.length).length, 200, "the second batch was applied, its answer lost");
      await go("/dashboard/inventario/compatibilidades"); await waitText("Quedó a medias"); await waitText("100 de 250 listas"); await noOverflow(`${tag} stopped`);
      await click(one("[data-resume]"), "Continuar"); await waitFor(one('[data-plan="done"]'), "listo"); await waitText("Se agregó Samsung A37 a 250 variantes de 5 productos.");
      assert.deepEqual(writes.map(body => body.itemIds.length), [100, 100, 100, 50]); assert.equal(writes[1].operationId, writes[2].operationId); assert.equal(new Set(writes.map(body => body.operationId)).size, 3); assert.equal(new Set(writes.map(body => body.requestId)).size, 4);
      assert.ok(variants.every(v => v.fits.length === 1), "once each"); assert.equal(models.filter(m => m.name === "A37").length, 1);
      assert.equal(await evaluate("sessionStorage.length"), 0, "nothing is kept once it ends"); await shot(`${tag}-5-terminado`);
      checks.push(`${tag} px: 250 variants in 3 batches; the answer of the second lost, reloaded and resumed with the same key: one compatibility per variant`);
    }

    // I-10d: «Quitar un modelo»: the variants that have it, unticked at first, a product ticked, then all but one, in 3 batches with the answer of the second lost and a reload.
    for (const width of [1440, 375]) {
      const tag = String(width), { a36, a56 } = seed(true), a37 = addModel("Samsung", "A37"); variants.forEach((v, n) => { v.fits = n < 221 ? [a56, a37] : [a56]; }); variants[0].product.archived = true;
      await viewport(width); await go("/dashboard/inventario/compatibilidades"); await waitFor(one("#origin-model"), "paso 1"); await click(one('[data-mode="remove"]'), "Quitar un modelo"); await waitText("¿Qué modelo quieres quitar?");
      await fill("#origin-model", "samsung a36"); await pick(`[data-model-option="${a36.modelId}"]`, "Samsung A36"); await waitText("Ninguna variante tiene Samsung A36 en «También sirve para».");
      await click("[...document.querySelectorAll('[data-step=\"1\"] button')].find(b=>b.textContent==='Cambiar')", "Cambiar"); await fill("#origin-model", "a37"); await pick(`[data-model-option="${a37.modelId}"]`, "Samsung A37"); await waitFor(`${one("[data-chosen]")}?.textContent==='0 de 221 marcadas'`, "solo las que lo tienen, desmarcadas");
      await waitText("Vienen desmarcadas: marca las que ya no deben tenerlo."); assert.equal(await evaluate("Boolean(document.querySelector('#target-models'))"), false, "no model to add"); await waitText("Archivado");
      assert.equal(await evaluate(`${one("[data-apply]")}.disabled`), true, "nothing to take out yet"); await waitText("Nada por quitar"); await shot(`${tag}-7a-quitar-desmarcadas`);
      // «Marcar producto»: only that product; then «Marcar todo» and one left out by hand.
      const firstProduct = await evaluate(`[...document.querySelectorAll('[data-candidate-product]')][0].querySelectorAll('[data-candidate]').length`);
      await click(one("[data-tick-product]"), "Marcar producto"); await waitFor(`${one("[data-chosen]")}?.textContent==='${firstProduct} de 221 marcadas'`, "un producto marcado");
      assert.equal(await evaluate(`${one("[data-tick-product]")}.textContent`), "Desmarcar producto"); await waitText(`Quitar de ${firstProduct} variantes`);
      await click(one("[data-tick-all]"), "Marcar todo"); await waitFor(`${one("[data-chosen]")}?.textContent==='221 de 221 marcadas'`, "todas marcadas");
      await click(row("A36 Color 1"), "conservar una"); await waitText("Se quitará Samsung A37 de 220 variantes de 5 productos."); await noOverflow(`${tag} removal`); await targets(`${tag} removal`); await shot(`${tag}-7-quitar`);
      await evaluate(`${one("[data-apply]")}.scrollIntoView({block:'center'})`); assert.equal(writes.length, 0, "nothing is written before confirming");
      dropNext = 2; await click(one("[data-apply]"), "Quitar de 220"); await waitFor(one('[data-plan="stopped"][data-action="remove"]'), "cortado"); await waitText("100 de 220 listas · lote 2 de 3"); await shot(`${tag}-8-quitar-a-medias`);
      await go("/dashboard/inventario/compatibilidades"); await waitText("Quedó a medias"); await waitText("Quitar Samsung A37. Lo que ya se quitó queda guardado."); await click(one("[data-resume]"), "Continuar"); await waitFor(one('[data-plan="done"]'), "listo");
      await waitText("Se quitó Samsung A37 de 220 variantes de 5 productos."); await noOverflow(`${tag} removed`); await shot(`${tag}-9-quitado`);
      assert.deepEqual(writes.map(body => body.itemIds.length), [100, 100, 100, 20]); assert.equal(writes[1].operationId, writes[2].operationId); assert.ok(writes.every(body => body.modelId === a37.modelId && !("model" in body) && body.requestId));
      assert.deepEqual(variants.filter(v => v.fits.some(fit => fit.name === "A37")).map(v => v.id), [variants[0].id], "only the unticked one keeps it"); assert.ok(variants.every(v => v.fits.some(fit => fit.name === "A56")), "the other models stay");
      assert.equal(await evaluate("sessionStorage.length"), 0);
      // Back to adding, the screen starts over.
      await click(one("[data-again]"), "Elegir otro modelo"); await click(one('[data-mode="add"]'), "Agregar un modelo"); await waitText("¿Qué modelo tienes?");
      checks.push(`${tag} px: «Quitar un modelo»: 221 variants that have it start unticked, «Marcar producto», «Marcar todo» and one left out, 3 batches, the answer of the second lost, reloaded and resumed; the other models and the unticked one stay`);
    }

    // A variant deleted meanwhile: that batch is refused whole and the list is reviewed again.
    { const { a36 } = seed(false); await go("/dashboard/inventario/compatibilidades"); await fill("#origin-model", "a36"); await pick(`[data-model-option="${a36.modelId}"]`, "Samsung A36"); await fill("#target-models", "samsung a56"); await pick(`[data-model-option="${models.find(m => m.name === "A56").modelId}"]`, "Samsung A56"); await waitFor(one("[data-apply]"), "confirmar");
      gone = variants[0].id; await click(one("[data-apply]"), "Agregar"); await waitText("Una de las variantes ya no está"); assert.ok(variants.every(v => !v.fits.some(fit => fit.name === "A56"))); await click(one("[data-review]"), "Revisar de nuevo"); await waitText("Son 10 variantes de 5 productos");
      await click(one("[data-apply]"), "Agregar"); await waitFor(one('[data-plan="done"]'), "listo"); gone = null;
      checks.push("A variant that is no longer there: its batch is refused whole, said in Spanish, and the list is reviewed again with the model kept"); }
    const page = await screen(); for (const code of ["VARIANT_NOT_FOUND", "COMPATIBILITY_", "VERIFIED"]) assert.ok(!page.includes(code));
    assert.deepEqual(unknown, [], "every request was expected");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) { console.log(JSON.stringify({ success: false, checks, error: error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : String(error) }, null, 2)); process.exitCode = 1; }
