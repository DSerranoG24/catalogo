import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// I-12 (docs/inventory-v2-contract.md, 9.21): a variant is not compatible with its own model, in Chrome with the real panel, API and PostgreSQL:
// `npm run test:own-model-browser`, with the URL of the local catalogo_test on stdin and the API compiled. At 1440 and 375 px: the ficha and the
// quick creation refuse «IP 14 Pro» on a variant «IP 14 Pro» (its alias of «iPhone 14 Pro»); «Compatibilidades por modelo» says which variants are
// already of the model to add and leaves them out; and the ones there today are taken out in bulk. OWN_MODEL_SHOTS=<folder> keeps the captures.
const shots = process.env.OWN_MODEL_SHOTS, passed = [];
const OWN = "Esta variante ya es de ese modelo; no hace falta agregarlo";

await lightPhotosStack(async ({ db, owner, evaluate, poll, wait, viewport, go, command, errors }) => {
  const q = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${q(selector)}))`);
  const text = (selector = "body") => evaluate(`(document.querySelector(${q(selector)})?.innerText??'').replace(/[\\u00a0\\u202f\\s]+/g,' ')`);
  const see = async (value, selector) => { let seen = ""; try { await poll(async () => value.test(seen = await text(selector)), 20000, String(value)); } catch { throw new Error(`NOT SEEN ${value} in ${selector}\n${seen.slice(-2500)}`); } };
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${q(selector)});return Boolean(e)&&!e.disabled&&e.getClientRects().length>0})()`), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 20000, selector); await evaluate(`(()=>{const e=document.querySelector(${q(selector)});e.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${q(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`); };
  const pick = async selector => { await poll(() => has(selector), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); };
  const shot = async name => { if (!shots) return; await wait(350); await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png" }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>1&&(r.right>innerWidth+1||r.left<-1)&&!e.closest('.sr-only')&&!e.closest('[data-variant-list],[data-quick-rows]')}).slice(0,3).map(e=>e.outerHTML.slice(0,160))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" | ")}`); };
  const raw = async (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${q(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const api = async (method, url, body) => { const answer = await raw(method, url, body); assert.ok(answer.status < 300, `${url} ${JSON.stringify(answer.body)}`); return answer.body.result; };
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const line = (sku, value, compatibleModels) => ({ sku, attributes: [{ name: "Modelo", value }], price: "25000", ...(compatibleModels ? { compatibleModels } : {}) });
  const active = (itemId, modelId) => db.itemCompatibility.count({ where: { ownerId: owner.id, modelId, status: { in: ["PENDING", "VERIFIED"] }, set: { inventoryItemId: itemId } } });
  const panel = "(document.querySelector('[data-inventory-panel] [data-inventory-product]')||document.querySelector('[role=\"dialog\"] [data-inventory-product]'))";

  // The account: a glass for the iPhone 14 Pro and the iPhone 13 (it makes both models), the alias «IP 14 Pro», and the forros of each model.
  await go("/dashboard", "document.body");
  const glass = await api("POST", "/inventory/products/quick", { ...op(), product: { name: "Vidrio templado" }, variants: [line("VID-1", "Universal", [{ brandName: "Apple", modelName: "iPhone 14 Pro" }, { brandName: "Apple", modelName: "iPhone 13" }])] });
  const [pro, i13] = glass.result.compatibilities.createdModels.map(model => model.modelId);
  const brandId = (await db.deviceModel.findUniqueOrThrow({ where: { id: pro } })).brandId;
  await db.deviceModelName.create({ data: { ownerId: owner.id, brandId, modelId: pro, label: "IP 14 Pro", normalizedKey: "ip 14 pro" } });
  const forro = await api("POST", "/inventory/products/quick", { ...op(), product: { name: "Forro silicona" }, variants: [line("FS-14", "IP 14 Pro"), line("FS-13", "iPhone 13", [{ modelId: pro }])] });
  const [own14, own13] = forro.result.variantIds;

  for (const width of [1440, 375]) {
    const tag = String(width); await viewport(width);

    // 1. The ficha: «IP 14 Pro» on «Forro silicona · IP 14 Pro» is refused and nothing is added.
    await go(`/dashboard/inventario?producto=${forro.result.product.id}&variante=${own14}`, `${panel}?.querySelector('[role="tab"]')`);
    await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')].find(t=>t.textContent==='Ficha').click()`);
    await poll(() => has(`#add-model-${own14}`), 20000, "También sirve para");
    await type(`#add-model-${own14}`, "ip 14 pro"); await pick(`[data-model-option="${pro}"]`);
    await see(new RegExp(`${OWN}[\\s\\S]*«Forro silicona · IP 14 Pro» ya es de Apple iPhone 14 Pro`), "body");
    assert.equal(await active(own14, pro), 0, "nothing added");
    await see(new RegExp(`${OWN}\\. «Forro silicona · IP 14 Pro» ya es de Apple iPhone 14 Pro`), "[data-own-model-failure]");
    await evaluate(`document.querySelector('[data-own-model-failure]').scrollIntoView({block:"center"})`); await fits(`${tag} ficha`); await shot(`${tag}-1-ficha-rechazo`);
    passed.push(`${tag} px: la ficha rechaza «IP 14 Pro» en «Forro silicona · IP 14 Pro» (por su alias) con el mensaje en español y no agrega nada`);

    // 2. The quick creation: the same model in the column of the row.
    await go("/dashboard/inventario", "document.querySelector('[data-new-product-open]')"); await press("[data-new-product-open]");
    await poll(() => has("[data-new-product] [data-variant-list]"), 20000, "formulario");
    const name = `Forro cuero ${tag}`, before = await db.inventoryProduct.count({ where: { ownerId: owner.id } });
    await type("#new-product-name", name); await type("#common-price", "30000"); await type("#list-0-name", "IP 14 Pro");
    await type("#list-0-models", "iphone 14 pro"); await pick(`[data-model-option="${pro}"]`);
    await poll(() => has(`[data-models-field="list-0-models"] [data-state="known"]`), 20000, "chip de la fila");
    // The automatic code arrives from the API; the form does not send without it.
    await poll(() => has('[data-list-row="0"] [data-suggested]'), 20000, "código automático");
    await press("[data-submit-product]");
    await see(new RegExp(`${OWN}[\\s\\S]*«${name} · IP 14 Pro» ya es de Apple iPhone 14 Pro`), "[data-new-product]");
    assert.equal(await db.inventoryProduct.count({ where: { ownerId: owner.id } }), before, "nothing created");
    await evaluate(`[...document.querySelectorAll('[data-new-product] *')].find(e=>!e.children.length&&e.textContent.startsWith(${q(OWN)}))?.scrollIntoView({block:"center"})`); await fits(`${tag} alta`); await shot(`${tag}-2-alta-rechazo`);
    passed.push(`${tag} px: el alta rápida con «IP 14 Pro» en la columna de la fila «IP 14 Pro» se rechaza con el mensaje y la variante nombrada; no se crea nada`);

    // 3. The ones there today: the notice on «Compatibilidades por modelo» and «Quitar» in bulk.
    const set = await db.compatibilitySet.upsert({ where: { inventoryItemId: own14 }, update: {}, create: { ownerId: owner.id, inventoryItemId: own14, createdById: owner.id, updatedById: owner.id } });
    const kept = await db.itemCompatibility.findFirst({ where: { ownerId: owner.id, setId: set.id, modelId: pro } });
    if (kept) await db.itemCompatibility.update({ where: { id: kept.id }, data: { status: "PENDING", reviewReason: null } });
    else await db.itemCompatibility.create({ data: { ownerId: owner.id, setId: set.id, modelId: pro, createdById: owner.id, updatedById: owner.id } });
    await go("/dashboard/inventario/compatibilidades", "document.querySelector('[data-own-models]')");
    await see(/1 variante tiene su propio modelo en «También sirve para»\.[\s\S]*Apple iPhone 14 Pro: Forro silicona · IP 14 Pro/, "[data-own-models]");
    await fits(`${tag} aviso`); await shot(`${tag}-3-propias-aviso`);
    await press("[data-remove-own]"); await poll(() => has('[data-plan="done"]'), 20000, "listo");
    await see(/Se quitó Apple iPhone 14 Pro de 1 variante de 1 producto\./, "[data-plan]"); await shot(`${tag}-4-propias-quitadas`);
    assert.equal(await active(own14, pro), 0, "taken out");
    await press("[data-again]"); await poll(async () => (await has("#origin-model")) && !(await has("[data-own-models]")), 20000, "sin aviso");
    passed.push(`${tag} px: «Compatibilidades por modelo» avisa de la compatibilidad propia que había, la quita en bloque con «Quitar» (WITHDRAWN) y el aviso desaparece`);

    // 4. «Compatibilidades por modelo»: the variants of the iPhone 14 Pro, and the iPhone 13 to add: «Forro silicona · iPhone 13» is already of it.
    await type("#origin-model", "iphone 14 pro"); await pick(`[data-model-option="${pro}"]`); await poll(() => has("#target-models"), 20000, "paso 3");
    await type("#target-models", "iphone 13"); await pick(`[data-model-option="${i13}"]`);
    await see(/Ya es de Apple iPhone 13: no se le agrega\./, '[data-candidate="iPhone 13"]');
    await see(/Se agregará Apple iPhone 13 a 1 variante de 1 producto\. 1 ya lo tiene\. 1 ya es de ese modelo: no se le agrega\./, "[data-summary]");
    await fits(`${tag} por modelo`); await shot(`${tag}-5-por-modelo`);
    await press("[data-apply]"); await poll(() => has('[data-plan="done"]'), 20000, "listo");
    await see(/Se agregó Apple iPhone 13 a 1 variante de 1 producto\. 1 ya lo tenía\./, "[data-plan]");
    assert.deepEqual([await active(own13, i13), await active(own14, i13)], [0, 1], "only the IP 14 Pro got it");
    await db.itemCompatibility.updateMany({ where: { ownerId: owner.id, modelId: i13, set: { inventoryItemId: own14 } }, data: { status: "WITHDRAWN", reviewReason: "Prueba: vuelve al inicio.", verifiedAt: null, verifiedById: null } });
    passed.push(`${tag} px: «Compatibilidades por modelo» marca «Ya es de Apple iPhone 13: no se le agrega», lo dice en el resumen y no se lo agrega`);
  }
  assert.deepEqual(errors, [], "no errors in the page");
  console.log(JSON.stringify({ success: true, passed, productionAccess: false }, null, 2));
}).catch(error => { console.error(error); console.log(JSON.stringify({ success: false, passed }, null, 2)); process.exit(1); });
// The stack leaves sockets open after closing: end here, as the other suites on it do.
process.exit(0);
