"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, PackageMinus, Undo2 } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, focusRing as focus, panelSelect } from "@/components/expenses/Sheet";
import { Input } from "@/components/ui/Input";
import { bogotaToday, describePurchaseFailure, formatCop, formatDay, parseSupplierList, payablesUnavailable, PAYMENT_LABELS, PAYMENT_METHODS, reversalReasonError, type PurchaseFailure, type ReturnRow, type Supplier } from "@/lib/purchases-ui.mjs";
import { buildReturn, emptyReturnForm, fichaPath, parseItemReturnOptions, parsePurchaseReturnOptions, parseReturnPreview, parseSupplierReturn, returnCostNote, SETTLEMENTS, settlementLabel, settlementText,
  type ReturnableRow, type ReturnForm as Form, type ReturnPreview, type ReturnSource, type SupplierReturn } from "@/lib/supplier-returns-ui.mjs";
import { dangerButton, primaryButton, secondaryButton } from "./PurchasesHeader";
import { PurchaseNotice, usePurchaseCommand } from "./shared";
import { costText } from "./VoidPurchase";

const methodText = (r: Pick<SupplierReturn, "refundMethod" | "refundMethodNote">) => `${PAYMENT_LABELS[r.refundMethod as keyof typeof PAYMENT_LABELS] ?? r.refundMethod}${r.refundMethodNote ? ` (${r.refundMethodNote})` : ""}`;
const units = (n: number) => `${n} ${n === 1 ? "unidad" : "unidades"}`;
type Options = { supplier: { id: string; name: string } | null; since: string | null; rows: ReturnableRow[]; sources: ReturnSource[] | null };

/**
 * «Devolver al proveedor» (F2c-7, docs/purchases-contract.md, 23): from a purchase (`purchaseId`) or from what is already at the supplier
 * (`itemId`). The owner chooses what goes back and how it is settled, and sees how the stock, the cost and the debt end before confirming.
 * It is one operation: a double click or «Reintentar» never returns twice, and the server refuses it if something moved since the preview.
 */
export function ReturnGoods({ purchaseId, itemId, onDone, onCancel }: { purchaseId?: string; itemId?: string; onDone: (text: string) => void; onCancel?: () => void }) {
  const [today] = useState(() => bogotaToday());
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ options: Options | null; error: PurchaseFailure | null; missing: boolean } | null>(null);
  const [form, setForm] = useState<Form>(() => emptyReturnForm(today));
  const [sourceKey, setSourceKey] = useState(""), [supplierId, setSupplierId] = useState("");
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const command = usePurchaseCommand(), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    const query = purchaseId ? `purchaseId=${purchaseId}` : `itemId=${itemId}`;
    apiRequest<unknown>(`/supplier-returns/options?${query}`).then(value => {
      if (purchaseId) { const o = parsePurchaseReturnOptions(value); return { supplier: o.supplier, since: o.purchase.purchasedOn, rows: o.rows, sources: null } satisfies Options; }
      const o = parseItemReturnOptions(value); if (active) { setSourceKey(o.sources[0]?.key ?? ""); setSupplierId(current => current || (o.lastSupplier?.id ?? "")); }
      return { supplier: null, since: null, rows: [], sources: o.sources } satisfies Options;
    }).then(options => { if (active) setState({ options, error: null, missing: false }); },
      cause => { if (active) setState({ options: null, error: describePurchaseFailure(cause), missing: payablesUnavailable(cause) }); });
    return () => { active = false; };
  }, [purchaseId, itemId, revision]);
  useEffect(() => {
    if (!itemId) return;
    let active = true;
    apiRequest<unknown>("/suppliers").then(parseSupplierList).then(page => { if (active) setSuppliers(page.items); }, () => { if (active) setSuppliers([]); });
    return () => { active = false; };
  }, [itemId]);

  const options = state?.options ?? null, chosen = options?.sources?.find(row => row.key === sourceKey) ?? null;
  const rows = useMemo(() => options?.sources ? (chosen ? [chosen.row] : []) : options?.rows ?? [], [options, chosen]);
  const from = purchaseId ?? chosen?.purchaseId ?? null;
  const checked = useMemo(() => buildReturn(from ? { purchaseId: from } : { supplierId }, rows, form, { today, since: options?.since ?? null }), [from, supplierId, rows, form, today, options]);

  // The preview follows what is chosen; one that is not of the current choice is never shown nor confirmed.
  const askKey = checked.ask ? JSON.stringify(checked.ask) : "";
  const [shown, setShown] = useState<{ key: string; preview: ReturnPreview | null; error: PurchaseFailure | null } | null>(null);
  useEffect(() => {
    if (!askKey) return;
    let active = true;
    const timer = setTimeout(() => {
      apiRequest<unknown>("/supplier-returns/preview", { method: "POST", body: askKey }).then(parseReturnPreview).then(
        preview => { if (active) setShown({ key: askKey, preview, error: null }); }, cause => { if (active) setShown({ key: askKey, preview: null, error: describePurchaseFailure(cause) }); });
    }, 450);
    return () => { active = false; clearTimeout(timer); };
  }, [askKey, revision]);
  const now = askKey && shown?.key === askKey ? shown : null, preview = now?.preview ?? null, busy = command.busy !== null;

  const set = (patch: Partial<Form>) => { setForm(current => ({ ...current, ...patch })); setErrors([]); if (command.failure) command.clearFailure(); };
  const type = (id: string, patch: { available?: string; atSupplier?: string }) => set({ quantities: { ...form.quantities, [id]: { ...form.quantities[id], ...patch } } });
  const reload = () => { command.clearFailure(); setShown(null); setRevision(value => value + 1); };
  function submit() {
    setErrors(checked.errors);
    if (!checked.body || !preview) return;
    void command.run({ action: "supplierReturn", resourceId: from ?? supplierId, path: "/supplier-returns", method: "POST", body: { ...checked.body, expectedRevision: preview.revision }, withRequestId: true, label: "Registrando devolución…" },
      reply => { const saved = parseSupplierReturn(reply); onDone(`Devolución ${saved.label} registrada. ${settlementText(saved, saved.supplier.name)}`); });
  }

  const nothing = options && !options.sources && rows.every(row => row.kind === "UNIT" ? !row.units.some(unit => unit.returnable) : row.available + row.atSupplier === 0);
  return <section aria-labelledby="return-title" data-return-goods className="min-w-0 space-y-4 rounded-2xl border border-[var(--vy-border)] bg-white p-4">
    <div className="flex items-start justify-between gap-2">
      <h4 id="return-title" ref={heading} tabIndex={-1} className="text-lg font-bold focus-visible:outline-none">Devolver al proveedor</h4>
      {onCancel && <button type="button" disabled={busy} onClick={onCancel} className={secondaryButton}>Volver</button>}
    </div>
    {!state && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Revisando qué se puede devolver…</p>}
    {state?.missing ? <div role="status" data-return-unavailable className="space-y-2 rounded-xl bg-[var(--vy-surface-soft)] p-4 text-sm"><p>Devolver al proveedor aún no está disponible en el servidor. Vuelve a intentarlo en unos minutos.</p><button type="button" onClick={reload} className={secondaryButton}>Volver a intentar</button></div>
      : state?.error && <PurchaseNotice failure={state.error} onRetry={reload} onReload={reload} />}

    {nothing && <p data-return-nothing className="rounded-xl bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]">No queda nada por devolver de esta compra: solo se devuelve lo que está disponible o donde el proveedor.{rows.some(row => row.damaged > 0) ? " Lo averiado se envía primero al proveedor, desde su ficha en Inventario." : ""}</p>}
    {options && !nothing && <form noValidate data-return-form className="min-w-0 space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
      <fieldset disabled={busy} className="min-w-0 space-y-4"><legend className="sr-only">Datos de la devolución</legend>
        {options.sources && options.sources.length > 1 && <label htmlFor="return-source" className="grid min-w-0 gap-1 text-sm font-medium">¿Con qué compra entró?
          <select id="return-source" value={sourceKey} onChange={e => { setSourceKey(e.target.value); set({ quantities: {}, units: [] }); }} className={panelSelect}>{options.sources.map(row => <option key={row.key || "none"} value={row.key}>{row.label}</option>)}</select></label>}
        {options.sources && !from && <label htmlFor="return-supplier" className="grid min-w-0 gap-1 text-sm font-medium">Proveedor
          <select id="return-supplier" value={supplierId} onChange={e => { setSupplierId(e.target.value); set({}); }} className={panelSelect}><option value="">{suppliers ? "Elige el proveedor" : "Cargando proveedores…"}</option>{(suppliers ?? []).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          {suppliers?.length === 0 && <span className="font-normal text-[var(--vy-text-muted)]">Aún no tienes proveedores. <Link href="/dashboard/compras/proveedores" className="font-semibold text-[var(--vy-blue-600)] underline">Crea el primero</Link>.</span>}</label>}

        <ul aria-label="Qué devuelves" className="divide-y divide-[var(--vy-border)] rounded-xl border border-[var(--vy-border)]">{rows.map(row => <li key={row.itemId} data-return-row={row.itemId} className="min-w-0 space-y-2 p-3 text-sm">
          <p className="break-words font-semibold">{row.itemName}{row.unitCost && row.kind === "QUANTITY" ? <span className="font-normal text-[var(--vy-text-muted)]"> · {formatCop(row.unitCost)} c/u</span> : null}</p>
          {row.returned > 0 && <p className="text-[var(--vy-text-muted)]">Ya devolviste {row.returned}; {row.left === 1 ? "queda" : "quedan"} {row.left} de esta compra.</p>}
          {row.kind === "UNIT" ? <ul aria-label={`Equipos de ${row.itemName}`} className="grid gap-2">{row.units.map(unit => <li key={unit.unitId}><label data-return-unit={unit.imei1} className={`flex min-h-11 items-center gap-3 rounded-xl border border-[var(--vy-border)] px-3 ${unit.returnable ? "" : "opacity-60"}`}>
              <input type="checkbox" disabled={!unit.returnable} checked={form.units.includes(unit.unitId)} onChange={e => set({ units: e.target.checked ? [...form.units, unit.unitId] : form.units.filter(id => id !== unit.unitId) })} className="size-5 shrink-0 accent-[var(--vy-blue-600)]" />
              <span className="min-w-0"><span className="block break-all font-mono font-semibold">{unit.imei1}</span><span className="block text-xs text-[var(--vy-text-muted)]">{unit.returnable ? (unit.status === "AT_SUPPLIER" ? "Donde el proveedor" : "Disponible") : unit.status === "WRITTEN_OFF" ? "Dado de baja o ya devuelto" : unit.status === "DAMAGED" ? "Averiado: envíalo primero al proveedor" : "Vendido o apartado"}{unit.cost ? ` · ${formatCop(unit.cost)}` : ""}</span></span></label></li>)}</ul>
            : row.available + row.atSupplier === 0 ? <p className="text-[var(--vy-text-muted)]">{row.left === 0 ? "Ya se devolvió todo." : "No te quedan unidades disponibles ni donde el proveedor."}{row.damaged > 0 && row.left > 0 ? " Lo averiado se envía primero al proveedor, desde su ficha." : ""}</p>
            : <div className="flex flex-wrap gap-3">
              {row.available > 0 && <label htmlFor={`return-available-${row.itemId}`} className="grid min-w-[9rem] flex-1 gap-1 font-medium">De las disponibles ({row.available})
                <Input id={`return-available-${row.itemId}`} data-return-available inputMode="numeric" maxLength={6} autoComplete="off" placeholder="0" value={form.quantities[row.itemId]?.available ?? ""} onChange={e => type(row.itemId, { available: e.target.value })} /></label>}
              {row.atSupplier > 0 && <label htmlFor={`return-away-${row.itemId}`} className="grid min-w-[9rem] flex-1 gap-1 font-medium">Donde el proveedor ({row.atSupplier})
                <Input id={`return-away-${row.itemId}`} data-return-away inputMode="numeric" maxLength={6} autoComplete="off" placeholder="0" value={form.quantities[row.itemId]?.atSupplier ?? ""} onChange={e => type(row.itemId, { atSupplier: e.target.value })} /></label>}
            </div>}
        </li>)}</ul>

        <fieldset className="space-y-2"><legend className="mb-1 text-sm font-semibold">¿Cómo te lo reconoce?</legend>
          {SETTLEMENTS.map(option => <label key={option.id} className={`flex min-h-11 items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold ${form.settlement === option.id ? "border-[var(--vy-blue-600)] bg-[#EEF3FF]" : "border-[var(--vy-border)] bg-white"}`}>
            <input type="radio" name="return-settlement" value={option.id} checked={form.settlement === option.id} onChange={() => set({ settlement: option.id })} className="size-4 shrink-0 accent-[var(--vy-blue-600)]" /><span>{option.label} <span className="font-normal text-[var(--vy-text-muted)]">· {option.detail}</span></span></label>)}
        </fieldset>
        {form.settlement === "REFUND" && <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor="return-method" className="grid min-w-0 gap-1 text-sm font-medium">¿Cómo te lo devolvió?
            <select id="return-method" value={form.method} onChange={e => set({ method: e.target.value as Form["method"] })} className={panelSelect}>{PAYMENT_METHODS.map(m => <option key={m} value={m}>{PAYMENT_LABELS[m]}</option>)}</select></label>
          <label htmlFor="return-reference" className="grid min-w-0 gap-1 text-sm font-medium">Referencia (opcional)<Input id="return-reference" maxLength={100} autoComplete="off" value={form.reference} onChange={e => set({ reference: e.target.value })} /></label>
          {form.method === "OTHER" && <label htmlFor="return-method-note" className="grid gap-1 text-sm font-medium sm:col-span-2">¿Qué medio?<Input id="return-method-note" maxLength={80} value={form.methodNote} onChange={e => set({ methodNote: e.target.value })} /></label>}
        </div>}
        <label className="flex min-h-11 items-center gap-3 text-sm font-medium"><input type="checkbox" data-return-other checked={form.otherAmount} onChange={e => set({ otherAmount: e.target.checked, amount: "" })} className="size-5 shrink-0 accent-[var(--vy-blue-600)]" />Me reconoció menos de lo que me costó</label>
        {form.otherAmount && <label htmlFor="return-amount" className="grid gap-1 text-sm font-medium">¿Cuánto te reconoció?<AmountInput id="return-amount" value={form.amount} onChange={value => set({ amount: value })} placeholder="0" /><span className="font-normal text-[var(--vy-text-muted)]">Lo que falta cuenta como pérdida en tu utilidad del día de la devolución.</span></label>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <label htmlFor="return-reason" className="grid min-w-0 gap-1 text-sm font-medium">Motivo (obligatorio)<Input id="return-reason" maxLength={300} value={form.reason} onChange={e => set({ reason: e.target.value })} placeholder="Ej.: llegó defectuoso" /></label>
          <label htmlFor="return-date" className="grid min-w-0 gap-1 text-sm font-medium">Fecha<Input id="return-date" type="date" min={options.since ?? undefined} max={today} value={form.returnedOn} onChange={e => set({ returnedOn: e.target.value })} /></label>
        </div>
      </fieldset>

      {askKey && !now && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Calculando cómo queda…</p>}
      {now?.error && <PurchaseNotice failure={now.error} onRetry={reload} onReload={reload} />}
      {preview && <div data-return-preview className="space-y-3 rounded-xl bg-[var(--vy-surface-soft)] p-4 text-sm">
        <p className="flex flex-wrap items-baseline justify-between gap-2"><span className="font-semibold">Vale lo que devuelves</span><span data-return-value className="text-2xl font-bold">{formatCop(preview.value)}</span></p>
        <ul className="space-y-2">{preview.lines.map(line => <li key={line.itemId} data-return-line={line.itemId} className="space-y-0.5">
          <p className="break-words font-semibold">{line.itemName}</p><p data-return-stock>{line.quantity === 1 ? "Sale 1 unidad" : `Salen ${line.quantity} unidades`}: tienes {line.stockBefore}, te {line.stockAfter === 1 ? "queda" : "quedan"} {line.stockAfter}</p>
          <p data-return-cost className="flex flex-wrap items-center gap-2">Costo promedio: <span className="font-semibold">{costText(line.costBefore)}</span><ArrowRight aria-label="pasa a" className="size-4" /><span className="font-semibold">{costText(line.costAfter)}</span></p>
          {returnCostNote(line) && <p data-return-note className="text-[#7A2E0E]">{returnCostNote(line)}</p>}</li>)}</ul>
        <p data-return-money className="border-t border-[var(--vy-border)] pt-3 font-semibold">{settlementText({ settlement: form.settlement, amount: preview.amount, toCredit: preview.toCredit, documents: preview.documents }, preview.supplierName)}</p>
        {form.settlement === "CREDIT" && preview.debtBefore !== preview.debtAfter && <p data-return-debt>Le debías {formatCop(preview.debtBefore)}; le {preview.debtAfter === "0" ? "quedas al día" : `quedas debiendo ${formatCop(preview.debtAfter)}`}.</p>}
      </div>}
      {errors.length > 0 && <ul role="alert" data-return-errors className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      <button type="submit" data-submit-return disabled={busy || Boolean(askKey && !preview)} className={`${primaryButton} w-full`}><PackageMinus aria-hidden="true" className="size-5" />Registrar devolución{preview ? ` por ${formatCop(preview.amount)}` : ""}</button>
    </form>}
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
    {command.failure && <PurchaseNotice failure={command.failure} busy={busy} onRetry={() => void command.retry()} onReload={reload} onDismiss={command.clearFailure} />}
  </section>;
}

/** The returns of a purchase or of a supplier; each one opens its detail and, while it is in force, «Revertir devolución». */
export function ReturnList({ returns, onChanged }: { returns: ReturnRow[]; onChanged: (text: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!returns.length) return null;
  return <section aria-labelledby="returns-title" data-return-list className="min-w-0 space-y-2">
    <h4 id="returns-title" className="font-semibold">Devoluciones al proveedor</h4>
    <ul className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)]">{returns.map(row => <li key={row.id} data-return={row.label} className="min-w-0 text-sm">
      <button type="button" aria-expanded={open === row.id} onClick={() => setOpen(current => current === row.id ? null : row.id)} className={`flex min-h-12 w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left ${focus}`}>
        <span className="min-w-0"><span className="font-semibold text-[var(--vy-blue-700)]">{row.label}</span> <span className="text-[var(--vy-text-muted)]">· {formatDay(row.returnedOn)} · {settlementLabel(row.settlement)}</span>{row.status === "REVERSED" && <span className="ml-2 rounded-full bg-[#FDECEA] px-2 py-0.5 text-xs font-semibold text-[#B42318]">Revertida</span>}</span>
        <span className="flex items-center gap-2"><span className={`font-semibold ${row.status === "REVERSED" ? "text-[var(--vy-text-subtle)] line-through" : ""}`}>{formatCop(row.amount)}</span><ChevronDown aria-hidden="true" className={`size-4 transition ${open === row.id ? "rotate-180" : ""}`} /></span></button>
      {open === row.id && <ReturnDetail id={row.id} onChanged={onChanged} />}
    </li>)}</ul>
  </section>;
}

function ReturnDetail({ id, onChanged }: { id: string; onChanged: (text: string) => void }) {
  const [revision, setRevision] = useState(0), [reversing, setReversing] = useState(false), [reason, setReason] = useState(""), [problem, setProblem] = useState<string | null>(null);
  const [state, setState] = useState<{ detail: SupplierReturn | null; error: PurchaseFailure | null } | null>(null);
  const command = usePurchaseCommand();
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/supplier-returns/${id}`).then(parseSupplierReturn).then(detail => { if (active) setState({ detail, error: null }); }, cause => { if (active) setState({ detail: null, error: describePurchaseFailure(cause) }); });
    return () => { active = false; };
  }, [id, revision]);
  const reload = () => { command.clearFailure(); setRevision(value => value + 1); };
  if (!state) return <p role="status" className="px-3 pb-3 text-[var(--vy-text-muted)]">Cargando la devolución…</p>;
  const r = state.detail;
  if (!r) return <div className="px-3 pb-3"><PurchaseNotice failure={state.error!} onRetry={reload} onReload={reload} /></div>;
  const busy = command.busy !== null;
  function reverse() {
    const wrong = reversalReasonError(reason); setProblem(wrong); if (wrong || !r) return;
    void command.run({ action: "supplierReturnReversal", resourceId: r.id, path: `/supplier-returns/${r.id}/reverse`, method: "POST", body: { expectedVersion: r.version, reason: reason.trim() }, withRequestId: true, label: "Revirtiendo devolución…" },
      () => { setReversing(false); reload(); onChanged(`Devolución ${r.label} revertida: todo vuelve a tus existencias.`); });
  }
  return <div data-return-detail={r.label} className="min-w-0 space-y-3 border-t border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-3">
    <p className="break-words"><span className="font-semibold">Motivo:</span> {r.reason}{r.purchase ? <> · <Link href={`/dashboard/compras?compra=${r.purchase.id}`} className="font-semibold text-[var(--vy-blue-600)] underline">{r.purchase.label}</Link></> : ""}</p>
    <ul className="space-y-1">{r.lines.map(line => <li key={line.itemId} className="break-words">{line.productId ? <Link href={fichaPath({ productId: line.productId, itemId: line.itemId, part: line.part })} className="font-semibold text-[var(--vy-blue-700)] underline">{line.itemName}</Link> : <span className="font-semibold">{line.itemName}</span>}: {units(line.quantity)} por {formatCop(line.value)}
      {line.atSupplier > 0 ? ` (${line.atSupplier} donde el proveedor)` : ""} · costo {costText(line.costBefore)} → {costText(line.costAfter)}{line.units.length > 0 && <span className="block break-all font-mono text-xs text-[var(--vy-text-muted)]">{line.units.map(unit => unit.imei1).join(", ")}</span>}</li>)}</ul>
    {r.amount !== r.value && <p>Valía {formatCop(r.value)} y el proveedor reconoció {formatCop(r.amount)}.</p>}
    <p data-return-settled>{r.settlement === "REFUND" ? `Te devolvió ${formatCop(r.amount)}${r.refundMethod ? ` · ${methodText(r)}` : ""}${r.refundReference ? ` · ${r.refundReference}` : ""}.` : settlementText(r, r.supplier.name)}</p>
    {r.status === "REVERSED" && <p data-return-reversed className="break-words text-[#B42318]">Revertida{r.reversedOn ? ` el ${formatDay(r.reversedOn)}` : ""}: {r.reversalReason}</p>}
    {r.status === "REGISTERED" && !reversing && <button type="button" data-open-reversal onClick={() => setReversing(true)} className={`${secondaryButton} text-[#B42318] max-sm:w-full`}><Undo2 aria-hidden="true" className="size-5" />Revertir devolución</button>}
    {reversing && <form noValidate data-reversal-form onSubmit={event => { event.preventDefault(); reverse(); }} className="space-y-3 rounded-xl border border-[#F3C6C1] bg-white p-3">
      <p>Todo vuelve a tus existencias, donde estaba{r.settlement === "CREDIT" ? ", y se deshace el crédito con el proveedor" : ", y el reembolso deja de contar"}. No se borra: queda con su motivo. Solo se puede hacer una vez.</p>
      <label htmlFor={`return-reversal-${r.id}`} className="grid gap-1 font-medium">Motivo (obligatorio)<Input id={`return-reversal-${r.id}`} data-reversal-reason maxLength={300} disabled={busy} value={reason} onChange={e => { setReason(e.target.value); setProblem(null); }} placeholder="Ej.: era otro producto" /></label>
      {problem && <p role="alert" className="text-[#B42318]">{problem}</p>}
      <div className="flex flex-wrap gap-2"><button type="submit" data-submit-return-reversal disabled={busy} className={dangerButton}><Undo2 aria-hidden="true" className="size-5" />Sí, revertir</button><button type="button" disabled={busy} onClick={() => setReversing(false)} className={secondaryButton}>Volver</button></div>
    </form>}
    {command.busy && <p role="status" className="font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
    {command.failure && <PurchaseNotice failure={command.failure} busy={busy} onRetry={() => void command.retry()} onReload={reload} onDismiss={command.clearFailure}>
      {command.failure.code === "RETURN_CREDIT_USED" && <Link href={`/dashboard/compras/debo?proveedor=${r.supplier.id}`} className="inline-flex min-h-11 items-center font-semibold underline">Ir a la cuenta de {r.supplier.name}</Link>}</PurchaseNotice>}
  </div>;
}
