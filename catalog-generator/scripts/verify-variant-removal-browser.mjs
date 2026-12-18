import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// I-12 «Quitar variante» (docs/inventory-v2-contract.md, 9.21) in Chrome with the real panel, API and PostgreSQL: `npm run test:variant-removal-browser`,
// with the URL of the local catalogo_test on stdin and the API compiled. At 1440 and 375 px, one button and the rule of the owner said before
// confirming: a variant never moved is deleted; one with only its initial entry is corrected to 0 («Corrección de alta») and archived; one with
// history and stock cannot go yet; the last active one never; and «Variantes quitadas» brings one back with «Reactivar».
// VARIANT_REMOVAL_SHOTS=<folder> keeps the captures.
const shots = process.env.VARIANT_REMOVAL_SHOTS, passed = [];

await lightPhotosStack(async ({ db, evaluate, poll, wait, viewport, go, command, errors }) => {
  const q = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${q(selector)}))`);
  const text = (selector = "body") => evaluate(`(document.querySelector(${q(selector)})?.innerText??'').replace(/[\\u00a0\\u202f\\s]+/g,' ')`);
  const see = async (value, selector) => { let seen = ""; try { await poll(async () => value.test(seen = await text(selector)), 20000, String(value)); } catch { throw new Error(`NOT SEEN ${value} in ${selector}\n${seen.slice(-2500)}`); } };
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${q(selector)});return Boolean(e)&&!e.disabled&&e.getClientRects().length>0})()`), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).click()`); };
  const shot = async name => { if (!shots) return; await wait(350); await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png" }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>1&&(r.right>innerWidth+1||r.left<-1)&&!e.closest('.sr-only')}).slice(0,3).map(e=>e.outerHTML.slice(0,160))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" | ")}`); };
  const raw = async (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${q(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const api = async (method, url, body) => { const answer = await raw(method, url, body); assert.ok(answer.status < 300, `${url} ${JSON.stringify(answer.body)}`); return answer.body.result; };
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const row = (value, data = {}) => ({ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [{ name: "Color", value }], price: "30000", cost: "10000", ...data });
  const panel = "(document.querySelector('[data-inventory-panel] [data-inventory-product]')||document.querySelector('[role=\"dialog\"] [data-inventory-product]'))";
  const ficha = async (productId, variantId, tab) => {
    await go(`/dashboard/inventario?producto=${productId}&variante=${variantId}`, `${panel}?.querySelector('[role="tab"]')`);
    await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')].find(t=>t.textContent===${q(tab)}).click()`);
  };
  /** Opens «Quitar variante» of the variant shown and waits for what it says. */
  const openRemoval = async (productId, variantId, expected) => {
    await ficha(productId, variantId, "Ficha"); await press("[data-remove-variant]");
    await poll(() => has(`[data-remove-variant-dialog] [data-removal="${expected}"]`), 20000, `plan ${expected}`);
  };

  await go("/dashboard", "document.body");
  for (const width of [1440, 375]) {
    const tag = String(width); await viewport(width);
    const created = await api("POST", "/inventory/products/quick", { ...op(), product: { name: `Forro silicona ${tag}` }, variants: [row("Negro"), row("Rojo", { initialStock: 4 }), row("Azul", { initialStock: 2 }), row("Verde", { initialStock: 1 })] });
    const product = created.result.product.id, [negro, rojo, azul] = created.result.variantIds;

    // 1. Never moved: deleted.
    await openRemoval(product, negro, "DELETE");
    await see(/Se borrará Nunca tuvo movimientos, ventas, pedidos ni órdenes de servicio\./, "[data-remove-variant-dialog]");
    await fits(`${tag} borrar`); await shot(`${tag}-1-borrar`);
    await press("[data-removal-confirm]"); await see(/Variante borrada\./, "[data-panel-message]");
    assert.equal(await db.inventoryItem.count({ where: { id: negro } }), 0, "deleted");
    passed.push(`${tag} px: una variante sin movimientos dice «Se borrará» antes de confirmar y se borra`);

    // 2. Only its initial entry: «Corrección de alta» and archived.
    await openRemoval(product, rojo, "CORRECT_AND_ARCHIVE");
    await see(/Se corregirá el alta y se archivará Su único movimiento es el alta inicial de 4 unidades\. Se registra un ajuste a 0 con el motivo «Corrección de alta»/, "[data-remove-variant-dialog]");
    await fits(`${tag} corregir`); await shot(`${tag}-2-corregir-y-archivar`);
    await press("[data-removal-confirm]"); await see(/Alta corregida y variante archivada\./, "[data-panel-message]");
    const corrected = await db.inventoryMovement.findMany({ where: { itemId: rojo }, orderBy: { createdAt: "asc" }, select: { type: true, reason: true, resultingStock: true } });
    assert.deepEqual(corrected.map(entry => [entry.type, entry.reason, entry.resultingStock]), [["IN", "Alta inicial", 4], ["ADJUSTMENT", "Corrección de alta", 0]]);
    passed.push(`${tag} px: con solo el alta inicial explica la «Corrección de alta», ajusta a 0 conservando el alta y la archiva`);

    // 3. History with stock: it says why not and what to do.
    const opened = await api("POST", "/sales", op()), sale = opened.sale ?? opened.result?.sale ?? opened;
    await api("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: azul, quantity: 1, unitDiscount: "0" }] });
    await openRemoval(product, azul, "HAS_STOCK");
    await see(/Primero deja sus existencias en cero Tiene historial \(1 movimiento y 1 venta\)[\s\S]*Tiene 2 disponibles: ajústalas a 0 en Existencias/, "[data-remove-variant-dialog]");
    assert.equal(await has("[data-removal-confirm]"), false, "no button to confirm");
    await fits(`${tag} con existencias`); await shot(`${tag}-3-con-existencias`);
    await evaluate(`[...document.querySelectorAll('[data-remove-variant-dialog] button')].find(b=>b.textContent==='Cerrar').click()`);
    passed.push(`${tag} px: con historial y existencias explica que primero hay que dejarlas en cero, sin botón para confirmar`);

    // 4. «Variantes quitadas» and «Reactivar».
    await ficha(product, azul, "Variantes");
    await poll(() => has(`[data-archived-variant="${rojo}"]`), 20000, "variantes quitadas");
    await evaluate(`document.querySelector('[data-archived-variants]').open=true; document.querySelector('[data-archived-variants]').scrollIntoView({block:"center"})`);
    await see(/Variantes quitadas \(1\)[\s\S]*Rojo/, "[data-archived-variants]");
    assert.ok(!/Rojo/.test(await text('[aria-label="Variantes"]')), "not among the active ones");
    await fits(`${tag} quitadas`); await shot(`${tag}-4-variantes-quitadas`);
    await press(`[data-reactivate="${rojo}"]`); await see(/Variante reactivada\./, "[data-panel-message]");
    await poll(async () => /Rojo/.test(await text('[aria-label="Variantes"]')), 20000, "activa otra vez");
    assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: rojo } })).archivedAt, null);
    passed.push(`${tag} px: «Variantes quitadas» la muestra aparte y «Reactivar» la devuelve a la lista`);

    // 5. The last active variant never.
    const single = await api("POST", "/inventory/products/quick", { ...op(), product: { name: `Cargador ${tag}` }, variants: [row("Blanco")] });
    await openRemoval(single.result.product.id, single.result.variantIds[0], "LAST_VARIANT");
    await see(/No se puede quitar Es la única variante activa de este producto\. Si ya no lo vendes, archiva el producto completo\./, "[data-remove-variant-dialog]");
    await fits(`${tag} última`); await shot(`${tag}-5-ultima-variante`);
    passed.push(`${tag} px: la última variante activa no se puede quitar y lo explica`);
  }
  assert.deepEqual(errors, [], "no errors in the page");
  console.log(JSON.stringify({ success: true, passed, productionAccess: false }, null, 2));
}).catch(error => { console.error(error); console.log(JSON.stringify({ success: false, passed }, null, 2)); process.exit(1); });
// The stack leaves sockets open after closing: end here, as the other suites on it do.
process.exit(0);
