/**
 * P-1 (docs/product-photos.md): the same photo keeps the same signed URL for a whole window, so the browser reuses what it already has.
 *
 * Every signature of Supabase gives a different URL, so the ones already given are kept in memory until the window ends (a restart of
 * the API forgets them: the photos are downloaded once more, nothing else). Windows of 24 hours that change at 3:00 a.m. in Bogotá. A URL
 * lasts until one hour after its window: whoever opens a page at the last minute has at least the hour there was before P-1.
 */
export const URL_WINDOW_SECONDS = 24 * 3600;
const WINDOW_START = 8 * 3600; // 08:00 UTC = 03:00 in Bogotá
const MARGIN_SECONDS = 3600;
/** A file that was not there (an old photo without thumbnail) is asked for again after ten minutes. */
const MISSING_MS = 10 * 60_000;
const MAX_REMEMBERED = 20_000;
/** What the browser keeps of each file: the URL changes every day, so longer would not save anything. */
export const PHOTO_CACHE_SECONDS = String(URL_WINDOW_SECONDS);

const windowOf = (now: number) => Math.floor((now / 1000 - WINDOW_START) / URL_WINDOW_SECONDS);
const windowEnd = (now: number) => ((windowOf(now) + 1) * URL_WINDOW_SECONDS + WINDOW_START) * 1000;

/** The seconds of a signature made now: to the end of the window, and one hour more. */
export const signatureSeconds = (now: number) => Math.ceil((windowEnd(now) - now) / 1000) + MARGIN_SECONDS;

/** `sign` signs several paths; the ones without a file are left out of its answer. */
export function makeStableUrls(sign: (paths: string[], expiresIn: number) => Promise<Map<string, string>>, now: () => number = Date.now) {
  let current = -1;
  const urls = new Map<string, string>(), missing = new Map<string, number>();
  return {
    async sign(paths: string[]) {
      const at = now(), window = windowOf(at);
      if (window !== current || urls.size > MAX_REMEMBERED || missing.size > MAX_REMEMBERED) { urls.clear(); missing.clear(); current = window; }
      const result = new Map<string, string>(), pending: string[] = [];
      for (const path of new Set(paths)) {
        const known = urls.get(path);
        if (known) result.set(path, known);
        else if ((missing.get(path) ?? 0) <= at) pending.push(path);
      }
      if (!pending.length) return result;
      const signed = await sign(pending, signatureSeconds(at));
      for (const path of pending) {
        // Two requests at once: both answer the first URL.
        const url = urls.get(path) ?? signed.get(path);
        if (url) { result.set(path, url); missing.delete(path); if (window === current) urls.set(path, url); } else missing.set(path, at + MISSING_MS);
      }
      return result;
    },
    /** A file just uploaded or removed. */
    forget(paths: string[]) { for (const path of paths) { urls.delete(path); missing.delete(path); } },
  };
}
