import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// F4-8 (docs/service-contract.md, 24), in Chrome with the real panel, API and PostgreSQL: the estimated value and the only report of an order in its three stages.
// `npm run test:service-report-browser`, with the URL of the local catalogo_test on stdin and the API compiled. SERVICE_SHOTS=<folder> keeps the captures and the PDF.
// The PDF is read inside the page; the only download goes to the temporary folder of the rehearsal, never to the one of the person.
const shots = process.env.SERVICE_SHOTS, passed = [], messages = {};
const IMEI = "356938035643809", SERIAL = "R58XTEST77", PASSWORD = "Clave-Única-77";
const apiEnv = { SERVICE_SECRET_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}` };

await lightPhotosStack(async ({ db, owner, folder, evaluate, poll, wait, viewport, go, command, errors, requireApi }) => {
  const { extractPdfText } = requireApi("./dist/scripts/pdf-text.js");
  const q = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${q(selector)}))`), text = (selector = "body") => evaluate(`document.querySelector(${q(selector)})?.innerText.replace(/[\\u00a0\\u202f]/g,' ')??''`);
  const see = (value, selector) => poll(async () => value.test(await text(selector)), 20000, String(value));
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${q(selector)});return Boolean(e)&&!e.disabled})()`), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).click()`); };
  const type = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${q(selector)});if(!e)throw new Error(${q(`MISSING ${selector}`)});e.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${q(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const option = async selector => { await poll(() => has(selector), 20000, selector); await evaluate(`document.querySelector(${q(selector)}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); };
  /** What is at the centre of something is itself: no other window covers it. */
  const onTop = async selector => { await wait(300); assert.ok(await evaluate(`(()=>{const e=document.querySelector(${q(selector)}),r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`), `COVERED ${selector}`); };
  const shot = async name => { if (!shots) return; await wait(350); await fs.mkdir(shots, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png" }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const into = (selector, block = "start") => evaluate(`document.querySelector(${q(selector)}).scrollIntoView({block:${q(block)}})`);
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>1&&(r.right>innerWidth+1||r.left<-1)&&!e.closest('.sr-only')}).slice(0,3).map(e=>e.outerHTML.slice(0,160))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" | ")}`); };
  const api = async (method, url, body) => { const answer = await evaluate(`fetch('/api/backend${url}',{method:'${method}',headers:{'Content-Type':'application/json'}${body ? `,body:${q(JSON.stringify(body))}` : ""}}).then(async r=>({status:r.status,body:await r.json()}))`); assert.equal(answer.status, 200, `${url} ${JSON.stringify(answer.body)}`); return answer.body.result; };
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() }), step = async (order, name, body = {}) => (await api("POST", `/service-orders/${order.id}/${name}`, { ...op(), expectedVersion: order.version, ...body })).order;
  const current = () => evaluate("document.querySelector('[data-service-order]')?.dataset.status"), status = async value => poll(async () => await current() === value, 20000, value);
  const stored = code => db.serviceOrder.findFirstOrThrow({ where: { ownerId: owner.id, number: Number(code.slice(3)) } });
  /** The link of WhatsApp: its number and a text without anything that is not for the customer. */
  const whatsapp = async (name, phone) => {
    await poll(() => has("[data-service-whatsapp]"), 20000, "wa.me"); const url = new URL(await evaluate("document.querySelector('[data-service-whatsapp]').href")), message = url.searchParams.get("text").replace(/[  ]/g, " ");
    assert.equal(url.origin + url.pathname, `https://wa.me/${phone}`); messages[name] = message;
    for (const secret of [IMEI, IMEI.slice(0, 8), SERIAL, PASSWORD, "contraseña", "patrón", "Nota interna", "Flex de carga", "22.000", "anancia"]) assert.ok(!message.includes(secret), `${name}: ${secret}\n${message}`);
    return message;
  };
  const focusable = () => evaluate("(()=>{const d=[...document.querySelectorAll('[role=dialog]')].at(-1)??document;return [...d.querySelectorAll('button,input,textarea,a[href],select')].filter(e=>e.offsetParent&&!(e.textContent.trim()||e.getAttribute('aria-label')||e.labels?.length)).map(e=>e.outerHTML.slice(0,140))})()");

  await db.user.update({ where: { id: owner.id }, data: { name: "Dueña Prueba" } });
  await db.businessProfile.create({ data: { ownerId: owner.id, businessName: "Celulares Prueba", country: "CO", phone: "6010000000", address: "Calle 1 # 2-3, Local 4", nit: "900000000-0", whatsappPhone: "+573000000000" } });
  await db.serviceSettings.create({ data: { ownerId: owner.id, printedTerms: "La garantía cubre el repuesto, no golpes ni humedad." } });
  const pay = method => press(`button[aria-label="Agregar pago: ${method}"]`);
  /** The PDF behind «Ver informe», read in the page: nothing is downloaded. */
  const report = async (name, stage) => {
    await poll(() => has("[data-report-ready]"), 30000, name); assert.ok(await has(`[data-service-report=${stage}]`), stage);
    const bytes = Buffer.from(await evaluate("fetch(document.querySelector('[data-report-view]').href).then(r=>r.arrayBuffer()).then(b=>{let s='';for(const x of new Uint8Array(b))s+=String.fromCharCode(x);return btoa(s)})"), "base64"); assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    if (shots) { await fs.mkdir(shots, { recursive: true }); await fs.writeFile(path.join(shots, `${name}.pdf`), bytes); }
    const printed = extractPdfText(bytes).replace(/\s+/g, " "); for (const secret of [PASSWORD, "contraseña", "Nota interna", "repuesto original subió", "22.000"]) assert.ok(!printed.includes(secret), `${name}: ${secret}`); return printed;
  };
  const says = (printed, ...values) => { for (const value of values) assert.ok(printed.includes(value), `${value}\n${printed}`); }, pending = printed => (printed.match(/Pendiente/g) ?? []).length;
  await api("POST", "/inventory/products/quick", { ...op(), product: { name: "Flex de carga", internalUse: true }, variants: [{ sku: "FLX", price: "0", cost: "22000", initialStock: 3 }] }); const flex = (await db.inventoryItem.findFirstOrThrow({ where: { userId: owner.id, sku: "FLX" } })).id;

  // 1. Received with an estimate, at 1440.
  await go("/dashboard/servicio", "document.querySelector('[data-open-receive]')"); await press("[data-open-receive]"); await poll(() => has("#receive-estimate")); await type("#receive-customer-q", "Laura Ejemplo"); await option("[data-customer-create]"); await type("#receive-customer-phone", "3000004521");
  await type("#receive-model", "Samsung A54"); await option("[data-model-option=create]"); await poll(() => evaluate("[...document.querySelectorAll('[data-service-form] button')].some(b=>b.textContent.trim()==='Crear')")); await evaluate("[...document.querySelectorAll('[data-service-form] button')].find(b=>b.textContent.trim()==='Crear').click()");
  await type("#receive-color", "Negro"); await type("#receive-imei", IMEI); await type("#receive-serial", SERIAL); await press("[data-accessory=CASE]"); await type("#receive-fault", "No carga, el pin está flojo"); await press("[data-check-all]"); await press("[data-check=charging-FAIL]"); await press("[data-unlock-kind=TEXT]"); await type("#receive-unlock", PASSWORD); await type("#receive-notes", "Nota interna del taller"); await type("#receive-advance-amount", "40000");
  await type("#receive-estimate-note", "depende de si la placa está bien"); await press("[data-service-submit]"); await see(/Escribe el valor, o borra la nota/, "[role=dialog]"); assert.equal(await db.serviceOrder.count(), 0); await type("#receive-estimate", "180000"); await into("#receive-estimate", "center"); await fits("receive 1440"); await shot("1440-recibir-estimado");
  await press("[data-service-submit]"); await poll(() => has("[data-service-report]"), 30000, "report"); const first = await report("1-recepcion", "RECEIVED"); await onTop("[data-report-print]"); await fits("report 1440"); await shot("1440-informe-recepcion");
  says(first, "Orden de servicio OS-0001", "Laura Ejemplo", IMEI, SERIAL, "Forro", "No carga, el pin", "$ 180.000", "Valor estimado: puede cambiar tras la revisión.", "depende de si la placa está bien", "$ 40.000", "La garantía cubre", "90 días", "Firma del cliente al dejar"); assert.equal(pending(first), 2);
  assert.match(await whatsapp("recibido", "573000004521"), /Valor estimado: \$ 180\.000\. Puede cambiar tras la revisión\./); assert.equal(await db.sale.count(), 0);
  // The buttons: a tab, the printer, the file and, where the browser can, sharing it.
  await evaluate("(()=>{window.opened=[];window.open=url=>{window.opened.push(url);return null};Object.defineProperty(navigator,'pdfViewerEnabled',{value:false,configurable:true})})()"); await press("[data-report-print]"); assert.deepEqual(await evaluate("[window.opened.length,window.opened[0]===document.querySelector('[data-report-view]').href]"), [1, true]);
  await evaluate("Object.defineProperty(navigator,'pdfViewerEnabled',{value:true,configurable:true})"); await press("[data-report-print]"); await poll(() => evaluate("document.querySelector('[data-report-frame]')?.src.startsWith('blob:')")); assert.equal(await evaluate("window.opened.length"), 1);
  const downloads = path.join(folder, "descargas"); await fs.mkdir(downloads); await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }); await press("[data-report-download]"); await poll(async () => (await fs.stat(path.join(downloads, "orden-OS-0001.pdf"))).size > 1000, 30000, "PDF"); await command("Browser.setDownloadBehavior", { behavior: "deny" });
  await press("[data-report-close]"); await status("RECEIVED"); await see(/Valor estimado\s*\$ 180\.000[\s\S]*depende de si la placa/, "[data-service-estimate]"); await see(/Est\. \$ 180\.000/, "[data-row-total]"); await see(/^—$/, "[data-customer-pays]"); await fits("detail 1440"); await shot("1440-lista-con-estimado");
  passed.push("recibir con valor estimado a 1440 px: sale en la tarjeta, en el detalle, en el mensaje y en el informe de la recepción; no crea deuda ni venta; ver, imprimir y descargar");

  // 2. Changed on the phone: the reason is asked, and it stays in the history with its author.
  const id = (await stored("OS-0001")).id, read = async () => (await api("GET", `/service-orders/${id}`)).order;
  await viewport(375, 812); await go(`/dashboard/servicio?orden=${id}`, "document.querySelector('[data-open-estimate]')"); await into("[data-service-estimate]", "center"); await fits("estimate 375"); await shot("375-detalle-estimado"); await press("[data-open-estimate]"); await poll(() => has("#order-estimate")); assert.ok(await evaluate("document.querySelector('[data-order-submit]').disabled"), "nothing changed yet");
  await type("#order-estimate", "200000"); await press("[data-order-submit]"); await see(/Escribe por qué cambia/, "[data-order-form]"); assert.equal(await db.serviceOrderEstimate.count(), 1); await type("#order-reason", "El repuesto original subió"); await fits("change 375"); assert.deepEqual(await focusable(), []); await shot("375-cambiar-estimado"); await press("[data-order-submit]"); await see(/\$ 200\.000[\s\S]*Antes \$ 180\.000/, "[data-service-estimate]");
  const history = await evaluate("document.querySelector('[data-order-history]').textContent"); assert.match(history.replace(/[\u00a0\u202f]/g, " "), /Cambió el valor estimado de \$ 180\.000 a \$ 200\.000.*Dueña Prueba · El repuesto original subió.*Anotó el valor estimado: \$ 180\.000.*Recibió la orden/); await evaluate("document.querySelector('[data-order-history]').closest('details').open=true"); await into("[data-order-history]", "center"); await shot("375-historial");
  await viewport(1440); let order = await step(await read(), "diagnose"); await go(`/dashboard/servicio?orden=${id}`, "document.querySelector('[data-open-report]')"); await press("[data-open-report]"); await poll(() => has("[data-report-ready]")); assert.match(await whatsapp("en-diagnostico", "573000004521"), /Así va tu Samsung A54 \(orden OS-0001\): en diagnóstico\.\nValor estimado: \$ 200\.000/); await press("[data-report-close]");
  passed.push("cambiar el estimado a 375 px: sin motivo no se guarda; queda en el historial con quién y por qué; el informe se puede pedir en cualquier etapa");

  // 3. Repaired: the second stage of the report, shared from the phone.
  for (const [name, body] of [["quote", { repairPrice: "230000", workDescription: "Cambio del pin de carga y limpieza de la placa" }], ["approve", { method: "WHATSAPP" }], ["start"], ["parts", { itemId: flex, quantity: 1 }], ["ready"]]) order = await step(order, name, body);
  await viewport(375, 812); await go(`/dashboard/servicio?orden=${id}`, "document.querySelector('[data-open-report]')"); await evaluate("(()=>{window.shared=[];navigator.canShare=data=>Boolean(data?.files?.length);navigator.share=async data=>{window.shared.push([data.files[0].name,data.files[0].type,data.files[0].size>1000])}})()"); await press("[data-open-report]");
  const second = await report("2-trabajo", "READY"); says(second, "Cambio del pin de carga", "Flex de carga", "Valor final", "$ 230.000", "(antes $ 180.000)", "Se define al entregar"); assert.equal(pending(second), 1); await press("[data-report-share]"); assert.deepEqual(await evaluate("window.shared"), [["orden-OS-0001.pdf", "application/pdf", true]]); await fits("report 375"); await shot("375-informe-compartir"); await press("[data-report-close]");

  // 4. Delivered above the estimate.
  await press("[data-deliver]"); await see(/supera el estimado: \$ 230\.000 en lugar de \$ 200\.000/, "[data-estimate-approval]"); assert.equal(await evaluate("document.querySelector('#deliver-pickup').value"), "Laura Ejemplo"); assert.match(await whatsapp("nuevo-valor", "573000004521"), /El valor final de tu Samsung A54 \(orden OS-0001\) es \$ 230\.000\. Te habíamos estimado \$ 200\.000\.[\s\S]*¿Nos confirmas que lo apruebas\?/); await fits("deliver 375"); await into("[data-estimate-approval]"); await shot("375-entregar-aprobacion");
  await pay("Efectivo"); await see(/Completo/, "[data-payment-status]"); assert.ok(await evaluate("document.querySelector('[data-order-submit]').disabled"), "paid, but without the yes of the customer"); await press("[data-estimate-approved]"); await poll(async () => !(await evaluate("document.querySelector('[data-order-submit]').disabled"))); await press("[data-warranty-days='30']"); await type("#deliver-pickup", "Marta Ejemplo"); assert.deepEqual(await focusable(), []); await into("#deliver-pickup", "center"); await shot("375-entregar-quien-recoge"); await press("[data-order-submit]");
  const third = await report("3-entrega", "DELIVERED"); says(third, "Marta Ejemplo", "Pagado por completo", "El cliente aprobó este valor", "30 días, hasta el", "Efectivo", "$ 190.000", "$ 40.000", "Firma del cliente al recoger"); assert.equal(pending(third), 0); await fits("delivered 375"); await shot("375-informe-entrega"); await press("[data-report-close]"); await status("DELIVERED"); await see(/Lo recogió: Marta Ejemplo/, "[data-service-charge]");
  const sale = await db.sale.findFirstOrThrow({ where: { userId: owner.id } }); assert.deepEqual([await db.sale.count(), sale.total, sale.status], [1, 230000n, "DELIVERED"]); assert.match((await evaluate("document.querySelector('[data-order-history]').textContent")).replace(/[\u00a0\u202f]/g, " "), /El cliente aprobó el valor final de \$ 230\.000, mayor que el estimado/);
  passed.push("entregar a 375 px por más de lo estimado: pide la aprobación del cliente, con su mensaje listo, cobra lo de siempre y el informe sale completo con quién recogió");

  // 5. Below the estimate nothing is asked, and an order without one can get it later.
  const laura = await db.customer.findFirstOrThrow({ where: { ownerId: owner.id } }), receive = async (data = {}) => (await api("POST", "/service-orders", { ...op(), type: "REPAIR", customerId: laura.id, device: { brandName: "Samsung", modelName: "A54" }, reportedFault: "No enciende", ...data })).order;
  let cheap = await receive({ estimate: { amount: "90000" } }); for (const [name, body] of [["diagnose"], ["quote", { repairPrice: "80000" }], ["approve", { method: "CALL" }], ["start"], ["ready"]]) cheap = await step(cheap, name, body);
  await viewport(1440); await go(`/dashboard/servicio?orden=${cheap.id}`, "document.querySelector('[data-deliver]')"); await see(/\$ 80\.000[\s\S]*Estimado \$ 90\.000/, "[data-row-total]"); await press("[data-deliver]"); await poll(() => has("#deliver-pickup")); assert.ok(!(await has("[data-estimate-approval]"))); await pay("Efectivo"); await shot("1440-entregar-menor"); await press("[data-order-submit]"); await poll(() => has("[data-service-report=DELIVERED]"), 30000, "cheap"); await press("[data-report-close]");
  const none = await receive(); await go(`/dashboard/servicio?orden=${none.id}`, "document.querySelector('[data-service-estimate=none]')"); await press("[data-open-estimate]"); await poll(() => has("#order-estimate")); assert.ok(!(await has("#order-reason"))); await press("[data-order-submit]"); await see(/Escribe el valor estimado/, "[data-order-form]"); await type("#order-estimate", "70000"); await shot("1440-agregar-estimado"); await press("[data-order-submit]"); await see(/\$ 70\.000/, "[data-service-estimate]");
  passed.push("con un valor final menor no pide nada; una orden sin estimado lo recibe después, sin motivo la primera vez");

  // 6. The panel can arrive before its API: nothing that the API of before refuses is shown nor sent.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.sent=[];window.fetch=async(input,init)=>{const url=String(input?.url??input);if(init?.method==='POST'&&typeof init.body==='string')window.sent.push([url,Object.keys(JSON.parse(init.body))]);if(url.endsWith('/report'))return new Response(JSON.stringify({error:'ROUTE_NOT_FOUND',message:'x'}),{status:404,headers:{'Content-Type':'application/json'}});const reply=await real(input,init);if(!/service-(settings|orders)/.test(url)||!reply.ok)return reply;const body=await reply.json();delete body.result?.estimates;for(const row of [body.result?.order,...(body.result?.orders??[])])if(row){delete row.estimate;delete row.estimates;delete row.pickupName}return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}})}})()" });
  let old = await receive(); for (const [name, body] of [["diagnose"], ["quote", { repairPrice: "50000" }], ["approve", { method: "CALL" }], ["start"], ["ready"]]) old = await step(old, name, body);
  await go("/dashboard/servicio", "document.querySelector('[data-open-receive]')"); await press("[data-open-receive]"); await poll(() => has("#receive-diagnostic")); await wait(500); assert.ok(!(await has("#receive-estimate")));
  await go(`/dashboard/servicio?orden=${old.id}`, "document.querySelector('[data-deliver]')"); assert.ok(!(await has("[data-service-estimate]"))); await press("[data-deliver]"); await pay("Efectivo"); assert.ok(!(await has("#deliver-pickup"))); await press("[data-order-submit]"); await see(/Esto se está publicando/, "[data-service-report]"); assert.ok(await has("[data-report-retry]")); await shot("1440-api-anterior");
  const [, keys] = await evaluate("window.sent.find(([url])=>url.endsWith('/deliver'))"); assert.ok(!keys.includes("pickupName") && !keys.includes("confirmFinalValue"), keys.join()); await press("[data-report-close]"); await status("DELIVERED");
  passed.push("con la API anterior no aparece ni se envía nada nuevo, y el informe avisa que se está publicando");
  if (shots) await fs.writeFile(path.join(shots, "mensajes-whatsapp.txt"), Object.entries(messages).map(([name, message]) => `== ${name} ==\n${message}\n`).join("\n"));
  assert.deepEqual(errors, []);
}, { r2: true, apiEnv }).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
process.exit(0);
