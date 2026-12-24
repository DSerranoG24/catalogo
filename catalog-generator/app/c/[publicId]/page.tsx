import CatalogUnavailable from "@/components/public/CatalogUnavailable";
import type { Metadata } from "next";
import PublicCatalogPage from "@/components/public/PublicCatalogPage";
import { CatalogUnavailableError, requirePublicCatalog } from "@/lib/public-catalog.server";
import { storeMetadata } from "@/lib/public-metadata";
import { validPublicCategory } from "@/lib/public-category";
type Props = { params: Promise<{ publicId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { publicId } = await params;
  try {
    const catalog = await requirePublicCatalog(publicId);
    return storeMetadata(publicId, catalog);
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    return { title: "Catálogo temporalmente no disponible", robots: { index: false, follow: false } };
  }
}
export default async function SharedCatalogPage({ params, searchParams }: Props) {
  const { publicId } = await params;
  let catalog;
  try {
    catalog = await requirePublicCatalog(publicId);
  } catch (error) {
    if (!(error instanceof CatalogUnavailableError)) throw error;
    return <CatalogUnavailable href={`/c/${encodeURIComponent(publicId)}`} />;
  }
  const themeStyle = catalog.themePreset || catalog.design
    ? (await import("@/lib/catalog-theme")).catalogTheme(catalog)
    : undefined;
  const category = validPublicCategory(catalog.categories, (await searchParams).category);
  return <PublicCatalogPage key={publicId} publicId={publicId} initialCatalog={catalog} initialCategory={category} themeStyle={themeStyle} />;
}
