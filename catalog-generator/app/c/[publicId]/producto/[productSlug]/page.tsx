import CatalogUnavailable from "@/components/public/CatalogUnavailable";
import type { Metadata } from "next";
import PublicProductDetailPage from "@/components/public/PublicProductDetailPage";
import { CatalogUnavailableError, requirePublicProduct } from "@/lib/public-catalog.server";
import { publicMetadata, storeIcon } from "@/lib/public-metadata";
type Props = { params: Promise<{ publicId: string; productSlug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { publicId, productSlug } = await params;
  try {
    const { catalog, product } = await requirePublicProduct(publicId, productSlug);
    return { ...publicMetadata(publicId, `${product.name} | ${catalog.name}`, product.description?.trim() || `Descubre ${product.name} en ${catalog.name}.`, productSlug), ...storeIcon(publicId, catalog) };
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    return { title: "Catálogo temporalmente no disponible", robots: { index: false, follow: false } };
  }
}
export default async function SharedProductPage({ params }: Props) {
  const { publicId, productSlug } = await params;
  let page;
  try {
    page = await requirePublicProduct(publicId, productSlug);
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    return <CatalogUnavailable href={`/c/${encodeURIComponent(publicId)}/producto/${encodeURIComponent(productSlug)}`} />;
  }
  const { catalog, product } = page;
  const themeStyle = catalog.themePreset || catalog.design
    ? (await import("@/lib/catalog-theme")).catalogTheme(catalog)
    : undefined;
  return <PublicProductDetailPage key={`${publicId}/${productSlug}`} publicId={publicId} initialCatalog={catalog} initialProduct={product} themeStyle={themeStyle} />;
}
