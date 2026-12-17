"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUpRight, CalendarClock, FilePlus2, Heart, MessageCircle, Pencil, Plus, Receipt as ReceiptIcon, X } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import CustomerAnonymize from "@/components/cartera/CustomerAnonymize";
import { useSafeCommand, type SafeCommand } from "@/components/common/useSafeCommand";
import { AmountInput, panelSelect } from "@/components/expenses/Sheet";
import { focus } from "@/components/sell/CustomerField";
import { describeFailure } from "@/lib/sales-ui.mjs";
import { amountText, formatPesos, parseAmountText } from "@/lib/pos-ui.mjs";
import { bogotaToday, dueDateError, formatDay, isCalendarDay } from "@/lib/fiado-ui.mjs";
import { reasonError } from "@/lib/sale-detail-ui.mjs";
import { documentLabel, initials, limitInput, limitUse, methodLabel, parseStatement, receiptMessage, RECEIPT_METHODS, reminderMessage, statementRows, STATUS_TONES, whatsappLink,
  type Signer, type OpenDocument, type Statement } from "@/lib/cartera-ui.mjs";

type Mode = null | "receipt" | "credit" | "debt" | "limit" | { voidReceipt: string } | { voidDebt: string } | { debtDue: string };
type Done = { amount: string; receivedOn: string; balance: string };
const ZERO = BigInt(0);
const primary = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white hover:bg-[var(--vy-blue-700)] disabled:bg-[#A9B5CC] ${focus}`;
const secondary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#A9B5CC] bg-white px-3 font-semibold text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)] disabled:text-[var(--vy-text-subtle)] ${focus}`;
const whatsapp = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#ABEFC6] bg-[#ECFDF3] px-3 font-semibold text-[#067647] hover:bg-[#DCFAE6] ${focus}`;
const danger = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#B42318] px-4 font-semibold text-white hover:bg-[#912018] disabled:bg-[#A9B5CC] ${focus}`;
const field = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;
const docKey = (d: { type: string; id: string }) => `${d.type}:${d.id}`;

/**
 * Account of one customer in Cartera (F2-4b, design docs/diseno/cartera.png): what it owes, its limit, the open documents,
 * the statement (fiado adds in red, abono subtracts in green, with the running balance), its abonos and credit in favour.
 * Every money action (abono, anular, cruzar, deuda inicial) goes through useSafeCommand: one operationId per intention,
 * kept across «Reintentar», so a lost answer never charges twice. The limit (PATCH /customers/:id) is no money operation.
 * `startReceipt` opens «Registrar abono», optionally with a chosen sale (from the sale detail, «Abonar»).
 */
export default function CustomerPanel({ customerId, signer, startReceipt, onClose, onChanged, inSheet = false }: {
  customerId: string; signer: Signer; startReceipt: { saleId: string | null; nonce: number } | null; onClose: () => void; onChanged: () => void; inSheet?: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; data: Statement | null; error: ReturnType<typeof describeFailure> | null } | null>(null);
  const [mode, setModeState] = useState<Mode>(null);
  const [message, setMessage] = useState("");
  const [formError, setFormError] = useState<string[]>([]);
  const [amount, setAmount] = useState(""), [method, setMethod] = useState("CASH"), [methodNote, setMethodNote] = useState(""), [received, setReceived] = useState("");
  const [date, setDate] = useState(""), [target, setTarget] = useState("oldest"), [expectedDebt, setExpectedDebt] = useState<string | null>(null);
  const [reason, setReason] = useState(""), [note, setNote] = useState(""), [limit, setLimit] = useState(""), [limitBusy, setLimitBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const command = useSafeCommand(describeFailure);
  const heading = useRef<HTMLHeadingElement>(null), formHeading = useRef<HTMLHeadingElement>(null);
  const today = bogotaToday();

  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/customers/${customerId}/receivables`).then(parseStatement).then(
      data => { if (active) setState({ revision, data, error: null }); },
      cause => { if (active) setState(current => ({ revision, data: current?.data ?? null, error: cause instanceof ApiError && cause.status === 404
        ? { title: "No encontramos ese cliente", detail: "Revisa el enlace o búscalo en la lista de Cartera.", action: null } : describeFailure(cause) })); });
    return () => { active = false; };
  }, [customerId, revision]);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  const data = state?.data ?? null, loading = state?.revision !== revision;
  useEffect(() => { if (data?.customer.id) heading.current?.focus(); }, [data?.customer.id]);
  useEffect(() => { if (mode) formHeading.current?.focus(); }, [mode]);

  const setMode = useCallback((next: Mode, preset: { saleId?: string | null } = {}) => {
    setModeState(next); setFormError([]); command.clearFailure(); setMessage(""); setDone(null);
    setAmount(""); setMethod("CASH"); setMethodNote(""); setReceived(""); setDate(today); setReason(""); setNote(""); setExpectedDebt(null);
    setTarget(preset.saleId ? `SALE:${preset.saleId}` : "oldest");
  }, [command, today]);
  // «Abonar» from the sale detail (or the list row): open the receipt once the account is on screen.
  const started = useRef<number | null>(null);
  useEffect(() => {
    if (!startReceipt || !data || started.current === startReceipt.nonce) return;
    started.current = startReceipt.nonce;
    const known = startReceipt.saleId && data.documents.some(d => d.type === "SALE" && d.id === startReceipt.saleId);
    setMode("receipt", { saleId: known ? startReceipt.saleId : null });
  }, [startReceipt, data, setMode]);

  if (!data) return <section aria-label="Cuenta del cliente" className="space-y-3 p-1">
    {state?.error ? <Notice title={state.error.title} detail={state.error.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice>
      : <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando la cuenta del cliente…</p>}
    <button type="button" onClick={onClose} className={secondary}>Cerrar</button>
  </section>;

  const { customer } = data;
  const busy = command.busy !== null || limitBusy;
  const notes = new Map(data.openingDebts.map(d => [d.id, d.note]));
  const rows = statementRows(data);
  const use = limitUse(data.exposure, data.creditLimit);
  const overdueDocs = data.documents.filter(d => d.status === "OVERDUE");
  const worst = overdueDocs.reduce((max, d) => Math.max(max, d.daysOverdue), 0);
  const nearest = data.documents.filter(d => d.status !== "OVERDUE").sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
  const status = overdueDocs.length ? { tone: STATUS_TONES.OVERDUE, label: `Vencido hace ${worst} ${worst === 1 ? "día" : "días"}` }
    : nearest ? { tone: nearest.status === "DUE_SOON" ? STATUS_TONES.DUE_SOON : STATUS_TONES.CURRENT, label: nearest.status === "DUE_SOON" ? nearest.daysToDue === 0 ? "Vence hoy" : `Vence en ${nearest.daysToDue} ${nearest.daysToDue === 1 ? "día" : "días"}` : "Al día" }
      : null;
  const debt = BigInt(data.debt), credit = BigInt(data.creditBalance);
  const reminder = debt > ZERO ? whatsappLink(customer.phone, reminderMessage({ fullName: customer.fullName, debt: data.debt,
    dueDate: overdueDocs.length ? overdueDocs.map(d => d.dueDate).sort()[0] : nearest?.dueDate ?? null, overdue: overdueDocs.length > 0 }, formatPesos, signer.name), signer.country) : null;
  const chosen: OpenDocument | null = target === "oldest" ? null : data.documents.find(d => docKey(d) === target) ?? null;
  const owedOnTarget = chosen ? chosen.balance : data.debt;
  const failure = command.failure;
  const exceeds = failure?.code === "RECEIPT_EXCEEDS_DEBT" ? (failure.details as { debt?: unknown } | undefined)?.debt : undefined;
  const exceededDebt = typeof exceeds === "string" && /^[0-9]+$/.test(exceeds) ? exceeds : null;
  const base = { resourceId: customer.id, method: "POST" as const };

  async function send(next: Omit<SafeCommand, "withRequestId" | "method" | "resourceId"> & { method?: "POST" | "PATCH"; resourceId?: string }, success: (reply: unknown) => void) {
    setMessage("");
    await command.run({ ...base, ...next, withRequestId: true }, reply => { setModeState(null); setFormError([]); success(reply); reload(); onChanged(); });
  }
  const docTarget = () => chosen ? (chosen.type === "SALE" ? { saleId: chosen.id } : { openingDebtId: chosen.id }) : {};

  /** «Registrar abono». `total` (Abonar el total) sends the amount owed as expectedDebt: a stale screen gets BALANCE_CHANGED. */
  function submitReceipt(total: string | null = expectedDebt) {
    const value = total ? BigInt(total) : parseAmountText(amount), errors: string[] = [];
    if (value === null || value < BigInt(1)) errors.push("Escribe el monto del abono.");
    const cash = method === "CASH" && received.trim() ? parseAmountText(received) : null;
    if (method === "CASH" && received.trim() && (cash === null || value === null || cash < value)) errors.push("El efectivo recibido no alcanza para el abono.");
    if (method === "OTHER" && (methodNote.trim().length < 3 || methodNote.trim().length > 80)) errors.push("Con «Otro», escribe cómo te pagó (3 a 80 caracteres).");
    if (!isCalendarDay(date) || date > today) errors.push("La fecha del abono no puede ser futura.");
    if (errors.length || value === null) { setFormError(errors); return; }
    const body = { amount: value.toString(), method, ...(method === "OTHER" ? { methodNote: methodNote.trim() } : {}), ...(cash !== null ? { cashReceived: cash.toString() } : {}),
      receivedOn: date, ...docTarget(), ...(total ? { expectedDebt: total } : {}) };
    void send({ action: "carteraReceipt", path: `/customers/${customer.id}/receipts`, body, label: "Registrando abono…" }, reply => {
      const result = (reply as { result?: { result?: { customer?: { debt?: string } } } })?.result?.result;
      const balance = result?.customer?.debt ?? "0";
      setDone({ amount: value.toString(), receivedOn: date, balance });
      setMessage(`Abono registrado: ${formatPesos(value)}. Nuevo saldo: ${formatPesos(balance)}.`);
    });
  }
  /** «Abonar el total»: the amount owed on the chosen document (or in total), sent with expectedDebt. */
  function payTotal(owed: string) { setAmount(amountText(owed)); setExpectedDebt(owed); command.clearFailure(); submitReceipt(owed); }
  function submitVoidReceipt(receiptId: string) {
    const why = reasonError(reason); if (why) { setFormError([why]); return; }
    void send({ resourceId: receiptId, action: "carteraVoidReceipt", path: `/customers/${customer.id}/receipts/${receiptId}/void`, body: { reason: reason.trim() }, label: "Anulando abono…" },
      () => setMessage("Abono anulado. Queda en el historial, tachado, con su motivo."));
  }
  function submitCredit() {
    const value = parseAmountText(amount);
    if (value === null || value < BigInt(1)) { setFormError(["Escribe el monto a cruzar."]); return; }
    if (value > credit) { setFormError([`El saldo a favor es ${formatPesos(credit)}.`]); return; }
    void send({ action: "carteraCredit", path: `/customers/${customer.id}/credit/apply`, body: { amount: value.toString(), ...docTarget(), expectedCredit: data!.creditBalance }, label: "Cruzando saldo a favor…" },
      () => setMessage(`Saldo a favor cruzado: ${formatPesos(value)}.`));
  }
  function submitDebt() {
    const value = parseAmountText(amount), errors: string[] = [];
    if (value === null || value < BigInt(1)) errors.push("Escribe el monto de la deuda.");
    if (!isCalendarDay(date)) errors.push("Elige la fecha de vencimiento.");
    if (note.trim().length > 300) errors.push("La nota tiene como máximo 300 caracteres.");
    if (errors.length || value === null) { setFormError(errors); return; }
    void send({ action: "carteraOpeningDebt", path: `/customers/${customer.id}/opening-debts`, body: { amount: value.toString(), dueDate: date, ...(note.trim() ? { note: note.trim() } : {}) }, label: "Registrando deuda inicial…" },
      () => setMessage(`Deuda inicial registrada: ${formatPesos(value)}, vence el ${formatDay(date)}.`));
  }
  function submitVoidDebt(debtId: string) {
    const why = reasonError(reason); if (why) { setFormError([why]); return; }
    void send({ resourceId: debtId, action: "carteraVoidDebt", path: `/customers/${customer.id}/opening-debts/${debtId}/void`, body: { reason: reason.trim() }, label: "Anulando deuda inicial…" },
      () => setMessage("Deuda inicial anulada. Lo abonado quedó como saldo a favor del cliente."));
  }
  function submitDebtDue(debtId: string) {
    const debtRow = data!.openingDebts.find(d => d.id === debtId);
    const errors = [dueDateError(date, debtRow?.dueDate ?? null), reasonError(reason)].filter((e): e is string => Boolean(e));
    if (errors.length || !debtRow) { setFormError(errors); return; }
    void send({ resourceId: debtId, action: "carteraDebtDue", path: `/customers/${customer.id}/opening-debts/${debtId}/due-date`, body: { expectedVersion: debtRow.version, dueDate: date, reason: reason.trim() }, label: "Cambiando vencimiento…" },
      () => setMessage(`Vencimiento cambiado al ${formatDay(date)}.`));
  }
  /** Cupo (PATCH /customers/:id): no money moves, no operationId; empty means «sin cupo». */
  async function submitLimit() {
    const parsed = limitInput(limit);
    if ("error" in parsed) { setFormError([parsed.error]); return; }
    setLimitBusy(true); setFormError([]);
    try {
      await apiRequest(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify({ creditLimit: parsed.value }) });
      setModeState(null); setMessage(parsed.value ? `Cupo guardado: ${formatPesos(parsed.value)}.` : "El cliente queda sin cupo de fiado."); reload(); onChanged();
    } catch (cause) { setFormError([cause instanceof ApiError && cause.status === 400 ? "Revisa el cupo: solo números, hasta $ 1.000.000.000.000." : describeFailure(cause).title]); }
    finally { setLimitBusy(false); }
  }

  const reasonField = (idPrefix: string, label: string) => <label htmlFor={`${idPrefix}-reason`} className="grid gap-1 text-sm font-medium">{label} (obligatorio)
    <textarea id={`${idPrefix}-reason`} maxLength={300} rows={2} value={reason} onChange={event => { setReason(event.target.value); setFormError([]); }} className={`${field} py-2`} /></label>;
  const documentPicker = (idPrefix: string, label: string) => data.documents.length > 1 || target !== "oldest" ? <fieldset className="space-y-2 text-sm">
    <legend className="font-semibold">{label}</legend>
    <label className="flex min-h-11 items-center gap-2"><input type="radio" name={`${idPrefix}-target`} checked={target === "oldest"} onChange={() => { setTarget("oldest"); setExpectedDebt(null); }} />Aplicar a la más antigua</label>
    <label className="flex min-h-11 items-center gap-2"><input type="radio" name={`${idPrefix}-target`} checked={target !== "oldest"} onChange={() => { setTarget(docKey(data.documents[0]!)); setExpectedDebt(null); }} />Elegir venta o deuda</label>
    {target !== "oldest" && <select id={`${idPrefix}-document`} aria-label="Documento" value={target} onChange={event => { setTarget(event.target.value); setExpectedDebt(null); }} className={panelSelect}>
      {data.documents.map(d => <option key={docKey(d)} value={docKey(d)}>{documentLabel(d.type, d.id, notes, d.serviceCode)} · {formatPesos(d.balance)} · vence {formatDay(d.dueDate)}</option>)}
    </select>}
  </fieldset> : null;
  const form = (title: string, children: ReactNode) => <section aria-labelledby="cartera-form-title" data-cartera-form className="min-w-0 space-y-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-3 sm:p-4">
    <div className="flex items-start justify-between gap-2">
      <h3 id="cartera-form-title" ref={formHeading} tabIndex={-1} className="text-base font-bold focus-visible:outline-none">{title}</h3>
      <button type="button" disabled={busy} onClick={() => { setModeState(null); command.clearFailure(); }} className={`${secondary} min-h-10 px-2 text-sm`}>Volver</button>
    </div>
    {children}
    {formError.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{formError.map(error => <li key={error}>{error}</li>)}</ul>}
  </section>;
  const voidReceipt = mode && typeof mode === "object" && "voidReceipt" in mode ? data.receipts.find(r => r.id === mode.voidReceipt) ?? null : null;
  const voidDebt = mode && typeof mode === "object" && "voidDebt" in mode ? data.openingDebts.find(d => d.id === mode.voidDebt) ?? null : null;
  const dueDebt = mode && typeof mode === "object" && "debtDue" in mode ? data.openingDebts.find(d => d.id === mode.debtDue) ?? null : null;
  const receiptLink = done ? whatsappLink(customer.phone, receiptMessage({ fullName: customer.fullName, amount: done.amount, receivedOn: done.receivedOn, balance: done.balance }, formatPesos, signer.name), signer.country) : null;

  return <section aria-labelledby="cartera-customer-title" data-cartera-customer={customer.id} className="min-w-0 space-y-5">
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className={`grid size-14 shrink-0 place-items-center rounded-full text-lg font-bold ${status?.tone ?? STATUS_TONES.NO_DEBT}`}>{initials(customer.fullName)}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <h2 id="cartera-customer-title" ref={heading} tabIndex={-1} className="break-words text-xl font-bold text-[var(--vy-text)] focus-visible:outline-none">{customer.fullName}</h2>
        <p className="text-sm text-[var(--vy-text-muted)]">{customer.phone}{customer.archivedAt ? " · Archivado" : ""}</p>
        {status && <span data-customer-status className={`inline-flex rounded-full px-3 py-1 text-sm font-semibold ${status.tone}`}>{status.label}</span>}
      </div>
      {!inSheet && <button type="button" onClick={onClose} aria-label="Cerrar la cuenta del cliente" className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-[var(--vy-surface-soft)] ${focus}`}><X aria-hidden="true" className="size-5" /></button>}
    </div>

    <p role="status" data-cartera-message className="text-sm font-semibold text-[#067647] empty:hidden">{message}</p>
    {receiptLink && <a href={receiptLink} target="_blank" rel="noopener noreferrer" data-receipt-whatsapp className={`${whatsapp} w-full`}><MessageCircle aria-hidden="true" className="size-5" />Enviar comprobante por WhatsApp</a>}
    {loading && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Actualizando…</p>}

    <div className="space-y-2">
      <p className="text-sm font-semibold text-[var(--vy-text-muted)]">Te debe</p>
      <p data-customer-debt className="text-4xl font-bold tracking-tight text-[var(--vy-text)]">{formatPesos(data.debt)}</p>
      {BigInt(data.pendingOrderBalance) > ZERO && <p className="text-sm text-[var(--vy-text-muted)]">Además, por cobrar de pedidos sin entregar: <strong>{formatPesos(data.pendingOrderBalance)}</strong></p>}
      <div data-customer-limit className="space-y-1.5 pt-1 text-sm">
        <p className="flex flex-wrap items-center justify-between gap-2 text-[var(--vy-text-muted)]">
          <span>{data.creditLimit === null ? "Sin cupo de fiado" : `Cupo de fiado: ${formatPesos(data.creditLimit)}`}</span>
          {use && <span className={use.exceeded ? "font-semibold text-[#B42318]" : undefined}>{use.exceeded ? "Supera el cupo" : `${use.percent} % usado`}</span>}
        </p>
        {use && <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[#E6EEFF]"><div className={`h-full rounded-full ${use.exceeded ? "bg-[#B42318]" : "bg-[var(--vy-blue-600)]"}`} style={{ width: `${use.width}%` }} /></div>}
        {!mode && <button type="button" disabled={busy} data-edit-limit onClick={() => { setMode("limit"); setLimit(data.creditLimit === null ? "" : amountText(data.creditLimit)); }}
          className={`inline-flex min-h-11 items-center gap-1.5 font-semibold text-[var(--vy-blue-600)] ${focus}`}><Pencil aria-hidden="true" className="size-4" />{data.creditLimit === null ? "Definir cupo" : "Editar cupo"}</button>}
      </div>
    </div>

    {failure && !exceededDebt && <Notice title={failure.title} detail={failure.detail}>
      {failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={`${secondary} border-[var(--vy-blue-600)] text-[var(--vy-blue-700)]`}>Reintentar</button>}
      {failure.action === "reload" && <button type="button" onClick={() => { command.clearFailure(); reload(); }} className={secondary}>Recargar</button>}
      {failure.action === "login" && <Link href="/login" className={secondary}>Iniciar sesión</Link>}
      {failure.action !== "retry" && failure.action !== "login" && <button type="button" onClick={() => command.clearFailure()} className={secondary}>Entendido</button>}
    </Notice>}
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}

    {/* F2-4c: a customer who owes nothing can be open (cupo, deuda inicial); the header «Registrar abono» stays for debts. */}
    {mode === "receipt" && debt <= ZERO && form("Registrar abono", <p data-receipt-no-debt className="text-sm text-[var(--vy-text-muted)]">{customer.fullName} no te debe nada: no hay abono que registrar.</p>)}
    {mode === "receipt" && debt > ZERO && form("Registrar abono", <>
      <p className="text-sm text-[var(--vy-text-muted)]">Debe {formatPesos(data.debt)}. Sin elegir documento, el abono se aplica a la deuda más antigua.</p>
      <label htmlFor="receipt-amount" className="grid gap-1 text-sm font-medium">Monto
        <AmountInput id="receipt-amount" value={amount} onChange={value => { setAmount(value); setExpectedDebt(null); setFormError([]); command.clearFailure(); }} placeholder="0" /></label>
      <button type="button" data-pay-total disabled={busy} onClick={() => { setAmount(amountText(owedOnTarget)); setExpectedDebt(owedOnTarget); setFormError([]); }}
        className={`min-h-11 w-full rounded-xl border border-[var(--vy-blue-600)] bg-white px-3 font-semibold text-[var(--vy-blue-700)] hover:bg-[#E8EFFE] ${focus}`}>Abonar el total · {formatPesos(owedOnTarget)}</button>
      <div className="grid gap-2 sm:grid-cols-2">
        <label htmlFor="receipt-method" className="grid min-w-0 gap-1 text-sm font-medium">Medio
          <select id="receipt-method" value={method} onChange={event => setMethod(event.target.value)} className={panelSelect}>{RECEIPT_METHODS.map(value => <option key={value} value={value}>{methodLabel(value)}</option>)}</select></label>
        <label htmlFor="receipt-date" className="grid min-w-0 gap-1 text-sm font-medium">Fecha
          <input id="receipt-date" type="date" max={today} value={date} onChange={event => { setDate(event.target.value); setFormError([]); }} className={field} /></label>
      </div>
      {method === "OTHER" && <label htmlFor="receipt-note" className="grid gap-1 text-sm font-medium">¿Cuál? (sin números de tarjeta ni documentos)<input id="receipt-note" maxLength={80} value={methodNote} onChange={event => setMethodNote(event.target.value)} className={field} /></label>}
      {method === "CASH" && <label htmlFor="receipt-received" className="grid gap-1 text-sm font-medium">Recibido (opcional)<AmountInput id="receipt-received" value={received} onChange={setReceived} placeholder="0" /></label>}
      {documentPicker("receipt", "¿A qué deuda?")}
      {exceededDebt && <div role="alert" data-receipt-exceeds className="space-y-2 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">
        <p className="font-semibold text-[#B93815]">El abono supera lo que debe ({formatPesos(exceededDebt)}).</p>
        <button type="button" data-receipt-pay-total disabled={busy} onClick={() => payTotal(exceededDebt)} className={`min-h-11 w-full rounded-xl bg-[#B93815] px-3 font-semibold text-white ${focus}`}>Abonar el total · {formatPesos(exceededDebt)}</button>
      </div>}
      <button type="button" data-submit-receipt disabled={busy} onClick={() => submitReceipt()} className={primary}><ReceiptIcon aria-hidden="true" className="size-5" />Registrar abono{expectedDebt ? ` · ${formatPesos(expectedDebt)}` : ""}</button>
    </>)}

    {mode === "credit" && form("Cruzar saldo a favor", <>
      <p className="text-sm text-[var(--vy-text-muted)]">Tiene {formatPesos(credit)} a favor y debe {formatPesos(data.debt)}. Queda registrado; nunca ocurre solo.</p>
      <label htmlFor="credit-amount" className="grid gap-1 text-sm font-medium">Monto a cruzar<AmountInput id="credit-amount" value={amount} onChange={value => { setAmount(value); setFormError([]); }} placeholder="0" /></label>
      {documentPicker("credit", "¿Contra qué deuda?")}
      <button type="button" data-submit-credit disabled={busy} onClick={submitCredit} className={primary}><Heart aria-hidden="true" className="size-5" />Cruzar saldo a favor</button>
    </>)}

    {mode === "debt" && form("Registrar deuda inicial", <>
      <p className="text-sm text-[var(--vy-text-muted)]">Una deuda de antes de usar la app (por ejemplo, del cuaderno). Se cobra con abonos como cualquier otra.</p>
      <label htmlFor="debt-amount" className="grid gap-1 text-sm font-medium">Monto<AmountInput id="debt-amount" value={amount} onChange={value => { setAmount(value); setFormError([]); }} placeholder="0" /></label>
      <label htmlFor="debt-date" className="grid gap-1 text-sm font-medium">Vence el<input id="debt-date" type="date" min="2000-01-01" max="2100-12-31" value={date} onChange={event => { setDate(event.target.value); setFormError([]); }} className={field} /></label>
      <label htmlFor="debt-note" className="grid gap-1 text-sm font-medium">Nota (opcional)<input id="debt-note" maxLength={300} value={note} onChange={event => setNote(event.target.value)} className={field} /></label>
      <button type="button" data-submit-debt disabled={busy} onClick={submitDebt} className={primary}><FilePlus2 aria-hidden="true" className="size-5" />Registrar deuda inicial</button>
    </>)}

    {mode === "limit" && form("Cupo de fiado", <>
      <p className="text-sm text-[var(--vy-text-muted)]">Si una venta fiada lo supera, Vender avisa y pide confirmación. Déjalo vacío para no tener cupo.</p>
      <label htmlFor="limit-amount" className="grid gap-1 text-sm font-medium">Cupo<AmountInput id="limit-amount" value={limit} onChange={value => { setLimit(value); setFormError([]); }} placeholder="Sin cupo" /></label>
      <button type="button" data-submit-limit disabled={busy} onClick={() => void submitLimit()} className={primary}>Guardar cupo</button>
    </>)}

    {voidReceipt && form(`Anular abono de ${formatPesos(voidReceipt.amount)}`, <>
      <p className="text-sm text-[var(--vy-text-muted)]">No se borra: queda tachado con su motivo y la deuda vuelve a subir.</p>
      {reasonField("void-receipt", "Motivo de la anulación")}
      <button type="button" data-submit-void-receipt disabled={busy} onClick={() => submitVoidReceipt(voidReceipt.id)} className={danger}>Sí, anular el abono</button>
    </>)}
    {voidDebt && form(`Anular deuda inicial de ${formatPesos(voidDebt.amount)}`, <>
      <p className="text-sm text-[var(--vy-text-muted)]">No se borra. Si ya tenía abonos, ese dinero queda como saldo a favor del cliente.</p>
      {reasonField("void-debt", "Motivo de la anulación")}
      <button type="button" data-submit-void-debt disabled={busy} onClick={() => submitVoidDebt(voidDebt.id)} className={danger}>Sí, anular la deuda</button>
    </>)}
    {dueDebt && form("Cambiar vencimiento de la deuda inicial", <>
      <p className="text-sm text-[var(--vy-text-muted)]">Vence el {formatDay(dueDebt.dueDate)}. El cambio queda registrado con su motivo.</p>
      <label htmlFor="debt-due-new" className="grid gap-1 text-sm font-medium">Nueva fecha<input id="debt-due-new" type="date" min="2000-01-01" max="2100-12-31" value={date} onChange={event => { setDate(event.target.value); setFormError([]); }} className={field} /></label>
      {reasonField("debt-due", "Motivo del cambio")}
      <button type="button" data-submit-debt-due disabled={busy} onClick={() => submitDebtDue(dueDebt.id)} className={primary}><CalendarClock aria-hidden="true" className="size-5" />Cambiar vencimiento</button>
    </>)}

    {!mode && <div data-customer-actions className="grid gap-2 sm:grid-cols-2">
      <button type="button" data-open-receipt disabled={busy || debt <= ZERO} onClick={() => setMode("receipt")} className={`${primary} sm:col-span-2`}><Plus aria-hidden="true" className="size-5" />Registrar abono</button>
      {reminder && <a href={reminder} target="_blank" rel="noopener noreferrer" data-customer-whatsapp className={whatsapp}><MessageCircle aria-hidden="true" className="size-5" />Recordar por WhatsApp</a>}
      {credit > ZERO && debt > ZERO && <button type="button" data-open-credit disabled={busy} onClick={() => { setMode("credit"); setAmount(amountText(credit < debt ? credit : debt)); }} className={secondary}><Heart aria-hidden="true" className="size-4" />Cruzar saldo a favor</button>}
      <button type="button" data-open-debt disabled={busy || Boolean(customer.archivedAt)} onClick={() => setMode("debt")} className={secondary}><FilePlus2 aria-hidden="true" className="size-4" />Deuda inicial</button>
    </div>}

    {credit > ZERO && <p data-customer-credit className="rounded-2xl bg-[#F4F3FF] px-4 py-3 text-sm text-[#5925DC]">Saldo a favor: <strong>{formatPesos(credit)}</strong></p>}
    {data.creditReserved !== "0" && <p data-credit-reserved className="rounded-2xl bg-[var(--vy-surface-soft)] px-4 py-3 text-sm text-[#4A5A7D]">Anticipos de órdenes de servicio abiertas: <strong>{formatPesos(data.creditReserved)}</strong>. Se descuentan al entregar cada equipo.</p>}

    <section aria-labelledby="open-documents-title" className="space-y-2">
      <h3 id="open-documents-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Deudas abiertas</h3>
      {data.documents.length === 0 ? <p className="text-sm text-[var(--vy-text-muted)]">No tiene deudas abiertas.</p>
        : <ul className="space-y-2">{data.documents.map(d => <li key={docKey(d)} data-open-document={d.type} className="rounded-2xl border border-[var(--vy-border)] bg-white p-3 text-sm">
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words font-semibold text-[var(--vy-text)]">{documentLabel(d.type, d.id, notes, d.serviceCode)}</span>
            <strong className="shrink-0 text-[var(--vy-text)]">{formatPesos(d.balance)}</strong>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-[var(--vy-text-muted)]">Vence el {formatDay(d.dueDate)}
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONES[d.status]}`}>{d.status === "OVERDUE" ? `Vencido · ${d.daysOverdue} ${d.daysOverdue === 1 ? "día" : "días"}` : d.status === "DUE_SOON" ? (d.daysToDue === 0 ? "Vence hoy" : `Vence en ${d.daysToDue} ${d.daysToDue === 1 ? "día" : "días"}`) : "Al día"}</span></p>
          {!mode && <div className="mt-2 flex flex-wrap gap-2">
            {d.type === "SALE" ? <Link href={`/dashboard/ventas/historial?venta=${d.id}`} className={`${secondary} min-h-10 text-sm`}>Ver venta</Link> : <>
              <button type="button" disabled={busy} onClick={() => { setMode({ debtDue: d.id }); setDate(d.dueDate); }} className={`${secondary} min-h-10 text-sm`}><CalendarClock aria-hidden="true" className="size-4" />Cambiar vencimiento</button>
              <button type="button" disabled={busy} onClick={() => setMode({ voidDebt: d.id })} className={`${secondary} min-h-10 text-sm text-[#B42318]`}>Anular</button></>}
          </div>}
        </li>)}</ul>}
    </section>

    <section aria-labelledby="statement-title" className="space-y-2">
      <h3 id="statement-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Extracto</h3>
      {rows.length === 0 ? <p className="text-sm text-[var(--vy-text-muted)]">Sin movimientos de cartera.</p>
        : <ol aria-label="Extracto" className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)] bg-white">{rows.map(row => <li key={row.key} data-statement-row={row.kind} data-voided={row.voided || undefined} className="flex items-start gap-3 p-3 text-sm">
          <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-xl ${row.adds ? "bg-[#FEF3F2] text-[#B42318]" : "bg-[#ECFDF3] text-[#067647]"}`}>{row.adds ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}</span>
          <span className="min-w-0 flex-1"><span className={`block break-words font-semibold ${row.voided ? "text-[var(--vy-text-subtle)] line-through" : "text-[var(--vy-text)]"}`}>{row.label}</span>
            <span className="block text-xs text-[var(--vy-text-muted)]">{formatDay(bogotaToday(new Date(row.at)))}{row.detail ? ` · ${row.detail}` : ""}{row.voided ? " · anulado" : ""}</span></span>
          <span className="shrink-0 text-right"><span className={`block font-bold ${row.voided ? "text-[var(--vy-text-subtle)] line-through" : row.adds ? "text-[#B42318]" : "text-[#067647]"}`}>{row.adds ? "+ " : "− "}{formatPesos(row.amount)}</span>
            <span className="block text-xs text-[var(--vy-text-muted)]">Saldo {formatPesos(row.balance)}</span></span>
        </li>)}</ol>}
      <p data-statement-balance className="flex items-center justify-between rounded-2xl bg-[var(--vy-surface-soft)] px-4 py-3 font-bold"><span>Saldo</span><span>{formatPesos(data.debt)}</span></p>
    </section>

    {data.receipts.length > 0 && <section aria-labelledby="receipts-title" className="space-y-2">
      <h3 id="receipts-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Abonos</h3>
      <ul className="space-y-2">{data.receipts.map(r => <li key={r.id} data-receipt={r.id} data-voided={r.voided || undefined} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--vy-border)] bg-white p-3 text-sm">
        <span className="min-w-0"><span className={`block font-semibold ${r.voided ? "text-[var(--vy-text-subtle)] line-through" : "text-[var(--vy-text)]"}`}>{formatPesos(r.amount)} · {methodLabel(r.method, r.methodNote)}</span>
          <span className="block text-xs text-[var(--vy-text-muted)]">{formatDay(r.receivedOn)}{r.voided ? " · anulado" : ""}</span></span>
        {!r.voided && !mode && <button type="button" disabled={busy} onClick={() => setMode({ voidReceipt: r.id })} aria-label={`Anular abono de ${formatPesos(r.amount)} del ${formatDay(r.receivedOn)}`} className={`min-h-10 rounded-lg px-2 font-semibold text-[#B42318] hover:bg-[#FEF3F2] ${focus}`}>Anular</button>}
      </li>)}</ul>
    </section>}

    {!mode && <CustomerAnonymize customerId={customer.id} revision={revision} disabled={busy} onDone={() => { setMessage("Cliente anonimizado. Sus datos personales se borraron."); reload(); onChanged(); }} />}
  </section>;
}

function Notice({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return <div role="alert" className="space-y-2 rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-4 text-sm text-[#7A271A]">
    <p className="font-semibold text-[#B42318]">{title}</p><p>{detail}</p>
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>;
}
