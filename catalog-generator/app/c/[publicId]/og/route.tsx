import { ImageResponse } from "next/og";
import { readPublicCatalog, readPublicProduct } from "@/lib/public-catalog.server";
import { dataUrl, downloadImage, resizeImage } from "@/lib/shared-image.server";
import { brandPalette, type PublicDesign } from "@/lib/store-brand.mjs";
import type { PublicCatalog } from "@/lib/api";
export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

/** M-1: the card of a store with its own brand: its name, its cover and its colours. */
async function brandCard(catalog: PublicCatalog, design: PublicDesign) {
  const read = async (source: string | null | undefined, width: number, height: number, fit: "contain" | "cover") => { if (!source) return null; try { return dataUrl(await resizeImage(await downloadImage(source), width, height, fit)); } catch { return null; } };
  const [logo, photo] = await Promise.all([read(catalog.logoUrl, 96, 96, "contain"), read(design.cover?.imageUrl, 1200, 630, "cover")]);
  const p = brandPalette(design.colors), name = design.identity.name ?? catalog.name, title = design.cover?.title ?? design.identity.slogan ?? catalog.name, text = design.cover?.subtitle ?? catalog.description;
  return new ImageResponse(<div style={{ display: "flex", position: "relative", width: "100%", height: "100%", color: "#E8ECF7", background: "#0E1630", backgroundImage: `radial-gradient(circle at 100% 0%, ${p.coverTop} 0%, ${p.coverMid} 35%, #0E1630 75%)` }}>
    {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- It is drawn into a picture, not a page. */}
    {photo && <img src={photo} width={1200} height={630} style={{ position: "absolute", top: 0, left: 0 }} />}
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: "100%", height: "100%", padding: 72, ...(photo ? { backgroundImage: "linear-gradient(90deg, rgba(14,22,48,0.95) 0%, rgba(14,22,48,0.86) 60%, rgba(14,22,48,0.25) 100%)" } : {}) }}>
      <div style={{ display: "flex", alignItems: "center", fontSize: 44 }}>
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- The same. */}
        {logo && <img src={logo} width={96} height={96} style={{ marginRight: 24 }} />}{name}</div>
      <div style={{ display: "flex", flexDirection: "column", width: 860 }}>
        <div style={{ display: "flex", fontSize: 76, lineHeight: 1.05 }}>{title}</div>
        {design.cover?.highlight && <div style={{ display: "flex", fontSize: 76, lineHeight: 1.05, color: p.accentText }}>{design.cover.highlight}</div>}
        {text && <div style={{ display: "flex", marginTop: 24, fontSize: 30, lineHeight: 1.4, color: "#C5D2F5" }}>{text.slice(0, 160)}</div>}
      </div></div></div>, { width: 1200, height: 630 });
}
export async function GET(request: Request, { params }: { params: Promise<{ publicId: string }> }) {
  try {
    const { publicId } = await params;
    const slug = new URL(request.url).searchParams.get("product");
    const page = slug === null ? null : await readPublicProduct(publicId, slug);
    const catalog = slug === null ? await readPublicCatalog(publicId) : page?.catalog, product = page?.product;
    if (!catalog) return new Response(null, { status: 404, headers });
    const source = product ? product.images[0]?.url ?? catalog.logoUrl : catalog.logoUrl;
    if (catalog.design && !product) {
      try { return new Response(await (await brandCard(catalog, catalog.design)).arrayBuffer(), { headers: { ...headers, "Content-Type": "image/png" } }); }
      catch { /* The card of any store is still there. */ }
    }
    if (source) {
      try { const { bytes, mime } = await downloadImage(source); return new Response(bytes, { headers: { ...headers, "Content-Type": mime } }); }
      catch { /* A broken logo must not prevent a generated sharing card. */ }
    }
    const generated = new ImageResponse(
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: "100%", height: "100%", padding: 72, background: "#173f36", color: "white" }}>
        <div style={{ display: "flex", fontSize: 28 }}>CATÁLOGO · {catalog.name.slice(0,100)}</div>
        <div style={{ fontSize: 64, marginTop: 30 }}>{(product?.name ?? catalog.name).slice(0,100)}</div>
        <div style={{ fontSize: 28, marginTop: 30 }}>{(product?.description || catalog.description || "Descubre nuestros productos").slice(0,180)}</div>
      </div>, { width: 1200, height: 630, headers });
    return new Response(await generated.arrayBuffer(), { headers: { ...headers, "Content-Type": "image/png" } });
  } catch {
    return new Response(null, { status: 503, headers: { ...headers, "Retry-After": "30" } });
  }
}
