import type { Metadata } from "next";
import type { PublicCatalog } from "./api";
export const SITE_URL = "https://catalogo-pink.vercel.app";
export function publicMetadata(publicId: string, title: string, description: string, productSlug?: string): Metadata {
  const path = `/c/${encodeURIComponent(publicId)}`;
  const canonical = `${SITE_URL}${path}${productSlug ? `/producto/${encodeURIComponent(productSlug)}` : ""}`;
  const image = `${SITE_URL}${path}/og${productSlug ? `?product=${encodeURIComponent(productSlug)}` : ""}`;
  return {
    title, description, alternates: { canonical }, robots: { index: true, follow: true },
    openGraph: { title, description, url: canonical, type: "website", locale: "es_CO", images: [{ url: image, alt: title }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

/** M-1: the title, the description and the icon of a store with its own brand; the others keep theirs. */
export function storeMetadata(publicId: string, catalog: PublicCatalog): Metadata {
  const { design } = catalog, name = design?.identity.name ?? catalog.name, slogan = design?.identity.slogan;
  return { ...publicMetadata(publicId, slogan ? `${name} | ${slogan}` : name, design?.cover?.subtitle || catalog.description?.trim() || `Descubre los productos de ${name}.`), ...storeIcon(publicId, catalog) };
}
export function storeIcon(publicId: string, { design, logoUrl }: PublicCatalog): Pick<Metadata, "icons"> {
  if (!design) return {};
  // The name of the file of the logo, without the signature of its address, which changes each time.
  const file = logoUrl?.split("?")[0]!.split("/").pop()?.replace(/[^\w.-]/g, "").slice(0, 60), url = `/c/${encodeURIComponent(publicId)}/icono?${new URLSearchParams({ v: String(design.version), ...(file ? { logo: file } : {}) })}`;
  return { icons: { icon: [{ url }], apple: [{ url }] } };
}
