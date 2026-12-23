import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack } from "./light-photos-stack.mjs";

// Compras in Inicio (F2c-6, docs/purchases-contract.md, 22), in Chrome with the real panel, API and PostgreSQL, at 1440 and 375 px:
// `npm run test:dashboard-purchases-browser`, with the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
// PURCHASES_SHOTS=<folder> keeps the captures (never Downloads: the stack refuses downloads).
const shots = process.env.PURCHASES_SHOTS, passed = [];

await lightPhotosStack(async ({ db, owner, evaluate, poll, viewport, go, command, errors }) => {
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), norm = value => value.replace(/\s+/g, " ").trim();
  const read = async selector => norm(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText??''`));
  const press = async selector => { await poll(() => has(selector), 30000, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const shot = async (name, selector) => { if (!shots) return; await fs.mkdir(shots, { recursive: true }); if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`); await new Promise(r => setTimeout(r, 400)); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); await fs.writeFile(path.join(shots, `${name}.png`), Buffer.from(data, "base64")); };
  const fits = async name => assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"), `${name}: no sideways scroll`);
  const op = () => ({ operationId: randomUUID(), requestId: randomUUID() });
  const post = async (url, body) => { const reply = await evaluate(`fetch('/api/backend${url}',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify({ ...op(), ...body }))}}).then(async r=>({status:r.status,body:await r.json()}))`); assert.ok(reply.status < 300, `${url} ${JSON.stringify(reply.body)}`); return reply.body.result?.result ?? reply.body.result; };
  const day = (offset = 0) => new Date(Date.now() - 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10), home = () => go("/dashboard", "document.querySelector('#chart-title')");
  const figure = async title => read(`[data-home-purchases] [data-figure="${title}"]`), steps = () => evaluate(`[...document.querySelectorAll('section[aria-labelledby="first-steps-title"] a')].map(a=>[a.getAttribute('href'),/Hecho/.test(a.innerText)])`);

  for (const [width, height] of [[1440, 1000], [375, 812]]) {
    await viewport(width, height); await home(); assert.equal(await has("[data-home-purchases]"), false, "no purchase: no card");
    assert.deepEqual((await steps()).at(-1), ["/dashboard/compras/nueva", false]); await fits(`${width} sin compras`); await shot(`${width}-sin-compras`, 'section[aria-labelledby="first-steps-title"]');
  }
  passed.push("Sin compras, a 1440 y 375 px: no hay tarjeta de Compras y «Primeros pasos» pide «Registra tu primera compra»");

  await viewport(1440, 1000);
  const supplier = async name => (await post("/suppliers", { name })).supplier.id, sur = await supplier("Distribuidora Sur"), norte = await supplier("Accesorios Norte"), oriente = await supplier("Repuestos Oriente");
  const made = await post("/inventory/products/quick", { product: { name: "Cargador 20W" }, variants: [{ sku: `C-${randomUUID().slice(0, 8)}`, attributes: [], price: "45000", cost: "20000", initialStock: 5 }] }), item = made.variantIds[0];
  const buy = async (supplierId, unitCost, payment, extra = {}) => (await post("/purchases", { supplierId, purchasedOn: day(), payment, lines: [{ itemId: item, quantity: 10, unitCost: String(unitCost) }], ...extra })).purchase;
  const cash = await buy(sur, 20000, { method: "CASH" }, { freight: "15000" });
  await buy(norte, 30000, { method: "NEQUI", paidAmount: "100000", creditAmount: "200000", dueDate: day(3) });
  await buy(sur, 25000, { paidAmount: "0", creditAmount: "250000", dueDate: day(-4) }, { purchasedOn: day(-20) }); await buy(oriente, 1000, { paidAmount: "0", creditAmount: "10000" });

  for (const [width, height] of [[1440, 1000], [375, 812]]) {
    await viewport(width, height); await home(); await poll(() => has("[data-home-purchases]"), 30000, "card");
    assert.deepEqual([await figure("Invertido en mercancía hoy"), await figure("Pagado a proveedores hoy"), await figure("Lo que debo hoy")], ["$ 525.000", "$ 315.000", "$ 460.000"]);
    const card = await read("[data-home-purchases]"); for (const part of ["3 compras, con el flete", "Sin datos para comparar", "A 3 proveedores", "La inversión no resta de tu utilidad."]) assert.ok(card.includes(part), `${part}: ${card}`);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-home-purchases] a')].map(a=>a.getAttribute('href'))"), ["/dashboard/compras", "/dashboard/compras/debo"]);
    const tops = await evaluate("[...document.querySelectorAll('[data-home-purchases] dl > div')].map(e=>Math.round(e.getBoundingClientRect().top))"); assert.equal(new Set(tops).size, width === 1440 ? 1 : 3, "a row, or three compact lines");
    if (width === 375) assert.ok(await evaluate("document.querySelector('[data-home-purchases]').getBoundingClientRect().height<420"), "compact");
    assert.equal(await evaluate("(()=>{const a=document.querySelector('#figures-title').getBoundingClientRect().top,b=document.querySelector('#purchases-title').getBoundingClientRect().top,c=document.querySelector('#attention-title').getBoundingClientRect().top;return a<b&&b<c})()"), true, "below the profit");
    const rows = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] li')].filter(li=>/Le debes/.test(li.innerText)).map(li=>[li.innerText,li.querySelector('a').getAttribute('href'),getComputedStyle(li.querySelector('span span + span')).color])`);
    assert.equal(rows.length, 2); assert.match(norm(rows[0][0]), /^Le debes \$ 250\.000 a Distribuidora Sur Venció el .* Abonar$/); assert.match(norm(rows[1][0]), /^Le debes \$ 200\.000 a Accesorios Norte Vence el .* Abonar$/);
    assert.deepEqual(rows.map(row => [row[1], row[2]]), [[`/dashboard/compras/debo?proveedor=${sur}&abonar=1`, "rgb(180, 35, 24)"], [`/dashboard/compras/debo?proveedor=${norte}&abonar=1`, "rgb(194, 65, 12)"]], "red, then orange; without a due date, nothing");
    await fits(`${width} con compras`); await shot(`${width}-compras`, "[data-home-purchases]"); await shot(`${width}-atencion`, 'section[aria-labelledby="attention-title"]');
    await press(`a[href="/dashboard/compras/debo?proveedor=${sur}&abonar=1"]`); await poll(() => has("[role=dialog] [data-pay-form], [role=dialog] form"), 30000, "the form of the abono"); await poll(async () => (await read("[role=dialog]")).includes("Distribuidora Sur"), 30000, "its supplier"); await fits(`${width} abonar`); await shot(`${width}-abonar`);

    await go(`/dashboard/compras?compra=${cash.id}`, `document.querySelector('[data-purchase-detail="${cash.id}"]')`); assert.equal(await read("[data-line-ficha]"), "Cargador 20W"); await fits(`${width} detalle`); await shot(`${width}-detalle-compra`, "[data-line-ficha]");
    await press("[data-line-ficha]"); await poll(() => has(`[data-movement-purchase][href="/dashboard/compras?compra=${cash.id}"]`), 60000, "the movement of the purchase"); assert.match(await evaluate("location.search"), new RegExp(`variante=${item}`)); await fits(`${width} ficha`); await shot(`${width}-movimientos`, "[data-movements]");
    await press(`[data-movement-purchase][href="/dashboard/compras?compra=${cash.id}"]`); await poll(() => has(`[data-purchase-detail="${cash.id}"]`), 60000, "back to the purchase");
    passed.push(`${width} px: 525.000 invertidos, 315.000 pagados y 460.000 por pagar; vencida en rojo y por vencer en naranja; «Abonar» abre la cuenta con el formulario; compra → ficha → compra`);
  }
  assert.equal(await db.purchase.count({ where: { ownerId: owner.id } }), 4); assert.deepEqual(errors, []);
}).catch(error => { console.error(error); console.log(passed.map(name => `PASS ${name}`).join("\n")); process.exit(1); });
console.log(passed.map(name => `PASS ${name}`).join("\n"));
// The dev server of Next keeps the process alive after its folder is gone, as in verify-light-photos-browser.mjs.
process.exit(0);
