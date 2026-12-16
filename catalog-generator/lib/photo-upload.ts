import { ApiError, apiRequest } from "./api";
import { preparePhoto, type PreparedPhoto } from "./photo-compress.mjs";

/** The file and its thumbnail in the fields the API reads (P-1, docs/product-photos.md). */
export function appendPhoto(body: FormData, { image, thumbnail }: PreparedPhoto) {
  body.set("image", image);
  if (thumbnail) body.set("thumbnail", thumbnail);
}

/**
 * Sends a form with a photo. An API before P-1 (Render and Vercel do not finish at once) refuses the extra file: it is sent again
 * without the thumbnail, with the same operation.
 */
export async function sendPhotoForm<T>(path: string, body: FormData): Promise<T> {
  try { return await apiRequest<T>(path, { method: "POST", body }); }
  catch (error) {
    if (!(error instanceof ApiError) || error.status !== 400 || !["INVALID_UPLOAD", "IMAGE_INVALID"].includes(error.code ?? "") || !body.has("thumbnail")) throw error;
    body.delete("thumbnail");
    return apiRequest<T>(path, { method: "POST", body });
  }
}

/** Reduces a photo of a product and sends it. */
export async function uploadProductPhoto(path: string, file: File, fields: Record<string, string> = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  appendPhoto(body, await preparePhoto(file));
  await sendPhotoForm(path, body);
}
