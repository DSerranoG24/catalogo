import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { lightPhotosStack, phonePhoto, sharp } from "./light-photos-stack.mjs";

// P-2 (docs/product-photos.md), in Chrome with the real panel, API and PostgreSQL and both storages simulated: `npm run test:r2-photos-browser`, with
// the URL of the local catalogo_test on stdin and the API compiled (`npm run build` in catalog-api).
const passed = [], small = file => file.replace(/(\.[a-z]+)$/, ".thumb$1"), inR2 = file => /\/[0-9a-f]{8}-[0-9a-f]{4}-8[^/]+$/.test(file);
const photo = await phonePhoto(30, { width: 2400, height: 1800 }), webp = side => sharp(photo).resize({ width: side }).webp().toBuffer();
const large = await webp(1600), little = await webp(400);

await lightPhotosStack(async ({ db, owner, storage, cloud, folder, evaluate, poll, wait, go, viewport, setFile, command, restartApi, errors, apiUrl, requireApi }) => {
  const reference = async (name, sku) => {
    const row = await db.inventoryProduct.create({ data: { ownerId: owner.id, name, storeHidden: false } });
    const item = await db.inventoryItem.create({ data: { userId: owner.id, productId: row.id, name, sku, stock: 5 } });
    await db.itemCommercialTerms.create({ data: { itemId: item.id, userId: owner.id, unitSalePrice: 25000n } });
    return row;
  };
  const fresh = await reference("Funda nueva", "R2-1"), before = await reference("Funda de antes", "R2-2");
  // As P-1 left it in Supabase.
  const oldPhoto = `${owner.id}/inventory/products/${before.id}/${randomUUID()}.webp`;
  for (const [file, bytes] of [[oldPhoto, large], [small(oldPhoto), little]]) storage.objects.set(file, { bytes, type: "image/webp", cacheControl: "max-age=86400" });
  await db.inventoryProductImage.create({ data: { ownerId: owner.id, productId: before.id, storagePath: oldPhoto, isPrimary: true } });
  await db.businessProfile.create({ data: { ownerId: owner.id, businessName: "Tienda de prueba", whatsappPhone: "+573000000000" } });
  const catalog = await db.catalog.create({ data: { userId: owner.id, name: "Tienda de prueba", slug: "tienda", whatsappPhone: "+573000000000", active: true } });
  const inSupabase = () => [...storage.objects.keys()].sort(), untouched = inSupabase();
  const picture = path.join(folder, "IMG_1.jpg"), logo = path.join(folder, "logo.png"); await fs.writeFile(picture, photo);
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><circle cx="450" cy="450" r="400" fill="#2563eb"/></svg>')).png().toFile(logo);
  const inPublic = (stored, thumbnail = true) => { for (const file of thumbnail ? [stored, small(stored)] : [stored]) { assert.ok(inR2(file), file); const object = cloud.publicFiles.get(file); assert.ok(object, file); assert.equal(object.cacheControl, "public, max-age=31536000, immutable"); } };

  // 1. Upload from the panel with STORAGE_PROVIDER=r2: a photo, a logo and a banner.
  await go(`/dashboard/inventario?producto=${fresh.id}`, "document.querySelector('#tab-card')"); await evaluate("document.querySelector('#tab-card').click()");
  await poll(() => evaluate("Boolean(document.querySelector('[data-general-upload]'))"), 30000, "card"); await setFile("[data-general-upload]", [picture]);
  await poll(async () => await db.inventoryProductImage.count({ where: { productId: fresh.id } }) === 1, 60000, "photo");
  const stored = (await db.inventoryProductImage.findFirstOrThrow({ where: { productId: fresh.id } })).storagePath; inPublic(stored);
  await poll(() => evaluate(`[...document.querySelectorAll('[data-general-photo] img')].some(i=>i.src.startsWith(${JSON.stringify(cloud.publicUrl)})&&i.complete&&i.naturalWidth>0)`), 30000, "photo in the panel");
  await go("/dashboard/cuenta/negocio", "document.querySelector('#business-logo-file')"); await setFile("#business-logo-file", [logo]);
  await poll(async () => { if ((await db.businessProfile.findFirstOrThrow()).logoUrl) return true; await evaluate("document.querySelector('[data-business-save]:not(:disabled)')?.click()"); return false; }, 30000, "logo");
  inPublic((await db.businessProfile.findFirstOrThrow()).logoUrl);
  const banner = await evaluate(`(async()=>{const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=400;canvas.getContext('2d').fillRect(0,0,1200,400);const blob=await new Promise(r=>canvas.toBlob(r,'image/webp'));const body=new FormData();for(const [k,v] of Object.entries({title:'Promoción',linkType:'PRODUCT',linkValue:${JSON.stringify(fresh.id)},active:'true'}))body.append(k,v);body.append('image',blob,'b.webp');const r=await fetch('/api/backend/catalogs/${catalog.id}/banners',{method:'POST',body});return{status:r.status,text:await r.text()}})()`);
  assert.equal(banner.status, 201, banner.text); inPublic((await db.catalogBanner.findFirstOrThrow()).imagePath, false);
  assert.deepEqual(inSupabase(), untouched, "nothing new in Supabase"); assert.equal(cloud.privateFiles.size, 0);
  passed.push("con STORAGE_PROVIDER=r2, la foto, el logo y el banner subidos desde el panel quedan en el bucket público, con su miniatura y caché de un año");

  // 2. The store: the new one by its public URL, the one of before from Supabase.
  const cards = () => evaluate("[...document.querySelectorAll('[data-product-card]')].map(card=>({text:card.textContent,image:[...card.querySelectorAll('img')].map(i=>({src:i.src,ok:i.complete&&i.naturalWidth>0}))[0]??null}))");
  const card = async name => (await cards()).find(value => value.text.includes(name));
  await viewport(1440); await go(`/c/${catalog.publicId}`, "document.querySelectorAll('[data-product-card]').length===2");
  await poll(async () => (await card("Funda nueva")).image?.ok && (await card("Funda de antes")).image?.ok, 30000, "both photos");
  assert.equal((await card("Funda nueva")).image.src, `${cloud.publicUrl}/${small(stored)}`); assert.ok((await card("Funda de antes")).image.src.startsWith(`${storage.url}/storage/v1/object/sign/`));
  const text = await (await fetch(`${apiUrl}/public/catalogs/${catalog.publicId}`)).text();
  for (const secret of [cloud.env.R2_ACCESS_KEY_ID, cloud.env.R2_SECRET_ACCESS_KEY, cloud.env.R2_PRIVATE_BUCKET, cloud.endpoint, "X-Amz-"]) assert.ok(!text.includes(secret), "nothing private in a public answer");
  passed.push("la tienda muestra la foto nueva por su URL pública, sin firma, junto a una foto anterior que sigue en Supabase");

  await wait(500); cloud.state.served.length = 0; await restartApi();
  await command("Page.navigate", { url: "about:blank" }); await go(`/c/${catalog.publicId}`, "document.querySelectorAll('[data-product-card]').length===2");
  await poll(async () => (await card("Funda nueva")).image?.ok, 30000, "second visit"); await wait(1000);
  assert.deepEqual(cloud.state.served, []);
  passed.push("en la segunda visita, aun con la API reiniciada, no se vuelve a descargar ninguna foto de R2");

  // 3. Supabase restricted, as until January 1st: the page stays, with the photos of R2. Afterwards the old ones come back.
  storage.state.down = true; await restartApi();
  for (const [url, ready] of [[`/c/${catalog.publicId}`, "document.querySelectorAll('[data-product-card]').length===2"], ["/dashboard/inventario", "document.querySelectorAll('[data-product-row]').length===2"], ["/dashboard/catalogo", "document.querySelector('main')"]]) {
    await go(url, ready); await poll(() => evaluate(`[...document.images].some(i=>i.src.startsWith(${JSON.stringify(cloud.publicUrl)})&&i.complete&&i.naturalWidth>0)`), 60000, `${url} without Supabase`);
  }
  storage.state.down = false; await restartApi(); await go(`/c/${catalog.publicId}`, "document.querySelectorAll('[data-product-card]').length===2");
  await poll(async () => (await card("Funda de antes")).image?.ok, 30000, "the old photo again");
  passed.push("con Supabase restringido, la tienda, Inventario y Catálogo abren con las fotos de R2; las anteriores vuelven cuando responde");

  // 4. A private photo (the mechanism F4-2 will use): only a signed and current URL opens it.
  const { createStorage } = requireApi("./dist/services/storage/index.js"), files = createStorage({ ...cloud.env, NODE_ENV: "test" }), secret = `${owner.id}/service/${randomUUID()}/${files.newFileId()}.webp`;
  await files.r2.put(secret, large, { contentType: "image/webp" });
  assert.ok(cloud.privateFiles.has(secret) && !cloud.publicFiles.has(secret)); assert.equal(files.r2.publicUrl(secret), null);
  const opens = url => evaluate(`new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image.naturalWidth>0);image.onerror=()=>resolve(false);image.src=${JSON.stringify(url)}})`);
  const signed = await files.r2.signedUrl(secret, 600), other = new URL(signed), longer = new URL(signed);
  assert.equal(await opens(signed), true);
  other.pathname = other.pathname.replace(owner.id, randomUUID()); longer.searchParams.set("X-Amz-Expires", "86400");
  const brief = await files.r2.signedUrl(secret, 1); await wait(2200);
  for (const [why, url] of [["without a signature", signed.split("?")[0]], ["another file", other.href], ["more time", longer.href], ["expired", brief], ["public address", `${cloud.publicUrl}/${secret}`]]) assert.equal(await opens(url), false, why);
  passed.push("la foto privada solo abre con una URL firmada vigente: sin firma, caducada, alterada o por la dirección pública, no");
  assert.deepEqual(errors, []);
}, { r2: true }).catch(error => { for (const line of passed) console.log(`✓ ${line}`); console.error(error); process.exit(1); });
for (const line of passed) console.log(`✓ ${line}`);
console.log(`R2_PHOTOS_BROWSER_OK ${passed.length}`);
process.exit(0);
