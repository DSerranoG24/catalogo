import assert from "node:assert/strict";
import { fitInside, LOGO_SIDE, PhotoError, PHOTO_BYTES, PHOTO_SIDE, preparePhoto, THUMBNAIL_BYTES, THUMBNAIL_SIDE } from "../lib/photo-compress.mjs";
import { sharedImageUrl } from "../lib/shared-image-source.mjs";

// P-1 (docs/product-photos.md): the steps that reduce a photo, with a canvas that only computes sizes. The real one: verify-light-photos-browser.mjs.
const file = (name, type, bytes = 4 * 1024 * 1024) => Object.defineProperty(new File(["x"], name, { type }), "size", { value: bytes });
/** Each pixel weighs `density` bytes at full quality. `types`: what this browser can write; what it cannot comes out as PNG. */
function canvas({ width = 4000, height = 3000, density = 0.3, types = ["image/webp", "image/jpeg", "image/png"], transparent = false } = {}) {
  const drawn = [], state = { closed: 0 };
  return { drawn, state, tools: {
    decode: async () => ({ width, height, close: () => state.closed++ }),
    transparent: () => transparent,
    async draw(_source, size, type, quality) {
      drawn.push({ ...size, type, quality });
      return new Blob([new Uint8Array(Math.round(size.width * size.height * density * (quality ?? 1)))], { type: types.includes(type) ? type : "image/png" });
    },
  } };
}

assert.deepEqual(fitInside(4000, 3000, 1600), { width: 1600, height: 1200 });
assert.deepEqual(fitInside(3000, 4000, 400), { width: 300, height: 400 });
assert.deepEqual(fitInside(640, 480, 1600), { width: 640, height: 480 }, "never enlarged");
assert.deepEqual(fitInside(5000, 1, 400), { width: 400, height: 1 });

// The usual photo: 1600 px and 400 px, WebP at 0.8.
{
  const { tools, drawn, state } = canvas({ density: 0.15 });
  const { image, thumbnail } = await preparePhoto(file("IMG 1.JPG", "image/jpeg"), "photo", tools);
  assert.deepEqual(drawn, [{ width: 1600, height: 1200, type: "image/webp", quality: 0.8 }, { width: 400, height: 300, type: "image/webp", quality: 0.8 }]);
  assert.deepEqual([image.name, image.type, thumbnail.name, thumbnail.type], ["IMG 1.webp", "image/webp", "IMG 1.thumb.webp", "image/webp"]);
  assert.ok(image.size <= PHOTO_BYTES && thumbnail.size <= THUMBNAIL_BYTES); assert.equal(state.closed, 1);
}
// A photo with a lot of detail: less quality and, if that is not enough, smaller. Always within the limits.
for (const density of [0.3, 0.6, 2, 8]) {
  const { tools, drawn } = canvas({ density });
  const { image, thumbnail } = await preparePhoto(file("a.png", "image/png"), "photo", tools);
  assert.ok(image.size <= PHOTO_BYTES, `${density}: ${image.size}`); assert.ok(thumbnail.size <= THUMBNAIL_BYTES, `${density}: ${thumbnail.size}`);
  assert.ok(drawn.every(step => Math.max(step.width, step.height) <= PHOTO_SIDE)); assert.ok(drawn.some(step => step.width === THUMBNAIL_SIDE));
}
// Without WebP (Safari answers PNG): both in JPEG.
{
  const { tools } = canvas({ types: ["image/jpeg", "image/png"] });
  const { image, thumbnail } = await preparePhoto(file("a.webp", "image/webp"), "photo", tools);
  assert.deepEqual([image.type, image.name, thumbnail.type], ["image/jpeg", "a.jpg", "image/jpeg"]);
  await assert.rejects(preparePhoto(file("a.jpg", "image/jpeg"), "photo", canvas({ types: [] }).tools), PhotoError);
}
// A banner has no thumbnail; a logo stays PNG (with transparency) or JPEG, which the PDF reads.
assert.equal((await preparePhoto(file("b.jpg", "image/jpeg"), "banner", canvas().tools)).thumbnail, null);
for (const [transparent, type] of [[true, "image/png"], [false, "image/jpeg"]]) {
  const { tools, drawn } = canvas({ transparent });
  const { image, thumbnail } = await preparePhoto(file("logo.webp", "image/webp"), "logo", tools);
  assert.deepEqual([image.type, thumbnail.type], [type, type]); assert.equal(drawn[0].width, LOGO_SIDE); assert.ok(image.size <= PHOTO_BYTES);
}
// What cannot be prepared says why, in Spanish.
for (const [bad, tools, message] of [
  [file("a.gif", "image/gif"), canvas().tools, /JPG, PNG o WebP/], [file("a.jpg", "image/jpeg", 0), canvas().tools, /vacío/],
  [file("a.jpg", "image/jpeg", 20 * 1024 * 1024 + 1), canvas().tools, /más de 20 MB/], [file("a.jpg", "image/jpeg"), canvas({ width: 10000, height: 5000 }).tools, /40 megapíxeles/],
  [file("a.jpg", "image/jpeg"), { ...canvas().tools, decode: async () => { throw new Error("InvalidStateError"); } }, /No se pudo leer esa foto/],
  [file("a.jpg", "image/jpeg"), { ...canvas().tools, draw: async () => null }, /Este navegador no pudo/],
]) await assert.rejects(preparePhoto(bad, "photo", tools), error => error instanceof PhotoError && message.test(error.message));
// P-2: what the sharing card may download: our files in Supabase and in R2, with any public domain, and nothing else.
{
  const a = "0b8f0a52-5b0e-4c57-9d59-3f1b7a3f2d11", r2 = "3f1b7a3f-5b0e-8c57-9d59-0b8f0a520b8f", supabase = "https://abc123.supabase.co/storage/v1/object/sign/product-images/";
  for (const url of [`${supabase}${a}/branding/${a}.png?token=x`, `https://pub-0123456789abcdef0123456789abcdef.r2.dev/${a}/inventory/products/${a}/${r2}.webp`, `https://fotos.tienda.co/${a}/business/${r2}.thumb.png`]) assert.equal(sharedImageUrl(url).href, url);
  for (const url of [`http://pub-1.r2.dev/${a}/business/${r2}.png`, `https://pub-1.r2.dev/${a}/business/${a}.png`, `https://pub-1.r2.dev/${a}/service/${a}/${r2}.webp`, `https://pub-1.r2.dev/${a}/business/${r2}.png?x=1`, `https://127.0.0.1/${a}/business/${r2}.png`,
    `https://[::1]/${a}/business/${r2}.png`, `https://localhost/${a}/business/${r2}.png`, `https://metadata.google.internal/${a}/business/${r2}.png`, `https://x.co:8443/${a}/business/${r2}.png`, `https://u:p@x.co/${a}/business/${r2}.png`, "https://x.co/otra.png", `https://abc.supabase.co.x.co/storage/v1/object/sign/product-images/a.png`]) assert.throws(() => sharedImageUrl(url), url);
}
console.log("PHOTO_COMPRESS_OK");
