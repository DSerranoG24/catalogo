import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack, phonePhoto } from "./light-photos-stack.mjs";

// F4-4 (docs/service-contract.md, 20), in Chrome with the real panel, API, PostgreSQL and a simulated R2: `npm run test:service-browser`, with the URL of the
// local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api). SERVICE_SHOTS=<folder> keeps the captures, the PDF and the messages.
const shots = process.env.SERVICE_SHOTS, passed = [], messages = {};
const IMEI = "356938035643809", SERIAL = "R58XTEST77", PASSWORD = "Clave-Única-77", PATTERN = "1236", TERMS = "El diagnóstico se cobra aunque no se haga la reparación.\nHaz copia de tus datos antes de dejar el equipo.";
const apiEnv = { SERVICE_SECRET_KEYS: `k1:${Buffer.alloc(32, 7).toString("base64")}` };

await lightPhotosStack(async ({ db, owner, cloud, folder, evaluate, poll, wait, viewport, go, setFile, command, errors, requireApi }) => {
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
    for (const secret of [IMEI, IMEI.slice(0, 8), SERIAL, PASSWORD, "contraseña", "patrón", "Nota interna", "Pantalla Samsung", "90.000", "anancia"]) assert.ok(!message.includes(secret), `${name}: ${secret}\n${message}`);
    return message;
  };
  const focusable = () => evaluate("(()=>{const d=[...document.querySelectorAll('[role=dialog]')].at(-1)??document;return [...d.querySelectorAll('button,input,textarea,a[href],select')].filter(e=>e.offsetParent&&!(e.textContent.trim()||e.getAttribute('aria-label')||e.labels?.length)).map(e=>e.outerHTML.slice(0,140))})()");

  // What the account already had: its business, a customer, models and two parts.
  await go("/dashboard/cuenta/negocio", "document.querySelector('[data-business-form]')");
  await db.businessProfile.create({ data: { ownerId: owner.id, businessName: "Celulares Prueba", country: "CO", phone: "6010000000", address: "Calle 1 # 2-3, Local 4", nit: "900000000-0", whatsappPhone: "+573000000000" } });
  const part = async (name, sku, cost, model) => (await api("POST", "/inventory/products/quick", { ...op(), product: { name, internalUse: true }, variants: [{ sku, attributes: [{ name: "Modelo", value: model }], price: "0", cost, initialStock: 3, compatibleModels: [{ brandName: "Samsung", modelName: model.replace("Samsung ", "") }] }] }));
  await part("Pantalla Samsung", "PAN-A54", "90000", "Samsung A54"); await part("Flex de carga", "FLX-A54", "25000", "Samsung A54");

  // 1. Ajustes → Servicio técnico: the terms and the days.
  await go("/dashboard/cuenta/servicio", "document.querySelector('[data-service-settings]')"); assert.deepEqual(await evaluate("[document.querySelector('#service-reminderDays').value,document.querySelector('#service-abandonDays').value]"), ["15", "90"]);
  await type("#service-terms", TERMS); await type("#service-abandonDays", "10"); await press("[data-service-settings] button[type=submit]"); await see(/El recordatorio va antes del abandono/); await type("#service-abandonDays", "60"); await press("[data-service-settings] button[type=submit]"); await see(/Ajustes guardados/); await fits("settings 1440"); await shot("1440-ajustes");
  assert.deepEqual(await db.serviceSettings.findUniqueOrThrow({ where: { ownerId: owner.id }, select: { printedTerms: true, reminderDays: true, abandonDays: true } }), { printedTerms: TERMS, reminderDays: 15, abandonDays: 60 });
  await viewport(375, 812); await go("/dashboard/cuenta/servicio", "document.querySelector('[data-service-settings]')"); await fits("settings 375"); await shot("375-ajustes");
  passed.push("Ajustes → Servicio técnico: condiciones y días, con 15 y 90 por defecto y un recordatorio siempre anterior al abandono");

  // 2. Reception from beginning to end on the phone: new customer, new model, check, pattern with the finger and two photos.
  await go("/dashboard/servicio", "document.querySelector('[data-service-empty]')"); await fits("empty 375"); await shot("375-vacio");
  await press("[data-open-receive]"); await poll(() => has("[data-service-form=receive]")); await fits("receive 375"); await shot("375-recibir-1");
  await press("[data-service-submit]"); await see(/Elige un cliente o crea uno nuevo/, "[role=dialog]"); await see(/Busca el modelo del equipo/, "[role=dialog]"); assert.equal(await db.serviceOrder.count(), 0);
  await type("#receive-customer-q", "Laura Ejemplo"); await option("[data-customer-create]"); await poll(() => has("#receive-customer-phone")); assert.equal(await evaluate("document.querySelector('#receive-customer-name').value"), "Laura Ejemplo"); await type("#receive-customer-phone", "300 000 4521");
  await type("#receive-model", "Motorola Moto G84"); await option("[data-model-option=create]"); await poll(() => evaluate("[...document.querySelectorAll('[data-service-form] button')].some(b=>b.textContent.trim()==='Crear')")); await evaluate("[...document.querySelectorAll('[data-service-form] button')].find(b=>b.textContent.trim()==='Crear').click()"); await see(/Modelo nuevo: se crea al guardar/, "[role=dialog]");
  await type("#receive-color", "Negro"); await type("#receive-imei", IMEI); await type("#receive-serial", SERIAL); await press("[data-accessory=CASE]"); await press("[data-accessory=SIM]"); await type("#receive-accessories-note", "Forro azul"); await shot("375-recibir-2");
  await type("#receive-fault", `No carga, el pin está flojo. IMEI ${IMEI}`); await press("[data-check-all]"); await press("[data-check=charging-FAIL]"); await press("[data-check=scratches-FAIL]"); await press("[data-check=signal-NOT_TESTED]"); await into("[data-check-all]"); await fits("check 375"); await shot("375-recibir-estado");
  await press("[data-unlock-kind=PATTERN]"); await poll(() => has("[data-pattern=edit]")); await into("[data-pattern=edit]", "center"); await wait(200);
  const dots = await evaluate("[1,2,3,6].map(n=>{const r=document.querySelector(`[data-point=\"${n}\"]`).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})");
  await command("Emulation.setTouchEmulationEnabled", { enabled: true }); await command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [dots[0]] });
  for (let index = 1; index < dots.length; index++) for (let part = 1; part <= 4; part++) await command("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: dots[index - 1].x + (dots[index].x - dots[index - 1].x) * part / 4, y: dots[index - 1].y + (dots[index].y - dots[index - 1].y) * part / 4 }] });
  await command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await command("Emulation.setTouchEmulationEnabled", { enabled: false }); await see(/4 puntos/, "[role=dialog]"); await shot("375-recibir-patron");
  const files = []; for (const hue of [210, 20]) { const at = path.join(folder, `foto-${hue}.jpg`); await fs.writeFile(at, await phonePhoto(hue)); files.push(at); }
  assert.equal(await evaluate("document.querySelector('#receive-photo-camera').getAttribute('capture')"), "environment"); await setFile("#receive-photo-camera", [files[0]]); await poll(() => evaluate("document.querySelectorAll('[data-photo-pending]').length===1"), 30000, "photo 1"); await setFile("#receive-photo-files", [files[1]]); await poll(() => evaluate("document.querySelectorAll('[data-photo-pending]').length===2"), 30000, "photo 2"); await into("[data-photo-pending]", "center"); await shot("375-recibir-fotos");
  await type("#receive-diagnostic", "30000"); await type("#receive-notes", "Nota interna del taller");
  // Closing asks before losing it.
  await evaluate("document.querySelector('[role=dialog] button[aria-label=Cerrar]').click()"); await poll(() => has("[data-leave]")); await evaluate("[...document.querySelectorAll('[data-leave] button')][0].click()"); await poll(async () => !(await has("[data-leave]")));
  await press("[data-service-submit]"); await poll(() => has("[data-service-receipt]"), 60000, "receipt"); assert.ok(!(await has("[data-photo-retry]"))); await onTop("[data-receipt-pdf]"); await fits("receipt 375"); await shot("375-comprobante");
  const first = await db.serviceOrder.findFirstOrThrow({ where: { ownerId: owner.id }, include: { photos: true } });
  assert.deepEqual([first.number, first.deviceBrandLabel, first.deviceModelLabel, first.customerNameSnapshot, first.diagnosticPrice, first.photos.length, first.abandonDays], [1, "Motorola", "Moto G84", "Laura Ejemplo", 30000n, 2, 60]);
  assert.deepEqual(first.intakeChecklist, { powersOn: "OK", screen: "OK", touch: "OK", cameras: "OK", buttons: "OK", charging: "FAIL", audio: "OK", signal: "NOT_TESTED", scratches: "FAIL", moisture: "OK" });
  assert.ok(first.photos.every(photo => photo.storagePath.startsWith(`${owner.id}/service/${first.id}/`)) && cloud, "only in the private bucket");
  passed.push("recibir en el celular: cliente nuevo, modelo nuevo, revisión, patrón con el dedo y 2 fotos en una sola orden");

  // 3. The receipt: PDF and message.
  const downloads = path.join(folder, "descargas"); await fs.mkdir(downloads); await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  const download = async name => { await press("[data-receipt-pdf]"); const at = path.join(downloads, name); await poll(async () => (await fs.stat(at)).size > 1000, 30000, name); return fs.readFile(at); };
  const pdf = await download("recibido-OS-0001.pdf"), printed = extractPdfText(pdf); if (shots) await fs.writeFile(path.join(shots, "recibido-OS-0001.pdf"), pdf);
  for (const value of ["OS-0001", "Celulares Prueba", "900000000-0", "Laura Ejemplo", "Motorola Moto G84", IMEI, "Forro, SIM (Forro azul)", "No carga, el pin", "30.000", "Haz copia de tus datos", "60 días para"]) assert.ok(printed.includes(value), `${value}\n${printed}`);
  for (const value of [PATTERN, "contraseña", "patrón", "Nota interna", "v1.k1"]) assert.ok(!printed.toLowerCase().includes(value.toLowerCase()), `PDF: ${value}`);
  assert.match(await whatsapp("recibido", "573000004521"), /orden OS-0001[\s\S]*No carga, el pin está flojo\. IMEI \(número oculto\)[\s\S]*Condiciones: El diagnóstico se cobra[\s\S]*60 días/);
  await press("[data-receipt-close]"); await poll(() => has("[data-service-order=OS-0001]"), 20000, "order"); await poll(() => evaluate("document.querySelector('[data-service-photos]')?.dataset.servicePhotos==='2'")); await fits("order 375"); await shot("375-detalle"); await into("[data-service-price]", "center"); await shot("375-detalle-precio");
  passed.push("comprobante: PDF con negocio, equipo, estado y condiciones, sin la contraseña ni las notas; WhatsApp sin IMEI ni patrón");

  // 4. The password: shown with its warning, hidden again and deleted; the history says who saw it.
  await press("[data-open-unlock-view]"); await see(/queda registrado quién y cuándo/, "[role=dialog]:last-of-type"); await press("[data-unlock-view]"); await poll(() => has("[data-unlock-value]")); await see(/Empieza en el punto 1: arriba a la izquierda, arriba en el centro, arriba a la derecha, en medio a la derecha/); await shot("375-ver-patron");
  const seen = await db.serviceOrderEvent.findFirstOrThrow({ where: { orderId: first.id, action: "UNLOCK_VIEWED" } }); assert.equal(seen.actorId, owner.id);
  assert.ok(!(await evaluate("JSON.stringify({...localStorage,...sessionStorage})+location.href")).includes(PATTERN)); await evaluate("[...document.querySelectorAll('[role=dialog]')].at(-1).querySelector('button[aria-label=Cerrar]').click()"); await poll(async () => !(await has("[data-unlock-value]")));
  await poll(async () => /Vio la contraseña/.test(await evaluate("document.querySelector('[data-order-history]').textContent")), 20000, "history");
  await press("[data-open-unlock-delete]"); await press("[data-order-submit]"); await poll(() => has("[data-unlock-state=none]")); assert.equal((await stored("OS-0001")).unlockSecret, null);
  passed.push("la contraseña se ve solo al pedirla, deja su registro y se borra del todo");

  // 5. Desktop: the rest of the orders of the design, and the whole path of one of them.
  await viewport(1440); await go("/dashboard/servicio", "document.querySelector('[data-service-row]')");
  const customer = (fullName, phone) => ({ customer: { fullName, phone } }), model = (brandName, modelName) => ({ brandName, modelName }), repair = async (who, device, reportedFault, extra = {}) => (await api("POST", "/service-orders", { ...op(), type: "REPAIR", ...who, device, reportedFault, ...extra })).order;
  let a = await repair(customer("Pedro Ejemplo", "3170008841"), model("Apple", "iPhone 8"), "Cámara"); for (const [name, body] of [["diagnose"], ["quote", { repairPrice: "120000" }], ["approve", { method: "CALL" }], ["start"], ["ready"]]) a = await step(a, name, body);
  await db.$transaction([db.$executeRaw`SET LOCAL session_replication_role = replica`, db.$executeRaw`UPDATE service_orders SET "createdAt" = "createdAt" - interval '93 days', "readyAt" = (now() AT TIME ZONE 'UTC') - interval '91 days' WHERE id = ${a.id}`]);
  let b = await repair(customer("Carlos Ramos", "3110000932"), model("Apple", "iPhone 12"), "Pantalla rota"); for (const [name, body] of [["diagnose"], ["quote", { repairPrice: "280000" }], ["approve", { method: "IN_PERSON" }], ["start"]]) b = await step(b, name, body);
  await step(await repair(customer("Andrea Prieto", "3200007710"), model("Xiaomi", "Redmi Note 13"), "Se reinicia solo", { diagnosticPrice: "30000" }), "diagnose");

  // Quick service, without customer.
  await press("[data-open-quick]"); await poll(() => has("[data-service-form=quick]")); await press("[data-service-submit]"); await see(/Escribe el precio del servicio/, "[role=dialog]"); await type("#quick-work", "Quitar cuenta de Google"); await type("#quick-price", "60000"); await type("#quick-model", "Huawei Y9"); await option("[data-model-option=create]"); await evaluate("[...document.querySelectorAll('[data-service-form] button')].find(b=>b.textContent.trim()==='Crear')?.click()"); await see(/Huawei Y9/, "[data-model-chosen]"); await shot("1440-servicio-rapido");
  await press("[data-service-submit]"); await poll(() => has("[data-service-order]"), 20000, "quick"); await see(/Servicio rápido/, "[data-service-order]"); await see(/\$ 60\.000/, "[data-customer-pays]"); assert.ok(!(await has("[data-open-receipt]"))); await press("[data-open-step=ready]"); await press("[data-order-submit]"); await status("READY"); await see(/Llega pronto/, "[data-order-actions]"); assert.ok(await evaluate("document.querySelector('[data-deliver]').disabled"));
  await shot("1440-rapido-listo"); passed.push("servicio rápido con su precio, sin cliente; «Entregar» queda desactivado");

  // The customer and the model that already exist, with a password typed.
  await press("[data-open-receive]"); await poll(() => has("[data-service-form=receive]")); await type("#receive-customer-q", "Laura"); await option("[data-customer-option]"); await type("#receive-model", "A54"); await poll(() => evaluate("document.querySelector('[data-model-options]')?.innerText.includes('Samsung A54')")); await option("[data-model-option]:not([data-model-option=create])");
  await type("#receive-color", "Negro"); await type("#receive-imei", IMEI); await type("#receive-fault", "No carga, pin flojo"); await press("[data-check-all]"); await press("[data-check=charging-FAIL]"); await press("[data-unlock-kind=TEXT]"); await type("#receive-unlock", PASSWORD); await type("#receive-diagnostic", "30000"); await evaluate("document.querySelector('[role=dialog]').scrollTo(0,0)"); await shot("1440-recibir-1"); await into("[data-unlock-kind=TEXT]", "center"); await shot("1440-recibir-2"); assert.deepEqual(await focusable(), [], "every control has a name");
  await press("[data-service-submit]"); await poll(() => has("[data-service-receipt]"), 30000, "receipt 1440"); await onTop("[data-receipt-pdf]"); await shot("1440-comprobante"); await press("[data-receipt-close]"); await status("RECEIVED");
  const code = await evaluate("document.querySelector('[data-service-order]').dataset.serviceOrder"), id = (await stored(code)).id; assert.equal(await db.customer.count({ where: { ownerId: owner.id, fullName: "Laura Ejemplo" } }), 1, "the customer is not repeated");

  await press("[data-open-step=diagnose]"); await press("[data-order-submit]"); await status("DIAGNOSING"); await type("#order-log", "Pin de carga con sulfato, se cambia el flex."); await press("[data-note-add]"); await see(/Pin de carga con sulfato/, "[data-service-log]"); await press("[data-note-kind=CUSTOMER]"); await type("#order-log", "Se revisó: falla en el pin de carga."); await press("[data-note-add]"); await poll(() => has("[data-note=CUSTOMER]"));
  await press("[data-open-step=quote]"); await type("#order-repair", "100000"); await type("#order-work", "Pin de carga sulfatado: se cambia el flex"); await shot("1440-presupuestar"); await press("[data-order-submit]"); await status("QUOTED"); await see(/\$ 100\.000/, "[data-customer-pays]"); await see(/El diagnóstico se descuenta/, "[data-service-price]");
  await press("[data-open-message]"); assert.match(await whatsapp("presupuesto", "573000004521"), /Pin de carga sulfatado[\s\S]*pagas en total \$ 100\.000; el diagnóstico \(\$ 30\.000\) ya va incluido[\s\S]*¿Nos confirmas/); await shot("1440-enviar-presupuesto"); await evaluate("[...document.querySelectorAll('[role=dialog]')].at(-1).querySelector('button[aria-label=Cerrar]').click()");
  passed.push("diagnosticar, presupuestar y enviar por WhatsApp con el total de la API");

  // A part is added, and the view of the design.
  await press("[data-open-part]"); await poll(() => evaluate("document.querySelectorAll('[data-part-option]').length===2"), 20000, "options"); await see(/Sirve para este equipo/, "[role=dialog]"); await evaluate("[...document.querySelectorAll('[data-part-option]')].find(b=>b.innerText.includes('Flex')).click()"); await shot("1440-agregar-repuesto"); await press("[data-order-submit]"); await see(/Ganancia provisional\s*\$ 75\.000/, "[data-service-parts]");
  const stock = async sku => (await db.inventoryItem.findFirstOrThrow({ where: { userId: owner.id, sku } })).stock; assert.equal(await stock("FLX-A54"), 2);
  await evaluate("document.querySelector('[data-service-panel]').scrollTo(0,0)"); await evaluate("scrollTo(0,0)"); await fits("1440"); assert.ok(await evaluate("(()=>{const top=e=>e.getBoundingClientRect(),h=top(document.querySelector('h1').closest('div')),q=top(document.querySelector('[data-open-quick]')),r=top(document.querySelector('[data-open-receive]'));return q.top===r.top&&q.top<h.bottom&&q.bottom>h.top&&document.querySelector('h1').offsetHeight<45})()"), "the buttons stay on the line of the title with an order open"); await shot("1440-lista-y-detalle"); await evaluate("document.querySelector('[data-service-panel]').scrollTo(0,99999)"); await shot("1440-detalle-abajo");
  await press("[data-open-step=approve]"); await press("[data-approval=WHATSAPP]"); await shot("1440-aprobar"); await press("[data-order-submit]"); await status("APPROVED"); await see(/Aprobado por WhatsApp/, "[data-service-price]"); await press("[data-open-step=start]"); await press("[data-order-submit]"); await status("IN_REPAIR");
  await press("[data-part-return]"); await press("[data-order-submit]"); await poll(() => has("[data-order-part=RETURNED]")); assert.equal(await stock("FLX-A54"), 3); await see(/Ganancia provisional\s*\$ 100\.000/, "[data-service-parts]");

  // Correct the reception, and a version that changed somewhere else.
  await press("[data-open-intake]"); assert.ok(await evaluate("document.querySelector('[data-order-submit]').disabled"), "nothing to correct yet"); await type("#intake-color", "Azul"); await press("[data-check=charging-OK]"); await shot("1440-corregir-recepcion"); await press("[data-order-submit]"); await see(/Samsung A54 · Azul/, "[data-service-order]"); assert.match(await evaluate("document.querySelector('[data-order-history]').textContent"), /Corrigió el color, el estado físico/);
  await press("[data-open-price]"); await step(await api("GET", `/service-orders/${id}`).then(value => value.order), "price", { repairPrice: "95000" }); await type("#order-repair", "90000"); await press("[data-order-submit]"); await see(/La orden cambió en otra parte/, "[role=dialog]"); assert.ok(!/SERVICE_/.test(await text())); await shot("1440-version-cambiada"); await press("[data-service-reload]"); await see(/\$ 95\.000/, "[data-customer-pays]"); assert.ok(!(await has("[data-order-form]")));
  await press("[data-open-step=ready]"); await press("[data-order-submit]"); await status("READY"); await press("[data-open-message]"); assert.match(await whatsapp("listo", "573000004521"), /está reparado y listo para recoger\.[\s\S]*Total a pagar: \$ 95\.000\.[\s\S]*Calle 1 # 2-3/); await shot("1440-avisar-listo"); await evaluate("[...document.querySelectorAll('[role=dialog]')].at(-1).querySelector('button[aria-label=Cerrar]').click()");
  passed.push("aprobar, agregar y devolver un repuesto, corregir la recepción, aviso de versión cambiada y marcar listo");

  // 6. Cancel with two parts: one goes back and the other stays installed.
  let c = await repair(customer("Jorge Torres", "3150002290"), model("Samsung", "A54"), "Placa mojada", { unlock: { kind: "PASSWORD", value: PASSWORD } }); c = await step(c, "diagnose"); const items = await db.inventoryItem.findMany({ where: { userId: owner.id } });
  for (const item of items) c = await step(c, "parts", { itemId: item.id, quantity: 1 });
  await go(`/dashboard/servicio?orden=${c.id}`, "document.querySelector('[data-open-cancel]')"); await press("[data-open-cancel]"); await poll(() => has("[data-parts-decision]")); await type("#order-reason", "El cliente se arrepintió"); assert.ok(await evaluate("document.querySelector('[data-order-submit]').disabled"), "every part has to be decided");
  await evaluate("(()=>{for(const row of document.querySelectorAll('[data-part-decision]'))row.querySelector(row.innerText.includes('Flex')?'[data-decision=RETURN]':'[data-decision=INSTALLED]').click()})()"); await shot("1440-cancelar-repuestos"); await press("[data-order-submit]"); await status("CANCELLED"); assert.deepEqual([await stock("FLX-A54"), await stock("PAN-A54")], [3, 2]); assert.equal((await db.serviceOrder.findUniqueOrThrow({ where: { id: c.id } })).unlockSecret, null); await shot("1440-cancelada");
  passed.push("cancelar con repuestos: se decide uno por uno y solo vuelve el elegido");

  // 7. List: filters, search, cards and the phone.
  await go("/dashboard/servicio", "document.querySelectorAll('[data-service-row]').length===6"); await fits("list 1440"); await shot("1440-lista"); assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-service-figure]')].map(e=>e.dataset.serviceFigure)"), ["En taller", "Sin respuesta", "Listos para entregar"]); await see(/1 para abandono/); assert.ok(!/Ganancia del mes/.test(await text()));
  await press("[data-filter=abandono]"); await poll(() => evaluate("document.querySelectorAll('[data-service-row]').length===1")); await see(/Para abandono · 91 días/); await press("[data-filter=abiertas]"); for (const [value, rows] of [["3110000932", 1], [IMEI, 2], ["redmi", 1], ["OS-0002", 1], ["nadie", 0]]) { await type("#service-search", value); await poll(() => evaluate(`document.querySelectorAll('[data-service-row]').length===${rows}`), 20000, value); assert.ok(!(await evaluate("location.href")).includes(value), "what is searched is not in the link"); } await type("#service-search", "");
  assert.deepEqual(await focusable(), []);
  await viewport(375, 812); await go("/dashboard/servicio", "document.querySelectorAll('[data-service-row]').length===6"); await fits("list 375"); await shot("375-lista"); await into("[data-service-row]"); await shot("375-lista-filas"); await press("[data-open-quick]"); await fits("quick 375"); await shot("375-servicio-rapido");
  await go(`/dashboard/servicio?orden=${id}`, "document.querySelector('[data-service-order]')"); await fits("detail 375"); await shot("375-detalle-listo"); await press("[data-open-intake]"); await fits("intake 375"); await shot("375-corregir-recepcion");
  await go(`/dashboard/servicio?orden=${b.id}`, "document.querySelector('[data-open-part]')"); await press("[data-open-part]"); await poll(() => has("[data-part-empty]")); await type("#part-q", "flex"); await poll(() => has("[data-part-option]")); await fits("parts 375"); await shot("375-agregar-repuesto");
  passed.push("lista: cifras, filtros, búsqueda sin dejar rastro en el enlace, y todo a 375 px sin desbordes");

  // 8. Without the key of the server, the password is disabled and the rest works; an API before F4-4 has no PDF and it is said.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=async(input,init)=>{const url=String(input?.url??input);if(url.endsWith('/receipt'))return new Response(JSON.stringify({error:'ROUTE_NOT_FOUND',message:'x'}),{status:404,headers:{'Content-Type':'application/json'}});const reply=await real(input,init);if(!url.endsWith('/service-settings'))return reply;const body=await reply.json();body.result.unlockAvailable=false;return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}})}})()" });
  await go(`/dashboard/servicio?orden=${first.id}`, "document.querySelector('[data-open-receipt]')"); await press("[data-open-receipt]"); await onTop("[data-receipt-pdf]"); await press("[data-receipt-pdf]"); await see(/Esto se está publicando/, "[role=dialog]:last-of-type"); await go("/dashboard/servicio", "document.querySelector('[data-open-receive]')"); await press("[data-open-receive]"); await poll(() => has("[data-unlock-unavailable]")); await into("[data-unlock-unavailable]", "center"); await shot("375-sin-clave");
  passed.push("sin la clave del servidor la contraseña se desactiva con un aviso; con una API anterior el PDF lo explica");
  if (shots) await fs.writeFile(path.join(shots, "mensajes-whatsapp.txt"), Object.entries(messages).map(([name, message]) => `== ${name} ==\n${message}\n`).join("\n"));
  assert.deepEqual(errors, []);
}, { r2: true, apiEnv }).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
