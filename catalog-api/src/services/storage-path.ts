const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/**
 * Every file the API writes: `<catalog>/<product>/`, `<catalog>/branding/`, `<catalog>/banners/`, `<catalog>/categories/<category>/`,
 * `<user>/inventory/<item>/`, `<user>/inventory/products/<reference>/` (I-8a) and `<user>/business/` (the logo of «Mi negocio», C-7). Nothing else is ever deleted from Storage by the cleanup queue.
 */
const filePath = `${uuid}/(?:${uuid}|branding|business|banners|categories/${uuid}|inventory/${uuid}|inventory/products/${uuid})/${uuid}\\.(?:jpeg|jpg|png|webp)`;
const exactPath = new RegExp(`^${filePath}$`, "i");
const THUMBNAIL = /\.thumb(\.[a-z]+)$/i;

/** A file a row may name. Its thumbnail (P-1) is never in a row: see originalPath. */
export const isStoredFilePath = (path: string) => exactPath.test(path);

/**
 * P-1 (docs/product-photos.md): the thumbnail of a photo is next to it, with a derived name: `<uuid>.webp` -> `<uuid>.thumb.webp`. No column
 * keeps it. The banners have none: they are always shown large.
 */
export const thumbnailPath = (path: string) => isStoredFilePath(path) && path.split("/")[1] !== "banners" ? path.replace(/(\.[a-z]+)$/i, ".thumb$1") : null;
/** The photo a thumbnail belongs to; any other path, itself. */
export const originalPath = (path: string) => path.replace(THUMBNAIL, "$1");
/** Any file the API writes: a photo or its thumbnail. */
export const isWrittenFilePath = (path: string) => isStoredFilePath(originalPath(path));
/** A file and, if it can have one, its thumbnail: what is removed together. */
export const withThumbnails = (paths: string[]) => [...new Set(paths.flatMap(path => { const thumbnail = thumbnailPath(path); return thumbnail ? [path, thumbnail] : [path]; }))];

/** The files a stored value names: the path itself or, in old rows, a URL that contains it. Lower case, to compare. */
export function storedFilePathsIn(value: string) {
  let text = value;
  try { text = decodeURIComponent(value); } catch { /* not a URL */ }
  return [...text.matchAll(new RegExp(filePath, "gi"))].map(match => match[0].toLowerCase());
}
