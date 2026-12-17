"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Sheet } from "@/components/expenses/Sheet";
import { apiRequest } from "@/lib/api";
import { field, label, primary } from "@/components/inventory-v2/shared";
import { emptyIntake, emptyUnlock, parseOrder, parseSettings, parseWarnings, warrantyBody, type Errors, type ServiceCustomer } from "@/lib/service-ui.mjs";
import { AccessoriesField, ChecklistField, CustomerPicker, hint, PhotosField, Problem, UnlockField, useServiceCommand, type PendingPhoto } from "./fields";
import { uploadServicePhotos } from "./files";
import { Block, focusError, footer, useLeave, type Received } from "./ReceiveSheet";

type Source = { originOrderId: string } | { claimId: string; expectedClaimVersion: number };
/**
 * The device comes back for its warranty (F4-6, docs/service-contract.md, 22.3): of a repair delivered, or of a claim on something sold. The
 * customer and the device come from there; here only what it has now and how it arrives. `outside`: its days passed, and it needs a reason.
 */
export default function WarrantySheet({ source, title, description, fault = "", customerName, needsCustomer = false, outside = false, outsideText, onClose, onDone }: { source: Source; title: string; description: string; fault?: string; customerName: string | null; needsCustomer?: boolean; outside?: boolean; outsideText?: string; onClose: () => void; onDone: (received: Received) => void }) {
  const [intake, setIntake] = useState(() => ({ ...emptyIntake(), reportedFault: fault })), [unlock, setUnlock] = useState(emptyUnlock), [customer, setCustomer] = useState<ServiceCustomer | null>(null), [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false), [late, setLate] = useState(outside);
  const [photos, setPhotos] = useState<PendingPhoto[]>([]), [tried, setTried] = useState(false), [progress, setProgress] = useState(""), [unlockAvailable, setUnlockAvailable] = useState(false);
  const command = useServiceCommand(), busy = Boolean(command.busy || progress), kept = useRef(photos);
  useEffect(() => { kept.current = photos; }, [photos]);
  useEffect(() => { let live = true; apiRequest<unknown>("/service-settings").then(parseSettings).then(value => { if (live) setUnlockAvailable(value.unlockAvailable); }, () => undefined); return () => { live = false; }; }, []);
  const dirty = Boolean(customer || photos.length || reason || unlock.kind !== "NONE" || JSON.stringify(intake) !== JSON.stringify({ ...emptyIntake(), reportedFault: fault }));
  const leave = useLeave(dirty, busy, () => { kept.current.forEach(item => URL.revokeObjectURL(item.url)); onClose(); }), patch = (value: Partial<typeof intake>) => setIntake(current => ({ ...current, ...value }));
  const { errors: found, body } = warrantyBody({ source, needsCustomer, customer, intake, unlock, outside: late, reason }), errors: Errors = tried ? { ...found, ...(late && !confirmed ? { confirm: "Confirma que la recibes aunque esté fuera de plazo." } : {}) } : {};
  function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setTried(true); if (!body || (late && !confirmed)) { focusError(); return; }
    void command.send({ action: "serviceWarranty", resourceId: "originOrderId" in source ? source.originOrderId : source.claimId, path: "/service-orders", body, label: "Guardando la orden…" }, async reply => {
      const created = parseOrder(reply), { order, failed } = await uploadServicePhotos(created, photos, (done, total) => setProgress(`Subiendo la foto ${done} de ${total}…`));
      setProgress(""); onDone({ order, warnings: parseWarnings(reply), failedPhotos: failed });
    });
  }
  // The days can pass while the window is open: the API says it, and then it is asked.
  const outdated = !late && command.failure?.code === "SERVICE_OUT_OF_WARRANTY";
  return <Sheet open onOpenChange={leave.onOpenChange} title={title} description={description}>
    <form data-service-form="warranty" noValidate onSubmit={submit} className="space-y-5">
      {late && <section data-out-of-warranty className="space-y-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]"><p className="font-semibold">{outsideText ?? "La garantía ya venció."}</p>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" data-confirm-outside checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} className="size-5" />Recibirla como garantía de todas formas</label><Problem id="warranty-confirm-error" text={errors.confirm} />
        {confirmed && <label htmlFor="warranty-outside" className={label}>¿Por qué?<input id="warranty-outside" maxLength={300} value={reason} autoComplete="off" disabled={busy} aria-invalid={errors.outside ? true : undefined} aria-describedby={errors.outside ? "warranty-outside-error" : undefined} placeholder="Ej.: es un cliente frecuente" onChange={event => setReason(event.target.value)} className={field} /><Problem id="warranty-outside-error" text={errors.outside} /></label>}</section>}
      <Block title="Cliente">{needsCustomer ? <><p className={hint}>La venta no tiene cliente. Di de quién es el equipo.</p><CustomerPicker id="warranty-customer" value={customer} errors={errors} disabled={busy} onChange={setCustomer} /></> : <p className="font-semibold">{customerName ?? "El de la venta"}</p>}</Block>
      <Block title="Cómo llega">
        <label htmlFor="warranty-fault" className={label}>Qué le pasa ahora<textarea id="warranty-fault" rows={2} maxLength={1000} value={intake.reportedFault} disabled={busy} aria-invalid={errors.reportedFault ? true : undefined} aria-describedby={errors.reportedFault ? "warranty-fault-error" : undefined} onChange={event => patch({ reportedFault: event.target.value })} placeholder="Ej.: volvió a fallar la carga" className={`${field} py-2.5`} /><Problem id="warranty-fault-error" text={errors.reportedFault} /></label>
        <AccessoriesField id="warranty" form={intake} disabled={busy} onChange={patch} /><ChecklistField id="warranty" form={intake} disabled={busy} onChange={patch} /></Block>
      <Block title="Contraseña o patrón"><UnlockField id="warranty" value={unlock} available={unlockAvailable} error={errors.unlock} disabled={busy} onChange={setUnlock} /></Block>
      <Block title="Fotos del equipo"><PhotosField id="warranty-photo" photos={photos} disabled={busy} onChange={setPhotos} /></Block>
      <Block title="Notas"><label htmlFor="warranty-notes" className={label}>Notas internas (opcional)<textarea id="warranty-notes" rows={2} maxLength={2000} value={intake.intakeNotes} disabled={busy} onChange={event => patch({ intakeNotes: event.target.value })} className={`${field} py-2.5`} /></label>
        <p className={hint}>El cliente no paga nada. Los repuestos y productos que uses quedan como costo de esta orden.</p></Block>
      <div className={footer}>{outdated ? <p role="alert" className="text-sm font-semibold text-[#B42318]">La garantía ya venció. <button type="button" data-open-outside onClick={() => { command.clearFailure(); setLate(true); }} className="underline">Recibirla de todas formas</button></p> : command.failureView}{leave.question}
        <button type="submit" data-service-submit disabled={busy} className={`${primary} w-full`}>{progress || command.busy || "Guardar orden de garantía"}</button></div>
    </form></Sheet>;
}
