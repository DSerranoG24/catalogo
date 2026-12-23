import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Voiding purchases and opening debts (F2c-5, docs/purchases-contract.md, 19), in Chrome with the real panel, API and PostgreSQL:
// `npm run test:purchase-void-browser`, with the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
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
  const post = async (url, body) => { const reply = await api("POST", url, { ...op(), ...body }); assert.ok(reply.status < 300, `${url} ${JSON.stringify(reply.body)}`); return reply.body.result?.result ?? reply.body.result; };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  const variant = async (name, data = {}, product = {}) => (await post("/inventory/products/quick", { product: { name, ...product }, variants: [{ sku: `V-${randomUUID().slice(0, 8)}`, attributes: [], price: "20000", cost: "9000", initialStock: 10, ...data }] })).variantIds[0];
  const buy = async (supplierId, lines, payment = { method: "CASH" }) => (await post("/purchases", { supplierId, purchasedOn: today, payment, lines })).purchase;
  const stock = async id => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id }, include: { commercialTerms: true } }); return [i.stock, i.commercialTerms?.referenceUnitCost?.toString() ?? null]; };
  const voidedCount = () => db.purchase.count({ where: { ownerId: owner.id, status: "VOIDED" } });
  const detail = id => go(`/dashboard/compras?compra=${id}`, `document.querySelector('[data-purchase-detail="${id}"]')`);
  /** The «Nueva compra» that a person sees, wherever they are. */
  const visibleNew = () => evaluate("[...document.querySelectorAll('[data-new-purchase]')].filter(e=>e.getClientRects().length>0).length");
  const oneNew = async label => { for (const [url, ready] of [["/dashboard/compras", "document.querySelector('#purchases-title')&&!document.querySelector('.animate-pulse')"], ["/dashboard/compras/proveedores", "document.querySelector('#suppliers-title')&&!document.querySelector('.animate-pulse')"], ["/dashboard/compras/debo", "document.querySelector('[data-payables-total]')"]]) {
    await go(url, ready); assert.equal(await visibleNew(), 1, `${label} ${url}`); } };
  const top = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);

  // 1. «Nueva compra» once on the phone, with and without purchases (the empty list has its own on the computer).
  await viewport(375, 812); await oneNew("375 vacío"); await go("/dashboard/compras", "document.body.innerText.includes('Aún no has registrado compras')"); await shot("375-compras-vacio");
  const sur = (await post("/suppliers", { name: "Distribuidora Sur" })).supplier, charger = await variant("Cargador 20W"), glass = await variant("Vidrio 9H", { cost: "3000", initialStock: 0 });
  const first = await buy(sur.id, [{ itemId: charger, quantity: 5, unitCost: "9500" }, { itemId: glass, quantity: 4, unitCost: "2500" }]);
  await oneNew("375 con compras"); await go("/dashboard/compras", "document.querySelector('[data-purchase-row]')"); await fits("375 compras"); await shot("375-compras");
  await viewport(1440); await oneNew("1440 con compras");
  passed.push("«Nueva compra» sale una sola vez en Compras, Proveedores y «Lo que debo», a 375 y 1440 px");

  // 2. An intact purchase: preview, reason, double click, and it stays marked.
  await detail(first.id); assert.deepEqual(await stock(charger), [15, "9167"]); await press("[data-open-void]"); await poll(() => has("[data-void-form]"), 30000, "preview");
  assert.equal(await read(`[data-void-line="${charger}"] [data-void-stock]`), "Salen 5 unidades: tienes 15, te quedan 10");
  assert.match(await read(`[data-void-line="${charger}"] [data-void-cost]`), /\$ 9\.167\s+\$ 9\.000/); await see("El pago de $ 57.500 de esta compra deja de contar."); assert.equal(await has("[data-void-imei]"), false);
  await top("[data-void-purchase]"); await shot("1440-anular-vista-previa"); await press("[data-submit-void]"); await see("Escribe el motivo (3 a 300 caracteres)."); assert.equal(await voidedCount(), 0, "nothing without a reason");
  await type("#void-reason", "La registré dos veces"); await double("[data-submit-void]"); await see("Compra CP-0001 anulada."); await poll(() => has("[data-purchase-voided]"), 30000, "voided");
  assert.match(await read("[data-purchase-voided]"), /Anulada el .+\n?.*Motivo: La registré dos veces/s); assert.equal(await has("[data-open-void]"), false, "it cannot be undone nor voided again");
  assert.deepEqual([await stock(charger), await stock(glass), await voidedCount()], [[10, "9000"], [0, "3000"], 1]); await top("[data-purchase-detail]"); await shot("1440-anulada-detalle");
  const second = await buy(sur.id, [{ itemId: charger, quantity: 10, unitCost: "9000" }]);
  await go("/dashboard/compras", "document.querySelectorAll('[data-purchase-row]').length===2"); assert.match(await read(`[data-purchase-row="${first.id}"]`), /Anulada/); assert.equal(await read("[data-purchases-total]"), "1 compra · $ 90.000", "a voided one adds nothing"); await shot("1440-lista-con-anulada");
  await press("[data-voided-filter]"); await poll(async () => await evaluate("document.querySelectorAll('[data-purchase-row]').length") === 1 && await has(`[data-purchase-row="${first.id}"]`), 30000, "filter"); await see("Compras anuladas"); await shot("1440-filtro-anuladas");
  passed.push("anular con vista previa: exige el motivo, el doble clic anula una vez, stock y costo vuelven, y queda marcada con motivo y fecha; filtro «Anuladas»");

  // 3. Refused with units sold: which line and how many, no form, and the way to the ficha.
  const sold = await variant("Cable USB-C", { initialStock: 0 }), third = await buy(sur.id, [{ itemId: sold, quantity: 10, unitCost: "9500" }]);
  const sale = (await api("POST", "/sales", op())).body.result, saved = await api("PATCH", `/sales/${sale.id}`, { operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: sold, quantity: 3, unitDiscount: "0" }] });
  const confirmed = await api("POST", `/sales/${sale.id}/confirm`, { ...op(), expectedVersion: saved.body.result.version, deliverImmediately: false, payments: [] }); assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  await detail(third.id); await press("[data-open-void]"); await see("Ya vendiste 3 de las 10 unidades de Cable USB-C."); await see("ajusta el stock o edita el costo en la ficha"); assert.equal(await has("[data-submit-void]"), false); await top("[data-void-purchase]"); await shot("1440-rechazo-vendidas");
  const ficha = await evaluate("document.querySelector('[data-void-blocker] a').getAttribute('href')"); await go(ficha, "document.querySelector('[data-movements]')"); await see("Compra CP-0003"); await shot("1440-ficha-movimientos");
  passed.push("con unidades vendidas no deja seguir: dice cuántas y de cuál producto, y lleva a su ficha, con sus movimientos");

  // 4. Something moved between the preview and the confirmation; then abonos, with the way to the account.
  await detail(second.id); await press("[data-open-void]"); await poll(() => has("[data-void-form]")); await buy(sur.id, [{ itemId: charger, quantity: 1, unitCost: "12000" }]);
  await type("#void-reason", "Me equivoqué"); await press("[data-submit-void]"); await poll(() => has("[data-purchase-failure=reload]"), 30000, "stale"); await see("Algo cambió desde que la revisaste"); await shot("1440-cambio-algo");
  await evaluate("[...document.querySelectorAll('[data-purchase-failure] button')].find(b=>b.textContent==='Recargar').click()"); await see("tienes 21, te quedan 11"); await see("Hubo movimientos después de esta compra"); await press("[data-submit-void]"); await see("Compra CP-0002 anulada.");
  const credit = await buy(sur.id, [{ itemId: charger, quantity: 2, unitCost: "10000" }], { paidAmount: "0", creditAmount: "20000" }), abono = (await post(`/suppliers/${sur.id}/payments`, { amount: "5000", method: "CASH", purchaseId: credit.id })).payment;
  await detail(credit.id); await press("[data-open-void]"); await see("Ya le abonaste $ 5.000."); assert.equal(await has("[data-submit-void]"), false); await top("[data-void-purchase]"); await shot("1440-rechazo-abonos");
  await press("[data-void-payments] a"); await poll(() => has(`[data-supplier-account="${sur.id}"] [data-reverse-payment="${abono.id}"]`), 30000, "account"); await press(`[data-reverse-payment="${abono.id}"]`); await type("#reversal-reason", "Para anular la compra"); await press("[data-submit-reversal]"); await see("revertido");
  await detail(credit.id); await press("[data-open-void]"); await see("Dejas de deberle $ 20.000 a Distribuidora Sur."); await type("#void-reason", "Nunca llegó"); await press("[data-submit-void]"); await see("anulada."); await go("/dashboard/compras/debo", "document.querySelector('[data-payables-total]')"); assert.equal(await read("[data-payables-total]"), "$ 0");
  passed.push("si algo cambió se vuelve a revisar; con abonos no deja, lleva a la cuenta del proveedor y tras revertirlos se anula y sale de «Lo que debo»");

  // 5. Phones: the notice about the IMEI.
  const phone = await variant("Galaxy A15", { price: "700000", cost: undefined, initialStock: 0 }, { kind: "UNIT" }), phones = await buy(sur.id, [{ itemId: phone, quantity: 2, unitCost: "330000", units: [{ imei1: "356938035643809" }, { imei1: "490154203237518" }] }]);
  await detail(phones.id); await press("[data-open-void]"); await see("Los 2 equipos se dan de baja. Si los compras de nuevo, registra sus IMEI otra vez: entra"); await see("vuelve a quedar sin costo"); await top("[data-void-purchase]"); await shot("1440-anular-imei");
  await type("#void-reason", "Eran de otro pedido"); await press("[data-submit-void]"); await see("anulada."); assert.deepEqual((await db.inventoryUnit.findMany({ where: { itemId: phone } })).map(u => u.status), ["WRITTEN_OFF", "WRITTEN_OFF"]); assert.deepEqual(await stock(phone), [0, null]);
  passed.push("compra con equipos: dice que se dan de baja y que al comprarlos de nuevo se registra su IMEI, y al anular salen del inventario");

  // 6. An opening debt: with abonos it says so; without, reason, double click and marked.
  const debt = (await post(`/suppliers/${sur.id}/opening-debts`, { amount: "400000", note: "Del cuaderno" })).openingDebt, part = (await post(`/suppliers/${sur.id}/payments`, { amount: "1000", method: "CASH", openingDebtId: debt.id })).payment;
  await go(`/dashboard/compras/debo?proveedor=${sur.id}`, `document.querySelector('[data-void-debt="${debt.id}"]')`); await press(`[data-void-debt="${debt.id}"]`); await see("ya tiene abonos por $ 1.000"); assert.equal(await has("[data-submit-void-debt]"), false); await shot("1440-deuda-con-abonos");
  await post(`/suppliers/${sur.id}/payments/${part.id}/reverse`, { reason: "Para anular" }); await go(`/dashboard/compras/debo?proveedor=${sur.id}`, `document.querySelector('[data-void-debt="${debt.id}"]')`); await press(`[data-void-debt="${debt.id}"]`);
  await press("[data-submit-void-debt]"); await see("Escribe el motivo"); await type("#void-debt-reason", "Escribí un cero de más"); await shot("1440-anular-deuda"); await double("[data-submit-void-debt]"); await see("Deuda inicial de $ 400.000 anulada. Ya no le debes nada a Distribuidora Sur.");
  await poll(() => has("[data-movement=OPENING_DEBT][data-reversed]"), 30000, "voided debt"); assert.match(await read("[data-movement=OPENING_DEBT]"), /Anulada el .+: Escribí un cero de más/); assert.equal(await has("[data-void-debt]"), false); assert.equal(await db.supplierOpeningDebt.count({ where: { ownerId: owner.id, status: "VOIDED" } }), 1); await top("#account-movements"); await shot("1440-deuda-anulada");
  passed.push("deuda inicial: con abonos explica que primero se revierten; sin ellos pide el motivo, el doble clic la anula una vez y queda marcada");

  // 7. The phone (375 px).
  await viewport(375, 812); const small = await buy(sur.id, [{ itemId: charger, quantity: 3, unitCost: "9900" }]), before = await voidedCount();
  await detail(small.id); await top("[data-open-void]"); await shot("375-detalle"); await press("[data-open-void]"); await poll(() => has("[data-void-form]")); await fits("375 vista previa"); await top("[data-void-purchase]"); await shot("375-anular-vista-previa");
  await type("#void-reason", "Compra repetida"); await top("[data-void-notices]"); await shot("375-anular-motivo"); await double("[data-submit-void]"); await see("anulada."); await poll(() => has("[data-purchase-voided]")); assert.equal(await voidedCount(), before + 1); await fits("375 anulada"); await top("[data-purchase-detail]"); await shot("375-anulada");
  await detail(third.id); await press("[data-open-void]"); await see("Ya vendiste 3 de las 10 unidades"); await fits("375 rechazo"); await top("[data-void-purchase]"); await shot("375-rechazo-vendidas");
  await go("/dashboard/compras", "document.querySelector('[data-voided-filter]')"); await press("[data-voided-filter]"); await see("Compras anuladas"); await fits("375 filtro"); await shot("375-filtro-anuladas");
  const other = (await post(`/suppliers/${sur.id}/opening-debts`, { amount: "7000" })).openingDebt; await go(`/dashboard/compras/proveedores?proveedor=${sur.id}`, `document.querySelector('[data-void-debt="${other.id}"]')`); await press(`[data-void-debt="${other.id}"]`); await type("#void-debt-reason", "No era de este proveedor"); await fits("375 anular deuda"); await top("[data-account-form]"); await shot("375-anular-deuda"); await press("[data-submit-void-debt]"); await see("Deuda inicial de $ 7.000 anulada.");
  passed.push("a 375 px: vista previa, anulación con doble clic, rechazo, filtro y deuda inicial sin desbordes");
  assert.deepEqual(errors, []);

  // 8. The API of before (404 on the new routes, no voidedAt in the opening debts).
  const last = (await post(`/suppliers/${sur.id}/opening-debts`, { amount: "9000" })).openingDebt;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=async(input,init)=>{const url=String(input?.url??input);if(/void-preview/.test(url))return new Response(JSON.stringify({success:false,error:'ROUTE_NOT_FOUND'}),{status:404});const r=await real(input,init);if(!/suppliers\\/[^/]+\\/payables/.test(url))return r;const body=await r.json();for(const d of body.result.openingDebts){delete d.voidedAt;delete d.voidReason}return new Response(JSON.stringify(body),{status:r.status})}})()" });
  await viewport(1440); await detail(third.id); await press("[data-open-void]"); await poll(() => has("[data-void-unavailable]"), 30000, "old API"); assert.equal(await has("[data-submit-void]"), false);
  await go(`/dashboard/compras/debo?proveedor=${sur.id}`, `document.querySelector('[data-open-document="OPENING_DEBT:${last.id}"]')`); assert.equal(await has("[data-void-debt]"), false);
  passed.push("con la API anterior: «Anular compras aún no está disponible» y no se ofrece anular la deuda inicial; lo demás sigue igual");
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
