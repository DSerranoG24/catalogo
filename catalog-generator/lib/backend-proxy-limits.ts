const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function backendBodyLimit(method: string, path: string[], contentType: string | null) {
  const json = contentType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
  if (method === "PUT" && json && path.length === 2 && path[0] === "inventory" && path[1] === "workbook") return 4 * 1024 * 1024;
  if (method === "PATCH" && json && path.length === 4 && path[0] === "inventory" && path[1] === "batches" && UUID.test(path[2]) && path[3] === "rows") return 256 * 1024;
  // C-8: the import and the photos of catalog products were retired with their API; they no longer have a larger limit.
  return contentType?.startsWith("multipart/form-data") ? 5 * 1024 * 1024 + 64 * 1024 : 64 * 1024;
}
