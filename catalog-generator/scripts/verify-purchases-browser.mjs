import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Compras F2c-3 (docs/purchases-contract.md, 16), in Chrome with the real panel, API and PostgreSQL: `npm run test:purchases-browser`, with the URL of
// the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api). PURCHASES_SHOTS=<folder> keeps the captures (never Downloads:
// the stack refuses downloads, rule of I-13).
const shots = process.env.PURCHASES_SHOTS, passed = [];

await lightPhotosStack(async ({ db, owner, evaluate, poll, viewport, go, command, errors }) => {
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), text = () => evaluate("document.body.innerText.replace(/\\u00a0/g,' ')");
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return Boolean(e)&&!e.disabled})()`), 30000, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 30000, selector); await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); };
  const see = async (value, label = value) => poll(async () => (await text()).includes(value), 60000, label);
  const shot = async name => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('[class*=overflow-x],.sr-only')&&getComputedStyle(e).position!=='fixed').slice(0,3).map(e=>e.outerHTML.slice(0,120))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" ")}`); };
  const api = (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const quick = async (name, row, product = {}) => { const reply = await api("POST", "/inventory/products/quick", { ...op(), product: { name, ...product }, variants: [{ sku: `C-${randomUUID().slice(0, 6)}`, attributes: [], ...row }] }); assert.equal(reply.status, 200, JSON.stringify(reply.body)); return { productId: reply.body.result.result.product.id, variantId: reply.body.result.result.variantIds[0] }; };
  const terms = async itemId => (await db.itemCommercialTerms.findUnique({ where: { itemId } }));
  const purchases = () => db.purchase.count({ where: { ownerId: owner.id } });
  const pickVariant = async (search, variantId) => { await type("#purchase-search", search); await press(`[data-pick-variant="${variantId}"]`); await poll(() => has(`[data-line="${variantId}"]`), 30000, `line ${search}`); };
  const pickSupplier = async (search, supplierId) => { await type("#purchase-supplier-search", search); await press(`[data-pick-supplier="${supplierId}"]`); await poll(() => has(`[data-chosen-supplier="${supplierId}"]`)); };

  const charger = await quick("Cargador 20W", { price: "20000", cost: "9000", initialStock: 10 });
  const cable = await quick("Cable USB-C", { initialStock: 0 });
  const phone = await quick("Galaxy A15", { price: "700000", initialStock: 0 }, { kind: "UNIT" });

  // 1. Compras in the menu, empty; Proveedores: create one.
  await viewport(1440); await go("/dashboard/compras", "document.querySelector('[data-purchase-filters]')");
  assert.ok(await evaluate("[...document.querySelectorAll('nav[aria-label=\"Principal\"] a')].some(a=>a.textContent.trim()==='Compras'&&a.getAttribute('aria-current')==='page')"), "Compras in the menu, active");
  await see("Aún no has registrado compras"); await shot("1440-compras-vacia");
  await go("/dashboard/compras/proveedores", "document.querySelector('[data-new-supplier]')"); await see("Aún no tienes proveedores");
  await press("[data-new-supplier]"); await type("#new-supplier-name", "  Distribuidora   Sur "); await type("#new-supplier-phone", "300 123 4567"); await type("#new-supplier-note", "Entrega los martes");
  await shot("1440-proveedor-nuevo"); await press("[data-save-supplier]"); await see("Proveedor «Distribuidora Sur» guardado.");
  const sur = await db.supplier.findFirstOrThrow({ where: { ownerId: owner.id } }); assert.deepEqual([sur.name, sur.phone, sur.note], ["Distribuidora Sur", "3001234567", "Entrega los martes"]);
  await poll(() => has(`[data-supplier-row="${sur.id}"]`)); await shot("1440-proveedores");
  passed.push("«Compras» en el menú junto a Inventario; crear un proveedor normaliza nombre y teléfono");

  // 2. A purchase of 2 lines with freight: the summary repeats the server; a double click registers it once.
  await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')");
  assert.equal(await evaluate("document.querySelector('#purchase-date').value"), new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date()), "today in Bogotá");
  await pickSupplier("sur", sur.id);
  await pickVariant("Cargador", charger.variantId); await type(`[data-line="${charger.variantId}"] input[id^=quantity-]`, "5"); await type(`[data-line="${charger.variantId}"] input[id^=cost-]`, "9.500");
  await pickVariant("Cable", cable.variantId); assert.ok(await has(`[data-line="${cable.variantId}"] [data-needs-price]`), "no price: the line asks for it");
  await type(`[data-line="${cable.variantId}"] input[id^=quantity-]`, "10"); await type(`[data-line="${cable.variantId}"] input[id^=cost-]`, "1.500");
  await type("#purchase-freight", "3.000");
  // Without the price, it does not send.
  await press("[data-register-purchase]"); await see("No tiene precio de venta"); assert.equal(await purchases(), 0);
  await type(`[data-line="${cable.variantId}"] input[id^=price-]`, "5.000");
  // 47.500 and 15.000: freight 2.280 and 720; the charger (10 at 9.000) goes to (90.000 + 49.780) ÷ 15 = 9.318,67 → 9.319.
  await poll(async () => (await evaluate("document.querySelector('[data-summary-total]').textContent.replace(/\u00a0/g,' ')")).includes("65.500"), 20000, "total");
  assert.match(await evaluate(`document.querySelector('[data-line="${charger.variantId}"] [data-line-preview]').textContent.replace(/\u00a0/g,' ')`), /9\.319/);
  assert.match(await evaluate("document.querySelector('[data-summary-costs]').textContent.replace(/\u00a0/g,' ')"), /\$ 9\.000.*\$ 9\.319/);
  await evaluate("document.querySelector('[data-purchase-summary]').scrollIntoView({block:'start'})"); await shot("1440-nueva-compra-resumen");
  await evaluate("window.scrollTo(0,0)"); await shot("1440-nueva-compra");
  await evaluate("(()=>{const b=document.querySelector('[data-register-purchase]');b.click();b.click();b.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))})()");
  await poll(() => has("[data-purchase-done]"), 60000, "done"); await see("Compra CP-0001 registrada");
  assert.equal(await purchases(), 1, "a double click registers one purchase");
  assert.deepEqual([(await terms(charger.variantId)).referenceUnitCost, (await terms(cable.variantId)).unitSalePrice, (await terms(cable.variantId)).referenceUnitCost], [9319n, 5000n, 1572n], "the server agrees with the summary");
  await shot("1440-compra-registrada");
  passed.push("compra con 2 líneas y flete: el resumen muestra el reparto y el promedio que guarda el servidor; precio pedido en la línea; doble clic registra una sola");

  // 3. The detail, and the new cost and «A quién le compro esto» in the ficha.
  await press("[data-open-done]"); await poll(() => has("[data-purchase-detail]"), 60000, "detail");
  const detail = await evaluate("document.querySelector('[data-purchase-detail]').innerText.replace(/\u00a0/g,' ')");
  assert.match(detail, /CP-0001/); assert.match(detail, /Distribuidora Sur/); assert.match(detail, /flete \$ 2\.280/); assert.match(detail, /\$ 9\.000[\s\S]*\$ 9\.319/); assert.match(detail, /\$ 65\.500/);
  await shot("1440-detalle"); await evaluate("document.querySelector('[role=dialog] button[aria-label=Cerrar]').click()");
  await poll(async () => (await evaluate("document.querySelector('[data-purchase-row] td:nth-of-type(3)')?.textContent")) === "15", 30000, "units in the row");
  await go(`/dashboard/inventario?producto=${charger.productId}`, "document.querySelector('#tab-card')"); await press("#tab-card");
  await poll(() => has(`[data-variant-supplier="${sur.id}"]`), 30000, "suppliers of the variant");
  const ficha = await evaluate("document.querySelector('[data-variant-suppliers]').innerText.replace(/\u00a0/g,' ')"); assert.match(ficha, /Distribuidora Sur/); assert.match(ficha, /\$ 9\.500/); assert.match(ficha, /CP-0001/);
  assert.equal(await evaluate("document.querySelector('#card-cost')?.value"), "9.319", "the new cost in the ficha");
  await evaluate("document.querySelector('[data-variant-suppliers]').scrollIntoView({block:'center'})"); await shot("1440-ficha");
  passed.push("detalle con el flete repartido y el costo antes → después; la ficha muestra el costo nuevo y «A quién le compro esto»");

  // 4. An inactive supplier: the purchase says so and «Reactivar» lets it go on with the same form.
  await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')");
  await pickSupplier("distribuidora", sur.id); await pickVariant("Cargador", charger.variantId);
  // «…» is shown while the last cost with this supplier loads.
  await poll(() => evaluate(`/\\d/.test(document.querySelector('[data-line="${charger.variantId}"] [data-last-cost]')?.textContent??'')`), 30000, "last cost");
  assert.match(await evaluate(`document.querySelector('[data-line="${charger.variantId}"] [data-last-cost]').textContent.replace(/\u00a0/g,' ')`), /\$ 9\.500/, "the last cost with this supplier");
  assert.equal(await evaluate(`document.querySelector('[data-line="${charger.variantId}"] input[id^=cost-]').value`), "9.500", "and it fills the cost");
  const version = (await db.supplier.findUniqueOrThrow({ where: { id: sur.id } })).version;
  assert.equal((await api("POST", `/suppliers/${sur.id}/deactivate`, { ...op(), expectedVersion: version })).status, 201, "the API answers 201 to a POST that changes the supplier");
  await press("[data-register-purchase]"); await poll(() => has("[data-purchase-failure=reactivate]"), 30000, "inactive"); await see("El proveedor está inactivo");
  await evaluate("document.querySelector('[data-purchase-summary]').scrollIntoView({block:'start'})"); await shot("1440-proveedor-inactivo");
  assert.equal(await purchases(), 1);
  await press("[data-reactivate]"); await see("está activo de nuevo"); await press("[data-register-purchase]"); await see("Compra CP-0002 registrada");
  assert.equal(await purchases(), 2);
  passed.push("proveedor inactivo: el aviso del servidor con «Reactivar proveedor», y la compra sigue sin perder lo escrito");

  // 5. TOTAL_CHANGED (the panel's total is altered once on its way): the server's total is shown and confirmed; phones with IMEI.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{let once=true;const real=window.fetch;window.fetch=(input,init)=>{if(once&&String(input?.url??input).endsWith('/api/backend/purchases')&&init?.method==='POST'){once=false;const body=JSON.parse(init.body);body.expectedTotal='1';init={...init,body:JSON.stringify(body)};}return real(input,init)}})()" });
  await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')");
  await pickSupplier("sur", sur.id); await pickVariant("Galaxy", phone.variantId);
  await type(`[data-line="${phone.variantId}"] input[data-imei]`, "356938035643809"); await press(`[data-line="${phone.variantId}"] [data-add-unit]`);
  await poll(() => evaluate(`document.querySelectorAll('[data-line="${phone.variantId}"] input[data-imei]').length===2`)); await type(`[data-line="${phone.variantId}"] input[data-imei][id$="-1"]`, "356938035643817");
  await type(`[data-line="${phone.variantId}"] input[id^=cost-]`, "500.000"); await type("#purchase-freight", "1");
  await poll(async () => (await evaluate(`document.querySelector('[data-line="${phone.variantId}"] [data-line-preview]')?.textContent.replace(/\u00a0/g,' ') ?? ''`)).includes("el último $ 500.001"), 20000, "phones");
  await press("[data-register-purchase]"); await poll(() => has("[data-confirm-total]"), 30000, "total changed"); await see("El total cambió"); await see("El servidor calcula $ 1.000.001");
  await evaluate("document.querySelector('[data-purchase-summary]').scrollIntoView({block:'start'})"); await shot("1440-total-cambio");
  assert.equal(await purchases(), 2, "nothing registered");
  await press("[data-confirm-total]"); await see("Compra CP-0003 registrada"); assert.equal(await purchases(), 3);
  const units = await db.inventoryUnit.findMany({ where: { itemId: phone.variantId }, orderBy: { imei1: "asc" } }); assert.deepEqual(units.map(u => u.purchaseCost), [500000n, 500001n]);
  passed.push("TOTAL_CHANGED: muestra el total del servidor y registra al confirmar, una sola vez; dos equipos con su IMEI y el residuo del flete en el último");

  // 6. Filters of the list and the phone (375 px): new purchase, summary, detail, suppliers and ficha without overflow.
  await go("/dashboard/compras", "document.querySelectorAll('[data-purchase-row]').length===3"); await press("[data-period=today]"); await poll(() => evaluate("document.querySelectorAll('[data-purchase-row]').length===3"));
  await press("[data-period=range]"); await type("#purchase-from", "2020-01-01"); await type("#purchase-to", "2020-12-31"); await see("No hay compras con esos filtros.");
  await press("[data-period=all]"); await poll(() => evaluate("document.querySelectorAll('[data-purchase-row]').length===3")); await shot("1440-lista");
  await viewport(375, 812);
  await go("/dashboard/compras", "document.querySelectorAll('[data-purchase-row]').length===3"); await fits("375 lista"); await shot("375-lista");
  await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')"); await pickSupplier("sur", sur.id); await pickVariant("Cargador", charger.variantId); await pickVariant("Cable", cable.variantId);
  await type(`[data-line="${cable.variantId}"] input[id^=quantity-]`, "3"); await type(`[data-line="${cable.variantId}"] input[id^=cost-]`, "1.600"); await type("#purchase-freight", "2.000");
  await fits("375 nueva"); await shot("375-nueva-compra");
  await evaluate("document.querySelector('[data-purchase-summary]').scrollIntoView({block:'start'})"); await fits("375 resumen"); await shot("375-resumen");
  const first = await db.purchase.findFirstOrThrow({ where: { ownerId: owner.id, number: 1 } });
  await go(`/dashboard/compras?compra=${first.id}`, "document.querySelector('[data-purchase-detail]')"); await shot("375-detalle");
  await go("/dashboard/compras/proveedores", `document.querySelector('[data-supplier-row="${sur.id}"]')`); await fits("375 proveedores"); await shot("375-proveedores");
  await press(`[data-supplier-row="${sur.id}"]`); await poll(() => has("[data-supplier-detail]")); await see("CP-0003"); await shot("375-proveedor-detalle");
  await go(`/dashboard/inventario?producto=${charger.productId}`, "document.querySelector('#tab-card')"); await press("#tab-card"); await poll(() => has(`[data-variant-supplier="${sur.id}"]`));
  await evaluate("document.querySelector('[data-variant-suppliers]').scrollIntoView({block:'center'})"); await fits("375 ficha"); await shot("375-ficha");
  passed.push("filtros Hoy y rango; a 375 px: lista, nueva compra, resumen, detalle, proveedores y ficha sin desbordes");

  // 7. Deactivate from Proveedores: it goes to «Inactivos».
  await viewport(1440); await go(`/dashboard/compras/proveedores?proveedor=${sur.id}`, "document.querySelector('[data-supplier-detail]')");
  await press("[data-toggle-supplier=deactivate]"); await see("quedó inactivo"); await press("[role=dialog] button[aria-label=Cerrar]");
  await press("[data-supplier-filter=inactive]"); await poll(() => has(`[data-supplier-row="${sur.id}"]`)); await shot("1440-proveedores-inactivos");
  assert.equal((await db.supplier.findUniqueOrThrow({ where: { id: sur.id } })).active, false);
  passed.push("desactivar desde Proveedores lo lleva a «Inactivos»");
  assert.deepEqual(errors, []);
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
