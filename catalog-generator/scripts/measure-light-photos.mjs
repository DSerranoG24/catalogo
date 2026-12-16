import fs from "node:fs/promises";
import { lightPhotosStack, phonePhoto, seedPhotos, sharp } from "./light-photos-stack.mjs";

// P-1 (docs/product-photos.md): bytes of photos that Storage sends on each screen. `node scripts/measure-light-photos.mjs heavy|light <output.json>`,
// with the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
//   heavy: the photos as they are in production today (about 1.2 MB each, no thumbnails).
//   light: the same photos after compressing them (1600 px, WebP) and with their thumbnail of 400 px.
const [mode, output] = process.argv.slice(2);
if (!["heavy", "light"].includes(mode) || !output) throw new Error("Uso: heavy|light <salida.json>");
const CACHE = mode === "heavy" ? "max-age=3600" : "max-age=86400";
const webp = (bytes, side) => sharp(bytes).resize({ width: side, height: side, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
const object = (bytes, type) => ({ bytes, type, cacheControl: CACHE });

/** The synthetic photo has less detail than a real one: in `light` each file is filled up to the limit of the panel, which is the worst case. */
const upTo = (bytes, limit) => Buffer.concat([bytes, Buffer.alloc(Math.max(0, limit - bytes.length))]);
const original = await phonePhoto(), large = upTo(await webp(original, 1600), 300 * 1024), small = upTo(await webp(original, 400), 40 * 1024);
const logoLarge = await sharp(original).resize(800).png({ palette: true }).toBuffer();
const heavy = { extension: "jpg", files: () => ({ "": object(original, "image/jpeg") }) };
const light = { extension: "webp", files: () => ({ "": object(large, "image/webp"), ".thumb": object(small, "image/webp") }) };
const seeds = mode === "heavy" ? { photo: heavy, logo: heavy, banner: heavy }
  : { photo: light, logo: { extension: "png", files: () => ({ "": object(logoLarge, "image/png"), ".thumb": object(small, "image/webp") }) }, banner: { extension: "webp", files: () => ({ "": object(large, "image/webp") }) } };

await lightPhotosStack(async ({ db, owner, storage, command, evaluate, poll, wait, viewport, go, restartApi }) => {
  const { big, catalog } = await seedPhotos({ db, owner, storage }, seeds);
  const settle = async () => { let last = -1, since = Date.now(); while (Date.now() - since < 1500) { if (storage.served.length !== last) { last = storage.served.length; since = Date.now(); } await wait(100); } };
  const taken = () => { const bytes = storage.served.reduce((sum, file) => sum + file.bytes, 0), files = storage.served.length; storage.served.length = 0; return { files, bytes }; };
  const add = (a, b) => ({ files: a.files + b.files, bytes: a.bytes + b.bytes });
  const bottom = () => evaluate(`(async()=>{for(let turn=0;turn<30;turn++){let moved=false;for(const e of [document.scrollingElement,...document.querySelectorAll('*')]){if(e.scrollHeight>e.clientHeight+4&&(e===document.scrollingElement||/auto|scroll/.test(getComputedStyle(e).overflowY))){const before=e.scrollTop;e.scrollTop+=700;moved||=e.scrollTop!==before}}await new Promise(r=>setTimeout(r,120));if(!moved)break}})()`);
  const single = await db.inventoryProduct.findFirstOrThrow({ where: { ownerId: owner.id, name: "Producto 01" } });
  const screens = [
    { name: "Inventario: lista (24 de 60 productos)", url: "/dashboard/inventario", ready: "document.querySelectorAll('[data-product-row]').length===24" },
    { name: "Ficha con 67 variantes", url: `/dashboard/inventario?producto=${big.id}`, ready: "document.querySelector('#inventory-product-title')&&document.querySelector('#tab-card')", act: async () => { await evaluate("document.querySelector('#tab-card').click()"); await poll(() => evaluate("Boolean(document.querySelector('[data-general-photos]'))")); } },
    { name: "Vender", url: "/dashboard/ventas", ready: "document.querySelectorAll('[data-product],[data-product-group]').length>5" },
    { name: "Catálogo: productos y vista previa", url: "/dashboard/catalogo", ready: "document.querySelectorAll('[data-store-row]').length>5" },
    { name: "Tienda: lista (celular)", url: `/c/${catalog.publicId}`, ready: "document.querySelectorAll('[data-product-card]').length>5", width: 375 },
    { name: "Tienda: un producto (celular)", url: `/c/${catalog.publicId}/producto/${single.id}`, ready: "document.querySelector('h1')", width: 375 },
  ];
  const results = [];
  for (const screen of screens) {
    await restartApi(); await viewport(screen.width ?? 1440); await command("Page.navigate", { url: "about:blank" }); await command("Network.clearBrowserCache"); taken();
    const visit = async () => { await go(screen.url, screen.ready); await screen.act?.(); await settle(); const load = taken(); await bottom(); await settle(); return { load, whole: add(load, taken()) }; };
    const first = await visit(); await command("Page.navigate", { url: "about:blank" }); const again = await visit();
    results.push({ name: screen.name, load: first.load, whole: first.whole, again: again.whole });
    console.log(JSON.stringify(results.at(-1)));
  }
  // What a shared link costs: the image of the card, read by the server of the panel.
  taken();
  const report = { mode, sizes: { original: original.length, large: large.length, thumbnail: small.length }, results };
  await fs.writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report.sizes));
});
process.exit(0);
