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

/** «Orden de servicio OS-0001» (F4-8), as it is now: with the session of the panel, never with a public link. */
export async function loadReport(order: Pick<ServiceOrder, "id" | "code">): Promise<File> {
  let response: Response;
  try { response = await fetch(`/api/backend/service-orders/${order.id}/report`, { credentials: "same-origin", cache: "no-store" }); } catch { throw new Error("OFFLINE"); }
  if (!response.ok) { const reply = await response.json().catch(() => null); throw new ApiError("", response.status, typeof reply?.error === "string" ? reply.error : undefined, reply); }
  return new File([await response.blob()], `orden-${order.code}.pdf`, { type: "application/pdf" });
}
/** Prints without leaving the screen. A browser that does not show a PDF by itself (most phones) opens it, and it is printed from there. */
export function printReport(url: string) {
  if (!navigator.pdfViewerEnabled) { window.open(url, "_blank", "noopener"); return; }
  document.querySelector("[data-report-frame]")?.remove();
  const frame = document.createElement("iframe");
  frame.dataset.reportFrame = ""; frame.title = "Informe para imprimir"; frame.setAttribute("aria-hidden", "true"); frame.tabIndex = -1; frame.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0";
  frame.onload = () => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, "_blank", "noopener"); } };
  frame.src = url; document.body.append(frame);
}
