// The photos the sharing card (app/c/[publicId]/og) may download: the ones of our own storage. The address comes from the API, but this server would
// fetch anything it is given, so it is checked here too.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/**
 * P-2: in R2 a file is recognised by its whole path (the folders of the API and a UUID of version 8, catalog-api/src/services/storage-path.ts) and
 * not by its domain, so moving the photos to a domain of our own only changes R2_PUBLIC_BASE_URL in the API. The folder `service` (photos of
 * customers) is not in the list.
 */
const R2_PATH = new RegExp(`^/${UUID}/(?:branding|business|inventory/${UUID}|inventory/products/${UUID})/[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}(?:\\.thumb)?\\.(?:jpeg|jpg|png|webp)$`);
const PUBLIC_HOST = /^(?=.*[a-z])(?:[a-z0-9-]+\.)+[a-z]{2,}$/, INTERNAL = /(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/;

export function sharedImageUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password) throw new Error("Invalid image source");
  if (/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) && url.pathname.startsWith("/storage/v1/object/sign/product-images/")) return url;
  if (!url.search && !url.hash && PUBLIC_HOST.test(url.hostname) && !INTERNAL.test(url.hostname) && R2_PATH.test(url.pathname)) return url;
  throw new Error("Invalid image source");
}
