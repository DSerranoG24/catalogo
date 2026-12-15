export function backendBodyLimit(method: string, path: string[], contentType: string | null) {
  const json = contentType?.split(";", 1)[0].trim().toLowerCase() === "application/json";
  // I-11: the rows of an Excel file of up to 2,000 rows. The larger limits of the old sheet went with it.
  if (method === "POST" && json && path.length === 3 && path[0] === "inventory" && path[1] === "imports" && path[2] === "preview") return 4 * 1024 * 1024;
  // C-8: the import and the photos of catalog products were retired with their API; they no longer have a larger limit.
  return contentType?.startsWith("multipart/form-data") ? 5 * 1024 * 1024 + 64 * 1024 : 64 * 1024;
}
