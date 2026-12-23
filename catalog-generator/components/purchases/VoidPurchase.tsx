"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Ban } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { panelSelect } from "@/components/expenses/Sheet";
import { describePurchaseFailure, formatCop, fichaPath, parseVoidPreview, payablesUnavailable, reversalReasonError, voidCostNote, type PurchaseFailure, type VoidPreview } from "@/lib/purchases-ui.mjs";
import { dangerButton, secondaryButton } from "./PurchasesHeader";
import { PurchaseNotice, usePurchaseCommand } from "./shared";

export const costText = (value: string | null) => value === null ? "sin costo" : formatCop(value);

/**
 * «Anular compra» (F2c-5, docs/purchases-contract.md, 19): first what would happen, line by line, or why it cannot be; then the reason and
 * the confirmation. It is one operation: a double click or «Reintentar» never voids twice, and the server refuses it if the stock or the
 * cost moved since this preview.
 */
export default function VoidPurchase({ purchaseId, onVoided, onStale, onCancel }: { purchaseId: string; onVoided: () => void; onStale: () => void; onCancel: () => void }) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ preview: VoidPreview | null; error: PurchaseFailure | null; missing: boolean } | null>(null);
  const [reason, setReason] = useState(""), [problem, setProblem] = useState<string | null>(null);
  const command = usePurchaseCommand(), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/purchases/${purchaseId}/void-preview`).then(parseVoidPreview).then(
      preview => { if (!active) return; if (preview.status === "VOIDED") onStale(); else setState({ preview, error: null, missing: false }); },
      cause => { if (active) setState({ preview: null, error: describePurchaseFailure(cause), missing: payablesUnavailable(cause) }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onStale is a callback of the parent, not a reason to read again.
  }, [purchaseId, revision]);
  useEffect(() => { heading.current?.focus(); }, []);
  const reload = () => { command.clearFailure(); setState(null); setRevision(value => value + 1); };
  const busy = command.busy !== null, p = state?.preview ?? null;

  function submit() {
    if (!p) return;
    const wrong = reversalReasonError(reason); setProblem(wrong); if (wrong) return;
    void command.run({ action: "voidPurchase", resourceId: purchaseId, path: `/purchases/${purchaseId}/void`, method: "POST", body: { expectedVersion: p.version, expectedRevision: p.revision, reason: reason.trim() },
      withRequestId: true, label: "Anulando compra…" }, onVoided);
  }

  const phones = p?.lines.reduce((sum, line) => sum + line.units.length, 0) ?? 0;
  return <section aria-labelledby="void-title" data-void-purchase className="min-w-0 space-y-4 rounded-2xl border border-[#F3C6C1] bg-white p-4">
    <div className="flex items-start justify-between gap-2">
      <h4 id="void-title" ref={heading} tabIndex={-1} className="text-lg font-bold focus-visible:outline-none">Anular compra{p ? ` ${p.label}` : ""}</h4>
      <button type="button" disabled={busy} onClick={onCancel} className={secondaryButton}>Volver</button>
    </div>
    {!state && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Revisando si se puede anular…</p>}
    {state?.missing ? <div role="status" data-void-unavailable className="space-y-2 rounded-xl bg-[var(--vy-surface-soft)] p-4 text-sm"><p>Anular compras aún no está disponible en el servidor. Vuelve a intentarlo en unos minutos.</p><button type="button" onClick={reload} className={secondaryButton}>Volver a intentar</button></div>
      : state?.error && <PurchaseNotice failure={state.error} onRetry={reload} onReload={reload} />}

    {p && !p.canVoid && <div role="alert" data-void-blocked className="space-y-3 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]">
      <p className="text-base font-semibold">Esta compra no se puede anular</p>
      {p.activeReturns.length > 0 && <p data-void-returns>Tiene {p.activeReturns.length === 1 ? "una devolución" : "devoluciones"} al proveedor: {p.activeReturns.map(row => row.label).join(", ")}. Primero {p.activeReturns.length === 1 ? "reviértela" : "reviértelas"}, aquí en el detalle de la compra.</p>}
      {p.appliedPayments !== "0" && !p.activeReturns.length && <div className="space-y-1" data-void-payments><p>Ya le abonaste {formatCop(p.appliedPayments)}. Primero revierte esos abonos en la cuenta de {p.supplier.name}.</p>
        <Link href={`/dashboard/compras/debo?proveedor=${p.supplier.id}`} className="inline-flex min-h-11 items-center font-semibold text-[var(--vy-blue-700)] underline">Ir a la cuenta de {p.supplier.name}</Link></div>}
      {p.blockers.length > 0 && <div className="space-y-2">
        <p>Solo se anula mientras todo lo que entró siga en tus existencias:</p>
        <ul className="space-y-2">{p.blockers.map(b => <li key={b.itemId} data-void-blocker={b.itemId}><p className="break-words font-semibold">{b.message}</p>
          <Link href={fichaPath(b)} aria-label={`Abrir la ficha de ${b.itemName}`} className="inline-flex min-h-11 items-center font-semibold text-[var(--vy-blue-700)] underline">Abrir la ficha</Link></li>)}</ul>
        <p>En lugar de anular, ajusta el stock o edita el costo en la ficha del producto.</p></div>}
    </div>}

    {p?.canVoid && <form noValidate data-void-form className="min-w-0 space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
      <p className="text-sm text-[var(--vy-text-muted)]">Así queda tu inventario si la anulas:</p>
      <ul aria-label="Lo que cambia por producto" className="divide-y divide-[var(--vy-border)] rounded-xl border border-[var(--vy-border)]">{p.lines.map(line => <li key={line.itemId} data-void-line={line.itemId} className="space-y-1 p-3 text-sm">
        <p className="break-words font-semibold">{line.itemName}</p>
        <p data-void-stock>{line.quantity === 1 ? "Sale 1 unidad" : `Salen ${line.quantity} unidades`}: tienes {line.stockBefore}, te {line.stockAfter === 1 ? "queda" : "quedan"} {line.stockAfter}</p>
        <p data-void-cost className="flex flex-wrap items-center gap-2">Costo promedio: <span className="font-semibold">{costText(line.costBefore)}</span><ArrowRight aria-label="pasa a" className="size-4" /><span className="font-semibold">{costText(line.costAfter)}</span></p>
        {voidCostNote(line) && <p data-void-note className="text-[#7A2E0E]">{voidCostNote(line)}</p>}
      </li>)}</ul>
      <ul className="list-disc space-y-1 pl-5 text-sm" data-void-notices>
        {p.paidAmount !== "0" && <li>El pago de {formatCop(p.paidAmount)} de esta compra deja de contar.</li>}
        {p.creditAmount !== "0" && <li>Dejas de deberle {formatCop(p.creditAmount)} a {p.supplier.name}.</li>}
        <li>La compra no se borra: queda marcada como «Anulada», con su motivo. No se puede deshacer.</li>
      </ul>
      {phones > 0 && <p data-void-imei className="text-sm">{phones === 1 ? "El equipo se da de baja. Si lo compras de nuevo, registra su IMEI otra vez: entra como un equipo nuevo." : `Los ${phones} equipos se dan de baja. Si los compras de nuevo, registra sus IMEI otra vez: entran como equipos nuevos.`}</p>}
      <label htmlFor="void-reason" className="grid gap-1 text-sm font-medium">Motivo (obligatorio)
        <textarea id="void-reason" rows={2} maxLength={300} disabled={busy} value={reason} onChange={e => { setReason(e.target.value); setProblem(null); }} aria-invalid={problem ? true : undefined} aria-describedby={problem ? "void-reason-error" : undefined} className={`${panelSelect} py-2`} placeholder="Ej.: la registré dos veces" /></label>
      {problem && <p id="void-reason-error" role="alert" className="text-sm text-[#B42318]">{problem}</p>}
      <button type="submit" data-submit-void disabled={busy} className={dangerButton}><Ban aria-hidden="true" className="size-5" />Sí, anular la compra</button>
    </form>}
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
    {command.failure && <PurchaseNotice failure={command.failure} busy={busy} onRetry={() => void command.retry()} onReload={reload} onDismiss={command.clearFailure} />}
  </section>;
}
