import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// F4-7 (docs/service-contract.md, 23): «Servicio rápido» in Vender, in Chrome with the real panel, API and PostgreSQL: `npm run test:quick-sell-browser`,
// with the URL of the local catalogo_test on stdin and the API compiled. SERVICE_SHOTS=<folder> keeps the captures.
const shots = process.env.SERVICE_SHOTS, passed = [];

await lightPhotosStack(async ({ db, owner, evaluate, poll, wait, viewport, go, command, errors, requireApi }) => {
  const q = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${q(selector)}))`), text = (selector = "body") => evaluate(`[...document.querySelectorAll(${q(selector)})]${selector === "[role=dialog]" ? ".at(-1)" : "[0]"}?.innerText.replace(/[\\u00a0\\u202f]/g,' ')??''`);
  const see = async (value, selector) => { let seen = ""; try { await poll(async () => value.test(seen = await text(selector)), 20000, String(value)); } catch { throw new Error(`NOT SEEN ${value} in ${selector}\n${seen.slice(0, 1500)}`); } };
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${q(selector)});return Boolean(e)&&!e.disabled})()`), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).click()`); };
  const type = async (selector, value) => { await poll(() => has(selector), 20000, selector); await evaluate(`(()=>{const e=document.querySelector(${q(selector)});e.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${q(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`); };
  const shot = async name => { if (!shots) return; await wait(350); await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png" }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>1&&(r.right>innerWidth+1||r.left<-1)&&!e.closest('.sr-only')}).slice(0,3).map(e=>e.outerHTML.slice(0,160))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" | ")}`); };
  const nameless = async name => assert.deepEqual(await evaluate("(()=>{const d=[...document.querySelectorAll('[role=dialog]')].at(-1)??document;return [...d.querySelectorAll('button,input,textarea,a[href],select')].filter(e=>e.offsetParent&&!(e.textContent.trim()||e.getAttribute('aria-label')||e.labels?.length)).map(e=>e.outerHTML.slice(0,140))})()"), [], `${name}: every control has a name`);
  const raw = async (method, url, body) => evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${q(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`);
  const api = async (method, url, body) => { const answer = await raw(method, url, body); assert.ok(answer.status < 300, `${url} ${JSON.stringify(answer.body)}`); return answer.body.result; };
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const total = () => evaluate("document.querySelector('[data-sell-ticket] [data-ticket-total]')?.textContent.replace(/\\s+/g,' ').trim()");
  const totalIs = value => poll(async () => (await total()) === value, 20000, `total ${value}`);
  const saved = () => poll(() => evaluate("document.querySelector('[data-sell-ticket] [data-draft-state]')?.dataset.draftState==='saved'"), 20000, "borrador guardado");
  const tap = label => press(`button[aria-label=${q(label)}]`);
  const pay = method => press(`[data-sell-ticket] button[aria-label="Agregar pago: ${method}"]`);
  const sheetClosed = () => poll(async () => !(await has("[data-quick-sell-form]")), 20000, "la ventana se cierra");
  const quickService = async (work, price) => { await press("[data-quick-sell-open]"); await poll(() => has("[data-quick-sell-form]"), 20000, "ventana"); await type("#quick-sell-work", work); await type("#quick-sell-price", price); await press("[data-quick-sell-save]"); await sheetClosed(); };
  const orders = () => db.serviceOrder.count({ where: { ownerId: owner.id } });
  const lastOrder = () => db.serviceOrder.findFirstOrThrow({ where: { ownerId: owner.id }, orderBy: { number: "desc" } });
  const saleOf = id => db.sale.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const stock = async sku => (await db.inventoryItem.findFirstOrThrow({ where: { userId: owner.id, sku } })).stock;

  // What the account had: two products, a phone with its IMEI and a customer.
  const product = (name, sku, price, cost, extra = {}) => api("POST", "/inventory/products/quick", { ...op(), product: { name, ...extra }, variants: [{ sku, attributes: [], price, cost, ...(extra.kind === "UNIT" ? {} : { initialStock: 5 }) }] });
  await go("/dashboard", "document.body"); await product("Vidrio templado A54", "VID", "20000", "6000"); await product("Forro A54", "FOR", "35000", "12000"); await product("iPhone 12 128 GB", "IPH", "1500000", "1000000", { kind: "UNIT" });
  const phone = await db.inventoryItem.findFirstOrThrow({ where: { userId: owner.id, sku: "IPH" } }); await api("POST", `/inventory/variants/${phone.id}/units`, { ...op(), units: [{ imei1: "356938035643809" }] });
  await db.customer.create({ data: { ownerId: owner.id, fullName: "Laura Ejemplo", phone: "3000004521" } });

  // 1. A service alone, without a customer, paid in full; with fiado off in Servicio técnico, «Fiado» is not offered.
  await viewport(1440); await go("/dashboard/ventas", "document.querySelector('[data-quick-sell-open]')");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-availability=service]'))"), false, "no service cards");
  await press("[data-quick-sell-open]"); await poll(() => has("[data-quick-sell-form]"), 20000, "ventana"); await press("[data-quick-sell-save]"); await see(/Escribe qué servicio vas a hacer[\s\S]*Escribe el precio del servicio/, "[role=dialog]");
  await type("#quick-sell-work", "Quitar cuenta de Google"); await type("#quick-sell-price", "30000"); await nameless("quick sheet"); await shot("1440-servicio-rapido-ventana"); await press("[data-quick-sell-save]"); await sheetClosed();
  await see(/Servicio rápido\s*Quitar cuenta de Google[\s\S]*\$ 30\.000/, "[data-sell-ticket] [data-ticket-service]"); await totalIs("$ 30.000");
  assert.ok(await evaluate("[...document.querySelectorAll('[data-sell-ticket] button')].filter(b=>/Guardar borrador|Confirmar, entregar después/.test(b.textContent)).every(b=>b.disabled)"), "no draft and no «entregar después» with a service");
  assert.equal(await has('[data-sell-ticket] button[aria-label="Agregar pago: Fiado"]'), false, "fiado follows Servicio técnico (off)");
  await pay("Efectivo"); await shot("1440-servicio-solo"); const before = await orders();
  await evaluate("(()=>{const b=document.querySelector('[data-sell-ticket] [data-charge]');b.click();b.click()})()");
  await see(/Venta entregada · \$ 30\.000/, "[data-sell-ticket]"); await see(/Servicio OS-\d{4,} registrado en Servicio técnico/, "[data-sell-ticket] [data-done-service]"); await shot("1440-servicio-cobrado");
  let order = await lastOrder(); assert.equal(await orders(), before + 1, "a double click charges once");
  let sale = await db.sale.findFirstOrThrow({ where: { userId: owner.id, lines: { some: { serviceOrderId: order.id } } }, include: { lines: true } });
  assert.deepEqual([order.type, order.status, order.customerId, sale.status, sale.total, sale.lines.length, sale.customerId], ["QUICK", "DELIVERED", null, "DELIVERED", 30000n, 1, null]);
  await evaluate("document.querySelector('[data-sell-ticket] [data-done-service] a').click()"); await poll(() => evaluate(`document.querySelector('[data-service-order]')?.dataset.status==='DELIVERED'`), 20000, "la orden en Servicio técnico");
  await see(/Quitar cuenta de Google/, "[data-service-order]"); await shot("1440-servicio-en-taller");
  passed.push("servicio solo, sin cliente y pagado completo: una orden OS- entregada y su venta de una línea; sin borrador, sin «entregar después» y sin fiado cuando Servicio técnico no lo permite; doble clic cobra una vez; el OS- abre la orden en Servicio técnico");

  // 2. The service with the products of the ticket: one sale, the draft becomes it.
  await go("/dashboard/ventas", "document.querySelector('[data-quick-sell-open]')"); await tap("Agregar Vidrio templado A54 al ticket"); await tap("Agregar Forro A54 al ticket"); await totalIs("$ 55.000"); await saved();
  const draftId = (await db.sale.findFirstOrThrow({ where: { userId: owner.id, status: "DRAFT" }, orderBy: { createdAt: "desc" } })).id, [vid, forro] = [await stock("VID"), await stock("FOR")];
  await quickService("Instalar el vidrio", "10000"); await totalIs("$ 65.000"); await see(/Vidrio templado A54[\s\S]*Forro A54[\s\S]*Servicio rápido\s*Instalar el vidrio/, "[data-sell-ticket] [aria-label='Líneas del ticket']"); await shot("1440-ticket-con-servicio");
  await pay("Efectivo"); await press("[data-sell-ticket] [data-charge]"); await see(/Venta entregada · \$ 65\.000/, "[data-sell-ticket]"); order = await lastOrder(); sale = await saleOf(draftId);
  assert.deepEqual([sale.status, sale.total, sale.lines.length, sale.lines.filter(line => line.serviceOrderId === order.id).length, sale.lines.filter(line => line.serviceCostId).length], ["DELIVERED", 65000n, 3, 1, 2], "the draft is the sale");
  assert.equal(await db.sale.count({ where: { userId: owner.id, status: "DRAFT" } }), 0, "no draft left behind"); assert.deepEqual([await stock("VID"), await stock("FOR")], [vid - 1, forro - 1]);
  passed.push("servicio junto a productos: una sola venta con la línea del servicio y las de los productos; el borrador del ticket se vuelve esa venta y no queda ninguno suelto; las existencias bajan una vez");

  // 3. A phone with its IMEI is not charged together with a service.
  await go("/dashboard/ventas", "document.querySelector('[data-quick-sell-open]')"); await tap("Agregar iPhone 12 128 GB al ticket"); await quickService("Pasar datos", "15000");
  await see(/Un celular con IMEI no se cobra junto a un servicio rápido/, "[data-sell-ticket]"); assert.ok(await evaluate("document.querySelector('[data-sell-ticket] [data-charge]').disabled")); await shot("1440-celular-con-servicio");
  await tap("Quitar iPhone 12 128 GB del ticket"); await press('[data-sell-ticket] button[aria-label="Quitar el servicio rápido del ticket"]'); await see(/El ticket está vacío/, "[data-sell-ticket]");
  passed.push("un celular con IMEI no se cobra junto a un servicio rápido: el ticket lo dice y no deja cobrar");

  // 4. Fiado, when Servicio técnico allows it, with the customer of the ticket.
  const settings = await api("GET", "/service-settings"); await api("PUT", "/service-settings", { ...op(), printedTerms: settings.printedTerms ?? null, reminderDays: settings.reminderDays, abandonDays: settings.abandonDays, expectedVersion: settings.version, allowCredit: true });
  // A draft with a phone, restored (another tab, a reload): its line learns that it is a phone before charging.
  const withPhone = await api("POST", "/sales", op()), phoneDraft = await api("PATCH", `/sales/${withPhone.id}`, { operationId: randomUUID(), expectedVersion: withPhone.version, lines: [{ inventoryItemId: phone.id, quantity: 1, unitDiscount: "0" }] });
  await evaluate(`localStorage.setItem('vitrinaya-sell-draft', ${q(phoneDraft.id)})`);
  await go("/dashboard/ventas", "document.querySelector('[data-sell-ticket] [data-ticket-line]')"); await quickService("Revisar", "1000"); await pay("Efectivo"); await press("[data-sell-ticket] [data-charge]");
  await see(/Un celular con IMEI no se cobra junto a un servicio rápido/, "[data-sell-ticket]"); await tap("Quitar iPhone 12 128 GB del ticket"); await press('[data-sell-ticket] button[aria-label="Quitar el servicio rápido del ticket"]');
  await evaluate("localStorage.removeItem('vitrinaya-sell-draft')");
  await go("/dashboard/ventas", "document.querySelector('[data-quick-sell-open]')"); await quickService("Cambio de pin de carga", "50000"); await pay("Fiado"); await see(/cliente/i, "[data-sell-ticket]");
  await press("[data-quick-sell-edit]"); await poll(() => has("[data-quick-sell-form]"), 20000, "ventana"); await type("#quick-sell-customer-q", "Laura"); await press('[role=dialog] button[aria-label="Buscar cliente"]');
  await poll(() => evaluate("[...document.querySelectorAll('[role=dialog] [aria-label=\"Clientes encontrados\"] button')].some(b=>b.textContent.includes('Laura Ejemplo'))"), 20000, "Laura");
  await evaluate("[...document.querySelectorAll('[role=dialog] [aria-label=\"Clientes encontrados\"] button')].find(b=>b.textContent.includes('Laura Ejemplo')).click()"); await shot("1440-servicio-con-cliente"); await press("[data-quick-sell-save]"); await sheetClosed();
  await poll(() => evaluate("document.querySelector('#desk-customer-q')===null||document.querySelector('[data-sell-ticket]').innerText.includes('Laura Ejemplo')"), 20000, "cliente en el ticket");
  await press("[data-sell-ticket] [data-charge]"); await see(/Venta entregada · \$ 50\.000/, "[data-sell-ticket]"); await see(/Fiado \$ 50\.000/, "[data-sell-ticket] [data-done-fiado]"); await shot("1440-servicio-fiado");
  order = await lastOrder(); const laura = await db.customer.findFirstOrThrow({ where: { ownerId: owner.id, fullName: "Laura Ejemplo" } }); assert.equal(order.customerId, laura.id);
  const statement = JSON.stringify(await api("GET", `/customers/${laura.id}/receivables`)); assert.ok(statement.includes(`"debt":"50000"`) && statement.includes(`OS-`), statement.slice(0, 400));
  passed.push("fiado del servicio con el cliente del ticket cuando Servicio técnico lo permite; la deuda queda en Cartera con el número OS-");

  // 5. 375 px: the window and the ticket with the service fit.
  await viewport(375, 812); await go("/dashboard/ventas", "document.querySelector('[data-quick-sell-open]')"); await press("[data-quick-sell-open]"); await poll(() => has("[data-quick-sell-form]"), 20000, "ventana 375"); await type("#quick-sell-work", "Limpiar el puerto de carga"); await type("#quick-sell-price", "12000"); await fits("quick sheet 375"); await shot("375-servicio-rapido-ventana");
  await press("[data-quick-sell-save]"); await sheetClosed(); await press("[data-open-ticket]"); await poll(() => evaluate("Boolean(document.querySelector('[role=dialog] [data-ticket-service]'))"), 20000, "hoja del ticket"); await fits("ticket 375"); await nameless("ticket 375"); await see(/Falta \$ 12\.000\. Registra otro pago o fía el resto\./, "#sheet-charge-why"); assert.doesNotMatch(await text("#sheet-charge-why"), /entregar después/); await shot("375-ticket-con-servicio");
  passed.push("375 px: la ventana del servicio rápido y la hoja del ticket con el servicio caben sin desplazamiento horizontal y cada control tiene nombre");

  // 6. An old sale with a service of Inventario (I-7) is still read in Historial.
  const { makeInventoryV2Repository } = requireApi("./dist/repositories/inventory-v2.repository.js"), { quickCreateSchema } = requireApi("./dist/schemas/inventory-v2.schema.js");
  const old = await makeInventoryV2Repository(db).quickCreateProduct(owner.id, quickCreateSchema.parse({ ...op(), product: { name: "Diagnóstico", kind: "SERVICE" }, variants: [{ sku: "SV-DIAG", attributes: [], price: "20000" }] }));
  const labor = (old.result?.product ?? old.product).variants[0].id, created = await api("POST", "/sales", op()), draft = await api("PATCH", `/sales/${created.id}`, { operationId: randomUUID(), expectedVersion: created.version, lines: [{ inventoryItemId: labor, quantity: 1, unitDiscount: "0", unitPrice: "15000" }] });
  const oldSale = await api("POST", `/sales/${draft.id}/confirm`, { ...op(), expectedVersion: draft.version, deliverImmediately: true, payments: [{ method: "CASH", amount: draft.total }] });
  await viewport(1440); await go(`/dashboard/ventas/historial?venta=${oldSale.id}`, "document.body.innerText.includes('Diagnóstico')"); await see(/Diagnóstico[\s\S]*\$ 15\.000/); await shot("1440-venta-antigua-con-servicio");
  passed.push("una venta antigua con un servicio de Inventario (I-7) se sigue leyendo en Historial");
  assert.deepEqual(errors, []);
}, { apiEnv: { SERVICE_SECRET_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}` } }).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
process.exit(0);
