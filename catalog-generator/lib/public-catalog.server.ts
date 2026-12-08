import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import type { PublicCatalog, PublicProduct } from "./api";
import { normalizePublicCatalog, publicRecord } from "./public-catalog-data";
import { isStoreProductId, normalizeStoreBusiness, normalizeStoreProduct } from "./public-store";

export class CatalogUnavailableError extends Error {
  constructor() { super("El catálogo no está disponible temporalmente. Intenta de nuevo."); }
}
/** One read of the public API, without caches and bounded in time. Null: it does not exist. */
async function readPublic<T>(publicId: string, path: string, normalize: (body: Record<string, unknown>) => T | null): Promise<T | null> {
  if (!publicId || publicId.length > 200) return null;
  const base = process.env.NEXT_PUBLIC_CATALOG_API_URL ?? "http://localhost:3000/api";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/public/catalogs/${encodeURIComponent(publicId)}${path}`, {
      cache: "no-store", signal: controller.signal, redirect: "error", credentials: "omit",
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new CatalogUnavailableError();
    const body: unknown = await response.json();
    const result = publicRecord(body) ? normalize(body) : null;
    if (!result) throw new CatalogUnavailableError();
    return result;
  } catch { throw new CatalogUnavailableError(); }
  finally { clearTimeout(timer); }
}

// Request-scoped only: metadata and page share one read; archive/logo changes need no cache purge.
export const readPublicCatalog = cache((publicId: string) => readPublic<PublicCatalog>(publicId, "", body => {
  const catalog = normalizePublicCatalog(body.catalog);
  return catalog?.publicId === publicId ? catalog : null;
}));

export type PublicProductPage = { catalog: PublicCatalog; product: PublicProduct };
/** A reference of the inventory is read by its id, with its variants; a product of the catalog, by its slug in the whole catalog. */
export const readPublicProduct = cache(async (publicId: string, slug: string): Promise<PublicProductPage | null> => {
  if (isStoreProductId(slug)) return readPublic<PublicProductPage>(publicId, `/products/${encodeURIComponent(slug)}`, body => {
    const catalog = normalizeStoreBusiness(body.catalog), product = normalizeStoreProduct(body.product);
    return catalog?.publicId === publicId && product?.slug === slug.toLowerCase() ? { catalog, product } : null;
  });
  const catalog = await readPublicCatalog(publicId), product = catalog?.products.find(item => item.slug === slug);
  return catalog && product ? { catalog, product } : null;
});

export async function requirePublicCatalog(publicId: string) {
  const result = await readPublicCatalog(publicId);
  if (!result) notFound();
  return result;
}
export async function requirePublicProduct(publicId: string, slug: string) {
  const result = await readPublicProduct(publicId, slug);
  if (!result) notFound();
  return result;
}
