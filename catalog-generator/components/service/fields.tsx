"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Camera, Check as CheckIcon, ImagePlus, Lock, Search, Smartphone, User, UserPlus, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { useSafeCommand, type SafeCommand } from "@/components/common/useSafeCommand";
import { AmountInput } from "@/components/expenses/Sheet";
import { AddModelField, type PickedModel } from "@/components/inventory-v2/compatibility";
import { field, focus, ghost, label, Notice, secondary } from "@/components/inventory-v2/shared";
import { PhotoError, preparePhoto, type PreparedPhoto } from "@/lib/photo-compress.mjs";
import { ACCESSORIES, addPoint, CHECKLIST, PHOTO_LIMIT, serviceFailure, type Check, type Errors, type EstimateForm, type Intake, type ServiceCustomer, type ServiceTone, type UnlockForm } from "@/lib/service-ui.mjs";
import Link from "next/link";

// Servicio técnico, F4-4 (docs/service-contract.md, 20): the pieces shared by «Recibir equipo», «Servicio rápido», «Corregir recepción» and the panel.
export const legend = "text-xs font-bold uppercase tracking-wide text-[#5B6B8C]";
export const hint = "text-sm font-normal text-[var(--vy-text-muted)]";
export const TONES: Record<ServiceTone, string> = {
  blue: "bg-[#E8EFFE] text-[#0340BE]", amber: "bg-[#FFF3D1] text-[#8A4B00]", orange: "bg-[#FFEBDD] text-[#B93815]", violet: "bg-[#EDE8FF] text-[#5925DC]",
  green: "bg-[#E2F6EA] text-[#067647]", red: "bg-[#FEE4E2] text-[#B42318]", gray: "bg-[var(--vy-surface-soft)] text-[#4A5A7D]",
};
export const StatusPill = ({ tone, small = false, children }: { tone: ServiceTone; small?: boolean; children: ReactNode }) => <span data-service-status className={`inline-flex items-center whitespace-nowrap rounded-full py-1 font-bold ${small ? "px-2.5 text-[0.7rem]" : "px-3 text-xs"} ${TONES[tone]}`}>{children}</span>;
export const Problem = ({ id, text }: { id: string; text?: string }) => text ? <span id={id} role="alert" className="text-sm font-medium text-[#B42318]">{text}</span> : null;
const invalid = (id: string, text?: string) => text ? { "aria-invalid": true, "aria-describedby": id } as const : {};

/** useSafeCommand with the failures of Servicio técnico and their buttons. */
export function useServiceCommand(onReload?: () => void) {
  const command = useSafeCommand(serviceFailure), { run, failure } = command;
  const send = (next: Pick<SafeCommand, "action" | "resourceId" | "path" | "body" | "label"> & { method?: SafeCommand["method"] }, onSuccess?: (reply: unknown) => Promise<void> | void) => run({ method: "POST", withRequestId: true, ...next }, onSuccess);
  const failureView = failure ? <Notice title={failure.title} detail={failure.detail}>
    {failure.action === "retry" && <button type="button" data-service-retry onClick={() => void command.retry()} className={secondary}>Reintentar</button>}
    {failure.action === "reload" && onReload && <button type="button" data-service-reload onClick={() => { command.clearFailure(); onReload(); }} className={secondary}>Recargar</button>}
    {failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : failure.action !== "retry" && !(failure.action === "reload" && onReload) && <button type="button" onClick={() => command.clearFailure()} className={secondary}>Entendido</button>}
  </Notice> : null;
  return { ...command, send, failureView };
}

// ---- Customer ----

type Found = { id: string; fullName: string; phone: string };
const isFound = (value: unknown): value is Found => { const row = value as Found | null; return Boolean(row) && typeof row!.id === "string" && typeof row!.fullName === "string" && typeof row!.phone === "string"; };

/** Looks a customer up by name or phone while typing, or writes a new one here: it is created with the order, not before. */
export function CustomerPicker({ id, value, errors, disabled, onChange }: { id: string; value: ServiceCustomer | null; errors: Errors; disabled?: boolean; onChange: (customer: ServiceCustomer | null) => void }) {
  const [query, setQuery] = useState(""), [open, setOpen] = useState(false), [active, setActive] = useState(0), [found, setFound] = useState<{ q: string; rows: Found[]; failed: boolean } | null>(null);
  const q = query.trim();
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(() => apiRequest<{ customers?: unknown }>(`/customers?status=active&q=${encodeURIComponent(q)}`).then(
      reply => { if (live) setFound({ q, rows: Array.isArray(reply.customers) ? reply.customers.filter(isFound).slice(0, 6) : [], failed: false }); }, () => { if (live) setFound({ q, rows: [], failed: true }); }), 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  const create = () => { const phone = /^[\d\s()+.-]{5,}$/.test(q); onChange({ id: null, fullName: phone ? "" : q, phone: phone ? q : "" }); setOpen(false); requestAnimationFrame(() => document.getElementById(`${id}-${phone ? "name" : q ? "phone" : "name"}`)?.focus()); };

  if (value?.id) return <div data-customer-chosen className="flex min-h-14 items-center gap-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] px-3">
    <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-white text-[var(--vy-blue-600)]"><User className="size-5" /></span>
    <span className="min-w-0 flex-1"><span className="block break-words font-semibold">{value.fullName}</span><span className="block text-sm text-[var(--vy-text-muted)]">{value.phone}</span></span>
    <button type="button" disabled={disabled} onClick={() => { onChange(null); setQuery(""); }} aria-label={`Quitar al cliente ${value.fullName}`} className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white ${focus}`}><X aria-hidden="true" className="size-5" /></button></div>;
  if (value) return <div data-customer-new className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3">
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold">Cliente nuevo</p><button type="button" disabled={disabled} onClick={() => { onChange(null); setQuery(""); }} className={ghost}>Buscar otro</button></div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label htmlFor={`${id}-name`} className={label}>Nombre<input id={`${id}-name`} value={value.fullName} maxLength={160} autoComplete="off" disabled={disabled} {...invalid(`${id}-name-error`, errors.customerName)} onChange={event => onChange({ ...value, fullName: event.target.value })} className={field} /><Problem id={`${id}-name-error`} text={errors.customerName} /></label>
      <label htmlFor={`${id}-phone`} className={label}>Teléfono<input id={`${id}-phone`} value={value.phone} maxLength={40} inputMode="tel" autoComplete="off" disabled={disabled} {...invalid(`${id}-phone-error`, errors.customerPhone)} onChange={event => onChange({ ...value, phone: event.target.value })} className={field} /><Problem id={`${id}-phone-error`} text={errors.customerPhone} /></label></div></div>;

  const current = q && found?.q === q ? found : null, rows = current?.rows ?? [], shown = open && Boolean(q), last = rows.length;
  const pick = (index: number) => { if (index < rows.length) { onChange(rows[index]!); setOpen(false); setQuery(""); } else create(); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); if (shown && current) pick(Math.min(active, last)); }
    else if (shown && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); setActive(index => (index + (event.key === "ArrowDown" ? 1 : last)) % (last + 1)); }
    else if (event.key === "Escape") setOpen(false);
  };
  const option = (index: number) => ({ id: `${id}-option-${index}`, role: "option", "aria-selected": index === active, onMouseEnter: () => setActive(index), onMouseDown: (event: React.MouseEvent) => { event.preventDefault(); pick(index); } });
  return <div className="space-y-2"><div data-escape-local={shown || undefined} className="relative">
    <label htmlFor={`${id}-q`} className="sr-only">Buscar cliente por nombre o teléfono</label>
    <span className="flex items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25"><Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
      <input id={`${id}-q`} role="combobox" aria-expanded={shown} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={shown && current ? `${id}-option-${Math.min(active, last)}` : undefined} autoComplete="off" maxLength={160} disabled={disabled} value={query} placeholder="Nombre o teléfono" {...invalid(`${id}-error`, errors.customer)}
        onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey} className="min-h-12 w-full min-w-0 bg-transparent outline-none placeholder:text-[var(--vy-text-subtle)]" /></span>
    {shown && <ul id={`${id}-list`} role="listbox" aria-label="Clientes" className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-2xl border border-[var(--vy-border)] bg-white p-1 shadow-xl">
      {!current && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-[var(--vy-text-muted)]">Buscando…</li>}
      {current?.failed && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-[#B42318]">No pudimos buscar. Puedes escribirlo como nuevo.</li>}
      {rows.map((row, index) => <li key={row.id} {...option(index)} data-customer-option className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm ${index === active ? "bg-[#E8EFFE]" : ""}`}><span className="min-w-0 break-words font-semibold">{row.fullName}</span><span className="shrink-0 text-[var(--vy-text-muted)]">{row.phone}</span></li>)}
      {current && <li {...option(last)} data-customer-create className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-[var(--vy-blue-700)] ${active >= last ? "bg-[#E8EFFE]" : ""}`}><UserPlus aria-hidden="true" className="size-4 shrink-0" /><span className="min-w-0 break-words">Crear «{q}»</span></li>}
    </ul>}</div>
    <button type="button" data-customer-blank disabled={disabled} onClick={create} className={ghost}><UserPlus aria-hidden="true" className="size-4" />Cliente nuevo</button>
    <Problem id={`${id}-error`} text={errors.customer} /></div>;
}

// ---- Device ----

/** The model of the dictionary, or a new one: it is created with the order. */
export function DevicePicker({ id, value, error, disabled, onChange }: { id: string; value: PickedModel | null; error?: string; disabled?: boolean; onChange: (model: PickedModel | null) => void }) {
  if (!value) return <div><AddModelField id={id} label="Marca y modelo" disabled={disabled} onPick={onChange} /><Problem id={`${id}-error`} text={error} /></div>;
  return <div data-model-chosen className="flex min-h-12 items-center gap-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] px-3"><Smartphone aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />
    <span className="min-w-0 flex-1 break-words font-semibold">{value.label}{!("modelId" in value.model) && <span className="block text-xs font-medium text-[var(--vy-text-muted)]">Modelo nuevo: se crea al guardar</span>}</span>
    <button type="button" disabled={disabled} onClick={() => onChange(null)} aria-label={`Cambiar el modelo ${value.label}`} className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white ${focus}`}><X aria-hidden="true" className="size-5" /></button></div>;
}
export function DeviceData({ id, form, errors, disabled, onChange }: { id: string; form: Intake; errors: Errors; disabled?: boolean; onChange: (patch: Partial<Intake>) => void }) {
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
    <label htmlFor={`${id}-color`} className={label}>Color<input id={`${id}-color`} value={form.color} maxLength={40} autoComplete="off" disabled={disabled} onChange={event => onChange({ color: event.target.value })} className={field} /></label>
    <label htmlFor={`${id}-serial`} className={`${label} sm:order-last`}>Serial<input id={`${id}-serial`} value={form.serial} maxLength={64} autoComplete="off" disabled={disabled} onChange={event => onChange({ serial: event.target.value })} className={field} /></label>
    <label htmlFor={`${id}-imei`} className={`${label} col-span-2 sm:col-span-1`}>IMEI<input id={`${id}-imei`} value={form.imei} maxLength={24} inputMode="numeric" autoComplete="off" placeholder="Márcalo con *#06#" disabled={disabled} {...invalid(`${id}-imei-error`, errors.imei)} onChange={event => onChange({ imei: event.target.value })} className={field} /><Problem id={`${id}-imei-error`} text={errors.imei} /></label></div>;
}

const toggled = "border-[var(--vy-blue-600)] bg-[#E8EFFE] text-[var(--vy-blue-700)]", idle = "border-[var(--vy-border)] bg-white text-[var(--vy-text)] hover:border-[var(--vy-blue-600)]";
/** F4-8: how much it may cost, without a diagnosis. The note is printed in the report, and it says so. */
export function EstimateField({ id, form, errors, disabled, onChange }: { id: string; form: EstimateForm; errors: Errors; disabled?: boolean; onChange: (form: EstimateForm) => void }) {
  return <div className="space-y-3"><div className={label}><label htmlFor={`${id}-estimate`}>¿Cuánto podría costar?</label><AmountInput id={`${id}-estimate`} value={form.amount} onChange={amount => onChange({ ...form, amount })} placeholder="180.000" /><Problem id={`${id}-estimate-error`} text={errors.estimate} /></div>
    <label htmlFor={`${id}-estimate-note`} className={label}>Nota (opcional)<input id={`${id}-estimate-note`} maxLength={300} value={form.note} autoComplete="off" disabled={disabled} placeholder="Ej.: depende de si la placa está bien" onChange={event => onChange({ ...form, note: event.target.value })} className={field} /><span className={hint}>El cliente la lee en el informe.</span></label></div>;
}

export function AccessoriesField({ id, form, disabled, onChange }: { id: string; form: Intake; disabled?: boolean; onChange: (patch: Partial<Intake>) => void }) {
  return <fieldset className="min-w-0 space-y-2"><legend className="text-sm font-medium">Accesorios que deja</legend>
    <div className="flex flex-wrap gap-2">{ACCESSORIES.map(item => { const on = form.accessories.includes(item.id);
      return <button key={item.id} type="button" aria-pressed={on} data-accessory={item.id} disabled={disabled} onClick={() => onChange({ accessories: on ? form.accessories.filter(key => key !== item.id) : [...form.accessories, item.id] })}
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold ${on ? toggled : idle} ${focus}`}>{on && <CheckIcon aria-hidden="true" className="size-4" />}{item.label}</button>; })}</div>
    {(form.accessories.length > 0 || form.accessoriesNote) && <label htmlFor={`${id}-accessories-note`} className={label}><span className="sr-only">Detalle de los accesorios</span><input id={`${id}-accessories-note`} value={form.accessoriesNote} maxLength={300} autoComplete="off" placeholder="Detalle (opcional). Ej.: forro azul" disabled={disabled} onChange={event => onChange({ accessoriesNote: event.target.value })} className={field} /></label>}</fieldset>;
}

const OPTIONS: { value: Check; text: string; on: string }[] = [{ value: "OK", text: "Bien", on: "bg-[#067647] text-white" }, { value: "FAIL", text: "Con daño", on: "bg-[#B42318] text-white" }, { value: "NOT_TESTED", text: "No se probó", on: "bg-[#4A5A7D] text-white" }];
/** «Humedad» and «Rayones» are something that the device has, and «Enciende» and «Carga» are yes or no. The PDF says it the same way. */
const ANSWERS: Record<string, [string, string]> = { powersOn: ["Sí", "No"], charging: ["Sí", "No"], scratches: ["No tiene", "Sí tiene"], moisture: ["No tiene", "Sí tiene"] };
const optionText = (key: string, option: { value: Check; text: string }) => option.value === "NOT_TESTED" ? option.text : ANSWERS[key]?.[option.value === "OK" ? 0 : 1] ?? option.text;
/** The quick check: one touch for each part, and one for all of them. */
export function ChecklistField({ id, form, disabled, onChange }: { id: string; form: Intake; disabled?: boolean; onChange: (patch: Partial<Intake>) => void }) {
  return <fieldset className="min-w-0"><legend className="sr-only">Estado físico</legend>
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><span aria-hidden="true" className="text-sm font-medium">Estado físico</span>
      <button type="button" data-check-all disabled={disabled} onClick={() => onChange({ checklist: Object.fromEntries(CHECKLIST.map(item => [item.key, "OK"])) as Intake["checklist"] })} className={ghost}><CheckIcon aria-hidden="true" className="size-4" />Todo está bien</button></div>
    <ul className="grid gap-x-4 gap-y-1 lg:grid-cols-2">{CHECKLIST.map(item => <li key={item.key} className="flex min-w-0 items-center justify-between gap-2 border-b border-dashed border-[var(--vy-border)] py-1.5 last:border-0">
      <span id={`${id}-check-${item.key}`} className="min-w-0 text-sm font-medium">{item.label}</span>
      <span role="group" aria-labelledby={`${id}-check-${item.key}`} className="inline-flex shrink-0 gap-0.5 rounded-xl bg-[#EDF2FB] p-0.5">{OPTIONS.map(option => { const on = form.checklist[item.key] === option.value;
        return <button key={option.value} type="button" aria-pressed={on} data-check={`${item.key}-${option.value}`} disabled={disabled} onClick={() => { const next = { ...form.checklist }; if (on) delete next[item.key]; else next[item.key] = option.value; onChange({ checklist: next }); }}
          className={`min-h-11 min-w-10 rounded-[0.6rem] px-2 text-xs font-semibold lg:px-1.5 lg:text-[0.7rem] ${on ? option.on : "text-[#4A5A7D] hover:bg-white"} ${focus}`}>{optionText(item.key, option)}</button>; })}</span></li>)}</ul></fieldset>;
}

// ---- Password ----

const POINTS = [1, 2, 3, 4, 5, 6, 7, 8, 9], PLACES = ["arriba a la izquierda", "arriba en el centro", "arriba a la derecha", "en medio a la izquierda", "en el centro", "en medio a la derecha", "abajo a la izquierda", "abajo en el centro", "abajo a la derecha"];
const at = (point: number) => ({ x: ((point - 1) % 3) * 64 + 32, y: Math.floor((point - 1) / 3) * 64 + 32 });
/** The 3 × 3 grid of Android: drawn with the finger or the mouse, or point by point (also with the keyboard). Without `onChange`, only to look at it. */
export function PatternPad({ value, onChange, disabled }: { value: string; onChange?: (pattern: string) => void; disabled?: boolean }) {
  const gesture = useRef<{ from: string; drawn: string } | null>(null), latest = useRef(value), dragged = useRef(false);
  useEffect(() => { latest.current = value; }, [value]);
  const put = (point: number) => { const next = addPoint(latest.current, point); if (next !== latest.current) { latest.current = next; onChange?.(next); } };
  const under = (event: PointerEvent) => Number((document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-point]") as HTMLElement | null)?.dataset.point ?? 0);
  function down(event: PointerEvent<HTMLDivElement>) {
    if (!onChange || disabled) return;
    const point = under(event); if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    // A new drawing replaces the one that was already drawn; points touched one by one keep adding.
    if (dragged.current) { latest.current = ""; dragged.current = false; }
    gesture.current = { from: latest.current, drawn: "" }; put(point);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!gesture.current || !event.buttons) return;
    const point = under(event); if (!point || latest.current.includes(String(point))) return;
    gesture.current.drawn += point; put(point);
  }
  const up = () => { if (gesture.current?.drawn) dragged.current = true; gesture.current = null; };
  const points = [...value].map(Number), line = points.map(point => `${at(point).x},${at(point).y}`).join(" ");
  return <div data-pattern={onChange ? "edit" : "view"} role="group" aria-label="Patrón de 3 por 3" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="relative size-48 touch-none select-none rounded-2xl bg-[#F1F5FD]">
    <svg aria-hidden="true" viewBox="0 0 192 192" className="pointer-events-none absolute inset-0"><polyline points={line} fill="none" stroke="#0450E5" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    {POINTS.map(point => { const order = points.indexOf(point), on = order >= 0, place = { left: at(point).x - 24, top: at(point).y - 24 }, dot = <span className={`grid size-8 place-items-center rounded-full text-xs font-bold ${on ? "bg-[var(--vy-blue-600)] text-white" : "border-2 border-[#8B9AB8] bg-white"}`}>{on ? order + 1 : ""}</span>;
      return onChange ? <button key={point} type="button" data-point={point} disabled={disabled} aria-pressed={on} aria-label={`Punto ${PLACES[point - 1]}${on ? `, número ${order + 1}` : ""}`} onClick={event => { if (event.detail === 0) put(point); }} style={place} className={`absolute grid size-12 place-items-center rounded-full ${focus}`}>{dot}</button>
        : <span key={point} style={place} className="absolute grid size-12 place-items-center">{dot}</span>; })}</div>;
}
export const patternText = (value: string) => [...value].map(point => PLACES[Number(point) - 1]).join(", ");

export function UnlockField({ id, value, available, error, disabled, onChange }: { id: string; value: UnlockForm; available: boolean; error?: string; disabled?: boolean; onChange: (unlock: UnlockForm) => void }) {
  if (!available) return <div data-unlock-unavailable className="flex items-start gap-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3 text-sm text-[#4A5A7D]"><Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><p>Guardar la contraseña del equipo no está disponible: falta configurar su clave en el servidor. Puedes recibir el equipo sin ella. No la escribas en las notas.</p></div>;
  const kinds = [["NONE", "Sin contraseña"], ["TEXT", "Contraseña o PIN"], ["PATTERN", "Patrón"]] as const;
  return <fieldset className="min-w-0 space-y-3"><legend className="sr-only">Contraseña o patrón del equipo</legend>
    <div className="flex flex-wrap gap-2">{kinds.map(([kind, text]) => <button key={kind} type="button" aria-pressed={value.kind === kind} data-unlock-kind={kind} disabled={disabled} onClick={() => onChange({ ...value, kind })} className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${value.kind === kind ? toggled : idle} ${focus}`}>{text}</button>)}</div>
    {value.kind === "TEXT" && <label htmlFor={`${id}-unlock`} className={label}>Contraseña o PIN<input id={`${id}-unlock`} value={value.text} maxLength={80} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={disabled} onChange={event => onChange({ ...value, text: event.target.value })} className={`${field} font-mono`} /></label>}
    {value.kind === "PATTERN" && <div className="flex flex-wrap items-center gap-4"><PatternPad value={value.pattern} disabled={disabled} onChange={pattern => onChange({ ...value, pattern })} />
      <div className="min-w-0 flex-1 basis-40 space-y-1"><p role="status" className="text-sm font-semibold">{value.pattern ? `${value.pattern.length} ${value.pattern.length === 1 ? "punto" : "puntos"}` : "Une al menos 4 puntos"}</p><p className={hint}>Dibújalo con el dedo o toca los puntos en orden.</p>
        {value.pattern && <button type="button" data-pattern-clear disabled={disabled} onClick={() => onChange({ ...value, pattern: "" })} className={ghost}>Borrar y repetir</button>}</div></div>}
    {value.kind !== "NONE" && <p className={hint}>Se guarda cifrada. No sale en el informe ni en los mensajes, y queda registrado quién la ve.</p>}
    <Problem id={`${id}-unlock-error`} text={error} /></fieldset>;
}

// ---- Photos ----

/** A photo already reduced, waiting to be sent. Its operation is the same in every attempt. */
export type PendingPhoto = { key: string; photo: PreparedPhoto; url: string };
/** Reduces the files before anything is sent; the ones that are not images say why. */
export async function preparePhotos(files: File[], room: number): Promise<{ photos: PendingPhoto[]; error: string }> {
  const photos: PendingPhoto[] = []; let error = files.length > room ? `Son hasta ${PHOTO_LIMIT} fotos por orden: dejamos las primeras.` : "";
  for (const file of files.slice(0, Math.max(0, room))) {
    try { const photo = await preparePhoto(file); photos.push({ key: crypto.randomUUID(), photo, url: URL.createObjectURL(photo.thumbnail ?? photo.image) }); }
    catch (cause) { error = cause instanceof PhotoError ? cause.message : "No se pudo preparar una de las fotos."; }
  }
  return { photos, error };
}
/** The camera of the phone, or files already taken. */
export function PhotoButtons({ id, disabled, onFiles }: { id: string; disabled?: boolean; onFiles: (files: File[]) => void }) {
  const input = (name: string, text: string, icon: ReactNode, extra: { capture?: "environment"; multiple?: boolean }) => <label htmlFor={`${id}-${name}`} className={`${secondary} cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--vy-blue-600)] ${disabled ? "pointer-events-none opacity-60" : ""}`}>{icon}{text}
    <input id={`${id}-${name}`} type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} {...extra} className="sr-only" onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ""; if (files.length) onFiles(files); }} /></label>;
  return <div className="flex flex-wrap gap-2">{input("camera", "Tomar foto", <Camera aria-hidden="true" className="size-5" />, { capture: "environment" })}{input("files", "Elegir fotos", <ImagePlus aria-hidden="true" className="size-5" />, { multiple: true })}</div>;
}
export function PhotosField({ id, photos, disabled, onChange }: { id: string; photos: PendingPhoto[]; disabled?: boolean; onChange: (update: (photos: PendingPhoto[]) => PendingPhoto[]) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function add(files: File[]) {
    setBusy(true); setError("");
    const ready = await preparePhotos(files, PHOTO_LIMIT - photos.length);
    onChange(current => [...current, ...ready.photos]); setError(ready.error); setBusy(false);
  }
  return <div className="space-y-3">
    {photos.length > 0 && <ul aria-label="Fotos elegidas" className="flex flex-wrap gap-2">{photos.map((item, index) => <li key={item.key} data-photo-pending className="relative">
      {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (blob:) that next/image cannot optimise. */}
      <img src={item.url} alt={`Foto ${index + 1}`} className="size-20 rounded-xl object-cover" />
      <button type="button" disabled={disabled} aria-label={`Quitar la foto ${index + 1}`} onClick={() => { URL.revokeObjectURL(item.url); onChange(current => current.filter(other => other.key !== item.key)); }} className={`absolute -right-2 -top-2 grid size-9 place-items-center rounded-full border border-[var(--vy-border)] bg-white shadow ${focus}`}><X aria-hidden="true" className="size-4" /></button></li>)}</ul>}
    {photos.length < PHOTO_LIMIT && <PhotoButtons id={id} disabled={disabled || busy} onFiles={files => void add(files)} />}
    <p role="status" className={hint}>{busy ? "Preparando las fotos…" : `${photos.length} de ${PHOTO_LIMIT}. Solo las ves tú, con tu sesión.`}</p>{error && <p role="alert" className="text-sm font-medium text-[#B42318]">{error}</p>}</div>;
}
