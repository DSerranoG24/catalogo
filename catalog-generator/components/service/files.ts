import { ApiError } from "@/lib/api";
import { appendPhoto, sendPhotoForm } from "@/lib/photo-upload";
import { parseOrder, type ServiceOrder } from "@/lib/service-ui.mjs";
import type { PendingPhoto } from "./fields";

/** Sends the photos one by one. Each keeps its operation, so a repeated one is not saved twice; the ones that fail come back. */
export async function uploadServicePhotos(order: ServiceOrder, photos: PendingPhoto[], onProgress: (done: number, total: number) => void): Promise<{ order: ServiceOrder; failed: PendingPhoto[]; error: unknown }> {
  const failed: PendingPhoto[] = []; let current = order, error: unknown = null;
  for (const [index, item] of photos.entries()) {
    onProgress(index + 1, photos.length);
    const body = new FormData(); body.set("operationId", item.key); appendPhoto(body, item.photo);
    try { current = parseOrder(await sendPhotoForm<unknown>(`/service-orders/${order.id}/photos`, body)); URL.revokeObjectURL(item.url); } catch (cause) { failed.push(item); error = cause; }
  }
  return { order: current, failed, error };
}

/** «Comprobante de recibido» or «de entrega» as a file: with the session of the panel, never with a public link. */
export async function downloadReceipt(order: Pick<ServiceOrder, "id" | "code">, kind: "received" | "delivered" = "received") {
  let response: Response;
  try { response = await fetch(`/api/backend/service-orders/${order.id}/${kind === "delivered" ? "delivery-receipt" : "receipt"}`, { credentials: "same-origin", cache: "no-store" }); } catch { throw new Error("OFFLINE"); }
  if (!response.ok) { const reply = await response.json().catch(() => null); throw new ApiError("", response.status, typeof reply?.error === "string" ? reply.error : undefined, reply); }
  const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
  link.href = url; link.download = `${kind === "delivered" ? "entrega" : "recibido"}-${order.code}.pdf`; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
