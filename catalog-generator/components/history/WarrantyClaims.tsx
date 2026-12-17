"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, CheckCheck, RefreshCw, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { panelSelect } from "@/components/expenses/Sheet";
import WarrantySheet from "@/components/service/WarrantySheet";
import UnitPicker from "@/components/sell/UnitPicker";
import { focus } from "@/components/sell/CustomerField";
import { describeFailure, formatDate, type Sale } from "@/lib/sales-ui.mjs";
import { CLAIM_EVENTS, CLAIM_STATUS, claimBody, claimTargets, type Claim } from "@/lib/warranty-ui.mjs";

const TONES = { ok: "border-[#ABEFC6] bg-[#ECFDF3] text-[#067647]", low: "border-[#F9DBAF] bg-[#FFF6ED] text-[#B93815]", out: "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]", muted: "border-[var(--vy-border)] bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]" } as const;
const field = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;
const primary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white hover:bg-[var(--vy-blue-700)] disabled:bg-[#A9B5CC] ${focus}`;
const secondary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#A9B5CC] bg-white px-3 font-semibold text-[var(--vy-text)] disabled:text-[var(--vy-text-subtle)] ${focus}`;

/**
 * «Garantía y reclamos» of a delivered sale (I-6, contract 5.2): «Reclamo de garantía» on a line or phone (out of warranty only with an
 * explicit confirmation and its reason), and each claim with its history and its resolution: «Cambiar por otro igual» (a phone: choose
 * the new one, which keeps the original end of warranty), «Rechazar» with a reason, and «Cerrar reclamo» once resolved. A claim never
 * charges nor creates a sale. Since F4-6 «Enviar a servicio técnico» opens an order of warranty, and the claim is solved when that order
 * ends. Every write goes through useSafeCommand.
 */
export default function WarrantyClaims({ sale, onChanged }: { sale: Sale; onChanged: (message: string) => void }) {
  const claims = useMemo(() => sale.warrantyClaims ?? [], [sale.warrantyClaims]);
  const targets = useMemo(() => claimTargets(sale, claims), [sale, claims]);
  const command = useSafeCommand(describeFailure);
  const [form, setForm] = useState<null | { kind: "open" } | { kind: "reject"; claim: Claim } | { kind: "pick"; claim: Claim; nonce: number } | { kind: "service"; claim: Claim }>(null), router = useRouter();
  const [targetKey, setTargetKey] = useState(""), [reason, setReason] = useState(""), [confirmOut, setConfirmOut] = useState(false), [outReason, setOutReason] = useState(""), [errors, setErrors] = useState<string[]>([]);
  const target = targets.find(row => row.key === targetKey) ?? null;
  const pickSeq = useRef(0);
  const reset = () => { setForm(null); setTargetKey(""); setReason(""); setConfirmOut(false); setOutReason(""); setErrors([]); command.clearFailure(); };
  const done = (text: string) => () => { reset(); onChanged(text); };
  const send = (action: string, path: string, body: Record<string, unknown>, label: string, text: string) =>
    void command.run({ action, resourceId: sale.id, path, method: "POST", withRequestId: true, body, label }, done(text));
  const lineName = (claim: Claim) => { const line = sale.lines.find(row => row.id === claim.saleLineId); const unit = line?.units?.find(row => row.unitId === claim.unitId);
    return `${line?.itemName ?? "Producto"}${unit ? ` · IMEI ${unit.imei1}` : ""}`; };

  function openClaim() {
    const built = claimBody(target, reason, confirmOut, outReason);
    setErrors(built.errors);
    if (built.body) send("claimOpen", `/sales/${sale.id}/claims`, built.body, "Abriendo reclamo…", "Reclamo de garantía abierto.");
  }
  function exchange(claim: Claim, replacementUnitId?: string) {
    send(`claimExchange:${claim.id}`, `/sales/${sale.id}/claims/${claim.id}/exchange`, { expectedVersion: claim.version, ...(replacementUnitId ? { replacementUnitId } : {}) },
      "Registrando el cambio…", "Cambio registrado: lo devuelto quedó en averiados y se entregó otro igual sin cobrar.");
  }
  if (sale.status !== "DELIVERED" && sale.status !== "RETURNED" && !claims.length) return null;
  return <section aria-labelledby="warranty-claims-title" data-warranty-claims className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="warranty-claims-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Garantía y reclamos</h3>
      {targets.length > 0 && !form && <button type="button" data-open-claim onClick={() => { reset(); setForm({ kind: "open" }); }} className={secondary}><ShieldAlert aria-hidden="true" className="size-4" />Reclamo de garantía</button>}
    </div>
    {command.failure && <div role="alert" className="space-y-2 rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-3 text-sm text-[#7A271A]"><p className="font-semibold text-[#B42318]">{command.failure.title}</p><p>{command.failure.detail}</p>
      {command.failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={secondary}>Reintentar</button>}</div>}
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}

    {form?.kind === "open" && <form data-claim-form onSubmit={event => { event.preventDefault(); openClaim(); }} className="space-y-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-3">
      <label htmlFor="claim-target" className="grid gap-1 text-sm font-medium">Producto
        <select id="claim-target" value={targetKey} onChange={event => { setTargetKey(event.target.value); setConfirmOut(false); setErrors([]); }} className={panelSelect}>
          <option value="">Elige el producto…</option>
          {targets.map(row => <option key={row.key} value={row.key} disabled={row.busy}>{row.label} · {row.busy ? "reclamo abierto" : row.warranty.text}</option>)}</select></label>
      {target && <p data-claim-warranty className={`rounded-xl border px-3 py-2 text-sm font-semibold ${TONES[target.warranty.tone]}`}>{target.warranty.text}</p>}
      <label htmlFor="claim-reason" className="grid gap-1 text-sm font-medium">Motivo del cliente (obligatorio)
        <textarea id="claim-reason" rows={2} maxLength={300} value={reason} onChange={event => { setReason(event.target.value); setErrors([]); }} placeholder="No carga, la pantalla parpadea…" className={`${field} py-2`} /></label>
      {target && !target.warranty.active && <div data-out-of-warranty className="space-y-2 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">
        <p className="font-semibold">Fuera de plazo: {target.warranty.text === "Sin garantía" ? "este producto no tiene garantía registrada" : "la garantía ya venció"}.</p>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" data-confirm-out checked={confirmOut} onChange={event => setConfirmOut(event.target.checked)} className="size-5" />Abrir el reclamo de todas formas</label>
        {confirmOut && <label htmlFor="claim-out-reason" className="grid gap-1 font-medium">Por qué se acepta fuera de plazo (obligatorio)
          <input id="claim-out-reason" maxLength={300} value={outReason} onChange={event => setOutReason(event.target.value)} className={field} /></label>}
      </div>}
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      <div className="flex flex-wrap gap-2"><button type="submit" data-claim-submit disabled={Boolean(command.busy)} className={primary}>Abrir reclamo</button><button type="button" onClick={reset} className={secondary}>Volver</button></div>
    </form>}

    {claims.length === 0 && !form && <p className="text-sm text-[var(--vy-text-muted)]">Sin reclamos de garantía.</p>}
    {claims.length > 0 && <ol className="space-y-2">{claims.map(claim => <li key={claim.id} data-claim={claim.status} className="space-y-2 rounded-2xl border border-[var(--vy-border)] bg-white p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 break-words font-semibold">{lineName(claim)}</span>
        <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONES[CLAIM_STATUS[claim.status].tone]}`}>{CLAIM_STATUS[claim.status].label}</span>
      </div>
      <p className="text-[var(--vy-text-muted)]">«{claim.customerReason}»{claim.outOfWarranty ? ` · fuera de plazo: ${claim.outOfWarrantyReason}` : ""}</p>
      <ol data-claim-history className="space-y-1 border-l-2 border-[#D6E2FF] pl-3">{claim.events.map(event => <li key={event.version} className="text-xs">
        {event.reason?.startsWith(CLAIM_EVENTS[event.action] ?? event.action) ? <span className="font-semibold">{event.reason}</span> : <><span className="font-semibold">{CLAIM_EVENTS[event.action] ?? event.action}</span>{event.reason && event.action !== "OPENED" ? ` · ${event.reason}` : ""}</>} · <span className="text-[var(--vy-text-muted)]">{formatDate(event.createdAt)}</span></li>)}</ol>
      {claim.status === "OPEN" && form?.kind !== "reject" && <div className="flex flex-wrap gap-2">
        <button type="button" data-claim-exchange disabled={Boolean(command.busy)} onClick={() => claim.unitId ? setForm({ kind: "pick", claim, nonce: ++pickSeq.current }) : exchange(claim)} className={primary}><RefreshCw aria-hidden="true" className="size-4" />Cambiar por otro igual</button>
        <button type="button" data-claim-reject disabled={Boolean(command.busy)} onClick={() => { setErrors([]); setReason(""); setForm({ kind: "reject", claim }); }} className={`${secondary} text-[#B42318]`}><Ban aria-hidden="true" className="size-4" />Rechazar</button>
        {claim.serviceOrder !== undefined && <button type="button" data-claim-service disabled={Boolean(command.busy)} onClick={() => setForm({ kind: "service", claim })} className={secondary}><Wrench aria-hidden="true" className="size-4" />Enviar a servicio técnico</button>}
      </div>}
      {claim.serviceOrder && <p data-claim-order className="text-xs text-[var(--vy-text-muted)]">{claim.status === "IN_SERVICE" ? "Se resuelve al entregar la orden. " : ""}<Link href={`/dashboard/servicio?orden=${claim.serviceOrder.id}`} className={`font-semibold text-[var(--vy-blue-600)] underline underline-offset-2 ${focus}`}>Ver la orden {claim.serviceOrder.code}</Link></p>}
      {form?.kind === "reject" && form.claim.id === claim.id && <form data-reject-form onSubmit={event => { event.preventDefault();
        if (reason.trim().length < 3) { setErrors(["Escribe el motivo del rechazo (3 a 300 caracteres)."]); return; }
        send(`claimReject:${claim.id}`, `/sales/${sale.id}/claims/${claim.id}/reject`, { expectedVersion: claim.version, reason: reason.trim() }, "Rechazando…", "Reclamo rechazado."); }} className="space-y-2">
        <label htmlFor="reject-reason" className="grid gap-1 font-medium">Motivo del rechazo (obligatorio)<input id="reject-reason" maxLength={300} value={reason} onChange={event => { setReason(event.target.value); setErrors([]); }} placeholder="Daño por mal uso" className={field} /></label>
        {errors.length > 0 && <p role="alert" className="text-[#B42318]">{errors[0]}</p>}
        <div className="flex flex-wrap gap-2"><button type="submit" data-reject-confirm className={`${primary} bg-[#B42318] hover:bg-[#912018]`}>Rechazar reclamo</button><button type="button" onClick={reset} className={secondary}>Volver</button></div>
      </form>}
      {(claim.status === "EXCHANGED" || claim.status === "REJECTED") && <button type="button" data-claim-close disabled={Boolean(command.busy)}
        onClick={() => send(`claimClose:${claim.id}`, `/sales/${sale.id}/claims/${claim.id}/close`, { expectedVersion: claim.version }, "Cerrando…", "Reclamo cerrado.")} className={secondary}><CheckCheck aria-hidden="true" className="size-4" />Cerrar reclamo</button>}
      {claim.status === "EXCHANGED" && claim.unitId && <p className="flex items-center gap-1.5 text-xs text-[#067647]"><ShieldCheck aria-hidden="true" className="size-4" />El equipo nuevo conserva el fin de garantía original.</p>}
    </li>)}</ol>}
    {form?.kind === "service" && <WarrantySheet source={{ claimId: form.claim.id, expectedClaimVersion: form.claim.version }} title="Enviar a servicio técnico" description={`${lineName(form.claim)}. Se abre una orden de garantía que no cobra nada.`} fault={form.claim.customerReason} customerName={sale.customerNameSnapshot ?? null} needsCustomer={!sale.customerId}
      onClose={reset} onDone={({ order }) => { reset(); onChanged(`Orden de garantía ${order.code} abierta.`); router.push(`/dashboard/servicio?orden=${order.id}`); }} />}
    {form?.kind === "pick" && <UnitPicker key={form.nonce} needs={[{ itemId: form.claim.itemId, quantity: 1, name: lineName(form.claim).split(" · IMEI")[0] }]}
      onClose={() => setForm(null)} onConfirm={picks => { const claim = form.claim; const chosen = picks.get(claim.itemId)?.[0]; setForm(null); if (chosen) exchange(claim, chosen.id); }} />}
  </section>;
}
