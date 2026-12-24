import { ImageResponse } from "next/og";
import { readPublicCatalog } from "@/lib/public-catalog.server";
import { downloadImage, resizeImage, type SharedImage } from "@/lib/shared-image.server";
import { brandPalette } from "@/lib/store-brand.mjs";
export const runtime = "nodejs";
const SIZE = 180;
// The address changes with the brand and the logo (lib/public-metadata.ts), so the copies that browsers keep are never an old one for long.
const kept = { "Cache-Control": "public, max-age=3600, s-maxage=86400", "X-Content-Type-Options": "nosniff" }, failed = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const answer = ({ bytes, mime }: SharedImage) => new Response(bytes, { headers: { ...kept, "Content-Type": mime } });

/** M-1: the icon of the tab of a store with its own brand: its logo in a square, or the initial of its name with its colour. */
export async function GET(_request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const catalog = await readPublicCatalog((await params).publicId);
    if (!catalog?.design) return new Response(null, { status: 404, headers: failed });
    if (catalog.logoUrl) {
      try { const logo = await downloadImage(catalog.logoUrl); try { return answer(await resizeImage(logo, SIZE, SIZE, "contain")); } catch { return answer(logo); } }
      catch { /* A logo that cannot be read must not leave the tab without an icon. */ }
    }
    const { brand, onBrand } = brandPalette(catalog.design.colors), name = catalog.design.identity.name ?? catalog.name;
    const letter = new ImageResponse(<div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%", borderRadius: 42, background: brand, color: onBrand, fontSize: 116 }}>{[...name.trim()][0]?.toUpperCase() ?? "T"}</div>, { width: SIZE, height: SIZE });
    return answer({ bytes: new Uint8Array(await letter.arrayBuffer()), mime: "image/png" });
  } catch { return new Response(null, { status: 503, headers: failed }); }
}
