import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Compras fiadas, abonos and «Lo que debo» (F2c-4, docs/purchases-contract.md, 18), in Chrome with the real panel, API and PostgreSQL:
// `npm run test:payables-browser`, with the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
// PURCHASES_SHOTS=<folder> keeps the captures (never Downloads: the stack refuses downloads).
const shots = process.env.PURCHASES_SHOTS, passed = [];

await lightPhotosStack(async ({ db, owner, evaluate, poll, viewport, go, command, errors }) => {
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), text = () => evaluate("document.body.innerText.replace(/\\u00a0/g,' ')");
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return Boolean(e)&&!e.disabled&&!e.closest('fieldset:disabled')})()`), 30000, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 30000, selector); await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); };
  const see = async (value, label = value) => poll(async () => (await text()).includes(value), 60000, label);
  const read = selector => evaluate(`(document.querySelector(${JSON.stringify(selector)})?.innerText??'').replace(/\\u00a0/g,' ')`);
  const shot = async name => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('[class*=overflow-x],.sr-only')&&getComputedStyle(e).position!=='fixed').slice(0,3).map(e=>e.outerHTML.slice(0,120))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" ")}`); };
  const api = (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${JSON.stringify(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const double = selector => evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});b.click();b.click();b.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))})()`);
  const payments = () => db.supplierPayment.count({ where: { ownerId: owner.id } });
  const made = async (url, body) => { const reply = await api("POST", url, { ...op(), ...body }); assert.equal(reply.status, 201, JSON.stringify(reply.body)); return reply.body.result; };
  const day = offset => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(Date.now() + offset * 86400000));
  const newPurchase = async (search, supplierId, itemId, quantity) => {
    await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')");
    await type("#purchase-supplier-search", search); await press(`[data-pick-supplier="${supplierId}"]`); await poll(() => has(`[data-chosen-supplier="${supplierId}"]`));
    await type("#purchase-search", "Cargador"); await press(`[data-pick-variant="${itemId}"]`); await poll(() => has(`[data-line="${itemId}"]`), 30000, "line");
    await type(`[data-line="${itemId}"] input[id^=quantity-]`, quantity); await type(`[data-line="${itemId}"] input[id^=cost-]`, "10.000");
  };

  await viewport(1440); await go("/dashboard/compras/debo", "document.querySelector('[data-payables-total]')");
  assert.equal(await read("[data-payables-total]"), "$ 0"); await see("No le debes a ningún proveedor."); await shot("1440-debo-vacio");
  const quick = await api("POST", "/inventory/products/quick", { ...op(), product: { name: "Cargador 20W" }, variants: [{ sku: "CAR-20", attributes: [], price: "20000", cost: "9000", initialStock: 10 }] });
  assert.equal(quick.status, 200, JSON.stringify(quick.body)); const itemId = quick.body.result.result.variantIds[0];
  const sur = (await made("/suppliers", { name: "Distribuidora Sur" })).supplier, norte = (await made("/suppliers", { name: "Importadora Norte" })).supplier;

  // 1. «Una parte y otra»: it asks what was paid and says what stays owed.
  await newPurchase("sur", sur.id, itemId, "10");
  assert.equal(await evaluate("document.querySelector('input[name=payment-mode]:checked').value"), "CASH"); assert.equal(await has("[data-summary-credit]"), false);
  await press("input[name=payment-mode][value=MIXED]"); await press("[data-register-purchase]"); await see("Escribe cuánto pagaste"); assert.equal(await db.purchase.count({ where: { ownerId: owner.id } }), 0);
  await type("#purchase-paid", "100.000"); await see("Lo que pagaste debe ser menor que el total"); await type("#purchase-paid", "40.000");
  await poll(async () => (await read("[data-summary-credit]")) === "Queda debiendo $ 60.000 a Distribuidora Sur", 20000, "credit");
  await evaluate("document.querySelector('#purchase-more').scrollIntoView({block:'start'})"); await shot("1440-compra-mixta");
  await double("[data-register-purchase]"); await see("Compra CP-0001 registrada"); assert.match(await read("[data-done-credit]"), /Quedas debiendo \$ 60\.000 a Distribuidora Sur/); await shot("1440-compra-mixta-registrada");
  const mixed = await db.purchase.findMany({ where: { ownerId: owner.id } }); assert.deepEqual(mixed.map(p => [p.total, p.paidAmount, p.creditAmount, p.paidMethod]), [[100000n, 40000n, 60000n, "CASH"]]);
  await press("[data-open-done]"); await poll(() => has("[data-purchase-credit]"), 30000, "detail"); assert.match(await read("[data-purchase-payment]"), /Una parte y otra/); assert.equal(await read("[data-purchase-balance]"), "$ 60.000"); await shot("1440-detalle-mixta");
  passed.push("compra mixta: pide cuánto se pagó, el resumen dice lo que queda debiendo, y el doble clic registra una sola");

  // 2. «Fiado» and TOTAL_CHANGED: the confirmation recomputes what is owed.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{let once=true;const real=window.fetch;window.fetch=(input,init)=>{if(once&&String(input?.url??input).endsWith('/api/backend/purchases')&&init?.method==='POST'){once=false;const body=JSON.parse(init.body);body.expectedTotal='1';init={...init,body:JSON.stringify(body)};}return real(input,init)}})()" });
  await newPurchase("norte", norte.id, itemId, "3"); await type("#purchase-date", day(-10)); await press("input[name=payment-mode][value=CREDIT]"); assert.equal(await has("#purchase-method"), false, "nothing paid: no method");
  await type("#purchase-due", day(-2)); await press("[data-register-purchase]"); await press("[data-confirm-total]"); await see("Compra CP-0002 registrada");
  const credit = await db.purchase.findFirstOrThrow({ where: { ownerId: owner.id, number: 2 } }); assert.deepEqual([credit.paidAmount, credit.creditAmount, credit.paidMethod], [0n, 30000n, null]);
  await go("/dashboard/compras", "document.querySelectorAll('[data-row-balance]').length===2"); await shot("1440-lista-con-saldo");
  passed.push("compra fiada con vencimiento, sin medio de pago; tras TOTAL_CHANGED se confirma y registra una sola");

  // 3. An opening debt, from the detail of the supplier.
  await go(`/dashboard/compras/proveedores?proveedor=${sur.id}`, "document.querySelector('[data-open-debt]')"); assert.equal(await read("[data-account-debt]"), "$ 60.000");
  await press("[data-open-debt]"); await press("[data-submit-debt]"); await see("Escribe el monto de la deuda"); await type("#debt-amount", "25.000"); await type("#debt-note", "Facturas del cuaderno"); await shot("1440-deuda-inicial");
  await double("[data-submit-debt]"); await see("Deuda inicial de $ 25.000 registrada. Le quedas debiendo $ 85.000.");
  await poll(async () => (await read("[data-account-debt]")) === "$ 85.000"); assert.equal(await db.supplierOpeningDebt.count({ where: { ownerId: owner.id } }), 1, "a double click registers one debt"); await shot("1440-proveedor-saldo");
  passed.push("deuda inicial desde el proveedor: doble clic registra una; el saldo sube");

  // 4. «Lo que debo»: the oldest debt first, and an abono with a double click.
  await go("/dashboard/compras/debo", "document.querySelectorAll('[data-payable-row]').length===2"); assert.equal(await read("[data-payables-total]"), "$ 115.000");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-payable-row]')].map(e=>e.dataset.payableRow)"), [norte.id, sur.id], "the oldest debt first"); assert.match(await read(`[data-payable-row="${norte.id}"]`), /Vencida · 2 días/); await shot("1440-debo");
  await press(`[data-payable-row="${sur.id}"] [data-pay-supplier]`); await type("#payment-amount", "85.001"); await press("[data-submit-payment]"); await see("El abono supera lo que debes ($ 85.000)."); assert.equal(await payments(), 0);
  await type("#payment-amount", "70.000"); await type("#payment-method", "NEQUI"); await type("#payment-reference", "Comprobante 4521"); await shot("1440-abonar");
  await double("[data-submit-payment]"); await see("Abono de $ 70.000 registrado. Le quedas debiendo $ 15.000."); await poll(async () => (await read("[data-account-debt]")) === "$ 15.000");
  assert.equal(await payments(), 1, "a double click registers one abono"); await poll(async () => (await read("[data-payables-total]")) === "$ 45.000");
  assert.match(await read("[data-movement=PAYMENT]"), /Pagó: CP-0001 \$ 60\.000, Deuda inicial \$ 10\.000/); assert.match(await read("[data-movement=PAYMENT] [data-movement-balance]"), /Saldo \$ 15\.000/);
  await evaluate("document.querySelector('#account-movements').scrollIntoView({block:'start'})"); await shot("1440-movimientos");
  passed.push("«Lo que debo»: total, deuda más antigua primero; un abono mayor se rechaza; doble clic en «Registrar abono» registra uno solo y se reparte de la más antigua en adelante");

  // 5. Reverse it: a reason, a confirmation, once.
  await press("[data-reverse-payment]"); await press("[data-submit-reversal]"); await see("Escribe el motivo"); assert.equal(await payments(), 1);
  await type("#reversal-reason", "Lo pagué a otro proveedor"); await shot("1440-revertir"); await double("[data-submit-reversal]"); await see("Abono de $ 70.000 revertido. Le quedas debiendo $ 85.000.");
  await poll(() => has("[data-movement=PAYMENT][data-reversed]"), 30000, "reversed"); assert.equal(await payments(), 2); assert.equal(await has("[data-reverse-payment]"), false, "it is not reversed twice"); assert.match(await read("[data-movement=PAYMENT]"), /Revertido el .*: Lo pagué a otro proveedor/);
  assert.equal((await db.supplierPayment.findFirstOrThrow({ where: { ownerId: owner.id, reversesPaymentId: { not: null } } })).reason, "Lo pagué a otro proveedor");
  await evaluate("document.querySelector('#account-movements').scrollIntoView({block:'start'})"); await shot("1440-revertido");
  passed.push("revertir un abono: exige el motivo, vuelve a sumar la deuda y no se puede repetir");

  // 6. A stale screen: «Abonar el total» after another abono asks to reload; then it pays all of it. An inactive supplier takes it too.
  await press("[data-open-payment]"); await press("[data-pay-all]"); await made(`/suppliers/${sur.id}/payments`, { amount: "5000", method: "CASH" });
  await press("[data-submit-payment]"); await poll(() => has("[data-purchase-failure=reload]"), 30000, "changed"); await see("Lo que debes cambió"); await shot("1440-saldo-cambio");
  await evaluate("[...document.querySelectorAll('[data-purchase-failure] button')].find(b=>b.textContent==='Recargar').click()"); await poll(async () => (await read("[data-account-debt]")) === "$ 80.000");
  const version = (await db.supplier.findUniqueOrThrow({ where: { id: sur.id } })).version; await made(`/suppliers/${sur.id}/deactivate`, { expectedVersion: version });
  await go("/dashboard/compras/debo", `document.querySelector('[data-payable-row="${sur.id}"]')`); assert.match(await read(`[data-payable-row="${sur.id}"]`), /Inactivo/);
  await press(`[data-payable-row="${sur.id}"] [data-pay-supplier]`); await press("[data-pay-all]"); await press("[data-submit-payment]"); await see("Ya no le debes nada a Distribuidora Sur."); await poll(async () => (await read("[data-payables-total]")) === "$ 30.000"); assert.equal(await has(`[data-payable-row="${sur.id}"]`), false);
  passed.push("pantalla atrasada: «Lo que debes cambió» y recargar; un proveedor inactivo recibe el abono del total y sale de la lista");

  // 7. The phone (375 px).
  await viewport(375, 812); await newPurchase("norte", norte.id, itemId, "2"); await press("input[name=payment-mode][value=MIXED]"); await type("#purchase-paid", "5.000"); await fits("375 compra mixta");
  await evaluate("document.querySelector('#purchase-more').scrollIntoView({block:'start'})"); await shot("375-compra-mixta"); await evaluate("document.querySelector('[data-purchase-summary]').scrollIntoView({block:'start'})"); await shot("375-resumen");
  await go("/dashboard/compras/debo", "document.querySelector('[data-payable-row]')"); await fits("375 debo"); await shot("375-debo");
  await press("[data-pay-supplier]"); await type("#payment-amount", "10.000"); await fits("375 abonar"); await shot("375-abonar"); await double("[data-submit-payment]"); await see("Le quedas debiendo $ 20.000."); assert.equal(await db.supplierPayment.count({ where: { supplierId: norte.id } }), 1);
  await evaluate("document.querySelector('#account-movements').scrollIntoView({block:'start'})"); await fits("375 movimientos"); await shot("375-movimientos");
  await press("[data-reverse-payment]"); await type("#reversal-reason", "Registrado dos veces"); await fits("375 revertir"); await shot("375-revertir"); await press("[data-submit-reversal]"); await see("Le quedas debiendo $ 30.000.");
  await go(`/dashboard/compras/proveedores?proveedor=${norte.id}`, "document.querySelector('[data-open-debt]')"); await fits("375 proveedor"); await shot("375-proveedor"); await press("[data-open-debt]"); await type("#debt-amount", "7.000"); await fits("375 deuda inicial"); await shot("375-deuda-inicial"); await press("[data-submit-debt]"); await see("Le quedas debiendo $ 37.000.");
  await go(`/dashboard/compras?compra=${credit.id}`, "document.querySelector('[data-purchase-credit]')"); await fits("375 detalle"); await shot("375-detalle-fiada");
  passed.push("a 375 px: compra mixta, «Lo que debo», abonar con doble clic, movimientos, revertir, deuda inicial y detalle sin desbordes");
  assert.deepEqual(errors, []);

  // 8. The API of before (404 on the new routes): a kind notice, not an error.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(input,init)=>/\\/payables/.test(String(input?.url??input))?Promise.resolve(new Response(JSON.stringify({success:false,error:'ROUTE_NOT_FOUND'}),{status:404})):real(input,init)})()" });
  await viewport(1440); await go("/dashboard/compras/debo", "document.querySelector('[data-payables-unavailable]')"); await go(`/dashboard/compras/proveedores?proveedor=${norte.id}`, "document.querySelector('[data-supplier-detail] [data-payables-unavailable]')"); assert.ok(await has("[data-edit-supplier]"), "the rest of the supplier still works");
  passed.push("con la API anterior: aviso de «aún no está disponible» y el resto de Proveedores sigue funcionando");
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
