import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { lightPhotosStack, phonePhoto, seedPhotos, sharp } from "./light-photos-stack.mjs";

// P-1 (docs/product-photos.md), in Chrome with the real panel, API and PostgreSQL: `npm run test:light-photos-browser`, with the URL of the
// local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
const PHOTO = 300 * 1024, THUMBNAIL = 40 * 1024, passed = [];
const small = file => file.replace(/(\.[a-z]+)$/, ".thumb$1"), isSmall = file => /\.thumb\.[a-z]+$/.test(file);
const photo = await sharp(await phonePhoto(30, { width: 4032, height: 3024, quality: 97, grain: 16 })).withExif({ IFD0: { Model: "TELEFONO-PRIVADO" } }).withMetadata({ orientation: 6 }).jpeg({ quality: 99 }).toBuffer();
assert.ok(photo.length > 4 * 1024 * 1024 && photo.includes("TELEFONO-PRIVADO"), `${photo.length}`);
const webp = side => sharp(photo).rotate().resize({ width: side, height: side, fit: "inside" }).webp({ quality: 80 }).toBuffer();
const object = (bytes, type = "image/webp") => ({ bytes, type, cacheControl: "max-age=86400" }), large = object(await webp(1600)), little = object(await webp(400));
const both = { extension: "webp", files: () => ({ "": large, ".thumb": little }) };

await lightPhotosStack(async ({ db, owner, storage, folder, evaluate, poll, wait, viewport, go, setFile, command, errors, apiUrl }) => {
  const { catalog, big } = await seedPhotos({ db, owner, storage }, { photo: both, logo: both, banner: { extension: "webp", files: () => ({ "": large }) } });
  const settle = async () => { let last = -1, since = Date.now(); while (Date.now() - since < 1500) { if (storage.served.length !== last) { last = storage.served.length; since = Date.now(); } await wait(100); } };
  const taken = () => storage.served.splice(0).map(file => file.path);
  const bottom = () => evaluate(`(async()=>{for(let turn=0;turn<40;turn++){let moved=false;for(const e of [document.scrollingElement,...document.querySelectorAll('*')]){if(e.scrollHeight>e.clientHeight+4&&(e===document.scrollingElement||/auto|scroll/.test(getComputedStyle(e).overflowY))){const before=e.scrollTop;e.scrollTop+=700;moved||=e.scrollTop!==before}}await new Promise(r=>setTimeout(r,120));if(!moved)break}})()`);
  const picture = path.join(folder, "IMG_4032.jpg"), logo = path.join(folder, "logo.png");
  await fs.writeFile(picture, photo);
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200"><circle cx="600" cy="600" r="500" fill="#2563eb"/></svg>')).png().toFile(logo);
  const check = async (stored, { png = false, upright = true } = {}) => {
    const image = storage.objects.get(stored), thumb = storage.objects.get(small(stored));
    assert.ok(image && thumb, `${stored} without its thumbnail`);
    const type = png ? "image/png" : "image/webp", size = await sharp(image.bytes).metadata(), thumbSize = await sharp(thumb.bytes).metadata();
    assert.deepEqual([image.type, thumb.type, image.cacheControl], [type, type, "max-age=86400"]);
    assert.ok(image.bytes.length <= PHOTO && thumb.bytes.length <= THUMBNAIL, `${image.bytes.length} ${thumb.bytes.length}`);
    assert.ok(Math.max(size.width, size.height) <= 1600 && Math.max(thumbSize.width, thumbSize.height) <= 400);
    if (!png) { assert.equal(size.height > size.width, upright); assert.ok(!image.bytes.includes("TELEFONO-PRIVADO"), "no metadata of the phone"); }
    return `${Math.round(image.bytes.length / 1024)} KB y ${Math.round(thumb.bytes.length / 1024)} KB`;
  };

  // 1. The photo of a phone: general and of a variant.
  const product = await db.inventoryProduct.findFirstOrThrow({ where: { ownerId: owner.id, name: "Producto 01" } });
  const openCard = async id => { await go(`/dashboard/inventario?producto=${id}`, "document.querySelector('#tab-card')"); await evaluate("document.querySelector('#tab-card').click()"); await poll(() => evaluate("Boolean(document.querySelector('[data-general-upload]'))"), 30000, "card"); };
  await openCard(product.id); await setFile("[data-general-upload]", [picture]);
  await poll(async () => (await db.inventoryProductImage.count({ where: { productId: product.id } })) === 2, 60000, "general photo");
  const general = (await db.inventoryProductImage.findMany({ where: { productId: product.id }, orderBy: { createdAt: "desc" } }))[0].storagePath;
  passed.push(`una foto de ${(photo.length / 1024 / 1024).toFixed(1)} MB se guarda en WebP derecha y sin datos del teléfono: ${await check(general)}`);

  // 2. An API before P-1 refuses the extra file: the same photo goes again without it.
  await poll(() => evaluate("document.querySelectorAll('[data-general-photo]').length===2&&!document.querySelector('[data-general-upload]').disabled"), 30000, "two photos");
  await evaluate(`(()=>{const real=window.fetch;window.sent=[];window.fetch=(input,init)=>{if(init?.body instanceof FormData){const has=init.body.has('thumbnail');window.sent.push(has);if(has)return Promise.resolve(new Response(JSON.stringify({success:false,error:'IMAGE_INVALID',message:'x'}),{status:400,headers:{'Content-Type':'application/json'}}))}return real(input,init)}})()`);
  await setFile("[data-general-upload]", [picture]);
  await poll(async () => (await db.inventoryProductImage.count({ where: { productId: product.id } })) === 3, 60000, "older API");
  assert.deepEqual(await evaluate("window.sent"), [true, false]);
  passed.push("con una API anterior, la foto se envía otra vez sin miniatura y se guarda una sola vez");

  // 3. What is not a photo, and a photo not reduced, say it in Spanish.
  await openCard(product.id); const broken = path.join(folder, "rota.jpg"); await fs.writeFile(broken, "no es una foto"); await setFile("[data-general-upload]", [broken]);
  await poll(() => evaluate("document.querySelector('[data-general-photos] [role=alert]')?.textContent.includes('No se pudo leer esa foto. Prueba con otra.')"), 20000, "broken");
  const heavy = await evaluate(`(async()=>{const body=new FormData();body.append('operationId',crypto.randomUUID());body.append('image',new Blob([new Uint8Array(2*1024*1024)],{type:'image/jpeg'}),'a.jpg');const r=await fetch('/api/backend/inventory/products/${product.id}/images',{method:'POST',body});return{status:r.status,body:await r.json()}})()`);
  assert.equal(heavy.status, 413); assert.match(heavy.body.message, /^La foto pesa más de 1,5 MB/);
  assert.equal(await db.inventoryProductImage.count({ where: { productId: product.id } }), 3);
  passed.push("un archivo dañado y uno de más de 1,5 MB se rechazan con un mensaje claro");

  // 4. The logo: PNG, so that the PDF of the quotations can draw it.
  await go("/dashboard/cuenta/negocio", "document.querySelector('#business-logo-file')"); const before = (await db.businessProfile.findFirstOrThrow()).logoUrl;
  await setFile("#business-logo-file", [logo]);
  await poll(async () => { if ((await db.businessProfile.findFirstOrThrow()).logoUrl !== before) return true; await evaluate("document.querySelector('[data-business-save]:not(:disabled)')?.click()"); return false; }, 30000, "logo");
  passed.push(`el logo con transparencia sigue en PNG: ${await check((await db.businessProfile.findFirstOrThrow()).logoUrl, { png: true })}`);
  await settle(); taken();

  // 5. The lists: only thumbnails, and only the ones near the screen.
  const without = new Set([...storage.objects.keys()].filter(file => !isSmall(file) && !storage.objects.has(small(file))));
  const onlySmall = (files, where) => { const wrong = files.filter(file => !isSmall(file) && !without.has(file)); assert.deepEqual(wrong, [], `${where}: large photos`); };
  for (const [name, url, ready, total, width] of [
    ["Inventario", "/dashboard/inventario", "document.querySelectorAll('[data-product-row]').length===24", 24, 1440],
    ["Vender", "/dashboard/ventas", "document.querySelectorAll('[data-product],[data-product-group]').length>5", 24, 1440],
    ["Tienda", `/c/${catalog.publicId}`, "document.querySelectorAll('[data-product-card]').length>5", 24, 375],
  ]) {
    await command("Page.navigate", { url: "about:blank" }); await command("Network.clearBrowserCache"); await viewport(width, 700); await settle(); taken();
    await go(url, ready); await settle(); const load = taken(); await bottom(); await settle(); const whole = [...load, ...taken()];
    onlySmall(whole, name); assert.ok(load.length > 0 && load.length < whole.length, `${name}: ${load.length} of ${whole.length}`); assert.ok(whole.length >= total - 2, `${name}: ${whole.length}`);
    await command("Page.navigate", { url: "about:blank" }); await go(url, ready); await bottom(); await settle();
    assert.deepEqual(taken(), [], `${name}: the second visit`);
    passed.push(`${name}: solo miniaturas; ${load.length} al abrir y ${whole.length} al recorrerla; 0 en la segunda visita`);
  }

  // 6. The page of a product: the photo, large; its strip, small.
  await command("Page.navigate", { url: "about:blank" }); await settle(); taken();
  await go(`/c/${catalog.publicId}/producto/${product.id}`, "document.querySelector('h1')"); await poll(() => evaluate("[...document.images].some(image=>image.complete&&image.naturalWidth>400)"), 30000, "large photo"); await bottom(); await settle(); const page = taken();
  assert.equal(page.filter(file => !isSmall(file) && !without.has(file)).length, 1, page.join("\n")); assert.ok(page.filter(isSmall).length >= 2, page.join("\n"));
  passed.push("el detalle público descarga grande solo la foto que se ve; la tira de fotos y el logo, en miniatura");

  // 7. C-10: a product whose 67 variants all have their own photo, with general photos and without them. The first variant has no price: it is not in
  // the store, so the photo is the one of the second.
  const [first, second] = await db.inventoryItem.findMany({ where: { productId: big.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2, include: { images: true } });
  await db.itemCommercialTerms.delete({ where: { itemId: first.id } });
  const cover = (await db.inventoryProductImage.findFirstOrThrow({ where: { productId: big.id, isPrimary: true } })).storagePath;
  const shows = async (url, scope, file) => {
    await go(url, scope);
    await poll(() => evaluate(`(()=>{const root=${scope};root.scrollIntoView();return !root.textContent.includes('Fotografía por añadir')&&[...root.querySelectorAll('img')].some(i=>i.src.includes(${JSON.stringify(file)})&&i.complete&&i.naturalWidth>0)})()`), 30000, `${url}: the photo of the card`);
  };
  await viewport(1440);
  for (const [expected, why] of [[cover, "general"], [second.images[0].storagePath, "without general photos"]]) {
    if (why !== "general") await db.inventoryProductImage.deleteMany({ where: { productId: big.id } });
    const card = `[...document.querySelectorAll('[data-product-card]')].find(e=>e.textContent.includes('Aa Funda con 67 modelos'))`;
    await shows(`/c/${catalog.publicId}`, card, small(expected));
    // Nothing chosen yet: with more than 12 variants the buyer chooses.
    await shows(`/c/${catalog.publicId}/producto/${big.id}`, "document.querySelector('main')", expected);
    await shows("/dashboard/catalogo", `document.querySelector('[data-store-row="${big.id}"]')`, small(expected));
    await shows("/dashboard/inventario?q=Aa%20Funda", `document.querySelector('[data-product-row="${big.id}"]')`, small(expected));
    await shows("/dashboard/ventas", `document.querySelector('[data-product-group="${big.id}"]')`, small(expected));
  }
  passed.push("un producto con todas las variantes con foto propia muestra la general y, sin ella, la de la primera variante en la tienda: tarjeta, página, Catálogo, Inventario y Vender");
  assert.ok((await fetch(`${apiUrl}/public/catalogs/${catalog.publicId}`)).ok);
  assert.deepEqual(errors, []);
}).catch(error => { for (const line of passed) console.log(`✓ ${line}`); console.error(error); process.exit(1); });
for (const line of passed) console.log(`✓ ${line}`);
console.log(`LIGHT_PHOTOS_BROWSER_OK ${passed.length}`);
process.exit(0);
