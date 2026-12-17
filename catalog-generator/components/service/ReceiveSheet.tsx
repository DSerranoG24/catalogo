"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AmountInput, Sheet } from "@/components/expenses/Sheet";
import type { PickedModel } from "@/components/inventory-v2/compatibility";
import { field, label, primary, secondary } from "@/components/inventory-v2/shared";
import { emptyIntake, emptyUnlock, parseOrder, parseWarnings, quickBody, repairBody, type Errors, type ServiceCustomer, type ServiceOrder } from "@/lib/service-ui.mjs";
import { AccessoriesField, ChecklistField, CustomerPicker, DeviceData, DevicePicker, hint, legend, PhotosField, Problem, UnlockField, useServiceCommand, type PendingPhoto } from "./fields";
import { uploadServicePhotos } from "./files";

export type Received = { order: ServiceOrder; warnings: string[]; failedPhotos: PendingPhoto[] };
const Block = ({ title, children }: { title: string; children: ReactNode }) => <section className="space-y-3 border-t border-[var(--vy-border)] pt-4 first:border-0 first:pt-0"><h3 className={legend}>{title}</h3>{children}</section>;

/** Closing with something written asks first: a reception is long, and the password is kept nowhere. */
function useLeave(dirty: boolean, busy: boolean, close: () => void) {
  const [asking, setAsking] = useState(false);
  const onOpenChange = (open: boolean) => { if (open || busy) return; if (dirty) setAsking(true); else close(); };
  const question = asking ? <div role="alertdialog" aria-label="Salir sin guardar" data-leave className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#FFF6ED] p-3 text-sm"><p className="font-semibold text-[#8A3A0C]">¿Salir sin guardar? Se pierde lo que escribiste.</p>
    <span className="flex flex-wrap gap-2"><button type="button" autoFocus onClick={() => setAsking(false)} className={secondary}>Seguir aquí</button><button type="button" data-leave-confirm onClick={close} className={`${secondary} text-[#B42318]`}>Salir sin guardar</button></span></div> : null;
  return { onOpenChange, question };
}
/** The first wrong field takes the focus. */
const focusError = () => requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-service-form] [aria-invalid=true], [data-service-form] [role=alert]")?.scrollIntoView({ block: "center" }));
const footer = "sticky -bottom-5 -mx-5 space-y-3 border-t border-[var(--vy-border)] bg-white px-5 py-4 sm:-bottom-7 sm:-mx-7 sm:px-7";

/** «Recibir equipo» (docs/service-contract.md, 20): the customer, the device and how it arrives, in one go. */
export function ReceiveSheet({ unlockAvailable, onClose, onDone }: { unlockAvailable: boolean; onClose: () => void; onDone: (received: Received) => void }) {
  const [customer, setCustomer] = useState<ServiceCustomer | null>(null), [model, setModel] = useState<PickedModel | null>(null), [intake, setIntake] = useState(emptyIntake), [diagnostic, setDiagnostic] = useState(""), [unlock, setUnlock] = useState(emptyUnlock);
  const [photos, setPhotos] = useState<PendingPhoto[]>([]), [tried, setTried] = useState(false), [progress, setProgress] = useState("");
  const command = useServiceCommand(), busy = Boolean(command.busy || progress);
  const kept = useRef(photos); useEffect(() => { kept.current = photos; }, [photos]);
  const dirty = Boolean(customer || model || photos.length || diagnostic || unlock.kind !== "NONE" || JSON.stringify(intake) !== JSON.stringify(emptyIntake()));
  const leave = useLeave(dirty, busy, () => { kept.current.forEach(item => URL.revokeObjectURL(item.url)); onClose(); });
  const patch = (value: Partial<typeof intake>) => setIntake(current => ({ ...current, ...value }));
  // From the first try on, each message goes away as soon as its field is right.
  const { errors: found, body } = repairBody({ customer, model: model?.model ?? null, intake, diagnostic, unlock }), errors: Errors = tried ? found : {};
  function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setTried(true); if (!body) { focusError(); return; }
    void command.send({ action: "serviceReceive", resourceId: "new", path: "/service-orders", body, label: "Guardando la orden…" }, async reply => {
      const created = parseOrder(reply), warnings = parseWarnings(reply);
      // The order is already saved: a photo that fails is sent again from the receipt, without repeating the order.
      const { order, failed } = await uploadServicePhotos(created, photos, (done, total) => setProgress(`Subiendo la foto ${done} de ${total}…`));
      setProgress(""); onDone({ order, warnings, failedPhotos: failed });
    });
  }
  return <Sheet open onOpenChange={leave.onOpenChange} title="Recibir equipo" description="Al guardar te damos el comprobante para el cliente.">
    <form data-service-form="receive" noValidate onSubmit={submit} className="space-y-5">
      <Block title="Cliente"><CustomerPicker id="receive-customer" value={customer} errors={errors} disabled={busy} onChange={setCustomer} /></Block>
      <Block title="Equipo"><DevicePicker id="receive-model" value={model} error={errors.model} disabled={busy} onChange={setModel} /><DeviceData id="receive" form={intake} errors={errors} disabled={busy} onChange={patch} /><AccessoriesField id="receive" form={intake} disabled={busy} onChange={patch} /></Block>
      <Block title="Cómo llega">
        <label htmlFor="receive-fault" className={label}>Falla que reporta el cliente<textarea id="receive-fault" rows={2} maxLength={1000} value={intake.reportedFault} disabled={busy} aria-invalid={errors.reportedFault ? true : undefined} aria-describedby={errors.reportedFault ? "receive-fault-error" : undefined} onChange={event => patch({ reportedFault: event.target.value })} placeholder="Ej.: no carga, el pin está flojo" className={`${field} py-2.5`} /><Problem id="receive-fault-error" text={errors.reportedFault} /></label>
        <ChecklistField id="receive" form={intake} disabled={busy} onChange={patch} /></Block>
      <Block title="Contraseña o patrón"><UnlockField id="receive" value={unlock} available={unlockAvailable} error={errors.unlock} disabled={busy} onChange={setUnlock} /></Block>
      <Block title="Fotos del equipo"><PhotosField id="receive-photo" photos={photos} disabled={busy} onChange={setPhotos} /></Block>
      <Block title="Diagnóstico y notas">
        <div className={label}><label htmlFor="receive-diagnostic">Diagnóstico estimado (opcional)</label><AmountInput id="receive-diagnostic" value={diagnostic} onChange={setDiagnostic} placeholder="30.000" /><Problem id="receive-diagnostic-error" text={errors.diagnostic} /><span className={hint}>Se cobra si no se hace la reparación; si se hace, se descuenta.</span></div>
        <label htmlFor="receive-notes" className={label}>Notas internas (opcional)<textarea id="receive-notes" rows={2} maxLength={2000} value={intake.intakeNotes} disabled={busy} onChange={event => patch({ intakeNotes: event.target.value })} className={`${field} py-2.5`} /><span className={hint}>Solo para el taller: no salen en el comprobante. No escribas aquí la contraseña.</span></label></Block>
      <div className={footer}>{command.failureView}{leave.question}
        <button type="submit" data-service-submit disabled={busy} className={`${primary} w-full`}>{progress || command.busy || "Guardar y ver el comprobante"}</button></div>
    </form></Sheet>;
}

/** «Servicio rápido»: what is done at the counter, with one price. */
export function QuickSheet({ onClose, onDone }: { onClose: () => void; onDone: (received: Received) => void }) {
  const [work, setWork] = useState(""), [price, setPrice] = useState(""), [customer, setCustomer] = useState<ServiceCustomer | null>(null), [model, setModel] = useState<PickedModel | null>(null), [tried, setTried] = useState(false);
  const command = useServiceCommand(), busy = Boolean(command.busy), leave = useLeave(Boolean(work || price || customer || model), busy, onClose);
  const { errors: found, body } = quickBody({ work, price, customer, model: model?.model ?? null }), errors: Errors = tried ? found : {};
  function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setTried(true); if (!body) { focusError(); return; }
    void command.send({ action: "serviceQuick", resourceId: "new", path: "/service-orders", body, label: "Guardando…" }, reply => onDone({ order: parseOrder(reply), warnings: parseWarnings(reply), failedPhotos: [] }));
  }
  return <Sheet open onOpenChange={leave.onOpenChange} title="Servicio rápido" description="Para lo que se hace en el momento: quitar una cuenta, pasar datos, limpiar un pin.">
    <form data-service-form="quick" noValidate onSubmit={submit} className="space-y-5">
      <label htmlFor="quick-work" className={label}>¿Qué vas a hacer?<input id="quick-work" maxLength={1000} value={work} autoComplete="off" disabled={busy} aria-invalid={errors.work ? true : undefined} aria-describedby={errors.work ? "quick-work-error" : undefined} onChange={event => setWork(event.target.value)} placeholder="Ej.: quitar cuenta de Google" className={field} /><Problem id="quick-work-error" text={errors.work} /></label>
      <div className={label}><label htmlFor="quick-price">Precio</label><AmountInput id="quick-price" value={price} onChange={setPrice} placeholder="60.000" /><Problem id="quick-price-error" text={errors.price} /></div>
      <section className="space-y-2"><h3 className="text-sm font-medium">Cliente (opcional)</h3><CustomerPicker id="quick-customer" value={customer} errors={errors} disabled={busy} onChange={setCustomer} /></section>
      <section className="space-y-2"><h3 className="text-sm font-medium">Equipo (opcional)</h3><DevicePicker id="quick-model" value={model} disabled={busy} onChange={setModel} /></section>
      <div className={footer}>{command.failureView}{leave.question}<button type="submit" data-service-submit disabled={busy} className={`${primary} w-full`}>{command.busy ?? "Guardar servicio"}</button></div>
    </form></Sheet>;
}
