import "server-only";
import { sharedImageUrl } from "@/lib/shared-image-source.mjs";

// The photos of our own storage that this server reads: the sharing card (…/og) and the icon of a store (…/icono, M-1).
const MAX_BYTES = 5 * 1024 * 1024;
export type SharedImage = { bytes: Uint8Array<ArrayBuffer>; mime: string };

function imageMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return "image/png";
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start,end));
  if (ascii(0,4) === "RIFF" && ascii(8,12) === "WEBP") return "image/webp";
  if (["GIF87a", "GIF89a"].includes(ascii(0,6))) return "image/gif";
  return null;
}
export async function downloadImage(source: string): Promise<SharedImage> {
  const url = sharedImageUrl(source);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store", redirect: "error", credentials: "omit" });
    if (!response.ok || !response.body) throw new Error("Image unavailable");
    if (Number(response.headers.get("content-length")) > MAX_BYTES) { await response.body.cancel(); throw new Error("Image too large"); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) throw new Error("Image too large");
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const mime = imageMime(bytes);
    if (!mime) throw new Error("Unsupported image");
    return { bytes, mime };
  } finally { clearTimeout(timer); }
}
/** At another size, as a PNG or a JPEG. It throws when the image cannot be read; `sharp` comes with Next.js, and without it each caller has another way. */
export async function resizeImage(image: SharedImage, width: number, height: number, fit: "contain" | "cover"): Promise<SharedImage> {
  const { default: sharp } = await import("sharp");
  // A photo that says it is huge is not opened.
  const input = sharp(image.bytes, { limitInputPixels: 40_000_000 }).rotate().resize(width, height, { fit, background: { r: 0, g: 0, b: 0, alpha: 0 } });
  return { bytes: new Uint8Array(fit === "contain" ? await input.png().toBuffer() : await input.jpeg({ quality: 82 }).toBuffer()), mime: fit === "contain" ? "image/png" : "image/jpeg" };
}
export const dataUrl = ({ bytes, mime }: SharedImage) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
