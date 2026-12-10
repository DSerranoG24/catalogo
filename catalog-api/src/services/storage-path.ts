const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/**
 * Every file the API writes: `<catalog>/<product>/`, `<catalog>/branding/`, `<catalog>/banners/`, `<catalog>/categories/<category>/`,
 * `<user>/inventory/<item>/`, `<user>/inventory/products/<reference>/` (I-8a) and `<user>/business/` (the logo of «Mi negocio», C-7). Nothing else is ever deleted from Storage by the cleanup queue.
 */
const filePath = `${uuid}/(?:${uuid}|branding|business|banners|categories/${uuid}|inventory/${uuid}|inventory/products/${uuid})/${uuid}\\.(?:jpeg|jpg|png|webp)`;
const exactPath = new RegExp(`^${filePath}$`, "i");

export const isStoredFilePath = (path: string) => exactPath.test(path);

/** The files a stored value names: the path itself or, in old rows, a URL that contains it. Lower case, to compare. */
export function storedFilePathsIn(value: string) {
  let text = value;
  try { text = decodeURIComponent(value); } catch { /* not a URL */ }
  return [...text.matchAll(new RegExp(filePath, "gi"))].map(match => match[0].toLowerCase());
}
