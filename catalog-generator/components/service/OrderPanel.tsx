"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, Handshake, Lock, MessageCircle, Pencil, Plus, Trash2, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import { field, focus, ghost, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { accessoryNames, approvalLabel, atColleague, checklistView, dateOnly, dateTime, historyOf, inWarranty, isOpen, lastAdvance, orderName, maskImei, maskPhone, messageFor, parseOrder, PHOTO_LIMIT, priceRule, progressOf, serviceFailure, shortName, statusView, TYPE_LABELS,
  type ServiceAdvance, type ServiceOrder, type ServicePhoto, type ServiceStatus, type Signer } from "@/lib/service-ui.mjs";
import { hint, legend, PhotoButtons, preparePhotos, StatusPill, useServiceCommand } from "./fields";
import { uploadServicePhotos } from "./files";
import { MoneyForm, MoneySection, type ChargeSetup, type MoneyMode } from "./Money";
import { formatDay } from "@/lib/fiado-ui.mjs";
import { ColleagueSection, ExtraForm, ProductsSection, ReminderSheet, WaitingSection, WarrantySection, type ExtraMode } from "./Extras";
import OrderForm, { type Mode } from "./OrderForms";
import { MessageBox } from "./ReceiptSheet";
import type { Received } from "./ReceiveSheet";
import WarrantySheet from "./WarrantySheet";

const card = "space-y-3 rounded-2xl border border-[var(--vy-border)] p-4";
const Line = ({ name, value, strong, tone }: { name: ReactNode; value: string; strong?: boolean; tone?: string }) => <div className={`flex items-baseline justify-between gap-3 ${strong ? "font-bold" : ""} ${tone ?? ""}`}><span className="min-w-0 break-words">{name}</span><span className="shrink-0">{value}</span></div>;
/** The step that moves the order forward, by the status it goes to. Which ones are allowed is said by the API. */
const FORWARD: [ServiceStatus, Mode, string][] = [["DIAGNOSING", "diagnose", "Empezar diagnóstico"], ["QUOTED", "quote", "Presupuestar"], ["APPROVED", "approve", "Marcar aprobado"], ["IN_REPAIR", "start", "Empezar reparación"], ["READY", "ready", "Marcar listo"]];

export default function OrderPanel({ id, revision, signer, inSheet, unlockAvailable, setup, onClose, onChanged, onReport, onReceived }: { id: string; revision: number; signer: Signer; inSheet: boolean; unlockAvailable: boolean; setup: ChargeSetup; onClose: () => void; onChanged: () => void; onReport: (order: ServiceOrder) => void; /** F4-6: an order of warranty opened from this one. */ onReceived: (received: Received) => void }) {
  const [order, setOrder] = useState<ServiceOrder | null>(null), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null), [attempt, setAttempt] = useState(0), [mode, setMode] = useState<Mode | null>(null), [money, setMoney] = useState<MoneyMode | null>(null), [extra, setExtra] = useState<ExtraMode | null>(null), [warranty, setWarranty] = useState(false), [advance, setAdvance] = useState<ServiceAdvance | null>(null), [sending, setSending] = useState(false), [notice, setNotice] = useState("");
  useEffect(() => {
    let live = true;
    apiRequest<unknown>(`/service-orders/${id}`).then(parseOrder).then(value => { if (live) { setOrder(value); setFailure(null); } }, cause => { if (live) setFailure(serviceFailure(cause)); });
    return () => { live = false; };
  }, [id, attempt, revision]);
  const reload = useCallback(() => { setMode(null); setMoney(null); setExtra(null); setWarranty(false); setSending(false); setNotice(""); setAttempt(value => value + 1); onChanged(); }, [onChanged]);
  const saved = (reply: unknown, text: string) => { setOrder(parseOrder(reply)); setMode(null); setMoney(null); setExtra(null); setSending(false); setNotice(text); onChanged(); };
  if (!order) return <div className="space-y-3">{failure ? <Notice title={failure.title} detail={failure.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button><button type="button" onClick={onClose} className={secondary}>Cerrar</button></Notice> : <p role="status" className={hint}>Cargando la orden…</p>}</div>;

  const open = isOpen(order.status), quick = order.type === "QUICK", repair = !quick, free = order.type === "WARRANTY", away = order.status === "AT_COLLEAGUE", holder = atColleague(order), progress = progressOf(order), status = statusView(order), forward = away ? undefined : FORWARD.find(([to]) => order.nextStatuses.includes(to)), message = messageFor(order), can = (to: ServiceStatus) => order.nextStatuses.includes(to);
  const name = orderName(order), live = order.parts.filter(part => part.status !== "RETURNED"), review = checklistView(order.checklist);
  // A charge that was returned is not profit; the parts already used still cost.
  const profit = order.provisionalProfit === null ? null : (BigInt(order.provisionalProfit) - BigInt(order.charge?.returned ?? 0)).toString();
  const charged = order.products.filter(row => row.billing === "CHARGED" && row.status !== "RETURNED"), kept = order.products.filter(row => row.status !== "RETURNED"), costly = order.parts.length > 0 || kept.length > 0 || order.colleague.some(row => row.returnedAt);
  const showPrice = open && !free && (order.status !== "RECEIVED" || order.type === "QUICK" || order.diagnosticPrice !== null);
  return <div data-service-order={order.code} data-status={order.status} data-version={order.version} className="space-y-4 text-sm">
    <header className="space-y-1"><div className="flex items-start justify-between gap-3"><p className="pt-1 font-semibold text-[#5B6B8C]">{order.code} · {TYPE_LABELS[order.type]}</p><span className="flex items-center gap-2"><StatusPill tone={status.tone}>{status.label}</StatusPill>
      {!inSheet && <button type="button" data-panel-close aria-label="Cerrar la orden" onClick={onClose} className={`-mr-2 -mt-1 grid size-10 place-items-center rounded-xl hover:bg-[var(--vy-surface-soft)] ${focus}`}><X aria-hidden="true" className="size-5" /></button>}</span></div>
      <h2 className="break-words text-xl font-bold">{name || order.workDescription || "Servicio"}{order.device.color ? ` · ${order.device.color}` : ""}</h2>
      <p className="text-[var(--vy-text-muted)]">{[order.customer ? shortName(order.customer.name) : "Mostrador", order.customer?.phone && maskPhone(order.customer.phone), order.device.imei && `IMEI ${maskImei(order.device.imei)}`].filter(Boolean).join(" · ")}</p></header>
    {progress ? <div className="space-y-1.5"><div aria-hidden="true" className="flex gap-1.5">{progress.labels.map((text, index) => <span key={text} className={`h-2 flex-1 rounded-full ${index < progress.done ? "bg-[var(--vy-blue-600)]" : "bg-[#E1E8F5]"}`} />)}</div>
      <ol aria-label="Avance" className="flex justify-between gap-1 text-[0.65rem] sm:text-[0.7rem]">{progress.labels.map((text, index) => <li key={text} data-progress={index < progress.done ? "done" : "next"} aria-current={index + 1 === progress.done ? "step" : undefined} className={index + 1 === progress.done ? "font-bold text-[var(--vy-text)]" : "font-medium text-[#5B6B8C]"}>{text}</li>)}</ol></div>
      : <p className="rounded-2xl bg-[var(--vy-surface-soft)] p-3">Cancelada{order.cancelReason ? `: ${order.cancelReason}` : "."}</p>}
    <p role="status" data-order-notice className="font-semibold text-[#067647] empty:hidden">{notice}</p>{failure && <Notice title={failure.title} detail={failure.detail} />}

    {away && <section data-colleague-away className="rounded-2xl bg-[#FFEBDD] p-4 text-[#7A2E0E]"><p className="font-semibold">Lo tiene {holder?.name ?? "un colega"}{holder?.sentAt ? ` desde el ${dateOnly(holder.sentAt)}` : ""}.</p><p>La orden sigue cuando registres su regreso.</p></section>}
    <WaitingSection order={order} onMode={setExtra} />
    <WarrantySection order={order} onOpen={() => setWarranty(true)} />

    <section className={card}><div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>{repair ? "Recibido con" : "Servicio"}</h3>{open && (repair || order.device.modelId) && <button type="button" data-open-intake onClick={() => setMode("intake")} className={`${ghost} text-sm`}><Pencil aria-hidden="true" className="size-4" />Corregir recepción</button>}</div>
      {repair ? <><p className="break-words"><strong>Falla:</strong> {order.reportedFault}</p>
        {review.chips.length > 0 && <ul aria-label="Estado físico" className="flex flex-wrap gap-1.5">{review.chips.map(chip => <li key={chip.key} data-check-chip={chip.ok ? "OK" : "FAIL"} className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${chip.ok ? "bg-[#E2F6EA] text-[#067647]" : "bg-[#FEE4E2] text-[#B42318]"}`}>{chip.label}</li>)}</ul>}
        {review.untested.length > 0 && <p className={hint}>{review.chips.length ? `Sin probar: ${review.untested.join(", ").toLowerCase()}.` : "No se revisó el estado físico."}</p>}
        <p className={hint}>Accesorios: {order.accessories.length ? accessoryNames(order.accessories).join(", ") : "ninguno"}{order.accessoriesNote ? ` (${order.accessoriesNote})` : ""}</p></> : <p className="break-words">{order.workDescription}</p>}
      {order.intakeNotes && <p className="whitespace-pre-line break-words"><strong>Notas internas:</strong> {order.intakeNotes}</p>}
      <details><summary className={`min-h-8 cursor-pointer font-semibold text-[var(--vy-blue-600)] ${focus}`}>Datos completos</summary><dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">{([["Cliente", order.customer?.name], ["Teléfono", order.customer?.phone], ["IMEI", order.device.imei], ["Serial", order.device.serial], ["Recibido", dateTime(order.createdAt)]] as const).map(([term, value]) => value && <div key={term} className="contents"><dt className="text-[var(--vy-text-muted)]">{term}</dt><dd className="break-all">{value}</dd></div>)}</dl></details>
      {repair && <div data-unlock-state={order.hasUnlockCode ? "saved" : "none"} className="flex flex-wrap items-center gap-x-1 border-t border-dashed border-[var(--vy-border)] pt-2"><span className="mr-1 inline-flex min-h-11 items-center gap-1.5 text-[var(--vy-text-muted)]"><Lock aria-hidden="true" className="size-4" />{order.hasUnlockCode ? "Contraseña guardada" : "Sin contraseña guardada"}</span>
        {order.hasUnlockCode ? <><button type="button" data-open-unlock-view onClick={() => setMode("unlock-view")} className={ghost}>Ver contraseña</button>{open && <button type="button" data-open-unlock-delete onClick={() => setMode("unlock-delete")} className={`${ghost} !text-[#B42318]`}>Borrar contraseña</button>}</>
          : open && unlockAvailable && <button type="button" data-open-unlock onClick={() => setMode("unlock")} className={ghost}>Guardar</button>}</div>}</section>

    <Photos order={order} open={open} onOrder={value => { setOrder(value); onChanged(); }} onReload={reload} />
    <Logbook order={order} onSaved={saved} onReload={reload} onAnnul={note => setMode({ annuls: note })} />

    <section className={card} data-service-price><div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>Precio</h3>{showPrice && <button type="button" data-open-price onClick={() => setMode("price")} className={ghost}>Cambiar precio</button>}</div>
      {order.type === "REPAIR" && order.estimates && (order.estimateView || open) && <div data-service-estimate={order.estimateView?.amount ?? "none"} className="space-y-1 rounded-2xl bg-[var(--vy-surface-soft)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-x-3"><span className="font-semibold">Valor estimado</span>{order.estimateView && <strong>{formatPesos(order.estimateView.amount)}</strong>}</div>
        {order.estimateView?.previous && <p className={hint}>Antes {formatPesos(order.estimateView.previous)}.</p>}{order.estimateView?.note && <p className="break-words">{order.estimateView.note}</p>}
        {open && <button type="button" data-open-estimate onClick={() => setMode("estimate")} className={`${ghost} -ml-2`}>{order.estimateView ? "Cambiar estimado" : "Agregar valor estimado"}</button>}</div>}
      {repair && !free && <Line name="Diagnóstico" value={order.diagnosticPrice === null ? "Sin cobro" : formatPesos(order.diagnosticPrice)} />}
      {order.repairPrice !== null && <Line name={repair ? ["QUOTED", "REJECTED"].includes(order.status) ? "Reparación propuesta" : "Reparación" : "Servicio"} value={formatPesos(order.repairPrice)} />}
      {charged.map(row => <Line key={row.id} name={`${row.quantity > 1 ? `${row.quantity} × ` : ""}${row.name}`} value={formatPesos(row.total ?? "0")} />)}
      {charged.length > 0 && order.charges?.service && order.customerPays !== null && <p data-charge-split className={hint}>{["REJECTED", "NOT_REPAIRABLE"].includes(order.status) || order.outcome === "NOT_REPAIRED" ? "Diagnóstico" : quick ? "Servicio" : "Reparación"} {formatPesos(order.charges.service)} + productos {formatPesos(order.charges.products)}</p>}
      <div className="flex items-start justify-between gap-3 border-t border-[var(--vy-border)] pt-3"><span><strong className="block">Paga el cliente</strong><span className={hint}>{priceRule(order)}</span></span><strong data-customer-pays className="shrink-0 text-2xl">{order.customerPays === null ? "—" : formatPesos(order.customerPays)}</strong></div>
      {repair && order.workDescription && <p className="break-words"><strong>Trabajo:</strong> {order.workDescription}</p>}
      {order.approval && <p className={hint}>Aprobado {approvalLabel(order.approval.method)} el {dateTime(order.approval.approvedAt)}{order.approval.note ? `. ${order.approval.note}` : ""}</p>}</section>

    <ProductsSection order={order} open={open} onMode={setExtra} />
    <MoneySection order={order} onMode={setMoney} onMessage={setAdvance} onReport={() => onReport(order)} />

    <ColleagueSection order={order} open={open} onMode={setExtra} />

    {(open || costly) && <section className={card} data-service-parts><div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>Repuestos y ganancia</h3><span className="rounded-md bg-[var(--vy-surface-soft)] px-2 py-0.5 text-xs font-semibold text-[#4A5A7D]">Solo lo ves tú</span></div>
      {order.parts.length ? <ul className="space-y-2">{order.parts.map(part => <li key={part.id} data-order-part={part.status} className="flex items-start justify-between gap-3"><span className={`min-w-0 break-words ${part.status === "RETURNED" ? "text-[var(--vy-text-muted)]" : ""}`}><span className={part.status === "RETURNED" ? "line-through" : ""}>{part.quantity > 1 ? `${part.quantity} × ` : ""}{part.name}</span>{part.status === "RETURNED" && <span className="block text-xs">Volvió al stock{part.returnReason ? `: ${part.returnReason}` : ""}</span>}{part.status === "INSTALLED" && <span className="block text-xs font-semibold text-[#4A5A7D]">Quedó instalado</span>}</span>
        <span className="shrink-0 text-right">{part.status !== "RETURNED" ? part.amount === null ? <span className={hint}>Sin costo</span> : `− ${formatPesos(part.amount)}` : null}{part.status !== "RETURNED" && open && <button type="button" data-part-return={part.id} onClick={() => setMode({ returns: part })} className={`${ghost} ml-1 min-h-9`}>Devolver</button>}</span></li>)}</ul> : <p className={hint}>No se han usado repuestos.</p>}
      {open && order.status !== "READY" && <button type="button" data-open-part onClick={() => setMode("part")} className={secondary}><Plus aria-hidden="true" className="size-5" />Agregar repuesto</button>}
      {(live.length > 0 || kept.length > 0 || order.costs.total !== "0" || profit !== null) && <div className="space-y-1 border-t border-[var(--vy-border)] pt-3">{order.costs.products !== "0" && <Line name="Costo de los productos" value={`− ${formatPesos(order.costs.products)}`} />}{order.costs.colleague !== "0" && <Line name="Lo que cobró el colega" value={`− ${formatPesos(order.costs.colleague)}`} />}<Line name="Costo total" value={formatPesos(order.costs.total)} />
        {profit !== null && <Line strong name={order.status === "DELIVERED" ? "Ganancia" : "Ganancia provisional"} value={formatPesos(profit)} tone={profit.startsWith("-") ? "text-[#B42318]" : "text-[#067647]"} />}
        {order.costs.withoutCost > 0 && <p className="text-xs font-semibold text-[#B93815]">{order.charges ? order.costs.withoutCost === 1 ? "Hay 1 costo sin anotar" : `Hay ${order.costs.withoutCost} costos sin anotar` : order.costs.withoutCost === 1 ? "Hay 1 repuesto sin costo" : `Hay ${order.costs.withoutCost} repuestos sin costo`}: la ganancia real es menor.</p>}</div>}</section>}

    <details className={card}><summary className={`cursor-pointer font-semibold ${focus}`}>Historial</summary><ol className="mt-3 space-y-2" data-order-history>{historyOf(order).map(event => <li key={event.id}><span className="block font-medium">{event.text}</span><span className="block break-words text-xs text-[var(--vy-text-muted)]">{dateTime(event.createdAt)}{event.actorName ? ` · ${event.actorName}` : ""}{event.reason ? ` · ${event.reason}` : ""}</span></li>)}</ol></details>

    <div className="flex flex-wrap gap-x-1">{order.status !== "DELIVERED" && <button type="button" data-open-report onClick={() => onReport(order)} className={ghost}><FileText aria-hidden="true" className="size-4" />Informe de la orden</button>}
      {can("AT_COLLEAGUE") && <button type="button" data-open-colleague onClick={() => setExtra("colleague")} className={ghost}><Handshake aria-hidden="true" className="size-4" />Enviar a un colega</button>}
      {can("NOT_REPAIRABLE") && !away && <button type="button" data-open-not-repairable onClick={() => setMode("not-repairable")} className={ghost}>No tiene arreglo</button>}
      {can("CANCELLED") && <button type="button" data-open-cancel onClick={() => setMode("cancel")} className={`${ghost} !text-[#B42318]`}>Cancelar orden</button>}</div>

    {(forward || message || away || can("DELIVERED") || order.status === "READY") && <div data-order-actions className={`sticky -bottom-5 z-10 -mx-5 -mb-5 space-y-2 border-t border-[var(--vy-border)] bg-white px-5 py-4 ${inSheet ? "sm:-bottom-7 sm:-mx-7 sm:-mb-7 sm:px-7" : ""}`}>
      {message && <button type="button" data-open-message onClick={() => setSending(true)} className={`${secondary} min-h-12 w-full`}><MessageCircle aria-hidden="true" className="size-5 text-[#067647]" />{message.label}</button>}
      <div className="flex flex-wrap gap-2">{away && <button type="button" data-open-colleague-return onClick={() => setExtra("colleague-return")} className={`${primary} flex-1`}>Registrar regreso</button>}{can("REJECTED") && <button type="button" data-open-reject onClick={() => setMode("reject")} className={`${secondary} min-h-12 flex-1`}>Rechazado</button>}
        {forward && <button type="button" data-open-step={forward[1] as string} onClick={() => setMode(forward[1])} className={`${can("DELIVERED") ? `${secondary} min-h-12` : primary} flex-1`}>{forward[2]}</button>}
        {can("DELIVERED") ? <button type="button" data-deliver onClick={() => setMoney("deliver")} className={`${primary} flex-1`}>{order.customerPays === null || order.customerPays === "0" ? "Entregar" : "Entregar y cobrar"}</button>
          // The panel can arrive before its API during a deployment.
          : order.status === "READY" && <p className={`${hint} flex-1 text-center`}>«Entregar» se está publicando. Vuelve en unos minutos.</p>}</div></div>}

    {mode && <OrderForm key={`${typeof mode === "string" ? mode : "item"}-${order.version}`} mode={mode} order={order} onClose={() => setMode(null)} onReload={reload} onSaved={saved} />}
    {money && <MoneyForm key={`${typeof money === "string" ? money : "void"}-${order.version}`} mode={money} order={order} setup={setup} onClose={() => setMoney(null)} onReload={reload} onSaved={saved} onAdvance={value => setAdvance(lastAdvance(value))}
      onDelivered={value => { setOrder(value); setMoney(null); setNotice("Orden entregada."); onChanged(); onReport(value); }} signer={signer} />}
    {advance && order.customer && <Sheet open onOpenChange={value => { if (!value) setAdvance(null); }} title="Comprobante del anticipo" description="Se abre WhatsApp con este texto. Tú lo envías."><MessageBox kind="advance" order={order} entry={advance} signer={signer} action="Abrir WhatsApp" /></Sheet>}
    {extra && <ExtraForm key={`${typeof extra === "string" ? extra : "item"}-${order.version}`} mode={extra} order={order} onClose={() => setExtra(null)} onReload={reload} onSaved={saved} />}
    {warranty && <WarrantySheet source={{ originOrderId: order.id }} title="Recibir por garantía" description={`${[name, order.code].filter(Boolean).join(" · ")}. Se abre una orden nueva, sin cobro, enlazada a esta.`} customerName={order.customer?.name ?? null} outside={!inWarranty(order.warranty.endsOn)} outsideText={order.warranty.endsOn ? `La garantía venció el ${formatDay(order.warranty.endsOn)}.` : "Esa reparación se entregó sin garantía."}
      onClose={() => setWarranty(false)} onDone={value => { setWarranty(false); onReceived(value); }} />}
    {sending && message?.kind === "reminder" && <ReminderSheet order={order} signer={signer} onClose={() => setSending(false)} onReload={reload} onSaved={saved} />}
    {sending && message && message.kind !== "reminder" && <Sheet open onOpenChange={setSending} title={message.kind === "quote" ? "Enviar el presupuesto" : "Avisar que está listo"} description="Se abre WhatsApp con este texto. Tú lo envías."><MessageBox kind={message.kind} order={order} signer={signer} action="Abrir WhatsApp" /></Sheet>}
  </div>;
}

function Photos({ order, open, onOrder, onReload }: { order: ServiceOrder; open: boolean; onOrder: (order: ServiceOrder) => void; onReload: () => void }) {
  const command = useServiceCommand(onReload), [progress, setProgress] = useState(""), [error, setError] = useState(""), [shown, setShown] = useState<{ photo: ServicePhoto; number: number } | null>(null), [confirm, setConfirm] = useState(false);
  async function add(files: File[]) {
    setError(""); setProgress("Preparando las fotos…");
    const ready = await preparePhotos(files, PHOTO_LIMIT - order.photos.length), result = await uploadServicePhotos(order, ready.photos, (done, total) => setProgress(`Subiendo la foto ${done} de ${total}…`));
    result.failed.forEach(item => URL.revokeObjectURL(item.url)); setProgress("");
    if (result.error) { const failure = serviceFailure(result.error); setError(`${failure.title}. ${failure.detail}`); } else setError(ready.error);
    if (result.order !== order) onOrder(result.order);
  }
  const remove = (photo: ServicePhoto) => void command.send({ action: "servicePhotoDelete", resourceId: photo.id, path: `/service-orders/${order.id}/photos/${photo.id}/delete`, body: {}, label: "Quitando…" }, reply => { setShown(null); setConfirm(false); onOrder(parseOrder(reply)); });
  if (!open && !order.photos.length) return null;
  return <section className={card} data-service-photos={order.photos.length}><h3 className={legend}>Fotos · {order.photos.length}</h3>
    {order.photos.length > 0 && <ul className="flex flex-wrap gap-2">{order.photos.map((photo, index) => <li key={photo.id}><button type="button" aria-label={`Ver la foto ${index + 1}`} onClick={() => { setConfirm(false); setShown({ photo, number: index + 1 }); }} className={`block size-16 overflow-hidden rounded-xl bg-[#E6EEFF] ${focus}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- signed private URLs of the API, as in Thumb. */}
      {photo.thumbnailUrl && <img src={photo.thumbnailUrl} alt="" className="size-full object-cover" />}</button></li>)}</ul>}
    {open && order.photos.length < PHOTO_LIMIT && <PhotoButtons id="order-photo" disabled={Boolean(progress)} onFiles={files => void add(files)} />}
    {progress && <p role="status" className={hint}>{progress}</p>}{error && <p role="alert" className="font-medium text-[#B42318]">{error}</p>}
    {shown && <Sheet open onOpenChange={value => { if (!value) setShown(null); }} title={`Foto ${shown.number}`}><div className="space-y-4">
      {/* eslint-disable-next-line @next/next/no-img-element -- signed private URLs of the API, as in Thumb. */}
      {shown.photo.imageUrl ? <img src={shown.photo.imageUrl} alt={`Foto ${shown.number} del equipo`} className="max-h-[60vh] w-full rounded-2xl object-contain" /> : <p>No pudimos abrir la foto. Recarga la orden.</p>}
      {command.failureView}{open && (confirm ? <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">¿Quitar esta foto?</span><button type="button" onClick={() => setConfirm(false)} className={secondary}>No</button><button type="button" data-photo-delete disabled={Boolean(command.busy)} onClick={() => remove(shown.photo)} className={`${secondary} text-[#B42318]`}>{command.busy ?? "Sí, quitar"}</button></div>
        : <button type="button" onClick={() => setConfirm(true)} className={`${ghost} !text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" />Quitar foto</button>)}</div></Sheet>}</section>;
}

/** The logbook: internal notes and the ones for the customer. It also takes notes in a finished order. */
function Logbook({ order, onSaved, onReload, onAnnul }: { order: ServiceOrder; onSaved: (reply: unknown, notice: string) => void; onReload: () => void; onAnnul: (note: ServiceOrder["notes"][number]) => void }) {
  const command = useServiceCommand(onReload), [body, setBody] = useState(""), [visibility, setVisibility] = useState<"INTERNAL" | "CUSTOMER">("INTERNAL"), input = useRef<HTMLInputElement>(null);
  const add = () => { if (!body.trim()) { input.current?.focus(); return; } void command.send({ action: "serviceNote", resourceId: order.id, path: `/service-orders/${order.id}/notes`, body: { visibility, body: body.trim() }, label: "Guardando…" }, reply => { setBody(""); onSaved(reply, "Nota guardada."); }); };
  return <section className={card} data-service-log><h3 className={legend}>Bitácora</h3>
    {order.notes.length > 0 ? <ul className="divide-y divide-dashed divide-[var(--vy-border)]">{order.notes.map(note => <li key={note.id} data-note={note.visibility} className="flex items-start gap-2 py-2"><span className={`mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-xs font-bold ${note.visibility === "CUSTOMER" ? "bg-[#E8EFFE] text-[#0340BE]" : "bg-[var(--vy-surface-soft)] text-[#4A5A7D]"}`}>{note.visibility === "CUSTOMER" ? "Cliente" : "Interna"}</span>
      <span className="min-w-0 flex-1"><span className={`block whitespace-pre-line break-words ${note.annulledById ? "text-[var(--vy-text-muted)] line-through" : ""}`}>{note.body}</span><span className="block text-xs text-[var(--vy-text-muted)]">{dateTime(note.createdAt)}{note.annulledById ? " · Anulada" : ""}</span></span>
      {!note.annulledById && <button type="button" data-note-annul aria-label={`Corregir la nota «${note.body.slice(0, 40)}»`} onClick={() => onAnnul(note)} className={`grid size-9 shrink-0 place-items-center rounded-xl text-[var(--vy-text-muted)] hover:bg-[var(--vy-surface-soft)] ${focus}`}><Pencil aria-hidden="true" className="size-4" /></button>}</li>)}</ul> : <p className={hint}>Todavía no hay notas.</p>}
    <div className="space-y-2"><div role="group" aria-label="Para quién es la nota" className="inline-flex gap-0.5 rounded-xl bg-[#EDF2FB] p-0.5">{([["INTERNAL", "Interna"], ["CUSTOMER", "Para el cliente"]] as const).map(([kind, text]) => <button key={kind} type="button" data-note-kind={kind} aria-pressed={visibility === kind} onClick={() => setVisibility(kind)} className={`min-h-9 rounded-[0.6rem] px-3 text-xs font-semibold ${visibility === kind ? "bg-white shadow-sm" : "text-[#4A5A7D]"} ${focus}`}>{text}</button>)}</div>
      <div className="flex gap-2"><label htmlFor="order-log" className="sr-only">Nueva nota</label><input id="order-log" ref={input} value={body} maxLength={1000} autoComplete="off" placeholder="Escribe una nota" onChange={event => setBody(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} className={field} /><button type="button" data-note-add disabled={Boolean(command.busy)} onClick={add} className={secondary}>Agregar</button></div>
      {visibility === "CUSTOMER" && <p className={hint}>Sale en el informe de la orden.</p>}{command.failureView}</div></section>;
}
