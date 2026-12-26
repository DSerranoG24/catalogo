import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// F4-3 (docs/service-contract.md, 19), in Chrome with the real panel, API and PostgreSQL: `npm run test:spare-parts-browser`, with the URL of the
// local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api). SPARE_PARTS_SHOTS=<folder> keeps the captures.
const shots = process.env.SPARE_PARTS_SHOTS, passed = [];

await lightPhotosStack(async ({ db, owner, folder, evaluate, poll, viewport, go, setFile, command, errors, requireApi }) => {
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), text = () => evaluate("document.body.innerText.replace(/\\u00a0/g,' ')");
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return Boolean(e)&&!e.disabled})()`), 20000, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const type = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error(${JSON.stringify(`MISSING ${selector}`)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`);
  const shot = async name => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png" }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('[class*=overflow-x],.sr-only')&&getComputedStyle(e).position!=='fixed').slice(0,3).map(e=>e.outerHTML.slice(0,120))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" ")}`); };
  const api = (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const rowOf = async name => (await db.inventoryProduct.findFirstOrThrow({ where: { ownerId: owner.id, name }, include: { variants: { include: { commercialTerms: true }, orderBy: { createdAt: "asc" } } } }));

  // A product of Inventario, with a confirmed sale.
  await go("/dashboard/inventario", "document.querySelector('[data-open-parts]')");
  const battery = await api("POST", "/inventory/products/quick", { ...op(), product: { name: "Batería Samsung" }, variants: [{ sku: "BAT-A36", attributes: [{ name: "Modelo", value: "Samsung A36" }], price: "70000", cost: "30000", initialStock: 4 }] }); assert.equal(battery.status, 200, JSON.stringify(battery.body));
  const item = (await rowOf("Batería Samsung")).variants[0], sale = (await api("POST", "/sales", op())).body.result, draft = (await api("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: item.id, quantity: 1, unitDiscount: "0" }] })).body.result;
  assert.equal((await api("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: draft.version, payments: [] })).status, 200);

  // 1. From Inventario to Repuestos, empty, and the quick form: a list, without price.
  await go("/dashboard/inventario", "document.querySelector('[data-product-row]')"); await shot("1440-inventario-con-acceso");
  await press("[data-open-parts]"); await poll(async () => (await text()).includes("Aún no tienes repuestos"), 60000, "empty"); assert.equal(await evaluate("document.querySelector('h1').textContent"), "Repuestos"); await shot("1440-vacio");
  await press("[data-new-product-open]"); await poll(() => has("[data-new-product]")); assert.ok(await has("[data-part-note]")); assert.ok(!(await has("#common-price")) && !(await has("[data-kind-option]")), "no price nor kind");
  await type("#new-product-name", "Pantalla Samsung"); await type("#common-cost", "95000"); await type("#common-minimum", "2");
  // Pasted from Excel: name, code, stock and the models it also fits.
  await evaluate("(()=>{const data=new DataTransfer();data.setData('text/plain','Samsung A36\\t\\t3\\tSamsung A37\\nSamsung A56');document.querySelector('#list-0-name').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))})()");
  await poll(() => evaluate("document.querySelector('[data-models-summary]')?.innerText.includes('1')"), 20000, "model"); await poll(() => evaluate("[...document.querySelectorAll('[data-suggested]')].length>=2"), 20000, "codes"); await shot("1440-alta-rapida");
  await press("[data-submit-product]"); await poll(() => has("[data-inventory-product]"), 30000, "created");
  const screen = await rowOf("Pantalla Samsung"); assert.equal(screen.internalUse, true); assert.deepEqual(screen.variants.map(row => [row.stock, row.commercialTerms.unitSalePrice, row.commercialTerms.referenceUnitCost]), [[3, 0n, 95000n], [0, 0n, 95000n]]);
  assert.match(await text(), /Repuesto creado con 2 variantes y 3 unidades/); await shot("1440-ficha"); assert.ok(!/Precio|En tienda|Oferta/.test(await evaluate("document.querySelector('[data-inventory-product]').innerText")), "no price nor store"); await fits("1440");
  passed.push("alta rápida desde Repuestos: lista sin precio, costo guardado, stock y «También sirve para»");

  // 2. The entry with its cost.
  await press("#tab-stock"); await poll(() => has("#movement-cost")); assert.equal(await evaluate("document.querySelector('#movement-cost').value"), "95.000");
  await type("#movement-quantity", "2"); await type("#movement-cost", "110000"); await type("#movement-reason", "Compra de pantallas"); await shot("1440-entrada"); await press("[data-submit-movement]"); await poll(async () => (await text()).includes("Entrada registrada con su costo."), 20000, "entry");
  const after = (await rowOf("Pantalla Samsung")).variants[0]; assert.deepEqual([after.stock, after.commercialTerms.referenceUnitCost], [5, 101000n]);
  await press("#tab-card"); await poll(() => has("[data-variant-card]")); assert.ok(!(await has("#card-price")) && !(await has("[data-open-convert]"))); await type("#card-cost", "112000"); await press("[data-save-variant]"); await poll(async () => (await rowOf("Pantalla Samsung")).variants[0].commercialTerms.referenceUnitCost === 112000n, 20000, "cost");
  passed.push("entrada de stock con costo, y costo corregido desde la ficha, sin precio a la vista");

  // 3. The search by a model it also fits, and the filter of what ran out.
  await go("/dashboard/inventario/repuestos", "document.querySelector('[data-product-row]')"); await type("#inventory-search", "a37"); await poll(() => has("[data-row-serves]"), 20000, "serves"); assert.match(await text(), /Sirve para A37/i); await shot("1440-busqueda-a37");
  await type("#inventory-search", ""); await press("[data-chip=outOfStock]");
  // The row of the search is still there until the new list arrives: only that one says what model it fits.
  await poll(async () => (await has("[data-product-row]")) && !(await has("[data-row-serves]")), 20000, "outOfStock"); await press("[data-chip=all]");
  passed.push("la búsqueda encuentra el repuesto por un modelo compatible");

  // 4. «Pasar a Repuestos» with a sale: the notice, and then it is here and not in Inventario.
  await go(`/dashboard/inventario?producto=${(await rowOf("Batería Samsung")).id}`, "document.querySelector('#tab-card')"); await press("#tab-card"); await press("[data-move-section]"); await press("[data-move-send]"); await poll(() => has("[data-move-impact]"), 20000, "impact");
  assert.match(await text(), /Está en 1 venta: el historial se conserva/); await evaluate("document.querySelector('[data-move-confirm]').scrollIntoView({block:'center'})"); await shot("1440-pasar-a-repuestos"); await press("[data-move-send]");
  await poll(async () => (await text()).includes("«Batería Samsung» pasó a Repuestos."), 20000, "moved"); await poll(() => evaluate("!document.querySelector('[data-product-row]')"), 20000, "gone"); assert.equal((await rowOf("Batería Samsung")).internalUse, true);
  passed.push("«Pasar a Repuestos» avisa de la venta, pide confirmar y lo saca de Inventario");

  // 5. The sheet: a row of the other section needs its box.
  const { writeXlsx } = requireApi("./dist/services/xlsx-writer.js"), at = path.join(folder, "seccion.xlsx"); await fs.writeFile(at, writeXlsx([{ name: "Inventario", rows: [["Producto", "Sección", "Variante", "Costo", "Precio", "Stock inicial / Entrada"], ["Batería Samsung", "Inventario", "Samsung A36", null, null, null], ["Flex de carga", "Repuestos", "A36", 8000, null, 2]] }]));
  await go("/dashboard/inventario/importar", "document.querySelector('#import-file')"); await setFile("#import-file", [at]); await poll(() => has("[data-import-view=ERRORS]"), 30000, "errors"); assert.match(await text(), /está en Repuestos\. Para pasarlo a Inventario marca/); await shot("1440-excel-error");
  await press("[data-move-sections]"); await poll(() => has("[data-import-view=READY]"), 30000, "ready"); assert.match(await text(), /De Repuestos a Inventario/); await shot("1440-excel-casilla");
  await press("[data-confirm]"); await poll(() => has("[data-import-view=APPLIED]"), 30000, "applied"); assert.match(await text(), /1 producto cambió de sección/); assert.deepEqual([(await rowOf("Batería Samsung")).internalUse, (await rowOf("Flex de carga")).internalUse], [false, true]);
  passed.push("Excel: sin la casilla es un error; con ella cambia de sección, y el repuesto nuevo entra en Repuestos");

  // 6. The phone.
  await viewport(375, 812); await go("/dashboard/inventario/repuestos", "document.querySelectorAll('[data-product-row]').length===2"); await fits("375 list"); await shot("375-lista"); await evaluate("document.querySelector('[data-product-row]').scrollIntoView({block:'start'})"); await shot("375-lista-filas");
  await press("[data-new-product-open]"); await poll(() => has("[data-new-product]")); await fits("375 form"); await shot("375-alta-rapida");
  await go(`/dashboard/inventario/repuestos?producto=${screen.id}`, "document.querySelector('[data-inventory-product]')"); await shot("375-ficha"); await press("#tab-stock"); await poll(() => has("#movement-cost")); await evaluate("document.querySelector('[data-movement-form]').scrollIntoView({block:'center'})"); await fits("375 panel"); await shot("375-entrada");
  await go("/dashboard/inventario", "document.querySelector('[data-open-parts]')"); await fits("375 inventory"); await shot("375-inventario-con-acceso");
  passed.push("a 375 px: lista, alta, ficha y entrada sin desbordes");

  // 7. An API before F4-3 refuses the section: it says so, without showing the products of Inventario.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(input,init)=>String(input?.url??input).includes('section=parts')?Promise.resolve(new Response(JSON.stringify({error:'INVALID_INVENTORY_QUERY',message:'x'}),{status:400,headers:{'Content-Type':'application/json'}})):real(input,init)})()" });
  await go("/dashboard/inventario/repuestos", "document.querySelector('[data-parts-unavailable]')"); assert.ok(!(await has("[data-new-product-open]"))); await shot("375-api-anterior");
  passed.push("con una API anterior, Repuestos dice que aún no está disponible");
  assert.deepEqual(errors, []);
});
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
