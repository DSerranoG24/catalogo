// P-1 (docs/product-photos.md): every photo is reduced in the browser before it is sent: the photo itself and the thumbnail the lists show.
// The steps take the browser as a parameter, so scripts/verify-photo-compress.mjs checks the sizes and the fallbacks without one.

export const PHOTO_SIDE = 1600, PHOTO_BYTES = 300 * 1024;
export const THUMBNAIL_SIDE = 400, THUMBNAIL_BYTES = 40 * 1024;
/** Logos are shown at 160 px at most, and the PDF of a quotation only reads PNG and JPEG. */
export const LOGO_SIDE = 800;
const SOURCE_BYTES = 20 * 1024 * 1024, SOURCE_PIXELS = 40_000_000;
const QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4], SHRINK = 0.8, MIN_SIDE = 64;
const EXTENSION = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };

/** Its message is written for the person who chose the photo. */
export class PhotoError extends Error { constructor(message) { super(message); this.name = "PhotoError"; } }

/** Fits in a square of `side`, without enlarging. */
export function fitInside(width, height, side) {
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The first result within `budget`: first less quality and then, smaller. PNG has no quality: only the size changes. Null if this browser
 * cannot write that type (Safari answers PNG when asked for WebP).
 */
async function encode(draw, source, { side, budget, type }) {
  for (let limit = side, smallest = null; ; limit = Math.round(limit * SHRINK)) {
    const size = fitInside(source.width, source.height, limit);
    for (const quality of type === "image/png" ? [undefined] : limit === side ? QUALITIES : QUALITIES.slice(-1)) {
      const blob = await draw(source, size, type, quality);
      if (!blob) throw new PhotoError("Este navegador no pudo preparar la foto. Prueba con otra o desde otro navegador.");
      if (blob.type !== type) return null;
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (smallest.size <= budget) return smallest;
    }
    if (limit * SHRINK < MIN_SIDE) return smallest;
  }
}

const browser = {
  decode: file => createImageBitmap(file, { imageOrientation: "from-image" }),
  async draw(source, size, type, quality) {
    const canvas = document.createElement("canvas");
    try {
      canvas.width = size.width; canvas.height = size.height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      // JPEG has no transparency: without this, the empty parts would be black.
      if (type === "image/jpeg") { context.fillStyle = "#fff"; context.fillRect(0, 0, size.width, size.height); }
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, size.width, size.height);
      return await new Promise(resolve => canvas.toBlob(resolve, type, quality));
    } finally { canvas.width = 0; canvas.height = 0; }
  },
  transparent(source) {
    const canvas = document.createElement("canvas"), size = fitInside(source.width, source.height, 200);
    canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return true;
    context.drawImage(source, 0, 0, size.width, size.height);
    const { data } = context.getImageData(0, 0, size.width, size.height);
    for (let index = 3; index < data.length; index += 4) if (data[index] < 250) return true;
    return false;
  },
};

/**
 * The photo ready to send and its thumbnail, both of the same type (the server derives the name of one from the other).
 *   photo: WebP, or JPEG if the browser does not write WebP.
 *   banner: the same, without thumbnail: it is always shown large.
 *   logo: PNG if it has transparency and JPEG if not, for the PDF of the quotations.
 * Encoding again also drops what the camera writes in the file (place, date and model).
 */
export async function preparePhoto(file, kind = "photo", tools = browser) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new PhotoError("La foto debe ser JPG, PNG o WebP.");
  if (!file.size) throw new PhotoError("Ese archivo está vacío. Elige otra foto.");
  if (file.size > SOURCE_BYTES) throw new PhotoError("La foto pesa más de 20 MB. Elige una más liviana.");
  let source;
  try { source = await tools.decode(file); } catch { throw new PhotoError("No se pudo leer esa foto. Prueba con otra."); }
  try {
    if (!source.width || !source.height || source.width * source.height > SOURCE_PIXELS) throw new PhotoError("La foto es demasiado grande (más de 40 megapíxeles). Elige otra.");
    const types = kind === "logo" ? [tools.transparent(source) ? "image/png" : "image/jpeg"] : ["image/webp", "image/jpeg"];
    const side = kind === "logo" ? LOGO_SIDE : PHOTO_SIDE;
    for (const type of types) {
      const image = await encode(tools.draw, source, { side, budget: PHOTO_BYTES, type });
      if (!image) continue;
      const thumbnail = kind === "banner" ? null : await encode(tools.draw, source, { side: THUMBNAIL_SIDE, budget: THUMBNAIL_BYTES, type });
      const name = `${file.name.replace(/\.[^.]+$/, "") || "foto"}`, extension = EXTENSION[type];
      return { image: new File([image], `${name}.${extension}`, { type }), thumbnail: thumbnail && new File([thumbnail], `${name}.thumb.${extension}`, { type }) };
    }
    throw new PhotoError("Este navegador no pudo preparar la foto. Prueba con otra o desde otro navegador.");
  } finally { source.close?.(); }
}
