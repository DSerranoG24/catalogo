"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, FileText, MessageCircle, Plus } from "lucide-react";
import { AmountInput } from "@/components/expenses/Sheet";
import { field, focus, ghost, label, secondary } from "@/components/inventory-v2/shared";
import { CreditLimitNotice, FiadoNeedsCustomer, FiadoTerm } from "@/components/sell/FiadoParts";
import PaymentBox from "@/components/sell/PaymentBox";
import UnitPicker from "@/components/sell/UnitPicker";
import { dueDateFor, formatDay, parseTerm } from "@/lib/fiado-ui.mjs";
import { addPaymentRow, formatPesos, METHOD_LABELS, payExactly, TRANSFER_METHODS, validatePayments, type PaymentMethod, type PaymentRow } from "@/lib/pos-ui.mjs";
import { advanceInput, dateTime, deliverBody, emptyAdvance, emptyWarranty, isOpen, moneyOf, needsClaimDecision, parseOrder, warrantyInput, type AdvanceForm, type ClaimDecision, type ServiceAdvance, type ServiceOrder, type Signer, type WarrantyForm } from "@/lib/service-ui.mjs";
import { hint, legend, Problem, useServiceCommand } from "./fields";
import { MessageBox } from "./ReceiptSheet";
import { choice, FormSheet, Reason, useOrderCommand, type FormProps } from "./OrderForms";

// The money of an order, F4-5 (docs/service-contract.md, 21): advances, the delivery with its payments and what was charged. The figures are the ones of the API;
// here they are only subtracted to show what is left, and the API calculates all of it again.
export type MoneyMode = "deliver" | "advance" | { voids: ServiceAdvance };
/** What the account allows: charging at all (an API before F4-5 does not) and leaving a balance as fiado, with the term of the business. */
export type ChargeSetup = { charges: boolean; allowCredit: boolean; termDays: number | null };
const ZERO = BigInt(0);

const methodName = (method: string) => method === "BANK_TRANSFER" ? "Transferencia" : METHOD_LABELS[method as PaymentMethod] ?? "Otro medio";
/** One payment: how much and how. */
export function AdvanceField({ id, text, form, error, disabled, onChange }: { id: string; text: string; form: AdvanceForm; error?: string; disabled?: boolean; onChange: (form: AdvanceForm) => void }) {
  const transfer = TRANSFER_METHODS.includes(form.method);
  const kinds: [PaymentMethod, string, boolean][] = [["CASH", "Efectivo", form.method === "CASH"], ["NEQUI", "Transferencia", transfer], ["CARD", "Tarjeta", form.method === "CARD"]];
  return <div className="space-y-3"><div className={label}><label htmlFor={`${id}-amount`}>{text}</label><AmountInput id={`${id}-amount`} value={form.amount} onChange={amount => onChange({ ...form, amount })} placeholder="50.000" /><Problem id={`${id}-amount-error`} text={error} /></div>
    <div role="group" aria-label="Cómo abona" className="grid grid-cols-3 gap-2">{kinds.map(([method, name, on]) => <button key={method} type="button" data-advance-method={method} aria-pressed={on} disabled={disabled} onClick={() => { if (!on) onChange({ ...form, method }); }} className={`${choice(on)} !px-1`}>{name}</button>)}</div>
    {transfer && <div role="group" aria-label="Medio de la transferencia" className="flex flex-wrap gap-2">{TRANSFER_METHODS.map(method => <button key={method} type="button" aria-pressed={form.method === method} disabled={disabled} onClick={() => onChange({ ...form, method })} className={choice(form.method === method)}>{method === "BANK_TRANSFER" ? "Banco" : METHOD_LABELS[method]}</button>)}</div>}</div>;
}

/** The payments of a delivery, with the same box as Vender. `due`: what is left after the advances. */
export function useCharge({ due, credit, setup, hasCustomer, customerSearch }: { due: string; credit: string | null; setup: ChargeSetup; hasCustomer: boolean; customerSearch?: string }) {
  const [rows, setRows] = useState<PaymentRow[]>([]), [typed, setTyped] = useState<string | null>(null), keys = useRef(0);
  const owes = BigInt(due) > ZERO, fiado = setup.allowCredit && hasCustomer, check = owes ? validatePayments(due, rows, credit, { fiadoEnabled: fiado, hasCustomer }) : null;
  const term = typed ?? (setup.termDays === null ? "" : String(setup.termDays)), days = parseTerm(term), hasFiado = owes && rows.some(row => row.method === "FIADO");
  const view = (idPrefix: string, disabled: boolean, onTouch: () => void) => owes && check ? <div className="space-y-3">
    <PaymentBox idPrefix={idPrefix} rows={rows} status={check.status} credit={credit} disabled={disabled} fiado={fiado} legend="¿Cómo paga?" onAdd={button => { onTouch(); keys.current += 1; const key = `p${keys.current}`; setRows(current => addPaymentRow(current, button, due, credit, key)); }}
      onChange={(key, patch) => { onTouch(); setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row)); }} onRemove={key => { onTouch(); setRows(current => current.filter(row => row.key !== key)); }} onPayTotal={() => { onTouch(); setRows(current => payExactly(current, due)); }} />
    {hasFiado && check.needsCustomer && customerSearch && <FiadoNeedsCustomer searchId={customerSearch} />}
    {hasFiado && !check.needsCustomer && <FiadoTerm idPrefix={idPrefix} term={term} onChange={value => { onTouch(); setTyped(value); }} />}
    {check.errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{check.errors.map(error => <li key={error}>{error}</li>)}</ul>}</div> : null;
  // What enters now, apart from the fiado: the button says it.
  const now = check ? check.status.paid - check.status.fiado : ZERO, action = !owes ? "Entregar" : !hasFiado ? `Cobrar ${formatPesos(due)} y entregar` : now > ZERO ? `Cobrar ${formatPesos(now)} y entregar` : "Fiar y entregar";
  return { rows, term: days, action, ready: !owes || (check!.canDeliver && (!hasFiado || days !== null)), view };
}

export function WarrantyField({ id, form, error, disabled, onChange }: { id: string; form: WarrantyForm; error?: string; disabled?: boolean; onChange: (form: WarrantyForm) => void }) {
  const value = warrantyInput(form).body?.warrantyDays, until = typeof value === "number" && value > 0 ? formatDay(dueDateFor(value)) : null;
  return <fieldset className="min-w-0 space-y-2" data-warranty><legend className="text-sm font-medium">Garantía del trabajo (opcional)</legend>
    <div className="flex flex-wrap items-center gap-2">{["", "30", "60", "90"].map(days => <button key={days} type="button" data-warranty-days={days || "0"} disabled={disabled} aria-pressed={form.days === days} onClick={() => onChange({ ...form, days })} className={choice(form.days === days)}>{days ? `${days} días` : "Sin garantía"}</button>)}
      <label htmlFor={`${id}-warranty`} className="flex items-center gap-2 text-sm font-medium"><span className="sr-only">Días de garantía</span><input id={`${id}-warranty`} inputMode="numeric" maxLength={4} value={form.days} disabled={disabled} placeholder="Otro" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-warranty-error` : undefined} onChange={event => onChange({ ...form, days: event.target.value })} className={`${field} !w-20`} />días</label></div>
    <Problem id={`${id}-warranty-error`} text={error} />
    {until && <><p className={hint}>Hasta el {until}. Sale en el informe.</p><label htmlFor={`${id}-warranty-note`} className={label}>Qué cubre (opcional)<input id={`${id}-warranty-note`} maxLength={300} value={form.note} autoComplete="off" disabled={disabled} placeholder="Ej.: cubre el repuesto, no golpes ni humedad" onChange={event => onChange({ ...form, note: event.target.value })} className={field} /></label></>}</fieldset>;
}

/** POST /deliver, shared by «Entregar» and «Servicio rápido». The limit of fiado is asked as in Ventas: confirming it is another operation. */
export function useDelivery(onReload: () => void, onDelivered: (order: ServiceOrder, reply: unknown) => void) {
  const command = useServiceCommand(onReload), sent = useRef<{ order: ServiceOrder; form: Parameters<typeof deliverBody>[0] } | null>(null);
  function deliver(order: ServiceOrder, form: Parameters<typeof deliverBody>[0]) {
    sent.current = { order, form };
    return command.send({ action: "serviceDeliver", resourceId: order.id, path: `/service-orders/${order.id}/deliver`, body: { expectedVersion: order.version, ...deliverBody(form) }, label: "Entregando…" }, reply => onDelivered(parseOrder(reply), reply));
  }
  const limited = command.failure?.code === "CREDIT_LIMIT_EXCEEDED";
  const failureView = limited ? <CreditLimitNotice details={command.failure?.details} busy={Boolean(command.busy)} onBack={() => command.clearFailure()} onConfirm={() => { if (sent.current) void deliver(sent.current.order, { ...sent.current.form, confirmLimit: true }); }} /> : command.failureView;
  return { command: { ...command, failureView }, deliver, limited };
}

const Amount = ({ name, value, strong, data }: { name: string; value: string; strong?: boolean; data?: string }) => <div data-money={data} className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-[var(--vy-border)] pt-2 text-lg font-bold" : ""}`}><dt>{name}</dt><dd className="shrink-0">{value}</dd></div>;

type ClaimForm = { decision: ClaimDecision["decision"] | null; unit: { id: string; imei1: string } | null; reason: string };
/** F4-6: the warranty of something sold that could not be repaired. The claim does not stay in the workshop: it is exchanged, refused or decided later. */
function ClaimField({ order, form, error, disabled, onChange }: { order: ServiceOrder; form: ClaimForm; error?: string; disabled: boolean; onChange: (form: ClaimForm) => void }) {
  const [picking, setPicking] = useState(0), claim = order.claim!;
  return <fieldset data-claim-decision className="min-w-0 space-y-3"><legend className="text-sm font-medium">No se pudo reparar. ¿Qué pasa con el reclamo de {claim.product}?</legend>
    <div className="grid gap-2 sm:grid-cols-3">{([["EXCHANGE", "Cambiar por otro"], ["REJECT", "Rechazar"], ["LATER", "Decidir después"]] as const).map(([decision, text]) => <button key={decision} type="button" data-claim-choice={decision} aria-pressed={form.decision === decision} disabled={disabled} onClick={() => onChange({ ...form, decision })} className={choice(form.decision === decision)}>{text}</button>)}</div>
    {form.decision === "EXCHANGE" && (claim.unitId ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3 text-sm"><span data-claim-unit className="min-w-0 break-words">{form.unit ? <>Le entregas el equipo <strong className="font-mono">{form.unit.imei1}</strong></> : "Elige el equipo que le entregas."}</span><button type="button" data-claim-pick disabled={disabled} onClick={() => setPicking(value => value + 1)} className={secondary}>{form.unit ? "Cambiar" : "Elegir equipo"}</button></div>
      : <p className={hint}>Sale uno igual del inventario y el que tenía queda en averiados. No se cobra nada.</p>)}
    {form.decision === "REJECT" && <label htmlFor="claim-decision-reason" className={label}>Motivo del rechazo<input id="claim-decision-reason" maxLength={300} value={form.reason} autoComplete="off" disabled={disabled} placeholder="Ej.: daño por humedad" onChange={event => onChange({ ...form, reason: event.target.value })} className={field} /></label>}
    {form.decision === "LATER" && <p className={hint}>El reclamo queda abierto en la venta, para cambiarlo o rechazarlo desde allí.</p>}
    <Problem id="claim-decision-error" text={error} />
    {picking > 0 && <UnitPicker key={picking} needs={[{ itemId: claim.itemId, quantity: 1, name: claim.product }]} onClose={() => setPicking(0)} onConfirm={picks => { const unit = picks.get(claim.itemId)?.[0]; setPicking(0); if (unit) onChange({ ...form, unit: { id: unit.id, imei1: unit.imei1 } }); }} />}</fieldset>;
}
const claimInput = ({ decision, unit, reason }: ClaimForm, byUnit: boolean): { claim?: ClaimDecision; error?: string } => !decision ? { error: "Elige qué pasa con el reclamo." }
  : decision === "REJECT" ? reason.trim().length < 3 ? { error: "Escribe el motivo del rechazo." } : { claim: { decision, reason: reason.trim() } }
    : decision === "EXCHANGE" ? byUnit && !unit ? { error: "Elige el equipo que le entregas." } : { claim: { decision, ...(unit ? { replacementUnitId: unit.id } : {}) } } : { claim: { decision } };

/** «Entregar»: what the customer pays, less the advances, and how the rest is paid. */
function DeliverForm({ order, setup, signer, onClose, onReload, onDelivered }: FormProps & { setup: ChargeSetup; signer: Signer; onDelivered: (order: ServiceOrder) => void }) {
  const money = moneyOf(order), [warranty, setWarranty] = useState(emptyWarranty), [tried, setTried] = useState(false), problem = warrantyInput(warranty).error, repaired = order.outcome !== "NOT_REPAIRED", asks = needsClaimDecision(order);
  const [decided, setDecided] = useState<ClaimForm>({ decision: null, unit: null, reason: "" }), answer = asks ? claimInput(decided, Boolean(order.claim!.unitId)) : {}, charges = order.charges;
  // F4-8. An API before it takes neither who picks it up nor the approval.
  const [pickup, setPickup] = useState(order.estimates ? order.customer?.name ?? "" : ""), [approved, setApproved] = useState(false), above = order.estimateView?.needsApproval ? order.estimateView : null;
  const charge = useCharge({ due: money.due, credit: order.availableCredit, setup, hasCustomer: Boolean(order.customer) }), { command, deliver, limited } = useDelivery(onReload, onDelivered), busy = Boolean(command.busy), touch = () => command.clearFailure();
  return <FormSheet title={`Entregar ${order.code}`} description={order.hasUnlockCode ? "Al entregar, la contraseña guardada se borra." : undefined} action={charge.action} command={command} disabled={!charge.ready || limited || Boolean(above && !approved)} onClose={onClose}
    onSubmit={() => { setTried(true); if (!problem && !answer.error) void deliver(order, { due: money.due, rows: charge.rows, term: charge.term, warranty, claim: answer.claim ?? null, pickup, approved: Boolean(above && approved) }); }}>
    <dl data-deliver-summary className="space-y-2 rounded-2xl bg-[var(--vy-surface-soft)] p-4 text-sm">{charges && charges.products !== "0" && <><Amount name={repaired ? "Reparación" : "Diagnóstico"} value={formatPesos(charges.service ?? "0")} data="service" /><Amount name="Productos" value={formatPesos(charges.products)} data="products" /></>}<Amount name="Paga el cliente" value={formatPesos(money.pays)} data="pays" />
      {money.applied !== "0" && <Amount name="Anticipos" value={`− ${formatPesos(money.applied)}`} data="advances" />}<Amount strong name="Falta por pagar" value={formatPesos(money.due)} data="due" /></dl>
    {above && <section data-estimate-approval className="space-y-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm"><p className="font-semibold text-[#8A3A0C]">El valor final supera el estimado: {formatPesos(money.pays)} en lugar de {formatPesos(above.amount)}.</p>
      <label className="flex min-h-11 items-center gap-3 font-semibold"><input type="checkbox" data-estimate-approved checked={approved} disabled={busy} onChange={event => { touch(); setApproved(event.target.checked); }} className="size-5 shrink-0 accent-[var(--vy-blue-600)]" />El cliente aprobó el nuevo valor</label>
      {order.customer && !approved && <MessageBox kind="estimate" order={order} signer={signer} action="Preguntarle por WhatsApp" />}</section>}
    {asks && <ClaimField order={order} form={decided} error={tried ? answer.error : undefined} disabled={busy} onChange={value => { touch(); setDecided(value); }} />}
    {order.claim && repaired && <p className="rounded-2xl bg-[#E2F6EA] p-3 text-sm text-[#067647]">Al entregar, el reclamo de {order.claim.product} se cierra como «reparado y devuelto».</p>}
    {money.pays === "0" && <p className={hint}>No hay nada que cobrar: la orden se cierra sin venta.</p>}
    {money.excess !== "0" && <p data-advance-excess className="rounded-2xl bg-[#F4F3FF] p-3 text-sm text-[#5925DC]">Abonó {formatPesos(money.excess)} de más: quedan como saldo a favor de {order.customer?.name ?? "el cliente"}. Lo devuelves o lo cruzas desde Cartera.</p>}
    {charge.view("deliver", busy, touch)}
    {repaired && <WarrantyField id="deliver" form={warranty} error={tried ? problem : undefined} disabled={busy} onChange={value => { touch(); setWarranty(value); }} />}
    {order.estimates && <label htmlFor="deliver-pickup" className={label}>Quién recoge<input id="deliver-pickup" maxLength={160} value={pickup} autoComplete="off" disabled={busy} placeholder="Nombre de quien se lleva el equipo" onChange={event => { touch(); setPickup(event.target.value); }} className={field} /><span className={hint}>Sale en el informe. Déjalo vacío si no lo sabes.</span></label>}</FormSheet>;
}

function AdvanceSheet(props: FormProps) {
  const { order } = props, { command, save } = useOrderCommand(props), [form, setForm] = useState(emptyAdvance), [error, setError] = useState<string | undefined>(), money = moneyOf(order);
  function submit() { const { advance, error: found } = advanceInput(form); setError(found); if (advance) save("advances", { advance }, "Anticipo guardado."); }
  return <FormSheet title="Recibir anticipo" description={order.customerPays === null ? "Queda reservado para esta orden y se descuenta al entregar." : `Queda reservado para esta orden. Falta por pagar ${formatPesos(money.due)}.`} action="Guardar anticipo" command={command} onClose={props.onClose} onSubmit={submit}>
    <AdvanceField id="advance" text="¿Cuánto abona?" form={form} error={error} disabled={Boolean(command.busy)} onChange={value => { setForm(value); setError(undefined); }} /></FormSheet>;
}
function VoidAdvanceSheet({ entry, ...props }: FormProps & { entry: ServiceAdvance }) {
  const { command, save } = useOrderCommand(props), [reason, setReason] = useState(""), [error, setError] = useState("");
  return <FormSheet title="Anular el anticipo" description={`${formatPesos(entry.amount)} · ${methodName(entry.method)}. Úsalo si lo escribiste mal: queda tachado con su motivo y deja de descontarse.`} action="Anular anticipo" danger command={command} onClose={props.onClose} onSubmit={() => { if (reason.trim().length < 3) setError("Escribe por qué se anula."); else save(`advances/${entry.id}/void`, { reason: reason.trim() }, "Anticipo anulado."); }}>
    <Reason value={reason} error={error} onChange={setReason} text="Motivo" /></FormSheet>;
}
export function MoneyForm({ mode, setup, signer, onDelivered, onAdvance, ...props }: FormProps & { mode: MoneyMode; setup: ChargeSetup; signer: Signer; onDelivered: (order: ServiceOrder) => void; onAdvance: (order: ServiceOrder) => void }) {
  if (mode === "deliver") return <DeliverForm {...props} setup={setup} signer={signer} onDelivered={onDelivered} />;
  if (mode === "advance") return <AdvanceSheet {...props} onSaved={(reply, notice) => { props.onSaved(reply, notice); onAdvance(parseOrder(reply)); }} />;
  return <VoidAdvanceSheet {...props} entry={mode.voids} />;
}

const card = "space-y-3 rounded-2xl border border-[var(--vy-border)] p-4";
const Line = ({ name, value, strong, tone = "" }: { name: string; value: string; strong?: boolean; tone?: string }) => <div className={`flex items-baseline justify-between gap-3 ${strong ? "font-bold" : ""} ${tone}`}><span className="min-w-0 break-words">{name}</span><span className="shrink-0">{value}</span></div>;
/** The advances of an open order, and what was charged of a delivered one. */
export function MoneySection({ order, onMode, onMessage, onReport }: { order: ServiceOrder; onMode: (mode: MoneyMode) => void; onMessage: (entry: ServiceAdvance) => void; onReport: () => void }) {
  if (!order.advances) return null;
  const open = isOpen(order.status), { advances, charge, warranty } = order, money = moneyOf(order), kept = ["CANCELLED", "ABANDONED"].includes(order.status) && advances.total !== "0";
  return <>{(advances.entries.length > 0 || (open && order.customer)) && <section className={card} data-service-advances={advances.total}><div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>Anticipos</h3>{open && order.customer && <button type="button" data-open-advance onClick={() => onMode("advance")} className={ghost}><Plus aria-hidden="true" className="size-4" />Recibir anticipo</button>}</div>
    {advances.entries.length ? <ul className="space-y-2">{advances.entries.map(entry => <li key={entry.id} data-advance={entry.voided ? "voided" : "live"}><div className="flex items-start justify-between gap-3"><span className={`min-w-0 ${entry.voided ? "text-[var(--vy-text-muted)] line-through" : ""}`}>{methodName(entry.method)}</span><span className={`shrink-0 font-semibold ${entry.voided ? "text-[var(--vy-text-muted)] line-through" : ""}`}>{formatPesos(entry.amount)}</span></div>
      <p className="break-words text-xs text-[var(--vy-text-muted)]">{dateTime(entry.createdAt)}{entry.voided ? ` · Anulado${entry.voidReason ? `: ${entry.voidReason}` : ""}` : ""}</p>
      {!entry.voided && open && <div className="-ml-2 flex flex-wrap">{order.customer && <button type="button" data-advance-message onClick={() => onMessage(entry)} className={`${ghost} min-h-10 text-sm`}><MessageCircle aria-hidden="true" className="size-4" />Comprobante</button>}<button type="button" data-advance-void onClick={() => onMode({ voids: entry })} className={`${ghost} min-h-10 text-sm !text-[#B42318]`}>Anular</button></div>}</li>)}</ul> : <p className={hint}>No ha abonado nada.</p>}
    {advances.entries.length > 0 && <div className="space-y-1 border-t border-[var(--vy-border)] pt-3"><Line strong name="Total abonado" value={formatPesos(advances.total)} />{open && order.customerPays !== null && <Line name="Falta por pagar" value={formatPesos(money.due)} />}</div>}
    {kept && <p className={hint}>{order.status === "ABANDONED" ? "Al dejarlo como abandonado" : "Al cancelar"}, lo abonado quedó como saldo a favor del cliente. <Link href={`/dashboard/cartera?cliente=${order.customer?.id}`} className={`font-semibold text-[var(--vy-blue-600)] underline underline-offset-2 ${focus}`}>Ver en Cartera</Link></p>}</section>}
    {order.status === "DELIVERED" && <section className={card} data-service-charge={charge?.status ?? "NONE"}><div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>Cobro y garantía</h3>{charge && <Link href={`/dashboard/ventas/historial?venta=${charge.saleId}`} data-open-sale className={`${ghost} text-sm`}><ExternalLink aria-hidden="true" className="size-4" />Ver la venta</Link>}</div>
      {charge ? <>{charge.payments.map((payment, index) => <Line key={index} name={payment.label} value={formatPesos(payment.amount)} />)}
        <div className="space-y-1 border-t border-[var(--vy-border)] pt-3">{charge.returned !== "0" && <Line name="Devuelto" value={`− ${formatPesos(charge.returned)}`} tone="text-[#B42318]" />}<Line strong name="Pagado" value={formatPesos(charge.paid)} />{charge.balance !== "0" && <Line strong name={`Fiado${charge.dueDate ? ` · vence el ${formatDay(charge.dueDate)}` : ""}`} value={formatPesos(charge.balance)} tone="text-[#B93815]" />}</div></> : <p className={hint}>No se cobró nada.</p>}
      <p data-order-warranty={warranty.endsOn ?? "none"}>{warranty.endsOn ? <><strong>Garantía:</strong> {warranty.days} {warranty.days === 1 ? "día" : "días"}, hasta el {formatDay(warranty.endsOn)}{warranty.note ? `. ${warranty.note}` : ""}</> : "Sin garantía."}</p>
      {order.pickupName && <p data-order-pickup className="break-words"><strong>Lo recogió:</strong> {order.pickupName}</p>}
      <button type="button" data-open-report onClick={onReport} className={`${secondary} min-h-12 w-full`}><FileText aria-hidden="true" className="size-5" />Informe de la orden</button></section>}</>;
}
