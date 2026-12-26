/**
 * T-3: the writes whose body the API reads with a larger limit than the 64 KB of the proxy, one by one and with the same limit as the API
 * (purchase.routes.ts and inventory-v2.routes.ts). «*» is one segment, an id. Everything else keeps 64 KB.
 */
const KB = 1024, LARGER: [string, number][] = [
  ["purchases", 256 * KB], ["purchases/*/void", 256 * KB], ["supplier-returns", 256 * KB], ["supplier-returns/preview", 256 * KB],
  ["inventory/products/*/convert", 256 * KB], ["inventory/products/quick", 1536 * KB], ["inventory/products/*/variants/bulk", 1536 * KB],
];
const matches = (pattern: string, path: string[]) => { const parts = pattern.split("/"); return parts.length === path.length && parts.every((part, index) => part === "*" || part === path[index]); };

export function backendBodyLimit(method: string, path: string[], contentType: string | null) {
  const json = contentType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
  // I-11: the rows of an Excel file of up to 2,000 rows. The larger limits of the old sheet went with it.
  if (method === "POST" && json && path.length === 3 && path[0] === "inventory" && path[1] === "imports" && path[2] === "preview") return 4 * 1024 * 1024;
  const larger = method === "POST" && json ? LARGER.find(([pattern]) => matches(pattern, path)) : undefined;
  if (larger) return larger[1];
  // C-8: the import and the photos of catalog products were retired with their API; they no longer have a larger limit.
  return contentType?.startsWith("multipart/form-data") ? 5 * 1024 * 1024 + 64 * 1024 : 64 * 1024;
}
