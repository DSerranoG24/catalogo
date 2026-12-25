"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { EyeOff, Package, Search } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, Sheet } from "@/components/expenses/Sheet";
import { field, focus, ghost, label, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { amountField, amountInput, APPROVAL_METHODS, deviceName, emptyUnlock, estimateInput, intakeBody, intakeOf, parsePartOptions, parseUnlock, serviceFailure, toDecide, unlockInput,
  type Errors, type PartOption, type ServiceNote, type ServiceOrder, type ServicePart, type Unlock } from "@/lib/service-ui.mjs";
import type { PickedModel } from "@/components/inventory-v2/compatibility";
import { AccessoriesField, ChecklistField, DeviceData, DevicePicker, EstimateField, hint, PatternPad, patternText, Problem, UnlockField, useServiceCommand } from "./fields";

// The windows of an order: each one writes one thing, with the version that is on screen.
export type Mode = "diagnose" | "quote" | "approve" | "reject" | "start" | "not-repairable" | "ready" | "cancel" | "price" | "estimate" | "intake" | "part" | "unlock" | "unlock-view" | "unlock-delete" | { returns: ServicePart } | { annuls: ServiceNote };
export type FormProps = { order: ServiceOrder; onClose: () => void; onReload: () => void; onSaved: (reply: unknown, notice: string) => void };
type Props = FormProps;
export const choice = (on: boolean) => `min-h-11 rounded-xl border px-3 text-sm font-semibold ${on ? "border-[var(--vy-blue-600)] bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "border-[var(--vy-border)] bg-white hover:border-[var(--vy-blue-600)]"} ${focus}`;

/** One window with its form: the failure, «Cancelar» and the button that saves. */
export function FormSheet({ title, description, action, danger, command, disabled, onSubmit, onClose, children }: { title: string; description?: string; action: string; danger?: boolean; command: ReturnType<typeof useServiceCommand>; disabled?: boolean; onSubmit: () => void; onClose: () => void; children?: ReactNode }) {
  const submit = (event: FormEvent) => { event.preventDefault(); if (!command.busy && !disabled) onSubmit(); };
  return <Sheet open onOpenChange={open => { if (!open && !command.busy) onClose(); }} title={title} description={description}><form data-order-form noValidate onSubmit={submit} className="space-y-4">{children}{command.failureView}
    <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={Boolean(command.busy)} onClick={onClose} className={`${secondary} min-h-12`}>Volver</button>
      <button type="submit" data-order-submit disabled={Boolean(command.busy) || disabled} className={danger ? `${primary} flex-1 !bg-[#B42318] shadow-none hover:!bg-[#912018] sm:flex-none` : `${primary} flex-1 sm:flex-none`}>{command.busy ?? action}</button></div></form></Sheet>;
}
export const Reason = ({ value, text, error, onChange }: { value: string; text: string; error?: string; onChange: (value: string) => void }) => <label htmlFor="order-reason" className={label}>{text}
  <input id="order-reason" maxLength={300} value={value} autoComplete="off" aria-invalid={error ? true : undefined} aria-describedby={error ? "order-reason-error" : undefined} onChange={event => onChange(event.target.value)} className={field} /><Problem id="order-reason-error" text={error} /></label>;

const STEPS = {
  diagnose: { title: "Empezar el diagnóstico", text: "La orden pasa a «En diagnóstico».", action: "Empezar diagnóstico", notice: "La orden está en diagnóstico." },
  start: { title: "Empezar la reparación", text: "El cliente ya aprobó. Al empezar puedes anotar los repuestos que uses.", action: "Empezar reparación", notice: "La reparación empezó." },
  ready: { title: "Marcar como listo", text: "El equipo queda para entregar y el total queda fijo: después el precio solo puede bajar, y no se agregan repuestos.", action: "Marcar listo", notice: "El equipo está listo para entregar." },
  "not-repairable": { title: "No tiene arreglo", text: "Solo se cobra el diagnóstico. Después márcalo como listo para devolvérselo al cliente.", action: "Marcar sin arreglo", notice: "Quedó como «Sin arreglo»." },
} as const;

export default function OrderForm({ mode, ...props }: Props & { mode: Mode }) {
  if (typeof mode === "object") return "returns" in mode ? <ReturnForm {...props} part={mode.returns} /> : <AnnulForm {...props} note={mode.annuls} />;
  switch (mode) {
    case "diagnose": case "start": case "ready": case "not-repairable": return <StepForm {...props} step={mode} />;
    case "quote": return <PriceForm {...props} quote />;
    case "price": return <PriceForm {...props} quote={false} />;
    case "estimate": return <EstimateSheet {...props} />;
    case "approve": return <ApproveForm {...props} />;
    case "reject": case "cancel": return <EndForm {...props} cancel={mode === "cancel"} />;
    case "intake": return <IntakeForm {...props} />;
    case "part": return <PartForm {...props} />;
    case "unlock": return <UnlockForm {...props} />;
    case "unlock-view": return <UnlockView {...props} />;
    case "unlock-delete": return <UnlockDelete {...props} />;
  }
}

export function useOrderCommand({ order, onReload, onSaved }: Props) {
  const command = useServiceCommand(onReload);
  const save = (path: string, body: Record<string, unknown>, notice: string, method: "POST" | "PUT" = "POST", versioned = true) =>
    void command.send({ action: `service:${path}`, resourceId: order.id, path: `/service-orders/${order.id}/${path}`, method, body: { ...(versioned ? { expectedVersion: order.version } : {}), ...body }, label: "Guardando…" }, reply => onSaved(reply, notice));
  return { command, save };
}

function StepForm({ step, ...props }: Props & { step: keyof typeof STEPS }) {
  const { command, save } = useOrderCommand(props), [reason, setReason] = useState(""), text = STEPS[step];
  return <FormSheet title={text.title} description={text.text} action={text.action} command={command} onClose={props.onClose} onSubmit={() => save(step, step === "not-repairable" && reason.trim() ? { reason: reason.trim() } : {}, text.notice)}>
    {step === "not-repairable" && <Reason value={reason} onChange={setReason} text="¿Por qué? (opcional)" />}</FormSheet>;
}

/** The quote, and the later changes of the price. What the customer pays is always answered by the API. */
function PriceForm({ quote, ...props }: Props & { quote: boolean }) {
  const { order } = props, { command, save } = useOrderCommand(props), quick = order.type === "QUICK";
  // Before the quote only the diagnosis can change; not repaired, only the diagnosis is charged.
  const repairs = quote || (order.repairPrice !== null && !["REJECTED", "NOT_REPAIRABLE"].includes(order.status) && order.outcome !== "NOT_REPAIRED");
  const [repair, setRepair] = useState(() => amountField(order.repairPrice)), [diagnostic, setDiagnostic] = useState(() => amountField(order.diagnosticPrice)), [work, setWork] = useState(order.workDescription ?? ""), [reason, setReason] = useState(""), [errors, setErrors] = useState<Errors>({});
  const later = !quote && ["APPROVED", "IN_REPAIR", "AT_COLLEAGUE"].includes(order.status);
  function submit() {
    const found: Errors = {}, price = amountInput(repair), diagnosis = amountInput(diagnostic);
    if (repairs && !price) found.repair = "Escribe el precio.";
    if (diagnosis === undefined) found.diagnostic = "Escribe el valor solo con números.";
    if (quote && work.trim() && work.trim().length < 3) found.work = "Escribe un poco más, o déjalo vacío.";
    setErrors(found); if (Object.keys(found).length) return;
    if (quote) save("quote", { repairPrice: price, diagnosticPrice: diagnosis, ...(work.trim() ? { workDescription: work.trim() } : {}) }, "Presupuesto guardado. Envíaselo al cliente para que responda.");
    else save("price", { ...(repairs && price !== order.repairPrice ? { repairPrice: price } : {}), ...(!quick && diagnosis !== order.diagnosticPrice ? { diagnosticPrice: diagnosis } : {}), ...(reason.trim().length > 2 ? { reason: reason.trim() } : {}) }, "Precio guardado.");
  }
  const same = !quote && (!repairs || amountInput(repair) === order.repairPrice) && (quick || amountInput(diagnostic) === order.diagnosticPrice);
  return <FormSheet title={quote ? "Presupuestar" : "Cambiar el precio"} description={quote ? "El cliente lo aprueba antes de empezar." : order.status === "READY" ? "El equipo ya está listo: el precio solo puede bajar." : later ? "Bajarlo no pide nada. Si sube, el cliente tiene que aprobarlo otra vez." : undefined} action={quote ? "Guardar presupuesto" : "Guardar precio"} command={command} disabled={same} onSubmit={submit} onClose={props.onClose}>
    {repairs && <div className={label}><label htmlFor="order-repair">{quick ? "Precio del servicio" : "Reparación"}</label><AmountInput id="order-repair" value={repair} onChange={setRepair} placeholder="100.000" /><Problem id="order-repair-error" text={errors.repair} /></div>}
    {!quick && <div className={label}><label htmlFor="order-diagnostic">Diagnóstico (opcional)</label><AmountInput id="order-diagnostic" value={diagnostic} onChange={setDiagnostic} placeholder="30.000" /><Problem id="order-diagnostic-error" text={errors.diagnostic} />{repairs && <span className={hint}>Si se repara se descuenta: el cliente paga el mayor de los dos.</span>}</div>}
    {quote && <label htmlFor="order-work" className={label}>Qué encontraste y qué vas a hacer (opcional)<textarea id="order-work" rows={3} maxLength={1000} value={work} onChange={event => setWork(event.target.value)} placeholder="Ej.: el pin de carga está sulfatado; se cambia el flex" className={`${field} py-2.5`} /><Problem id="order-work-error" text={errors.work} /><span className={hint}>El cliente lo lee en el mensaje del presupuesto.</span></label>}
    {!quote && <Reason value={reason} onChange={setReason} text="Motivo (opcional)" />}</FormSheet>;
}

/** F4-8: the estimated value, the first one or a change with its reason, which stays in the history and is never printed. */
function EstimateSheet(props: Props) {
  const { command, save } = useOrderCommand(props), now = props.order.estimateView, [form, setForm] = useState({ amount: amountField(now?.amount), note: now?.note ?? "" }), [reason, setReason] = useState(""), [errors, setErrors] = useState<Errors>({});
  const same = Boolean(now) && amountInput(form.amount) === now!.amount && (form.note.trim() || null) === now!.note;
  function submit() { const { errors: found, body } = estimateInput({ ...form, reason }, { current: now?.amount ?? null, required: true }); setErrors(found); if (body) save("estimate", body, now ? "Valor estimado cambiado." : "Valor estimado guardado."); }
  return <FormSheet title={now ? "Cambiar el valor estimado" : "Agregar valor estimado"} description="Es una idea para el cliente: no cobra nada ni reemplaza el presupuesto." action={now ? "Guardar cambio" : "Guardar estimado"} disabled={same} command={command} onClose={props.onClose} onSubmit={submit}>
    <EstimateField id="order" form={form} errors={errors} disabled={Boolean(command.busy)} onChange={value => { setErrors({}); setForm({ amount: value.amount, note: value.note }); }} />
    {now && <div className="space-y-1"><Reason value={reason} error={errors.reason} onChange={value => { setErrors({}); setReason(value); }} text="¿Por qué cambia?" /><p className={hint}>Queda en el historial con tu nombre. El cliente no lo ve.</p></div>}</FormSheet>;
}

function ApproveForm(props: Props) {
  const { command, save } = useOrderCommand(props), [method, setMethod] = useState<string | null>(null), [note, setNote] = useState("");
  return <FormSheet title="Marcar como aprobado" description={`${props.order.customer?.name ?? "El cliente"} acepta pagar ${formatPesos(props.order.customerPays ?? "0")}.`} action="Guardar aprobación" command={command} disabled={!method} onClose={props.onClose} onSubmit={() => save("approve", { method, ...(note.trim() ? { note: note.trim() } : {}) }, "Presupuesto aprobado.")}>
    <fieldset className="space-y-2"><legend className="text-sm font-medium">¿Cómo lo aprobó?</legend><div className="grid grid-cols-3 gap-2">{APPROVAL_METHODS.map(item => <button key={item.id} type="button" aria-pressed={method === item.id} data-approval={item.id} onClick={() => setMethod(item.id)} className={choice(method === item.id)}>{item.label}</button>)}</div></fieldset>
    <label htmlFor="order-note" className={label}>Nota (opcional)<input id="order-note" maxLength={300} value={note} autoComplete="off" onChange={event => setNote(event.target.value)} className={field} /></label></FormSheet>;
}

export type Chosen = Record<string, "RETURN" | "INSTALLED">;
/** What happens with each part and product (F4-6) of an order that ends without the repair. Nothing is chosen beforehand. */
export function Decisions({ rows, chosen, text = "¿Qué pasó con cada uno?", onChange }: { rows: ReturnType<typeof toDecide>; chosen: Chosen; text?: string; onChange: (next: (current: Chosen) => Chosen) => void }) {
  if (!rows.length) return null;
  const pending = rows.filter(row => !chosen[row.id]).length, products = rows.some(row => row.product);
  const pick = (id: string, decision: "RETURN" | "INSTALLED") => onChange(current => ({ ...current, [id]: decision }));
  return <fieldset data-parts-decision className="space-y-3"><legend className="text-sm font-medium">{products ? text : "¿Qué pasó con cada repuesto?"}</legend>{rows.map(row => <div key={row.id} data-part-decision={row.id} role="group" aria-label={row.name} className="space-y-2 rounded-2xl border border-[var(--vy-border)] p-3"><p className="break-words text-sm font-semibold">{row.quantity > 1 ? `${row.quantity} × ` : ""}{row.name}{products && <span className="font-normal text-[var(--vy-text-muted)]"> · {row.product ? row.charged ? "producto por cobrar" : "producto incluido" : "repuesto"}</span>}</p>
    <div className="grid grid-cols-2 gap-2"><button type="button" aria-pressed={chosen[row.id] === "RETURN"} data-decision="RETURN" onClick={() => pick(row.id, "RETURN")} className={choice(chosen[row.id] === "RETURN")}>Vuelve al stock</button>
      <button type="button" aria-pressed={chosen[row.id] === "INSTALLED"} data-decision="INSTALLED" onClick={() => pick(row.id, "INSTALLED")} className={choice(chosen[row.id] === "INSTALLED")}>{row.product ? "Se queda con el equipo" : "Quedó instalado"}</button></div></div>)}
    {pending > 0 && <p className={hint}>{pending === 1 ? `Falta decidir 1 ${products ? "cosa" : "repuesto"}.` : `Faltan ${pending} ${products ? "cosas" : "repuestos"} por decidir.`}</p>}</fieldset>;
}
export const decisionsBody = (rows: ReturnType<typeof toDecide>, chosen: Chosen) => rows.length ? { parts: rows.map(row => ({ costId: row.id, decision: chosen[row.id] })) } : {};

/** «Rechazado» and «Cancelar»: with parts already used, each one is decided. */
function EndForm({ cancel, ...props }: Props & { cancel: boolean }) {
  const { command, save } = useOrderCommand(props), parts = toDecide(props.order), [reason, setReason] = useState(""), [chosen, setChosen] = useState<Chosen>({}), [error, setError] = useState("");
  const pending = parts.filter(part => !chosen[part.id]).length, stays = parts.filter(part => part.charged && chosen[part.id] === "INSTALLED").length > 0;
  function submit() {
    if (cancel ? reason.trim().length < 3 : reason.trim().length > 0 && reason.trim().length < 3) { setError(cancel ? "Escribe por qué se cancela." : "Escribe un poco más, o déjalo vacío."); return; }
    setError(""); save(cancel ? "cancel" : "reject", { ...(reason.trim() ? { reason: reason.trim() } : {}), ...decisionsBody(parts, chosen) }, cancel ? "Orden cancelada." : "Quedó como rechazado: solo se cobra el diagnóstico.");
  }
  return <FormSheet title={cancel ? "Cancelar la orden" : "El cliente no aceptó"} description={cancel ? `No se cobra nada y la orden no se puede volver a abrir.${props.order.hasUnlockCode ? " La contraseña guardada se borra." : ""}` : "Solo se cobra el diagnóstico. Después márcala como lista para devolver el equipo."} action={cancel ? "Cancelar la orden" : "Guardar rechazo"} danger={cancel} disabled={pending > 0} command={command} onClose={props.onClose} onSubmit={submit}>
    <Reason value={reason} error={error} onChange={setReason} text={cancel ? "Motivo" : "Motivo (opcional)"} />
    <Decisions rows={parts} chosen={chosen} onChange={setChosen} />
    {stays && <p className={hint}>{cancel ? "Lo que se queda no se cobra: su costo queda en la orden." : "Lo que se queda se cobra al entregar, con el diagnóstico."}</p>}</FormSheet>;
}

/** «Corregir recepción»: only what changes is sent, and the history keeps the value before and after. The brand and the model go apart (F4-5). */
function IntakeForm(props: Props) {
  const [device, setDevice] = useState(false);
  return device ? <DeviceForm {...props} /> : <IntakeData {...props} onDevice={() => setDevice(true)} />;
}
function DeviceForm(props: Props) {
  const { command, save } = useOrderCommand(props), [model, setModel] = useState<PickedModel | null>(null);
  return <FormSheet title="Corregir marca y modelo" description={`Ahora dice ${deviceName(props.order.device)}. El cambio queda en el historial; el color, el IMEI y el serial no cambian.`} action="Guardar corrección" command={command} disabled={!model} onClose={props.onClose} onSubmit={() => { if (model) save("device", model.model, "Marca y modelo corregidos."); }}>
    <DevicePicker id="order-device" value={model} disabled={Boolean(command.busy)} onChange={value => { command.clearFailure(); setModel(value); }} /></FormSheet>;
}
function IntakeData({ onDevice, ...props }: Props & { onDevice: () => void }) {
  const { order } = props, { command, save } = useOrderCommand(props), [form, setForm] = useState(() => intakeOf(order)), [errors, setErrors] = useState<Errors>({}), patch = (value: Partial<typeof form>) => setForm(current => ({ ...current, ...value }));
  const { errors: found, body } = intakeBody(order, form), busy = Boolean(command.busy), quick = order.type === "QUICK";
  return <FormSheet title="Corregir recepción" description="Cada cambio queda en el historial. El cliente no se puede cambiar." action="Guardar corrección" command={command} disabled={!body} onClose={props.onClose} onSubmit={() => { setErrors(found); if (body && !Object.keys(found).length) save("intake", body, "Recepción corregida."); }}>
    {order.device.modelId && order.advances && <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--vy-surface-soft)] px-3 py-1"><span className="min-w-0 break-words font-semibold">{deviceName(order.device)}</span><button type="button" data-open-device disabled={busy || Boolean(body)} onClick={onDevice} className={ghost}>Cambiar marca y modelo</button>{body && <span className={`${hint} w-full pb-2`}>Guarda primero lo que cambiaste.</span>}</div>}
    {order.device.modelId && <DeviceData id="intake" form={form} errors={errors} disabled={busy} onChange={patch} />}
    {!quick && <><AccessoriesField id="intake" form={form} disabled={busy} onChange={patch} />
      <label htmlFor="intake-fault" className={label}>Falla que reporta el cliente<textarea id="intake-fault" rows={2} maxLength={1000} value={form.reportedFault} disabled={busy} onChange={event => patch({ reportedFault: event.target.value })} className={`${field} py-2.5`} /><Problem id="intake-fault-error" text={errors.reportedFault} /></label>
      <ChecklistField id="intake" form={form} disabled={busy} onChange={patch} />
      <label htmlFor="intake-notes" className={label}>Notas internas<textarea id="intake-notes" rows={2} maxLength={2000} value={form.intakeNotes} disabled={busy} onChange={event => patch({ intakeNotes: event.target.value })} className={`${field} py-2.5`} /></label></>}</FormSheet>;
}

function PartForm(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), [query, setQuery] = useState(""), [reply, setReply] = useState<{ q: string; parts: PartOption[]; error: string } | null>(null), [chosen, setChosen] = useState<PartOption | null>(null), [quantity, setQuantity] = useState("1");
  const q = query.trim();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => apiRequest<unknown>(`/service-orders/${order.id}/part-options?q=${encodeURIComponent(q)}`).then(parsePartOptions).then(value => { if (live) setReply({ q, parts: value.parts, error: "" }); }, cause => { if (live) { const failure = serviceFailure(cause); setReply({ q, parts: [], error: `${failure.title}. ${failure.detail}` }); } }), q ? 250 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [order.id, q]);
  const current = reply?.q === q ? reply : null, amount = /^\d{1,4}$/.test(quantity) ? Number(quantity) : 0;
  return <FormSheet title="Agregar repuesto" description="Sale de las existencias y su costo queda en la orden. El cliente no lo ve." action={chosen ? "Agregar a la orden" : "Elige un repuesto"} disabled={!chosen || amount < 1} command={command} onClose={props.onClose} onSubmit={() => save("parts", { itemId: chosen!.itemId, quantity: amount }, "Repuesto agregado.")}>
    <label htmlFor="part-q" className="flex min-h-12 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25"><Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" /><span className="sr-only">Buscar repuesto</span>
      <input id="part-q" value={query} maxLength={160} autoComplete="off" placeholder="Buscar en todos los repuestos" onChange={event => { setQuery(event.target.value); setChosen(null); }} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} className="min-h-11 w-full min-w-0 bg-transparent outline-none" /></label>
    {!current && <p role="status" className={hint}>Buscando…</p>}{current?.error && <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>}
    {current && !current.error && !current.parts.length && <p data-part-empty className="rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-5 text-center text-sm text-[var(--vy-text-muted)]">{q ? "Ningún repuesto coincide." : "Ningún repuesto dice que sirve para este equipo. Búscalo por su nombre."}</p>}
    {current && current.parts.length > 0 && <ul aria-label="Repuestos" className="max-h-72 space-y-2 overflow-y-auto p-1">{current.parts.map(part => <li key={part.itemId}><button type="button" data-part-option={part.itemId} aria-pressed={chosen?.itemId === part.itemId} disabled={part.stock < 1} onClick={() => setChosen(part)} className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left text-sm disabled:opacity-60 ${chosen?.itemId === part.itemId ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] bg-white"} ${focus}`}>
      <Package aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" /><span className="min-w-0 flex-1"><span className="block break-words font-semibold">{part.name}</span><span className="block text-xs text-[var(--vy-text-muted)]">{part.stock < 1 ? "Sin existencias" : `Quedan ${part.stock}`}{part.fitsDevice ? " · Sirve para este equipo" : ""}</span></span>
      <span className="shrink-0 text-right font-semibold">{part.unitCost === null ? <span className="text-xs text-[var(--vy-text-muted)]">Sin costo</span> : formatPesos(part.unitCost)}</span></button></li>)}</ul>}
    {chosen && <label htmlFor="part-quantity" className={`${label} max-w-40`}>Cantidad<input id="part-quantity" inputMode="numeric" maxLength={4} value={quantity} onChange={event => setQuantity(event.target.value)} className={field} /></label>}</FormSheet>;
}
function ReturnForm({ part, ...props }: Props & { part: ServicePart }) {
  const { command, save } = useOrderCommand(props), [reason, setReason] = useState("No se necesitó"), [error, setError] = useState("");
  return <FormSheet title="Devolver el repuesto" description={`${part.quantity > 1 ? `${part.quantity} × ` : ""}${part.name} vuelve a las existencias y deja de sumar en el costo.`} action="Devolver al stock" command={command} onClose={props.onClose} onSubmit={() => { if (reason.trim().length < 3) setError("Escribe por qué vuelve."); else save(`parts/${part.id}/return`, { reason: reason.trim() }, "El repuesto volvió a las existencias."); }}>
    <Reason value={reason} error={error} onChange={setReason} text="Motivo" /></FormSheet>;
}
function AnnulForm({ note, ...props }: Props & { note: ServiceNote }) {
  const { command, save } = useOrderCommand(props), [body, setBody] = useState("");
  return <FormSheet title="Corregir la nota" description="Las notas no se editan: esta queda anulada y se escribe otra." action="Anular y guardar" command={command} disabled={!body.trim()} onClose={props.onClose} onSubmit={() => save("notes", { visibility: note.visibility, body: body.trim(), annulsId: note.id }, "Nota corregida.", "POST", false)}>
    <p className="break-words rounded-xl bg-[var(--vy-surface-soft)] p-3 text-sm line-through">{note.body}</p><label htmlFor="order-annul" className={label}>La nota correcta<textarea id="order-annul" rows={3} maxLength={1000} value={body} onChange={event => setBody(event.target.value)} className={`${field} py-2.5`} /></label></FormSheet>;
}

// ---- Password ----

function UnlockForm(props: Props) {
  const { command, save } = useOrderCommand(props), [value, setValue] = useState(() => ({ ...emptyUnlock(), kind: "TEXT" as "NONE" | "TEXT" | "PATTERN" })), { unlock, error } = unlockInput(value), [tried, setTried] = useState(false);
  return <FormSheet title={props.order.hasUnlockCode ? "Cambiar la contraseña" : "Guardar la contraseña"} action="Guardar contraseña" command={command} disabled={value.kind === "NONE"} onClose={props.onClose} onSubmit={() => { setTried(true); if (unlock) save("unlock", { unlock }, "Contraseña guardada.", "PUT"); }}>
    <UnlockField id="order" value={value} available error={tried ? error : undefined} disabled={Boolean(command.busy)} onChange={setValue} /></FormSheet>;
}
const UnlockDelete = (props: Props) => { const { command, save } = useOrderCommand(props);
  return <FormSheet title="Borrar la contraseña" description="Se borra del todo. Si la necesitas de nuevo, pídesela al cliente." action="Borrar contraseña" danger command={command} onClose={props.onClose} onSubmit={() => save("unlock/delete", {}, "Contraseña borrada.")} />; };

const SHOWN = 30;
/** It is read only when asked, kept only in this window and hidden by itself. Each time writes who saw it. */
function UnlockView({ order, onClose, onReload }: Props) {
  const [unlock, setUnlock] = useState<Unlock | null>(null), [left, setLeft] = useState(SHOWN), [busy, setBusy] = useState(false), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null), [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!unlock) return;
    const timer = setInterval(() => setLeft(value => { if (value <= 1) { setUnlock(null); return SHOWN; } return value - 1; }), 1000);
    return () => clearInterval(timer);
  }, [unlock]);
  async function view() {
    setBusy(true); setFailure(null);
    try { const value = parseUnlock(await apiRequest<unknown>(`/service-orders/${order.id}/unlock/view`, { method: "POST", body: "{}" })); setLeft(SHOWN); setSeen(true); setUnlock(value); }
    catch (cause) { setFailure(serviceFailure(cause)); } finally { setBusy(false); }
  }
  const close = () => { setUnlock(null); onClose(); if (seen) onReload(); };
  return <Sheet open onOpenChange={open => { if (!open) close(); }} title="Contraseña del equipo" description="Cada vez que la ves queda registrado quién y cuándo."><div className="space-y-4">
    {failure && <Notice title={failure.title} detail={failure.detail} />}
    {unlock ? <div data-unlock-value className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-4">
      {unlock.kind === "PATTERN" ? <div className="flex flex-wrap items-center gap-4"><PatternPad value={unlock.value} /><p className="min-w-0 flex-1 basis-40 text-sm text-[var(--vy-text-muted)]">Empieza en el punto 1: {patternText(unlock.value)}.</p></div>
        : <><p className={hint}>{unlock.kind === "PIN" ? "PIN" : "Contraseña"}</p><p className="whitespace-pre-wrap break-all font-mono text-2xl font-bold">{unlock.value}</p></>}
      <p className={hint}>Se oculta sola en {left} s.</p></div> : seen && <p role="status" className={hint}>La contraseña está oculta.</p>}
    <div className="flex flex-wrap justify-end gap-2"><button type="button" onClick={close} className={`${secondary} min-h-12`}>Cerrar</button>
      {unlock ? <button type="button" onClick={() => setUnlock(null)} className={`${secondary} min-h-12`}><EyeOff aria-hidden="true" className="size-5" />Ocultar</button> : <button type="button" data-unlock-view disabled={busy} onClick={() => void view()} className={primary}>{busy ? "Abriendo…" : seen ? "Ver otra vez" : "Ver contraseña"}</button>}</div></div></Sheet>;
}
