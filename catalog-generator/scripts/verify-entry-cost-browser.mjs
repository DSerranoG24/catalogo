import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Entries with a cost (F2c-2b, docs/purchases-contract.md, 20), in Chrome with the real panel, API and PostgreSQL: the preview of the Excel with
// the cost before → after, and the entry of «Existencias». `npm run test:entry-cost-browser`, with the URL of the local catalogo_test on stdin and
// the API compiled. ENTRY_COST_SHOTS=<folder> keeps the captures (never Downloads: the stack refuses downloads).
const shots = process.env.ENTRY_COST_SHOTS, passed = [], require = createRequire(import.meta.url);
const folder = await fs.mkdtemp(path.join(os.tmpdir(), "entry-cost-"));
let writeXlsx, IMPORT_COLUMNS;
const book = async (name, rows) => { const at = path.join(folder, `${name}.xlsx`); await fs.writeFile(at, writeXlsx([{ name: "Inventario", rows: [IMPORT_COLUMNS.map(column => column.header), ...rows.map(row => IMPORT_COLUMNS.map(column => row[column.field] ?? null))] }])); return at; };

await lightPhotosStack(async ({ db, evaluate, poll, viewport, go, command, errors }) => {
  // Only here: these modules load Prisma Client, which reads catalog-api/.env by itself; the guard of the stack already hides it.
  ({ writeXlsx } = require("../../catalog-api/dist/services/xlsx-writer.js")); ({ IMPORT_COLUMNS } = require("../../catalog-api/dist/services/inventory-import-sheet.js"));
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), text = () => evaluate("document.body.innerText.replace(/\\u00a0/g,' ')");
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return Boolean(e)&&!e.disabled&&!e.closest('fieldset:disabled')})()`), 30000, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 30000, selector); await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); };
  const see = async (value, label = value) => poll(async () => (await text()).includes(value), 60000, label);
  const read = selector => evaluate(`(document.querySelector(${JSON.stringify(selector)})?.innerText??'').replace(/\\u00a0/g,' ')`);
  const shot = async name => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('[class*=overflow-x],.sr-only')&&getComputedStyle(e).position!=='fixed').slice(0,3).map(e=>e.outerHTML.slice(0,120))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" ")}`); };
  const api = (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const post = async (url, body) => { const reply = await api("POST", url, { ...op(), ...body }); assert.ok(reply.status < 300, `${url} ${JSON.stringify(reply.body)}`); return reply.body.result?.result ?? reply.body.result; };
  const create = async (name, data = {}, product = {}) => { const sku = `V-${randomUUID().slice(0, 8).toUpperCase()}`, result = await post("/inventory/products/quick", { product: { name, ...product }, variants: [{ sku, attributes: [], price: "20000", cost: "9000", initialStock: 10, ...data }] }); return { id: result.variantIds[0], productId: result.product.id, name, sku }; };
  const state = async ({ id }) => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id }, include: { commercialTerms: true } }); return [i.stock, i.commercialTerms?.referenceUnitCost?.toString() ?? null, i.commercialTerms?.unitSalePrice.toString() ?? null]; };
  const upload = async at => { await poll(() => evaluate("Boolean(document.querySelector('#import-file'))&&!document.querySelector('#import-file').disabled"), 30000, "file"); const { root } = await command("DOM.getDocument"), { nodeId } = await command("DOM.querySelector", { nodeId: root.nodeId, selector: "#import-file" }); await command("DOM.setFileInputFiles", { nodeId, files: [at] }); await poll(() => has("[data-import-view]"), 60000, "preview"); };
  const lines = () => evaluate("[...document.querySelectorAll('[data-import-row]')].map(row=>row.innerText.replace(/\\s+/g,' '))");
  const stockTab = async item => { await go(`/dashboard/inventario?producto=${item.productId}`, "document.querySelector('[data-inventory-product]')"); await press("#tab-stock"); await poll(() => has("#movement-cost"), 30000, "form"); await evaluate("document.querySelector('[data-movement-form]').scrollIntoView({block:'center'})"); };

  // 1. The Excel at both widths: what each row does with the cost, and what is saved is what was shown.
  for (const [width, height] of [[1440, 900], [375, 812]]) {
    await viewport(width, height); const [both, only, plain, blank] = [await create(`Cargador ${width}`), await create(`Cable ${width}`), await create(`Vidrio ${width}`), await create(`Forro ${width}`, { cost: undefined, initialStock: 0 })];
    const at = await book(`costos-${width}`, [{ product: both.name, sku: both.sku, cost: 9500, entry: 5 }, { product: only.name, sku: only.sku, cost: 9500 }, { product: plain.name, sku: plain.sku, entry: 5 }, { product: blank.name, sku: blank.sku, cost: 9500, entry: 5 }, { product: `Nuevo ${width}`, price: 20000, cost: 7000, entry: 4 }]);
    await go("/dashboard/inventario/importar", "document.querySelector('#import-file')"); await upload(at); const shown = await lines();
    assert.match(shown[0], /Costo \$ 9\.000 → \$ 9\.167 \(promedio de 10 unidades a \$ 9\.000 y 5 unidades que entran a \$ 9\.500\)/); assert.match(shown[1], /Costo \$ 9\.000 → \$ 9\.500 \(lo reemplaza\)/); assert.match(shown[2], /Costo \$ 9\.000 → \$ 9\.000 \(no cambia, porque la entrada no trae costo\)/);
    assert.match(shown[3], /sin costo → \$ 9\.500 \(no tenía costo/); assert.match(shown[4], /Costo \$ 7\.000/); await fits(`${width} vista previa`); await evaluate("document.querySelector('[data-import-row]').scrollIntoView({block:'start'})"); await shot(`${width}-excel-vista-previa`);
    await press("[data-confirm]"); await poll(async () => (await state(both))[0] === 15, 60000, "applied");
    assert.deepEqual([await state(both), await state(only), await state(plain), await state(blank)], [[15, "9167", "20000"], [10, "9500", "20000"], [15, "9000", "20000"], [5, "9500", "20000"]]);
    passed.push(`Excel a ${width} px: el costo antes → después y su porqué en cada fila; lo guardado coincide con lo mostrado`);
  }

  // 2. «Existencias»: the optional cost, its preview, and «Movimientos».
  await viewport(1440); const item = await create("Audífonos"); await stockTab(item); assert.equal(await evaluate("document.querySelector('#movement-cost').value"), "", "optional: empty"); assert.equal(await has("[data-cost-move]"), false);
  await type("#movement-quantity", "5"); await type("#movement-cost", "9500"); await poll(async () => (await read("[data-cost-move]")) === "Costo: $ 9.000 → $ 9.167", 20000, "move"); await type("#movement-reason", "Llegaron del centro"); await shot("1440-entrada-con-costo");
  await press("[data-submit-movement]"); await see("Entrada registrada con su costo."); assert.deepEqual(await state(item), [15, "9167", "20000"]);
  await type("#movement-quantity", "2"); await type("#movement-reason", "Aparecieron"); await press("[data-submit-movement]"); await see("Movimiento registrado."); assert.deepEqual(await state(item), [17, "9167", "20000"]);
  await press("#tab-movements"); await poll(async () => (await read("[data-movement-cost]")) === "A $ 9.500 c/u · costo $ 9.000 → $ 9.167", 30000, "history"); assert.equal(await evaluate("document.querySelectorAll('[data-movement-cost]').length"), 2, "the entry and the initial one"); await shot("1440-movimientos");
  passed.push("Existencias a 1440 px: costo opcional, «Costo: antes → después», entrada sin costo igual que siempre y el costo en Movimientos");

  // 3. A product without a sale price asks for it only with a cost; at 375 px.
  await viewport(375, 812); const free = await create("Soporte", { price: undefined, cost: undefined, initialStock: 0 }); await stockTab(free); assert.equal(await has("#movement-price"), false);
  await type("#movement-cost", "7000"); await poll(() => has("#movement-price"), 20000, "price"); await type("#movement-reason", "Llegaron"); await press("[data-submit-movement]"); await see("Escribe el precio de venta"); assert.deepEqual(await state(free), [0, null, null]);
  await type("#movement-price", "15000"); await fits("375 entrada"); await evaluate("document.querySelector('[data-movement-form]').scrollIntoView({block:'center'})"); await shot("375-entrada-sin-precio"); await press("[data-submit-movement]"); await see("Entrada registrada con su costo."); assert.deepEqual(await state(free), [1, "7000", "15000"]);
  passed.push("un producto sin precio de venta lo pide solo si la entrada trae costo, a 375 px");

  assert.deepEqual(errors, []);
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
await fs.rm(folder, { recursive: true, force: true });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
