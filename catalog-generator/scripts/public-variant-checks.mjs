import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { FEW, LOTS, LOTS_LABELS } from "./public-store-checks.mjs";
import { auditThemeContrast } from "./public-theme-contrast.mjs";

// C-9 (docs/catalog-contract.md, 5): the page of a product with 8 and with 67 variants, with the API simulated on loopback.
// The page with 8 must stay as it was: record it before the change (--record-variant-baseline FILE.json.gz) and compare it after
// (--variant-baseline FILE.json.gz). The screenshots go to VARIANT_SCREENSHOTS, or to the temporary folder of the run.
const templates = ["TECH", "FASHION", "BEAUTY", "GLAMOUR", "EDITORIAL", "GRID", "BOUTIQUE"];
const presets = ["", "~forest", "~ocean", "~terracotta", "~rose", "~violet", "~graphite", "~night-mint", "~night-amber"];
const widths = [320, 375, 1280];
const argument = name => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const pages = templates.flatMap(template => presets.map(preset => template + preset));

// Every element of the page with its computed style and its box.
const snapshot = `(()=>{const names=['color','background-color','background-image','border-top-color','border-top-width','box-shadow','opacity','outline-color','outline-width','font-family','font-size','font-weight','line-height','padding','margin','display','gap','border-radius','position'];
return [...document.querySelectorAll('main,main *')].map(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return [e.tagName,...names.map(n=>s.getPropertyValue(n)),...[r.x,r.y+scrollY,r.width,r.height].map(v=>Math.round(v*100)/100)].join('|')})})()`;

export async function verifyPublicVariants({ command, evaluate, poll, base, folder, fill, clickText }) {
  const screenshots = process.env.VARIANT_SCREENSHOTS ?? folder, recordAt = argument("--record-variant-baseline"), compareAt = argument("--variant-baseline");
  fs.mkdirSync(screenshots, { recursive: true });
  const size = width => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 });
  const open = async (publicId, product) => {
    const url = `/c/${publicId}/producto/${product}`;
    const { loaderId } = await command("Page.navigate", { url: base + url });
    await poll(async () => (await command("Page.getFrameTree")).frameTree.frame.loaderId === loaderId);
    await poll(() => evaluate(`document.readyState==='complete'&&Boolean(document.querySelector('[data-variant-picker] input[type="radio"]'))&&[...document.images].every(i=>i.complete)`));
    await evaluate("document.fonts.ready.then(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))");
  };
  const picture = async full => Buffer.from((await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: full })).data, "base64");
  const shot = async (name, full = true) => fs.writeFileSync(path.join(screenshots, `${name}.png`), await picture(full));
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  const linkAudit = async () => { const audit = await evaluate(`(${auditThemeContrast.toString()})("main section > div:last-child a:last-child",false)`); assert.ok(audit.checked); return audit.failures; };
  /** «Seguir explorando», also with the pointer over it. */
  async function legible(label) {
    assert.deepEqual(await linkAudit(), [], `${label} link contrast`);
    const point = await evaluate("(()=>{const a=document.querySelector('main section > div:last-child a:last-child');a.style.transition='none';a.scrollIntoView({block:'center',behavior:'instant'});const r=a.getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2}})()");
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    assert.ok(await evaluate("document.querySelector('main section > div:last-child a:last-child').matches(':hover')"), `${label} hover`);
    assert.deepEqual(await linkAudit(), [], `${label} link contrast with the pointer`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 }); await evaluate("scrollTo({top:0,behavior:'instant'})");
  }

  // ---- 8 variants: the same page as before, in every template and palette ----
  assert.ok(recordAt || compareAt, "VARIANT_BASELINE_REQUIRED");
  const baseline = recordAt ? {} : JSON.parse(gunzipSync(fs.readFileSync(compareAt)));
  const differences = {}; let compared = 0;
  for (const width of widths) {
    await size(width);
    for (const publicId of pages) {
      await open(publicId, FEW);
      // C-9 gives «Seguir explorando» a legible colour in TECH and GRID without a palette: with the colour of before, all the rest is the same.
      if (!recordAt) await evaluate(`(()=>{const m=document.querySelector('main'),a=document.querySelector('main section > div:last-child a:last-child');if(m.dataset.catalogThemed||!${/^(TECH|GRID)/.test(publicId)})return;a.style.transition='none';a.style.color='#31483b';return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))})()`);
      const rows = await evaluate(snapshot), pixels = createHash("sha256").update(await picture(true)).digest("hex"), label = `${publicId}:${width}`;
      if (!recordAt) { await evaluate("document.querySelector('main section > div:last-child a:last-child').style.color=''"); await legible(label); }
      if (!publicId.includes("~")) await shot(`${recordAt ? "antes" : "despues"}-8-${publicId}-${width}`);
      if (recordAt) { baseline[label] = { rows: rows.length, styles: createHash("sha256").update(rows.join("\n")).digest("hex"), pixels }; continue; }
      const before = baseline[label]; assert.ok(before, `${label} has a baseline`);
      const found = [before.rows === rows.length ? null : `elements ${before.rows} → ${rows.length}`, before.styles === createHash("sha256").update(rows.join("\n")).digest("hex") ? null : "styles", before.pixels === pixels ? null : "pixels"].filter(Boolean);
      if (found.length) differences[label] = found;
      compared++;
    }
  }
  if (recordAt) {
    for (const width of widths) { await size(width); await open("TECH", LOTS); await shot(`antes-67-TECH-${width}`); }
    fs.writeFileSync(recordAt, gzipSync(JSON.stringify(baseline), { level: 9 }));
    return { recorded: Object.keys(baseline).length, file: recordAt, screenshots };
  }
  assert.deepEqual(differences, {}, "the page with 8 variants is as it was");

  // ---- 67 variants ----
  const state = () => evaluate(`(()=>{const p=document.querySelector('[data-variant-picker]'),b=document.activeElement;return {
    options:[...p.querySelectorAll('input[type="radio"]')].map(i=>i.parentElement.querySelector('span').textContent),notes:[...p.querySelectorAll('input[type="radio"]')].map(i=>i.parentElement.querySelectorAll('span')[1]?.textContent??''),
    chosen:p.querySelector('[data-variant-chosen]')?.textContent??null,count:p.querySelector('[data-variant-count]')?.textContent??null,all:p.querySelector('[data-variant-all]')?.textContent??null,ask:p.querySelector('[data-variant-ask]')?.href??null,
    focus:b?.type==='radio'?b.parentElement.querySelector('span').textContent:b?.type==='search'?'search':b?.textContent??null,state:document.querySelector('[data-product-availability]').textContent,checked:p.querySelectorAll('input[type="radio"]:checked').length,button:document.querySelector('main section > div:last-child button:last-of-type')&&[...document.querySelectorAll('main section > div:last-child > div:last-child button')][0].textContent}})()`);
  const until = async (test, label) => { try { await poll(async () => test(await state())); } catch { throw new Error(`${label}: ${JSON.stringify(await state()).slice(0, 300)}`); } };
  const fits = async label => assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"), `${label} fits`);
  const contrast = async (label, selector) => { const audit = await evaluate(`(${auditThemeContrast.toString()})(${JSON.stringify(selector)},true)`); assert.deepEqual(audit.failures, [], `${label} ${selector} contrast`); return audit.minimum ?? 99; };
  const picker = "[data-variant-picker]", field = `${picker} input[type="search"]`;
  const choose = label => evaluate(`[...document.querySelectorAll('[data-variant-picker] label')].find(l=>l.querySelector('span')?.textContent===${JSON.stringify(label)}).click()`);
  const codes = { Tab: 9, Enter: 13, Escape: 27, " ": 32, ArrowRight: 39, ArrowDown: 40 };
  const press = async (key, modifiers = 0) => {
    const event = { key, code: key === " " ? "Space" : key, modifiers, windowsVirtualKeyCode: codes[key] };
    await command("Input.dispatchKeyEvent", { type: "keyDown", ...event, text: key === "Enter" ? "\r" : key === " " ? " " : undefined }); await command("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  // The focused option is whole in sight and not under the chosen one.
  const apart = "(r=>{const c=document.querySelector('[data-variant-chosen]').getBoundingClientRect(),w=document.querySelector('main > a[href^=\"https://wa.me/\"]').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&(r.top>=c.bottom||r.bottom<=c.top)&&(r.bottom<=w.top||r.right<=w.left||r.top>=w.bottom||r.left>=w.right)})";
  const clear = async label => assert.ok(await evaluate(`${apart}(document.activeElement.getBoundingClientRect())`), `${label} focus not covered ${JSON.stringify(await evaluate("[...[document.activeElement,document.querySelector('[data-variant-chosen]'),document.querySelector('main > a[href^=\"https://wa.me/\"]')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.right,r.bottom].map(Math.round)}),scrollY,document.documentElement.scrollHeight]"))}`);
  const soldOut = ["Redmi 7", "Redmi 10", "Redmi Note 13 Pro", "iPhone 11 Pro Max"].filter(label => LOTS_LABELS.includes(label));
  const inOrder = [...LOTS_LABELS.filter(label => !soldOut.includes(label)), ...soldOut];
  let minimum = 99, audited = 0;

  // Every template and palette: the colours, the size of the targets and no overflow, at the start and without results.
  for (const width of widths) {
    await size(width);
    for (const publicId of pages) {
      const label = `${publicId}:${width}`; await open(publicId, LOTS); await fits(label);
      const before = await state();
      assert.deepEqual([before.options, before.chosen, before.count, before.all, before.ask], [inOrder.slice(0, 12), "Aún no has elegido tu modelo", "67 opciones, se muestran 12", "Ver todas (67)", null], label);
      assert.deepEqual([before.checked, before.button], [0, "Elige tu modelo"], label);
      minimum = Math.min(minimum, await contrast(label, picker), await contrast(label, field));
      assert.ok(await evaluate(`[...document.querySelectorAll('${picker} label:has(input),${picker} input[type="search"],${picker} button')].every(e=>e.getBoundingClientRect().height>=44)`), `${label} touch targets`);
      if (!publicId.includes("~")) await shot(`despues-67-${publicId}-${width}`);
      await fill(field, "Nokia 3310"); await until(now => now.ask !== null, label); await fits(label);
      minimum = Math.min(minimum, await contrast(label, picker));
      assert.ok(await evaluate("document.querySelector('[data-variant-ask]').getBoundingClientRect().height>=44"), label);
      if (!publicId.includes("~")) await shot(`sin-resultados-${publicId}-${width}`);
      audited++;
    }
  }

  const flows = [];
  for (const width of widths) {
    const template = { 320: "BEAUTY", 375: "TECH", 1280: "FASHION" }[width], cart = `/c/${template}/carrito`;
    await size(width); await open(template, LOTS);
    assert.deepEqual(await evaluate(`({label:document.querySelector('${field}').labels[0].textContent,role:document.querySelector('[data-variant-count]').getAttribute('role'),described:document.querySelector('${field}').getAttribute('aria-describedby')===document.querySelector('[data-variant-count]').id})`), { label: "Busca tu modelo", role: "status", described: true });
    // The line over the name is the brand; the category is in the path and on the photo.
    assert.deepEqual(await evaluate("[document.querySelector('h1').previousElementSibling.textContent,document.querySelector('main > div > div > span:last-child').textContent]"), ["Marca", "Forros"]);
    // Nothing is chosen: the button of the cart does not add, it goes to the search.
    await clickText("Elige tu modelo"); await until(now => now.focus === "search", "the button goes to the search");
    assert.deepEqual(await evaluate(`[location.pathname,sessionStorage.getItem('catalogo-cart-${template}')]`), [`/c/${template}/producto/${LOTS}`, null]);
    await choose("Redmi 8"); await until(now => now.chosen === "Elegida: Redmi 8" && now.button === "Añadir al pedido+", "first choice");
    // Search: without capitals, accents, spaces nor hyphens; the sold-out one last, with its label.
    await fill(field, "note13"); await until(now => now.count === "2 resultados", "note13");
    let now = await state(); assert.deepEqual([now.options, now.notes, now.all], [["Redmi Note 13", "Redmi Note 13 Pro"], ["", "Agotado"], null]);
    await shot(`buscar-note13-${width}`);
    for (const [query, found] of [["g54", "Moto G-54"], ["TELEFONO", "Teléfono básico"], ["camón-20", "Camón 20"]]) { await fill(field, query); await until(now => now.count === "1 resultado" && now.options[0] === found, query); }
    // I-10: «A37» finds the forro «A36», and says why.
    await fill(field, "a37"); await until(now => now.count === "1 resultado" && now.options[0] === "Galaxy A36" && now.notes[0] === "Sirve para Galaxy A37", "a37"); await fits(`a37 ${width}`); await contrast(`a37 ${width}`, picker);
    await shot(`sirve-para-a37-${width}`);
    await fill(field, "galaxy"); await until(now => now.all === "Ver todas (18)" && now.count === "18 resultados, se muestran 12", "galaxy");
    // The chosen one stays in sight though the search leaves it out.
    assert.equal((await state()).chosen, "Elegida: Redmi 8");
    // Nothing found: the link of WhatsApp names the product and what was looked for.
    await fill(field, "Nokia 3310"); await until(now => now.options.length === 0, "Nokia");
    now = await state(); assert.equal(now.count, "No encontramos ese modelo. Escríbenos por WhatsApp.");
    const link = new URL(now.ask); assert.deepEqual([link.origin + link.pathname, link.searchParams.get("text")], ["https://wa.me/573000000000", "Hola, me interesa Forro silicona. Busqué «Nokia 3310» en la tienda y no lo encontré. ¿Lo tienen?"]);
    // See all, choose one far down: it stays fixed at the top while the list is scrolled.
    await evaluate(`document.querySelector('${field}').select()`); await command("Input.insertText", { text: " " }); await until(now => now.all === "Ver todas (67)", "cleared");
    await evaluate("document.querySelector('[data-variant-all]').click()"); await until(now => now.options.length === 67, "all");
    now = await state(); assert.deepEqual([now.options, now.all, now.count], [inOrder, null, "67 opciones"]); await fits(`all ${width}`);
    // On a phone every option can be left clear of the WhatsApp button, and below the last one there is room for it.
    if (width < 640) {
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('${picker} input[type="radio"]')].filter(i=>{i.scrollIntoView({block:'end',behavior:'instant'});return !${apart}(i.getBoundingClientRect())}).map(i=>i.value)`), [], `clear of WhatsApp ${width}`);
      const room = await evaluate(`document.querySelector('${picker}').getBoundingClientRect().bottom-Math.max(...[...document.querySelectorAll('${picker} label')].map(l=>l.getBoundingClientRect().bottom))`); assert.ok(room >= 76, `room below ${room}`);
    }
    await choose("Honor X8"); await until(now => now.chosen === "Elegida: Honor X8", "chosen");
    await evaluate("[...document.querySelectorAll('[data-variant-picker] label')].find(l=>l.textContent==='Honor X8').scrollIntoView({block:'end',behavior:'instant'})");
    const top = await evaluate("document.querySelector('[data-variant-chosen]').getBoundingClientRect().top");
    assert.ok(top >= 0 && top <= (width < 1000 ? 1 : 900), `chosen in sight ${width}: ${top}`);
    await shot(`ver-todas-${width}`); await shot(`elegida-fija-${width}`, false);
    await clickText("Añadir al pedido+"); await poll(() => evaluate(`location.pathname===${JSON.stringify(cart)}&&document.body.textContent.includes('Forro silicona · Honor X8')`));
    await shot(`carrito-${width}`);
    const item = Object.keys(await evaluate(`JSON.parse(sessionStorage.getItem('catalogo-cart-${template}')).items`)); assert.deepEqual(item, [`00000000-0000-4000-8000-${String(6700 + 66).padStart(12, "0")}`]);

    // Only with the keyboard: search, choose, see all and add.
    await open(template, LOTS); await evaluate("sessionStorage.clear()"); assert.equal((await state()).checked, 0);
    for (let n = 0; n < 12 && (await state()).focus !== "search"; n++) await press("Tab");
    assert.equal((await state()).focus, "search"); await command("Input.insertText", { text: "iphone 15" }); await until(now => now.count === "3 resultados", "keyboard search");
    await press("Tab"); assert.equal((await state()).focus, "iPhone 15"); await press(" "); await until(now => now.chosen === "Elegida: iPhone 15", "space"); await clear("space");
    await press("ArrowRight"); await until(now => now.chosen === "Elegida: iPhone 15 Pro" && now.focus === "iPhone 15 Pro", "arrow");
    await shot(`teclado-${width}`, false);
    await press("Tab", 8); assert.equal((await state()).focus, "search"); await press("Escape"); await until(now => now.all === "Ver todas (67)", "escape");
    for (let n = 0; n < 3 && (await state()).focus !== "Ver todas (67)"; n++) await press("Tab");
    assert.equal((await state()).focus, "Ver todas (67)"); await press("Enter"); await until(now => now.options.length === 67 && now.focus === inOrder[12], "see all");
    assert.equal((await state()).chosen, "Elegida: iPhone 15 Pro", "seeing all chooses nothing"); await clear("see all");
    for (let n = 13; n < 30; n++) { await press("ArrowDown"); await until(now => now.chosen.startsWith(`Elegida: ${inOrder[n]}`) && now.focus === inOrder[n], inOrder[n]); await clear(inOrder[n]); }
    await press("Tab"); assert.equal((await state()).focus, "Añadir al pedido+"); await press("Enter");
    await poll(() => evaluate(`location.pathname===${JSON.stringify(cart)}&&document.body.textContent.includes(${JSON.stringify(`Forro silicona · ${inOrder[29]}`)})`));
    flows.push(width);
  }
  return { compared, audited, minimumContrast: Number(minimum.toFixed(2)), flows, screenshots };
}
