"use client";

import { useState } from "react";
import { Check, Copy, FileDown, MessageCircle } from "lucide-react";
import { Sheet } from "@/components/expenses/Sheet";
import { Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { orderName, serviceFailure, serviceMessage, type MessageKind, type ServiceAdvance, type Signer } from "@/lib/service-ui.mjs";
import { downloadReceipt, uploadServicePhotos } from "./files";
import { hint, legend } from "./fields";
import type { Received } from "./ReceiveSheet";

const NO_WHATSAPP = "El teléfono de este cliente no es un número de WhatsApp. Corrígelo en Clientes, o copia el mensaje.";
/** The text as the customer will get it, and how to send it. Nothing is sent by itself. */
export function MessageBox({ kind, order, signer, action, entry, onSent }: { kind: MessageKind; /** F4-6: opening WhatsApp, or saying that it was told another way, is written down. */ onSent?: () => void; entry?: ServiceAdvance; order: Received["order"]; signer: Signer; action: string }) {
  const [copied, setCopied] = useState(false), { message, link } = serviceMessage(kind, order, signer, entry);
  const copy = () => void navigator.clipboard?.writeText(message).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }, () => undefined);
  return <section data-service-message={kind} className="space-y-3"><h3 className={legend}>Mensaje para WhatsApp</h3>
    <p className="whitespace-pre-line break-words rounded-2xl bg-[#F1F8F3] p-4 text-sm leading-relaxed">{message}</p>{!link && <p className={hint}>{NO_WHATSAPP}</p>}
    <div className="flex flex-wrap gap-2">{link && <a href={link} target="_blank" rel="noopener noreferrer" data-service-whatsapp onClick={onSent} className={`${primary} flex-1 !px-3`}><MessageCircle aria-hidden="true" className="size-5" />{action}</a>}
      <button type="button" onClick={copy} className={`${secondary} min-h-12`}>{copied ? <Check aria-hidden="true" className="size-5" /> : <Copy aria-hidden="true" className="size-5" />}<span role="status">{copied ? "Copiado" : "Copiar"}</span></button>
      {!link && onSent && <button type="button" data-message-told onClick={onSent} className={`${secondary} min-h-12`}>Ya le avisé</button>}</div></section>;
}

/** «Comprobante de recibido» and, once delivered, «de entrega» (F4-5): they open by themselves after saving, and from the order. */
export default function ReceiptSheet({ received, signer, onClose, onChange }: { received: Received; signer: Signer; onClose: () => void; onChange: (received: Received) => void }) {
  const { order, warnings, failedPhotos, kind = "received" } = received, [busy, setBusy] = useState(""), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null);
  async function work(text: string, run: () => Promise<void>) { if (busy) return; setBusy(text); setFailure(null); try { await run(); } catch (error) { setFailure(serviceFailure(error)); } finally { setBusy(""); } }
  const pdf = () => void work("Preparando el PDF…", () => downloadReceipt(order, kind));
  const retry = () => void work("Subiendo las fotos…", async () => { const result = await uploadServicePhotos(order, failedPhotos, () => undefined); onChange({ ...received, order: result.order, failedPhotos: result.failed }); if (result.failed.length) throw result.error; });
  return <Sheet open onOpenChange={open => { if (!open && !busy) onClose(); }} title={`${kind === "delivered" ? "Entregado" : "Recibido"}: ${order.code}`} description={[orderName(order), order.customer?.name].filter(Boolean).join(" · ")}>
    <div data-service-receipt={kind} className="space-y-5">
      {warnings.map(text => <p key={text} role="status" className="rounded-2xl bg-[#FFF6ED] p-3 text-sm text-[#8A3A0C]">{text}</p>)}
      {failedPhotos.length > 0 && <Notice title={failedPhotos.length === 1 ? "Una foto no se subió" : `${failedPhotos.length} fotos no se subieron`} detail="La orden sí quedó guardada. Puedes subirlas ahora."><button type="button" data-photo-retry disabled={Boolean(busy)} onClick={retry} className={secondary}>Subir de nuevo</button></Notice>}
      {failure && <Notice title={failure.title} detail={failure.detail} />}
      <button type="button" data-receipt-pdf disabled={Boolean(busy)} onClick={pdf} className={`${secondary} min-h-12 w-full`}><FileDown aria-hidden="true" className="size-5" />{busy || "Descargar comprobante en PDF"}</button>
      {order.customer && <MessageBox kind={kind} order={order} signer={signer} action="Enviar por WhatsApp" />}
      <button type="button" data-receipt-close onClick={onClose} disabled={Boolean(busy)} className={`${secondary} min-h-12 w-full`}>Ver la orden</button>
    </div></Sheet>;
}
