"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Eye, FileDown, MessageCircle, Printer, Share2 } from "lucide-react";
import { Sheet } from "@/components/expenses/Sheet";
import { Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { orderName, reportMessage, serviceFailure, serviceMessage, type MessageKind, type ServiceAdvance, type Signer } from "@/lib/service-ui.mjs";
import { loadReport, printReport, uploadServicePhotos } from "./files";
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

/**
 * The report of an order (F4-8, docs/service-contract.md, 24): it opens by itself after receiving and after delivering, and from the order at any stage. The PDF is asked
 * for when it opens, so that a button never waits: a browser only opens a tab or shares a file right after a touch.
 */
export default function ReportSheet({ received, signer, onClose, onChange }: { received: Received; signer: Signer; onClose: () => void; onChange: (received: Received) => void }) {
  const { order, warnings, failedPhotos } = received, [busy, setBusy] = useState(""), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null);
  const [report, setReport] = useState<{ file: File; url: string } | null>(null), [attempt, setAttempt] = useState(0), { id, code, version } = order;
  useEffect(() => {
    let live = true, url = "";
    loadReport({ id, code }).then(file => { if (!live) return; url = URL.createObjectURL(file); setReport({ file, url }); setFailure(null); }, cause => { if (live) setFailure(serviceFailure(cause)); });
    // The tab that shows it may still be reading it.
    return () => { live = false; setReport(null); if (url) window.setTimeout(() => URL.revokeObjectURL(url), 60_000); };
  }, [id, code, version, attempt]);
  async function retry() {
    if (busy) return;
    setBusy("Subiendo las fotos…"); setFailure(null);
    try { const result = await uploadServicePhotos(order, failedPhotos, () => undefined); onChange({ ...received, order: result.order, failedPhotos: result.failed }); if (result.failed.length) throw result.error; } catch (error) { setFailure(serviceFailure(error)); } finally { setBusy(""); }
  }
  const shares = Boolean(report && navigator.canShare?.({ files: [report.file] })), action = `${secondary} min-h-12`;
  // Closing the window to share is not a failure.
  const share = () => { if (report) void navigator.share({ files: [report.file], title: `Orden de servicio ${code}` }).catch((error: unknown) => { if (!(error instanceof DOMException && error.name === "AbortError")) setFailure({ title: "No se pudo compartir", detail: "Descarga el informe y adjúntalo en el chat." }); }); };
  return <Sheet open onOpenChange={open => { if (!open && !busy) onClose(); }} title={`Informe de la orden ${code}`} description={[orderName(order), order.customer?.name].filter(Boolean).join(" · ")}>
    <div data-service-report={order.status} className="space-y-5">
      {warnings.map(text => <p key={text} role="status" className="rounded-2xl bg-[#FFF6ED] p-3 text-sm text-[#8A3A0C]">{text}</p>)}
      {failedPhotos.length > 0 && <Notice title={failedPhotos.length === 1 ? "Una foto no se subió" : `${failedPhotos.length} fotos no se subieron`} detail="La orden sí quedó guardada. Puedes subirlas ahora."><button type="button" data-photo-retry disabled={Boolean(busy)} onClick={() => void retry()} className={secondary}>{busy || "Subir de nuevo"}</button></Notice>}
      {failure && <Notice title={failure.title} detail={failure.detail}>{!report && <button type="button" data-report-retry onClick={() => { setFailure(null); setAttempt(value => value + 1); }} className={secondary}>Reintentar</button>}</Notice>}
      <section className="space-y-3"><h3 className={legend}>Informe en PDF</h3><p className={hint}>Lleva la recepción, el trabajo y la entrega, con lo que hay hasta ahora. Lo que falta sale como «Pendiente».</p>
        {report ? <div data-report-ready className="grid grid-cols-2 gap-2"><a href={report.url} target="_blank" rel="noopener" data-report-view className={action}><Eye aria-hidden="true" className="size-5" />Ver informe</a>
          <button type="button" data-report-print onClick={() => printReport(report.url)} className={action}><Printer aria-hidden="true" className="size-5" />Imprimir</button>
          <a href={report.url} download={report.file.name} data-report-download className={`${action} ${shares ? "" : "col-span-2"}`}><FileDown aria-hidden="true" className="size-5" />Descargar</a>
          {shares && <button type="button" data-report-share onClick={share} className={action}><Share2 aria-hidden="true" className="size-5" />Compartir</button>}</div>
          : !failure && <p role="status" className={hint}>Preparando el informe…</p>}</section>
      {order.customer && <><MessageBox kind={reportMessage(order)} order={order} signer={signer} action="Enviar por WhatsApp" /><p className={hint}>El mensaje va sin el PDF: WhatsApp no deja adjuntarlo desde un enlace. {shares ? "Para mandarlo, usa «Compartir» y elige WhatsApp." : "Para mandarlo, descárgalo y adjúntalo en el chat."}</p></>}
      <button type="button" data-report-close onClick={onClose} disabled={Boolean(busy)} className={`${secondary} min-h-12 w-full`}>Ver la orden</button>
    </div></Sheet>;
}
