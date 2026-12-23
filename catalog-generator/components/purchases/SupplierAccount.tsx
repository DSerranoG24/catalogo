"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownLeft, Ban, ArrowUpRight, FilePlus2, HandCoins, Undo2, WalletCards } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, focusRing as focus, panelSelect } from "@/components/expenses/Sheet";
import { Input } from "@/components/ui/Input";
import { bogotaToday, debtAfter, describePurchaseFailure, documentKey, DUE_DATE_MAX, formatCop, formatDay, movementRows, parseSupplierPayables, payablesUnavailable, payableStatusLabel, PAYMENT_LABELS, PAYMENT_METHODS,
  reversalReasonError, serverDebt, validateCreditPayment, validateOpeningDebt, validatePayment, type OpeningDebt, type PayableDocument, type PaymentForm, type PurchaseFailure, type SupplierPayables, type SupplierPayment } from "@/lib/purchases-ui.mjs";
import { dangerButton, primaryButton, secondaryButton } from "./PurchasesHeader";
import { ReturnList } from "./SupplierReturns";
import { PurchaseNotice, usePurchaseCommand } from "./shared";

const TONES: Record<PayableDocument["status"], string> = { OVERDUE: "bg-[#FEF3F2] text-[#B42318]", DUE_SOON: "bg-[#FFF6ED] text-[#B93815]", CURRENT: "bg-[#ECFDF3] text-[#067647]", NO_DUE_DATE: "bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]" };
/** «Vencida · 3 días», «Vence hoy», «Al día», «Sin vencimiento». */
export function PayablePill({ document }: { document: PayableDocument }) {
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONES[document.status]}`}>{payableStatusLabel(document)}</span>;
}
/** The API of before F2c-4 is still answering (the panel and the API deploy at the same time, but not in the same second). */
export function PayablesUnavailable({ onRetry }: { onRetry: () => void }) {
  return <div role="status" data-payables-unavailable className="space-y-2 rounded-xl bg-[var(--vy-surface-soft)] p-4 text-sm"><p>«Lo que debo» aún no está disponible en el servidor. Vuelve a intentarlo en unos minutos.</p>
    <button type="button" onClick={onRetry} className={secondaryButton}>Volver a intentar</button></div>;
}
const methodText = (payment: SupplierPayment) => payment.fromCredit ? "Sin dinero: con tu saldo a favor" : `${PAYMENT_LABELS[payment.method as keyof typeof PAYMENT_LABELS] ?? payment.method}${payment.methodNote ? ` (${payment.methodNote})` : ""}`;
const typed = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

type Mode = "pay" | "credit" | "debt" | { reverse: string } | { voidDebt: string } | null;

/**
 * What is owed to one supplier (F2c-4, docs/purchases-contract.md, 18): the balance, «Abonar», «Registrar deuda inicial», the open debts and
 * the movements with the balance after each one, where an abono is reversed with its reason. Shared by «Lo que debo» and Proveedores.
 * Each action is one operation: a double click or «Reintentar» never registers it twice.
 */
export default function SupplierAccount({ supplierId, startPaying = false, onChanged, onDebt }: { supplierId: string; startPaying?: boolean; onChanged: (text: string) => void; onDebt?: (debt: string) => void }) {
  const [today] = useState(() => bogotaToday());
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ data: SupplierPayables | null; error: PurchaseFailure | null; missing: boolean } | null>(null);
  const [mode, setMode] = useState<Mode>(startPaying ? "pay" : null);
  const emptyPayment = (): PaymentForm => ({ amount: "", method: "CASH", methodNote: "", reference: "", paidOn: today, target: "" });
  const [payment, setPayment] = useState<PaymentForm>(emptyPayment);
  /** «Abonar el total»: the debt the screen showed, sent as expectedDebt; if it changed, the server says so. */
  const [total, setTotal] = useState<string | null>(null);
  const [debt, setDebt] = useState({ amount: "", dueDate: "", note: "" });
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const command = usePurchaseCommand();
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = useRef(onDebt);
  useEffect(() => { loaded.current = onDebt; }, [onDebt]);

  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/suppliers/${supplierId}/payables`).then(parseSupplierPayables).then(
      data => { if (active) { setState({ data, error: null, missing: false }); loaded.current?.(data.debt); } },
      cause => { if (active) setState({ data: null, error: describePurchaseFailure(cause), missing: payablesUnavailable(cause) }); });
    return () => { active = false; };
  }, [supplierId, revision]);
  const modeKey = mode === null ? "" : typeof mode === "string" ? mode : "reverse" in mode ? mode.reverse : mode.voidDebt, ready = Boolean(state?.data);
  useEffect(() => { if (modeKey && ready) heading.current?.focus(); }, [modeKey, ready]);

  const reload = () => setRevision(value => value + 1);
  if (!state) return <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando lo que le debes…</p>;
  if (state.missing) return <PayablesUnavailable onRetry={reload} />;
  if (!state.data) return <PurchaseNotice failure={state.error!} onRetry={reload} onReload={reload} />;
  const data = state.data, busy = command.busy !== null, owes = data.debt !== "0";
  const target = data.documents.find(document => documentKey(document) === payment.target) ?? null;
  const owed = target ? target.balance : data.debt;
  const exceeded = command.failure?.code === "PAYMENT_EXCEEDS_DEBT" ? serverDebt(command.failure) : null;
  const reversing = mode && typeof mode === "object" && "reverse" in mode ? data.payments.find(row => row.id === mode.reverse) ?? null : null;
  const voiding = mode && typeof mode === "object" && "voidDebt" in mode ? data.openingDebts.find(row => row.id === mode.voidDebt) ?? null : null;

  function open(next: Mode) { command.clearFailure(); setErrors([]); setNotice(""); setReason(""); setTotal(null); setPayment(emptyPayment()); setDebt({ amount: "", dueDate: "", note: "" }); setMode(next); }
  const editPayment = (patch: Partial<PaymentForm>) => { setPayment(current => ({ ...current, ...patch })); setErrors([]); if (command.failure) command.clearFailure(); };
  function finish(text: (debt: string | null) => string, reply: unknown) { const message = text(debtAfter(reply)); setMode(null); setNotice(message); reload(); onChanged(message); }
  const left = (value: string | null) => value === null ? "" : value === "0" ? ` Ya no le debes nada a ${data.supplier.name}.` : ` Le quedas debiendo ${formatCop(value)}.`;

  function pay(all = total) {
    const checked = validatePayment(payment, data.documents, today, all); setErrors(checked.errors);
    const body = checked.body; if (!body) return;
    void command.run({ action: "supplierPayment", resourceId: supplierId, path: `/suppliers/${supplierId}/payments`, method: "POST", body, withRequestId: true, label: "Registrando abono…" },
      reply => finish(value => `Abono de ${formatCop(String(body.amount))} registrado.${left(value)}`, reply));
  }
  /** F2c-7: the credit in favour with this supplier pays what is owed. */
  function useCredit() {
    const checked = validateCreditPayment(payment, data.documents, data.credit); setErrors(checked.errors);
    const body = checked.body; if (!body) return;
    void command.run({ action: "supplierCreditPayment", resourceId: supplierId, path: `/suppliers/${supplierId}/payments`, method: "POST", body, withRequestId: true, label: "Usando tu saldo a favor…" },
      reply => finish(value => `Pagaste ${formatCop(String(body.amount))} con tu saldo a favor.${left(value)}`, reply));
  }
  function registerDebt() {
    const checked = validateOpeningDebt(debt); setErrors(checked.errors);
    const body = checked.body; if (!body) return;
    void command.run({ action: "supplierOpeningDebt", resourceId: supplierId, path: `/suppliers/${supplierId}/opening-debts`, method: "POST", body, withRequestId: true, label: "Registrando deuda inicial…" },
      reply => finish(value => `Deuda inicial de ${formatCop(String(body.amount))} registrada.${left(value)}`, reply));
  }
  function reverse(row: SupplierPayment) {
    const problem = reversalReasonError(reason); setErrors(problem ? [problem] : []); if (problem) return;
    void command.run({ action: "supplierPaymentReversal", resourceId: row.id, path: `/suppliers/${supplierId}/payments/${row.id}/reverse`, method: "POST", body: { reason: reason.trim() }, withRequestId: true, label: "Revirtiendo abono…" },
      reply => finish(value => `Abono de ${formatCop(row.amount)} revertido.${left(value)}`, reply));
  }

  /** F2c-5: an opening debt written wrong. */
  function voidDebt(row: OpeningDebt) {
    const problem = reversalReasonError(reason); setErrors(problem ? [problem] : []); if (problem) return;
    void command.run({ action: "voidOpeningDebt", resourceId: row.id, path: `/suppliers/${supplierId}/opening-debts/${row.id}/void`, method: "POST", body: { reason: reason.trim() }, withRequestId: true, label: "Anulando deuda inicial…" },
      reply => finish(value => `Deuda inicial de ${formatCop(row.amount)} anulada.${left(value)}`, reply));
  }

  const panel = (title: string, submit: () => void, children: ReactNode) => <form noValidate aria-labelledby="account-form-title" data-account-form onSubmit={event => { event.preventDefault(); submit(); }} className="min-w-0 space-y-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-4">
    <div className="flex items-start justify-between gap-2">
      <h4 id="account-form-title" ref={heading} tabIndex={-1} className="text-base font-bold focus-visible:outline-none">{title}</h4>
      <button type="button" disabled={busy} onClick={() => open(null)} className={secondaryButton}>Volver</button>
    </div>
    <fieldset disabled={busy} className="min-w-0 space-y-3"><legend className="sr-only">{title}</legend>{children}</fieldset>
    {errors.length > 0 && <ul role="alert" data-account-errors className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
  </form>;

  return <div data-supplier-account={supplierId} className="min-w-0 space-y-5">
    <div>
      <p className="text-sm font-semibold text-[var(--vy-text-muted)]">Le debes</p>
      <p data-account-debt className="text-4xl font-bold tracking-tight text-[var(--vy-text)]">{formatCop(data.debt)}</p>
      {data.overdue !== "0" && <p className="text-sm font-semibold text-[#B42318]">Vencido: {formatCop(data.overdue)}</p>}
    </div>
    {data.credit !== "0" && <p data-account-credit className="rounded-xl bg-[#ECFDF3] px-3 py-2 text-sm font-semibold text-[#067647]">Tienes {formatCop(data.credit)} a favor con {data.supplier.name}.{!owes && " Se usa en tu próxima compra o en un abono."}</p>}
    <p role="status" data-account-message className="text-sm font-medium text-[#067647] empty:hidden">{notice}</p>
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}

    {mode === "pay" && !owes && panel("Abonar", () => open(null), <p className="text-sm text-[var(--vy-text-muted)]">No le debes nada a {data.supplier.name}: no hay nada que abonar.</p>)}
    {mode === "pay" && owes && panel(`Abonar a ${data.supplier.name}`, () => pay(), <>
      <label htmlFor="payment-amount" className="grid gap-1 text-sm font-medium">Monto
        <AmountInput id="payment-amount" value={payment.amount} onChange={value => { setTotal(null); editPayment({ amount: value }); }} placeholder="0" /></label>
      <button type="button" data-pay-all onClick={() => { editPayment({ amount: typed(owed) }); setTotal(owed); }} className={`${secondaryButton} w-full border-[var(--vy-blue-600)] text-[var(--vy-blue-700)]`}>Abonar el total · {formatCop(owed)}</button>
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="payment-method" className="grid min-w-0 gap-1 text-sm font-medium">Medio de pago
          <select id="payment-method" value={payment.method} onChange={e => editPayment({ method: e.target.value as PaymentForm["method"] })} className={panelSelect}>{PAYMENT_METHODS.map(m => <option key={m} value={m}>{PAYMENT_LABELS[m]}</option>)}</select></label>
        <label htmlFor="payment-date" className="grid min-w-0 gap-1 text-sm font-medium">Fecha
          <Input id="payment-date" type="date" max={today} value={payment.paidOn} onChange={e => editPayment({ paidOn: e.target.value })} /></label>
      </div>
      {payment.method === "OTHER" && <label htmlFor="payment-method-note" className="grid gap-1 text-sm font-medium">¿Qué medio de pago?
        <Input id="payment-method-note" maxLength={80} value={payment.methodNote} onChange={e => editPayment({ methodNote: e.target.value })} /></label>}
      <label htmlFor="payment-reference" className="grid gap-1 text-sm font-medium">Nota o referencia (opcional)
        <Input id="payment-reference" maxLength={100} autoComplete="off" value={payment.reference} onChange={e => editPayment({ reference: e.target.value })} placeholder="Ej.: comprobante 4521" /></label>
      {data.documents.length > 1 && <label htmlFor="payment-target" className="grid min-w-0 gap-1 text-sm font-medium">¿A qué deuda?
        <select id="payment-target" value={payment.target} onChange={e => { setTotal(null); editPayment({ target: e.target.value }); }} className={panelSelect}>
          <option value="">Empezar por la más antigua</option>
          {data.documents.map(d => <option key={documentKey(d)} value={documentKey(d)}>{d.label} · {formatDay(d.since)} · {formatCop(d.balance)}</option>)}</select></label>}
      {exceeded && exceeded !== "0" && <div role="alert" data-payment-exceeds className="space-y-2 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">
        <p className="font-semibold">El abono supera lo que debes ({formatCop(exceeded)}).</p>
        <button type="button" onClick={() => { setPayment(current => ({ ...current, amount: typed(exceeded) })); setTotal(exceeded); pay(exceeded); }} className={`${secondaryButton} w-full`}>Abonar {formatCop(exceeded)}</button></div>}
      <button type="submit" data-submit-payment className={`${primaryButton} w-full`}><HandCoins aria-hidden="true" className="size-5" />Registrar abono</button>
    </>)}
    {mode === "credit" && panel("Usar saldo a favor", useCredit, <>
      <p className="text-sm text-[var(--vy-text-muted)]">Tienes {formatCop(data.credit)} a favor. Pagar con él no mueve dinero.</p>
      <label htmlFor="credit-amount" className="grid gap-1 text-sm font-medium">¿Cuánto usas?
        <AmountInput id="credit-amount" value={payment.amount} onChange={value => editPayment({ amount: value })} placeholder="0" /></label>
      {data.documents.length > 1 && <label htmlFor="credit-target" className="grid min-w-0 gap-1 text-sm font-medium">¿A qué deuda?
        <select id="credit-target" value={payment.target} onChange={e => editPayment({ target: e.target.value })} className={panelSelect}>
          <option value="">Empezar por la más antigua</option>
          {data.documents.map(d => <option key={documentKey(d)} value={documentKey(d)}>{d.label} · {formatDay(d.since)} · {formatCop(d.balance)}</option>)}</select></label>}
      <button type="submit" data-submit-credit className={`${primaryButton} w-full`}><WalletCards aria-hidden="true" className="size-5" />Pagar con saldo a favor</button>
    </>)}
    {mode === "debt" && panel("Registrar deuda inicial", registerDebt, <>
      <p className="text-sm text-[var(--vy-text-muted)]">Lo que ya le debías a {data.supplier.name} antes de usar la app. No cambia tu inventario ni tus costos. Si te equivocas, la puedes anular mientras no tenga abonos.</p>
      <label htmlFor="debt-amount" className="grid gap-1 text-sm font-medium">Monto
        <AmountInput id="debt-amount" value={debt.amount} onChange={value => { setDebt(current => ({ ...current, amount: value })); setErrors([]); }} placeholder="0" /></label>
      <label htmlFor="debt-due" className="grid max-w-xs gap-1 text-sm font-medium">Vence el (opcional)
        <Input id="debt-due" type="date" min="2000-01-01" max={DUE_DATE_MAX} value={debt.dueDate} onChange={e => { setDebt(current => ({ ...current, dueDate: e.target.value })); setErrors([]); }} /></label>
      <label htmlFor="debt-note" className="grid gap-1 text-sm font-medium">Nota (opcional)
        <Input id="debt-note" maxLength={300} value={debt.note} onChange={e => { setDebt(current => ({ ...current, note: e.target.value })); setErrors([]); }} placeholder="Ej.: facturas de noviembre" /></label>
      <button type="submit" data-submit-debt className={`${primaryButton} w-full`}><FilePlus2 aria-hidden="true" className="size-5" />Registrar deuda inicial</button>
    </>)}
    {reversing && panel(`Revertir el abono de ${formatCop(reversing.amount)}`, () => reverse(reversing), <>
      <p className="text-sm text-[var(--vy-text-muted)]">Del {formatDay(reversing.paidOn)}, {methodText(reversing)}. No se borra: queda en el historial con su motivo y le vuelves a deber {formatCop(reversing.amount)} a {data.supplier.name}{reversing.fromCredit ? "; ese monto vuelve a tu saldo a favor" : ""}. Solo se puede hacer una vez.</p>
      <label htmlFor="reversal-reason" className="grid gap-1 text-sm font-medium">Motivo (obligatorio)
        <textarea id="reversal-reason" rows={2} maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setErrors([]); }} className={`${panelSelect} py-2`} placeholder="Ej.: lo registré dos veces" /></label>
      <button type="submit" data-submit-reversal className={dangerButton}><Undo2 aria-hidden="true" className="size-5" />Sí, revertir el abono</button>
    </>)}
    {voiding && voiding.applied !== "0" && panel("Anular deuda inicial", () => open(null), <p data-debt-blocked className="text-sm text-[#7A2E0E]">Esta deuda inicial de {formatCop(voiding.amount)} ya tiene abonos por {formatCop(voiding.applied)}. Para anularla, primero revierte esos abonos aquí abajo, en «Movimientos».</p>)}
    {voiding && voiding.applied === "0" && panel(`Anular la deuda inicial de ${formatCop(voiding.amount)}`, () => voidDebt(voiding), <>
      <p className="text-sm text-[var(--vy-text-muted)]">Dejas de deberle {formatCop(voiding.amount)} a {data.supplier.name}. No se borra: queda en el historial como anulada, con su motivo. No se puede deshacer; si hace falta, registra otra con el monto correcto.</p>
      <label htmlFor="void-debt-reason" className="grid gap-1 text-sm font-medium">Motivo (obligatorio)
        <textarea id="void-debt-reason" rows={2} maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setErrors([]); }} className={`${panelSelect} py-2`} placeholder="Ej.: escribí un cero de más" /></label>
      <button type="submit" data-submit-void-debt className={dangerButton}><Ban aria-hidden="true" className="size-5" />Sí, anular la deuda inicial</button>
    </>)}
    {command.failure && !(exceeded && exceeded !== "0") && <PurchaseNotice failure={command.failure} busy={busy} onRetry={() => void command.retry()} onReload={() => { open(null); reload(); }} onDismiss={command.clearFailure} />}

    {mode === null && <div className="grid gap-2 sm:grid-cols-2">
      {owes && <button type="button" data-open-payment onClick={() => open("pay")} className={primaryButton}><HandCoins aria-hidden="true" className="size-5" />Abonar</button>}
      {owes && data.credit !== "0" && <button type="button" data-open-credit onClick={() => { open("credit"); const most = BigInt(data.credit) < BigInt(data.debt) ? data.credit : data.debt; editPayment({ amount: typed(most) }); }} className={`${secondaryButton} min-h-12 text-[#067647]`}><WalletCards aria-hidden="true" className="size-5" />Usar saldo a favor</button>}
      <button type="button" data-open-debt onClick={() => open("debt")} className={`${secondaryButton} min-h-12`}><FilePlus2 aria-hidden="true" className="size-5" />Registrar deuda inicial</button>
    </div>}

    {data.documents.length > 0 && <section aria-labelledby="account-open" className="space-y-2">
      <h4 id="account-open" className="font-semibold">Por pagar</h4>
      <ul className="divide-y divide-[var(--vy-border)] rounded-xl border border-[var(--vy-border)]">{data.documents.map(d => <li key={documentKey(d)} data-open-document={documentKey(d)} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
        <span className="min-w-0"><span className="font-semibold">{d.type === "PURCHASE" ? <Link href={`/dashboard/compras?compra=${d.id}`} className={`text-[var(--vy-blue-600)] underline ${focus}`}>{d.label}</Link> : d.label}</span> <span className="text-[var(--vy-text-muted)]">· {formatDay(d.since)}{d.dueDate ? ` · vence ${formatDay(d.dueDate)}` : ""}</span></span>
        <span className="flex flex-wrap items-center gap-2"><PayablePill document={d} /><span className="font-semibold">{formatCop(d.balance)}</span></span></li>)}</ul>
    </section>}

    <ReturnList returns={data.returns} onChanged={text => { setNotice(text); reload(); onChanged(text); }} />

    <section aria-labelledby="account-movements" className="space-y-2">
      <h4 id="account-movements" className="font-semibold">Movimientos</h4>
      {!data.movements.length ? <p className="text-sm text-[var(--vy-text-muted)]">Aún no hay compras fiadas, deudas iniciales ni abonos.</p>
        : <ol aria-label="Movimientos, del más reciente al más antiguo" className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)]">{movementRows(data).map(row => <li key={row.key} data-movement={row.kind} data-reversed={row.reversed || undefined} className="flex items-start gap-3 p-3 text-sm">
          <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-xl ${row.adds ? "bg-[#FEF3F2] text-[#B42318]" : "bg-[#ECFDF3] text-[#067647]"}`}>{row.adds ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}</span>
          <div className="min-w-0 flex-1">
            <p className={`break-words font-semibold ${row.reversed ? "text-[var(--vy-text-subtle)] line-through" : ""}`}>{row.label}</p>
            <p className="break-words text-[var(--vy-text-muted)]">{formatDay(row.date)}{row.payment ? ` · ${methodText(row.payment)}` : ""}{row.payment?.reference ? ` · ${row.payment.reference}` : ""}</p>
            {row.payment && row.payment.allocations.length > 0 && <p className="break-words text-[var(--vy-text-muted)]">Pagó: {row.payment.allocations.map(part => `${part.label} ${formatCop(part.amount)}`).join(", ")}</p>}
            {row.payment?.reversal && <p className="break-words text-[#B42318]">Revertido{row.payment.reversal.date ? ` el ${formatDay(row.payment.reversal.date)}` : ""}: {row.payment.reversal.reason}</p>}
            {row.debt?.note && <p className="break-words text-[var(--vy-text-muted)]">{row.debt.note}</p>}
            {row.debt?.voided && <p className="break-words text-[#B42318]">Anulada{row.debt.voided.date ? ` el ${formatDay(row.debt.voided.date)}` : ""}: {row.debt.voided.reason}</p>}
            {row.debt?.canVoid && mode === null && <button type="button" data-void-debt={row.id} aria-label={`Anular la deuda inicial de ${formatCop(row.amount)} del ${formatDay(row.date)}`} onClick={() => open({ voidDebt: row.id })} className={`-ml-2 inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-[#B42318] hover:bg-[#FEF3F2] ${focus}`}><Ban aria-hidden="true" className="size-4" />Anular deuda inicial</button>}
            {row.payment && !row.reversed && mode === null && <button type="button" data-reverse-payment={row.id} aria-label={`Revertir el abono de ${formatCop(row.amount)} del ${formatDay(row.date)}`} onClick={() => open({ reverse: row.id })} className={`-ml-2 inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-[#B42318] hover:bg-[#FEF3F2] ${focus}`}><Undo2 aria-hidden="true" className="size-4" />Revertir</button>}
          </div>
          <div className="shrink-0 text-right"><p className={`font-bold ${row.reversed ? "text-[var(--vy-text-subtle)] line-through" : row.adds ? "text-[#B42318]" : "text-[#067647]"}`}>{row.adds ? "+ " : "− "}{formatCop(row.amount)}</p>
            <p data-movement-balance className="text-[var(--vy-text-muted)]">Saldo {formatCop(row.balance)}</p></div>
        </li>)}</ol>}
    </section>
  </div>;
}
