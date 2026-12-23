import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// The IMEI of a voided purchase registered again (F2c-5b, docs/purchases-contract.md, 21), in Chrome with the real panel, API and PostgreSQL, at 1440
// and 375 px: `npm run test:release-imei-browser`, with the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in
// catalog-api). PURCHASES_SHOTS=<folder> keeps the captures (never Downloads: the stack refuses downloads).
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
  const post = async (url, body) => { const reply = await api("POST", url, { ...op(), ...body }); assert.ok(reply.status < 300, `${url} ${JSON.stringify(reply.body)}`); return reply.body.result?.result ?? reply.body.result; };
  const detail = id => go(`/dashboard/compras?compra=${id}`, `document.querySelector('[data-purchase-detail="${id}"]')`);
  const pickVariant = async (search, variantId) => { await type("#purchase-search", search); await press(`[data-pick-variant="${variantId}"]`); await poll(() => has(`[data-line="${variantId}"]`), 30000, `line ${search}`); };
  const pickSupplier = async (search, supplierId) => { await type("#purchase-supplier-search", search); await press(`[data-pick-supplier="${supplierId}"]`); await poll(() => has(`[data-chosen-supplier="${supplierId}"]`)); };
  const top = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);
  const sur = (await post("/suppliers", { name: "Distribuidora Sur" })).supplier;
  const register = async (itemId, name, imeis) => {
    await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')"); await pickSupplier("sur", sur.id); await pickVariant(name, itemId);
    for (const [index, imei] of imeis.entries()) { if (index) { await press(`[data-line="${itemId}"] [data-add-unit]`); await poll(() => has(`[data-line="${itemId}"] input[data-imei][id$="-${index}"]`)); } await type(`[data-line="${itemId}"] input[data-imei][id$="-${index}"]`, imei); }
    await type(`[data-line="${itemId}"] input[id^=cost-]`, "500.000"); await press("[data-register-purchase]");
  };
  const search = async imei => { await go("/dashboard/inventario", "document.querySelector('form[role=search] input')&&!document.querySelector('.animate-pulse')"); await type("form[role=search] input", imei); await evaluate("document.querySelector('form[role=search]').requestSubmit()"); await poll(() => has("[data-voided-unit]"), 30000, "voided notice"); await poll(() => has(`[data-unit="${imei}"]`), 30000, "the phone"); };
  /** The notice is seen: nothing covers it. */
  const seen = selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();const hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);return Boolean(hit)&&e.contains(hit)})()`);

  let number = 0; const label = n => `CP-${String(n).padStart(4, "0")}`;
  for (const [width, height, name, imeis] of [[1440, 900, "Galaxy A15", ["356938035643809", "490154203237518"]], [375, 812, "Moto G", ["356938035643817", "356938035643825"]]]) {
    await viewport(width, height);
    const itemId = (await post("/inventory/products/quick", { product: { name, kind: "UNIT" }, variants: [{ sku: `R-${randomUUID().slice(0, 8)}`, attributes: [], price: "700000", initialStock: 0 }] })).variantIds[0];
    const purchase = n => db.purchase.findFirstOrThrow({ where: { ownerId: owner.id, number: n } }), units = () => db.inventoryUnit.findMany({ where: { itemId }, orderBy: [{ createdAt: "asc" }, { imei1: "asc" }] });
    await register(itemId, name, imeis); const first = ++number; await see(`Compra ${label(first)} registrada`); const old = await purchase(first);

    // The same IMEI again while the phone is in the business: blocked.
    await register(itemId, name, [imeis[0]]); await poll(async () => /ya está|ya existe|ya lo tiene|registrad/i.test(await read("[data-purchase-failure], [data-line] [role=alert], [role=alert]")), 30000, "taken"); assert.equal(await db.purchase.count({ where: { ownerId: owner.id } }), number, "nothing registered"); await shot(`${width}-imei-ocupado`);

    await detail(old.id); await press("[data-open-void]"); await see("Los 2 equipos se dan de baja. Si los compras de nuevo, registra sus IMEI otra vez"); assert.equal((await text()).includes("no se podrán volver a registrar"), false); await fits(`${width} anular`); await top("[data-void-purchase]"); await shot(`${width}-anular`);
    await type("#void-reason", "Eran de otro pedido"); await press("[data-submit-void]"); await see("anulada."); assert.deepEqual((await units()).map(u => u.status), ["WRITTEN_OFF", "WRITTEN_OFF"]);
    await search(imeis[0]); assert.equal(await read("[data-voided-unit]"), `Es de la compra anulada ${label(first)}. Puedes volver a registrar este IMEI.`); assert.ok(await seen("[data-voided-unit]")); await shot(`${width}-busqueda-anulado`);

    await register(itemId, name, imeis); const second = ++number; await see(`Compra ${label(second)} registrada`); await shot(`${width}-registrada-otra-vez`);
    const rows = await units(); assert.deepEqual(rows.map(u => [u.status, u.identityReleasedAt !== null]).sort(), [["AVAILABLE", false], ["AVAILABLE", false], ["WRITTEN_OFF", true], ["WRITTEN_OFF", true]]); assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId } })).stock, 2);
    await detail(old.id); await see(imeis[0]); await see(imeis[1]); await see("Eran de otro pedido"); await fits(`${width} detalle`); await top("[data-purchase-detail]"); await shot(`${width}-detalle-anulada`);

    await search(imeis[0]); assert.equal((await read("[data-voided-unit]")).trim(), `También estuvo en la compra anulada ${label(first)}.`); assert.equal(await evaluate("document.querySelector('[data-voided-unit] a').getAttribute('href')"), `/dashboard/compras?compra=${old.id}`);
    const live = rows.find(u => u.imei1 === imeis[0] && u.status === "AVAILABLE"); assert.ok((await evaluate("location.search")).includes(live.id), "the ficha opens on the phone of today");
    assert.ok(await seen("[data-voided-unit]"), "nothing covers the notice"); await fits(`${width} búsqueda`); await shot(`${width}-busqueda-vigente`);
    passed.push(`${width} px: el IMEI ocupado no entra; al anular, los mismos dos se registran en otra compra, la anulada los conserva y la búsqueda abre el vigente y dice «También estuvo…»`);
  }
  assert.deepEqual(errors, []);
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
