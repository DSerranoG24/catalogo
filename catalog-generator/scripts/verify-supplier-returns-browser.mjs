import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Returns to the supplier, credit in favour, the notice of Gastos and Inicio (F2c-7, docs/purchases-contract.md, 23), in Chrome with the real panel,
// API and PostgreSQL, at 1440 and 375 px: `npm run test:supplier-returns-browser`, with the URL of the local catalogo_test on stdin and the API compiled.
// PURCHASES_SHOTS=<folder> keeps the captures (never Downloads: the stack refuses downloads).
const shots = process.env.PURCHASES_SHOTS, passed = [], SIZES = [[1440, 1000], [375, 812]];
// One stack per width: both together go over the 300 requests every 15 minutes of the API.
if (!process.argv[2]) {
  const input = readFileSync(0);
  for (const [width] of SIZES) { const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), String(width)], { input, stdio: ["pipe", "inherit", "inherit"] }); if (run.status !== 0) process.exit(run.status ?? 1); }
  process.exit(0);
}
const sizes = SIZES.filter(([width]) => String(width) === process.argv[2]);

await lightPhotosStack(async ({ db, owner, evaluate, poll, viewport, go, command, errors }) => {
  const js = JSON.stringify, has = selector => evaluate(`Boolean(document.querySelector(${js(selector)}))`), norm = value => value.replace(/\s+/g, " ").trim();
  const read = async selector => norm(await evaluate(`document.querySelector(${js(selector)})?.innerText??''`)), text = () => read("body");
  const press = async selector => { await poll(() => evaluate(`(()=>{const e=document.querySelector(${js(selector)});return Boolean(e)&&!e.disabled&&!e.closest('fieldset:disabled')})()`), 30000, selector); await evaluate(`document.querySelector(${js(selector)}).click()`); };
  const double = selector => evaluate(`(()=>{const b=document.querySelector(${js(selector)});b.click();b.click()})()`);
  const type = async (selector, value) => { await poll(() => has(selector), 30000, selector); await evaluate(`(()=>{const e=document.querySelector(${js(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${js(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); };
  const see = value => poll(async () => (await text()).includes(value), 30000, value);
  const shot = async (name, selector) => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); if (selector) await evaluate(`document.querySelector(${js(selector)}).scrollIntoView({block:'start'})`); await new Promise(r => setTimeout(r, 400)); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => { const { page, wide } = await evaluate("({page:document.documentElement.scrollWidth-innerWidth,wide:[...document.querySelectorAll('main *,[role=dialog] *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('[class*=overflow-x],.sr-only')&&getComputedStyle(e).position!=='fixed').slice(0,3).map(e=>e.outerHTML.slice(0,120))})"); assert.ok(page <= 0 && !wide.length, `${name}: ${page} ${wide.join(" ")}`); };
  const post = async (url, body) => { const reply = await evaluate(`fetch('/api/backend${url}',{method:'POST',headers:{'Content-Type':'application/json'},body:${js(js({ operationId: randomUUID(), requestId: randomUUID(), ...body }))}}).then(async r=>({status:r.status,body:await r.json()}))`); assert.ok(reply.status < 300, `${url} ${js(reply.body)}`); return reply.body.result?.result ?? reply.body.result; };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  const variant = async (name, data = {}, product = {}) => (await post("/inventory/products/quick", { product: { name, ...product }, variants: [{ sku: `D-${randomUUID().slice(0, 8)}`, attributes: [], price: "20000", cost: "9000", initialStock: 10, ...data }] })).variantIds[0];
  const buy = async (supplierId, lines, payment, extra = {}) => (await post("/purchases", { supplierId, purchasedOn: today, payment, lines, ...extra })).purchase, credit = total => ({ paidAmount: "0", creditAmount: String(total) });
  const state = async id => { const i = await db.inventoryItem.findUniqueOrThrow({ where: { id }, include: { commercialTerms: true } }); return [i.stock, i.atSupplierStock, i.commercialTerms?.referenceUnitCost?.toString() ?? null]; };
  const count = () => db.supplierReturn.count({ where: { ownerId: owner.id } }), detail = id => go(`/dashboard/compras?compra=${id}`, `document.querySelector('[data-purchase-detail="${id}"]')`);
  const account = id => go(`/dashboard/compras/debo?proveedor=${id}`, "document.querySelector('[data-supplier-account], [data-account-message]')"), home = () => go("/dashboard", "document.querySelector('#chart-title')");
  const ficha = async id => { const { productId } = await db.inventoryItem.findUniqueOrThrow({ where: { id } }); await go(`/dashboard/inventario?producto=${productId}&variante=${id}`, "document.querySelector('[data-return-goods-open]')"); };
  const firstSteps = 'section[aria-labelledby="first-steps-title"]', ok = name => passed.push(name);

  // 1. Inicio: who finished the other steps is not asked again; a discreet line suggests the purchase. Opening debts alone show the card.
  const charger = await variant("Cargador 20W"), shop = await db.inventoryItem.findUniqueOrThrow({ where: { id: charger } });
  await viewport(1440, 1000); await home(); assert.ok(await has(firstSteps)); assert.equal(await has("[data-suggest-purchase]"), false, "the steps already say it");
  await db.inventoryItemImage.create({ data: { inventoryItemId: shop.id, storagePath: `${owner.id}/${randomUUID()}.webp` } });
  await db.catalog.create({ data: { userId: owner.id, name: "Tienda", slug: `t-${randomUUID().slice(0, 8)}`, active: true } });
  const sale = (await evaluate(`fetch('/api/backend/sales',{method:'POST',headers:{'Content-Type':'application/json'},body:${js(js({ operationId: randomUUID(), requestId: randomUUID() }))}}).then(r=>r.json())`)).result;
  const draft = await evaluate(`fetch('/api/backend/sales/${sale.id}',{method:'PATCH',headers:{'Content-Type':'application/json'},body:${js(js({ operationId: randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: charger, quantity: 1, unitDiscount: "0" }] }))}}).then(r=>r.json())`);
  await post(`/sales/${sale.id}/confirm`, { expectedVersion: draft.result.version, deliverImmediately: false, payments: [] });
  for (const [width, height] of sizes) { await viewport(width, height); await home(); assert.equal(await has(firstSteps), false, "finished: it does not come back"); assert.match(await read("[data-suggest-purchase]"), /Registra tu primera compra/); assert.equal(await has("[data-home-purchases]"), false); await fits(`${width} sugerencia`); await shot(`${width}-inicio-sugerencia`); }
  const viejo = (await post("/suppliers", { name: "Proveedor de antes" })).supplier.id; await post(`/suppliers/${viejo}/opening-debts`, { amount: "50000" });
  for (const [width, height] of sizes) { await viewport(width, height); await home(); await poll(() => has("[data-home-purchases]"), 30000, "card"); assert.match(await read('[data-home-purchases] [data-figure="Lo que debo hoy"]'), /50\.000/); assert.equal(await has(firstSteps) || await has("[data-suggest-purchase]"), false); await fits(`${width} deuda inicial`); await shot(`${width}-inicio-deuda-inicial`, "[data-home-purchases]"); }
  ok(`Inicio a ${sizes[0][0]} px: con los pasos hechos, solo una sugerencia; con una deuda inicial y sin compras, sale la tarjeta`);

  for (const [width, height] of sizes) {
    await viewport(width, height); const at = name => `${width}-${name}`, sur = (await post("/suppliers", { name: `Distribuidora Sur ${width}` })).supplier.id;
    const goods = await variant(`Cable ${width}`), before = await count();

    // 2. On credit: 10 at 12.000 with 5.000 of freight; 3 go back at 12.500.
    const bought = await buy(sur, [{ itemId: goods, quantity: 10, unitCost: "12000" }], credit(125000), { freight: "5000" }); assert.deepEqual(await state(goods), [20, 0, "10750"]);
    await detail(bought.id); await press("[data-open-return]"); await poll(() => has("[data-return-form]"), 30000, "form"); await press("[data-submit-return]"); await see("Elige qué devuelves."); assert.equal(await count(), before);
    await type(`#return-available-${goods}`, "11"); await press("[data-submit-return]"); await see("solo hay 10 disponibles"); await type(`#return-available-${goods}`, "3"); await poll(() => has("[data-return-preview]"), 30000, "preview");
    assert.equal(await read("[data-return-value]"), "$ 37.500"); assert.equal(await read("[data-return-stock]"), "Salen 3 unidades: tienes 20, te quedan 17"); assert.match(await read("[data-return-cost]"), /\$ 10\.750 \$ 10\.441/); assert.match(await read("[data-return-money]"), /^Paga \$ 37\.500 de CP-\d{4}\.$/); assert.match(await read("[data-return-debt]"), /125\.000; le quedas debiendo \$ 87\.500/);
    await type("#return-reason", "Llegaron rotos"); await fits(at("devolver")); await shot(at("devolver-credito"), "[data-return-goods]"); await double("[data-submit-return]"); await see("registrada. Paga"); await poll(() => has("[data-return-list]"), 30000, "list");
    assert.equal(await count(), before + 1, "a double click returns once"); assert.deepEqual(await state(goods), [17, 0, "10441"]); assert.equal(await read("[data-line-returned]"), "Devolviste 3 de 10 al proveedor"); await fits(at("detalle")); await shot(at("detalle-devuelta"), "[data-line-returned]");
    await press("[data-open-void]"); await poll(() => has("[data-void-returns]"), 30000, "blocked"); assert.match(await read("[data-void-returns]"), /Tiene una devolución al proveedor: DP-\d{4}\. Primero reviértela/); await shot(at("anular-bloqueada"), "[data-void-purchase]");

    // 3. Without debt: in favour; it is seen, used in the next purchase and in an abono.
    const norte = (await post("/suppliers", { name: `Accesorios Norte ${width}` })).supplier.id, glass = await variant(`Vidrio ${width}`, { initialStock: 0 }), cash = await buy(norte, [{ itemId: glass, quantity: 4, unitCost: "10000" }], { method: "CASH" });
    await detail(cash.id); await press("[data-open-return]"); await type(`#return-available-${glass}`, "3"); await poll(() => has("[data-return-preview]"), 30000, "preview"); assert.match(await read("[data-return-money]"), /^Te queda un saldo a favor de \$ 30\.000 con Accesorios Norte/); await type("#return-reason", "No eran"); await press("[data-submit-return]"); await poll(async () => await count() === before + 2, 30000, "saved");
    await go("/dashboard/compras/debo", "document.querySelector('[data-payables-total]')"); assert.match(await read("[data-payables-credit]"), new RegExp(`Accesorios Norte ${width}`)); await fits(at("debo")); await shot(at("debo-saldo"), "[data-payables-credit]");
    await go("/dashboard/compras/nueva", "document.querySelector('#purchase-supplier-search')"); await type("#purchase-supplier-search", `Norte ${width}`); await press(`[data-pick-supplier="${norte}"]`); await poll(() => has("[data-use-credit]"), 30000, "credit offered"); await type("#purchase-search", `Vidrio ${width}`); await press(`[data-pick-variant="${glass}"]`); await type(`[data-line="${glass}"] input[id^=quantity-]`, "5"); await type(`[data-line="${glass}"] input[id^=cost-]`, "10.000");
    await press("[data-use-credit] input"); await press('input[name=payment-mode][value=CREDIT]'); await poll(async () => await read("[data-summary-favour]") === "$ 30.000", 30000, "summary"); await fits(at("compra con saldo")); await shot(at("compra-con-saldo"), "[data-use-credit]"); await press("[data-register-purchase]"); await see("registrada"); await poll(async () => await db.supplierPayment.count({ where: { ownerId: owner.id, supplierId: norte, fromCredit: true } }) === 1, 30000, "paid with credit");
    const second = await db.purchase.findFirstOrThrow({ where: { ownerId: owner.id, supplierId: norte }, orderBy: { number: "desc" } }); await detail(second.id); assert.match(await read("[data-purchase-favour]"), /30\.000/);
    // The last one of the cash purchase, with a refund: the debt of the other purchase does not move.
    await detail(cash.id); await press("[data-open-return]"); await type(`#return-available-${glass}`, "1"); await poll(() => has("[data-return-preview]"), 30000, "preview"); await press('input[name=return-settlement][value=REFUND]'); await poll(async () => (await read("[data-return-money]")).startsWith("Te devuelve $ 10.000"), 30000, "refund"); await type("#return-method", "NEQUI"); await type("#return-reason", "El último"); await press("[data-submit-return]"); await see("registrada. Te devuelve"); await fits(at("reembolso"));

    // 4. In favour from another supplier's account: the abono, and reversing it gives the credit back.
    const este = (await post("/suppliers", { name: `Repuestos Este ${width}` })).supplier.id, part = await variant(`Forro ${width}`, { initialStock: 0 }), paid = await buy(este, [{ itemId: part, quantity: 2, unitCost: "15000" }], { method: "CASH" });
    await post("/supplier-returns", { purchaseId: paid.id, lines: [{ itemId: part, available: 2 }], settlement: "CREDIT", reason: "Otra talla", returnedOn: today }); await post(`/suppliers/${este}/opening-debts`, { amount: "18000" });
    await account(este); await poll(() => has("[data-account-credit]"), 30000, "in favour"); assert.match(await read("[data-account-credit]"), /Tienes \$ 30\.000 a favor/); await fits(at("cuenta")); await shot(at("cuenta-saldo")); await press("[data-open-credit]"); await poll(async () => await evaluate("document.querySelector('#credit-amount')?.value") === "18.000", 30000, "all that is owed"); await shot(at("usar-saldo"), "[data-submit-credit]"); await press("[data-submit-credit]"); await see("Pagaste $ 18.000 con tu saldo a favor."); await poll(async () => (await read("[data-account-credit]")).includes("12.000"), 30000, "left");
    const undone = await db.supplierReturn.findFirstOrThrow({ where: { ownerId: owner.id, supplierId: este } }); await press(`[data-return="DP-${String(undone.number).padStart(4, "0")}"] > button`); await press("[data-open-reversal]"); await type("[data-reversal-reason]", "Me equivoqué"); await press("[data-submit-return-reversal]"); await poll(() => has("[data-return-detail] [data-purchase-failure]"), 30000, "credit already used"); assert.deepEqual(await state(part), [0, 0, "9000"], "nothing moved: all of it went back, so its cost is the one of before"); await fits(at("reversión bloqueada")); await shot(at("reversion-bloqueada"), "[data-return-detail]");
    // The one of the first purchase goes back in: stock, cost and debt as before.
    await detail(bought.id); await press("[data-return-list] li > button"); await press("[data-open-reversal]"); await type("[data-reversal-reason]", "Sí servían"); await double("[data-submit-return-reversal]"); await poll(() => has("[data-return-reversed]"), 30000, "reversed"); assert.deepEqual((await state(goods)).slice(0, 2), [20, 0]); assert.equal(await has("[data-open-reversal]"), false); await shot(at("revertida"), "[data-return-list]");

    // 5. What is at the supplier, with a phone: «Enviar al proveedor» with a registered one, and then given back for good.
    const phone = await variant(`Galaxy ${width}`, { initialStock: 0, price: "700000", cost: undefined }, { kind: "UNIT" }), imei = width === 1440 ? "356938035643809" : "490154203237518"; const phones = await buy(sur, [{ itemId: phone, quantity: 1, unitCost: "500000", units: [{ imei1: imei }] }], { method: "CASH" });
    const own = phones.lines[0].units[0].unitId; await post(`/inventory/variants/${phone}/buckets`, { action: "DAMAGE", quantity: 1, unitIds: [own], reason: "No enciende" });
    await ficha(phone); assert.ok(await evaluate("document.querySelector('[data-return-goods-open]').disabled"), "nothing there yet"); const click = label => evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${js(label)}&&!b.disabled)?.click()`);
    await click("Enviar al proveedor"); await poll(() => has("[data-unit-action] [data-unit-choice]"), 30000, "phones"); await press("[data-unit-choice] input"); await poll(() => has("#unit-action-supplier-registered"), 30000, "registered suppliers"); await type("#unit-action-supplier-registered", sur); assert.equal(await has("#unit-action-supplier"), false, "a registered one: nothing to type"); await type("#unit-action-reason", "Garantía"); await fits(at("enviar")); await shot(at("enviar-al-proveedor"), "[data-unit-action]"); await press("[data-unit-action] button[type=submit]"); await poll(async () => (await db.inventoryUnit.findUniqueOrThrow({ where: { id: own } })).status === "AT_SUPPLIER", 30000, "sent");
    assert.equal((await db.inventoryMovement.findFirstOrThrow({ where: { itemId: phone, bucket: "AT_SUPPLIER" } })).supplierName, `Distribuidora Sur ${width}`);
    await poll(() => evaluate("document.querySelector('[data-return-goods-open]')?.disabled===false"), 30000, "offered"); await press("[data-return-goods-open]"); await press(`[data-return-unit="${imei}"] input`); await poll(() => has("[data-return-preview]"), 30000, "preview"); assert.equal(await read("[data-return-value]"), "$ 500.000"); await press("[data-return-other]"); await type("#return-amount", "450.000"); await press('input[name=return-settlement][value=REFUND]'); await poll(async () => (await read("[data-return-money]")).startsWith("Te devuelve $ 450.000"), 30000, "another amount"); await type("#return-reason", "No tiene arreglo"); await fits(at("devolver equipo")); await shot(at("devolver-equipo"), "[data-return-goods]"); await press("[data-submit-return]"); await poll(async () => (await db.inventoryUnit.findUniqueOrThrow({ where: { id: own } })).status === "WRITTEN_OFF", 30000, "written off"); assert.deepEqual((await state(phone)).slice(0, 2), [0, 0]);
    ok(`${width} px: 3 de 10 bajan la deuda de 125.000 a 87.500 y el costo a 10.441; sin deuda quedan 30.000 a favor, que pagan una compra y un abono; reembolso; con el saldo usado no se revierte; un celular averiado se envía a un proveedor registrado y se devuelve por 450.000`);

    // 6. Gastos: a suggestion that never blocks. Inicio: what was given back, apart from what was invested.
    await go("/dashboard/gastos", "document.body.innerText.includes('Registrar gasto')"); await poll(async () => { if (!await has("#new-expense-description")) await click("Registrar gasto"); return has("#new-expense-description"); }, 30000, "expense form"); await type("#new-expense-description", "Arriendo del local"); assert.equal(await has("[data-goods-notice]"), false); await type("#new-expense-description", "Compra de mercancía: forros"); await poll(() => has("[data-goods-notice]"), 30000, "notice"); assert.equal(await evaluate("document.querySelector('[data-goods-notice] a').getAttribute('href')"), "/dashboard/compras/nueva"); await fits(at("gastos")); await shot(at("gastos-aviso"), "#new-expense-description");
    // F2c-8: a write-off of today, for the breakdown below: one of two, with a cost of 8.000.
    const lost = await variant(`Vidrio ${width}`, { initialStock: 2, cost: "8000" }); for (const action of ["DAMAGE", "WRITE_OFF"]) await post(`/inventory/variants/${lost}/buckets`, { action, quantity: 1, reason: "Se rompió" });
    await home(); await poll(() => has("[data-home-returned]"), 30000, "returned"); assert.match(await read("[data-home-returned]"), /^Devuelto al proveedor hoy: .*en crédito.*en reembolsos/); assert.ok(await has("[data-home-credit]")); await fits(at("inicio")); await shot(at("inicio-devuelto"), "[data-home-purchases]");
    // F2c-8: of the 500.000 of the phone, the supplier gave 450.000: the rest is a loss, in its own line. Both widths return the same day.
    const loss = (await db.supplierReturn.findMany({ where: { ownerId: owner.id, status: "REGISTERED" } })).reduce((total, r) => total + r.value - r.amount, 0n); assert.equal(loss, 50000n);
    await evaluate("document.querySelector('[data-figure=\"Utilidad hoy\"]').closest('article').querySelector('button').click()"); await poll(() => has("[data-profit-breakdown]"), 30000, "breakdown"); assert.match(await read("[data-profit-breakdown]"), /Pérdida en devoluciones al proveedor Lo que el proveedor no te reconoció[^$]*\$ 50\.000/); assert.match(await read("[data-profit-breakdown]"), /Pérdida por bajas de inventario El costo de lo que diste de baja[^$]*\$ 8\.000/); await fits(at("desglose")); await shot(at("desglose-perdida"), "[data-profit-breakdown]");
    // Its IMEI is free: the search says so, and it enters again.
    const label = `DP-${String((await db.supplierReturn.findFirstOrThrow({ where: { ownerId: owner.id, lines: { some: { units: { some: { unitId: own } } } } } })).number).padStart(4, "0")}`;
    const search = async () => { await go("/dashboard/inventario", "document.querySelector('form[role=search] input')&&!document.querySelector('.animate-pulse')"); await type("form[role=search] input", imei); await evaluate("document.querySelector('form[role=search]').requestSubmit()"); await poll(() => has("[data-returned-unit]"), 30000, "notice of the return"); };
    await search(); assert.equal(await read("[data-returned-unit]"), `Se devolvió al proveedor en ${label}. Puedes volver a registrar este IMEI.`); await fits(at("búsqueda devuelto")); await shot(at("busqueda-devuelto"));
    await buy(sur, [{ itemId: phone, quantity: 1, unitCost: "480000", units: [{ imei1: imei }] }], { method: "CASH" }); await search(); assert.equal(await read("[data-returned-unit]"), `Antes se devolvió al proveedor en la devolución ${label}.`);
    ok(`${width} px: los $ 50.000 que no reconoció salen como pérdida en el desglose de la utilidad; el IMEI devuelto se busca y se vuelve a registrar`);
    ok(`${width} px: Gastos sugiere Compras con «mercancía» y no con el arriendo; Inicio muestra «Devuelto al proveedor» y el saldo a favor`);
  }
  assert.deepEqual(errors, []);
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
