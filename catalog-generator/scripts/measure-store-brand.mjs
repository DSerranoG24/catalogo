import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { lightPhotosStack } from "./light-photos-stack.mjs";
import { seedBrandStore } from "./store-brand-fixture.mjs";

// M-1 (docs/catalog-contract.md, 13): how long the store takes on a mid-range phone, «Tecnología Pro» beside the template it had. The compiled panel, the real API
// and PostgreSQL, 34 products, with nothing in the cache: 375 px, a processor four times slower and slow 4G (1.6 Mbps, 150 ms).
// `npm run measure:store-brand [-- output.json]`, with the URL of the local catalogo_test on stdin and the API compiled (about two minutes).
const TURNS = 3, median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

await lightPhotosStack(async ({ db, owner, storage, command, evaluate, poll, wait, viewport, go, restartApi }) => {
  const { catalog } = await seedBrandStore({ db, owner, storage }, { more: 28 }), url = `/c/${catalog.publicId}`, results = [];
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__m={lcp:0,cls:0,tasks:0};new PerformanceObserver(l=>{const e=l.getEntries().at(-1);__m.lcp=e.startTime;__m.what=(e.element?.tagName??'')+' '+(e.element?.innerText??'').slice(0,40)}).observe({type:'largest-contentful-paint',buffered:true});
    new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput){__m.cls+=e.value;if(e.value>.005)(__m.moved??=[]).push(Math.round(e.startTime)+' '+e.value.toFixed(3)+' '+e.sources.map(s=>(s.node?.nodeName??'')+'.'+(s.node?.className??'')+' '+Math.round(s.previousRect.y)+'/'+Math.round(s.previousRect.height)+'>'+Math.round(s.currentRect.y)+'/'+Math.round(s.currentRect.height)).join(' | '))}}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())__m.tasks+=Math.max(0,e.duration-50)}).observe({type:'longtask',buffered:true})` });
  /** `brand`: what changes in the brand by default, or null for the template before M-1. */
  const measure = async (name, brand) => {
    await restartApi(); // Its budget of requests starts again.
    if (brand) { await go("/login", "true"); const saved = await evaluate(`(async()=>{const at='/api/backend/store/brand';const read=await (await fetch(at)).json();const r=await fetch(at,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({operationId:crypto.randomUUID(),expectedVersion:read.result.version,brand:{...read.result.brand,...${JSON.stringify(brand)}}})});return r.status})()`); assert.equal(saved, 200, "BRAND"); }
    await viewport(375, 812); await go(url, "document.querySelector('[data-product-card]')"); assert.equal(await evaluate("Boolean(document.querySelector('[data-store-design]'))"), Boolean(brand));
    await command("Emulation.setCPUThrottlingRate", { rate: 4 }); await command("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
    const turns = [];
    for (let turn = 0; turn < TURNS; turn++) {
      await command("Page.navigate", { url: "about:blank" }); await command("Network.clearBrowserCache"); storage.served.length = 0;
      await go(url, "document.querySelector('[data-product-card]')"); await poll(() => evaluate("performance.now()>performance.timing.loadEventEnd-performance.timing.navigationStart+1500"));
      const shown = await evaluate(`(()=>{const n=performance.getEntriesByType('navigation')[0],all=performance.getEntriesByType('resource'),sum=test=>Math.round(all.filter(test).reduce((s,e)=>s+e.transferSize,0)/1024);return {ttfb:Math.round(n.responseStart),fcp:Math.round(performance.getEntriesByName('first-contentful-paint')[0].startTime),lcp:Math.round(__m.lcp),lcpElement:__m.what,cls:Math.round(__m.cls*1000)/1000,moved:(__m.moved??[]).join(' ; '),blocked:Math.round(__m.tasks),load:Math.round(n.loadEventEnd),htmlKB:Math.round(n.transferSize/1024),jsKB:sum(e=>/\\.js(\\?|$)/.test(e.name)),cssKB:sum(e=>/\\.css(\\?|$)/.test(e.name)),fontKB:sum(e=>/woff2/.test(e.name))}})()`);
      // The whole page, as someone who goes down it: the photos that arrive then must have their room too.
      await evaluate("(async()=>{for(let y=0;y<document.documentElement.scrollHeight;y+=500){scrollTo(0,y);await new Promise(r=>setTimeout(r,150))}})()"); await wait(800);
      turns.push({ ...shown, clsWhole: await evaluate("Math.round(__m.cls*1000)/1000"), photos: storage.served.length, photosKB: Math.round(storage.served.reduce((all, file) => all + file.bytes, 0) / 1024) });
    }
    await command("Emulation.setCPUThrottlingRate", { rate: 1 }); await command("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    results.push({ name, ...Object.fromEntries(Object.keys(turns[0]).map(key => [key, typeof turns[0][key] === "number" ? median(turns.map(turn => turn[key])) : turns[0][key]])) }); console.log(JSON.stringify(results.at(-1)));
  };
  await measure("Tecnología clásica", null); await measure("Tecnología Pro", {});
  const banner = await db.catalogBanner.findFirstOrThrow({ where: { catalogId: catalog.id } });
  await measure("Tecnología Pro, con foto de portada, aviso y textos largos", { notice: { enabled: true, text: "Envíos en la ciudad el mismo día · Pide por WhatsApp" }, cover: { enabled: true, title: "Protege tu celular desde el primer día", highlight: "con estilo.", subtitle: "Forros, vidrios y accesorios para tu modelo. Encuentra el tuyo en segundos y recíbelo donde estés.", buttons: [{ text: "Ver productos", target: "PRODUCTS", categoryId: null }], bannerId: banner.id } });
  assert.ok(results.slice(1).every(row => row.clsWhole < .05), "CLS_LIMIT_0.05");
  if (process.argv[2]) await fs.writeFile(process.argv[2], JSON.stringify(results, null, 2));
}, { production: true });
process.exit(0);
