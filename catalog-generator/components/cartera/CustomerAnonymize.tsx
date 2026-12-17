"use client";

import { useEffect, useState } from "react";
import { ShieldOff } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { focus } from "@/components/sell/CustomerField";
import { formatPesos } from "@/lib/pos-ui.mjs";

/** F4-1: las dos últimas no vienen en una API anterior. */
type Preview = { anonymizedAt: string | null; debt: string; credit: string; pendingOrderBalance: string; openOrders: number; openSales: number; blockers: string[]; canAnonymize: boolean;
  openServiceOrders?: number; activeServiceWarranties?: { orderId: string; number: number; endsOn: string }[] };
const CONFIRMATION = "ANONIMIZAR";
const secondary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#A9B5CC] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:text-[var(--vy-text-subtle)] ${focus}`;
const danger = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[#B42318] px-4 font-semibold text-white hover:bg-[#912018] disabled:bg-[#A9B5CC] ${focus}`;
const field = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;

function parsePreview(value: unknown): Preview {
  const p = (value as { preview?: Preview } | null)?.preview;
  if (!p || typeof p.debt !== "string" || !Array.isArray(p.blockers)) throw new Error("Respuesta inesperada");
  return p;
}
const orderNumber = (n: number) => `OS-${String(n).padStart(4, "0")}`;
const dayOf = (iso: string) => iso.split("-").reverse().join("/"); // día calendario, sin husos
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * «Anonimizar cliente» (S-3) en la ficha de Cartera. Lee GET /customers/:id/anonymization; si la API todavía no lo tiene (404 de
 * una API anterior) la sección no aparece. Con saldo (debe, a favor o por cobrar de pedidos) o documentos abiertos, el botón queda
 * deshabilitado con el motivo y el saldo a la vista. Confirmar exige escribir ANONIMIZAR; es irreversible y no se puede editar después.
 */
export default function CustomerAnonymize({ customerId, revision, disabled, onDone }: { customerId: string; revision: number; disabled: boolean; onDone: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadKey, setLoadKey] = useState(0);

  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/customers/${customerId}/anonymization`).then(parsePreview).then(
      value => { if (active) { setPreview(value); setHidden(false); } },
      () => { if (active) { setPreview(null); setHidden(true); } }); // 404 (API anterior a S-3) u otro fallo: la sección no se muestra.
    return () => { active = false; };
  }, [customerId, revision, loadKey]);

  if (hidden || !preview) return null;
  if (preview.anonymizedAt) return <section aria-labelledby="anonymize-title" data-customer-anonymized className="space-y-1 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-4 text-sm text-[var(--vy-text-muted)]">
    <h3 id="anonymize-title" className="font-bold text-[var(--vy-text)]">Cliente anonimizado</h3>
    <p>Sus datos personales se borraron y ya no se pueden editar ni recuperar. Las cifras y fechas de sus ventas se conservan. Si vuelve a comprar, será un cliente nuevo.</p>
  </section>;

  const hasBalance = preview.blockers.includes("CUSTOMER_HAS_BALANCE"), hasOpen = preview.blockers.includes("CUSTOMER_HAS_OPEN_DOCUMENTS");
  const warranties = preview.activeServiceWarranties ?? [];
  const balanceRows = [
    ["Te debe", preview.debt], ["Saldo a favor", preview.credit], ["Por cobrar de pedidos", preview.pendingOrderBalance],
  ].filter(([, value]) => BigInt(value) !== BigInt(0));

  async function submit() {
    if (busy || typed !== CONFIRMATION) return;
    setBusy(true); setError("");
    try {
      await apiRequest(`/customers/${customerId}/anonymize`, { method: "POST", body: JSON.stringify({ confirmation: typed }) });
      setOpen(false); setTyped(""); setBusy(false); setLoadKey(k => k + 1); onDone();
    } catch (cause) {
      setBusy(false);
      if (cause instanceof ApiError && (cause.code === "CUSTOMER_HAS_BALANCE" || cause.code === "CUSTOMER_HAS_OPEN_DOCUMENTS")) { setOpen(false); setTyped(""); setLoadKey(k => k + 1); }
      setError(cause instanceof Error ? cause.message : "No se pudo anonimizar el cliente. Puedes reintentar.");
    }
  }

  return <section aria-labelledby="anonymize-title" data-customer-anonymize={preview.canAnonymize ? "ready" : "blocked"} className="space-y-3 rounded-2xl border border-[#F4C7C2] bg-white p-4 text-sm">
    <h3 id="anonymize-title" className="font-bold text-[var(--vy-text)]">Anonimizar cliente</h3>
    <p className="text-[var(--vy-text-muted)]">Borra para siempre su nombre, teléfono, correo, dirección y notas, también en sus ventas, pedidos, abonos, garantías y órdenes de servicio: de los equipos que trajo a reparar se borran también las fotos, la contraseña, la falla, el diagnóstico, las notas, el IMEI y el serial. Se conservan importes, fechas, cantidades y estados. No se puede deshacer ni editar después; si vuelve a comprar, será un cliente nuevo.</p>
    {!preview.canAnonymize && <div role="status" data-anonymize-blocked className="space-y-2 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-[#7A2E0E]">
      {hasBalance && <><p className="font-semibold">No se puede anonimizar: tiene saldo en Cartera. Déjalo en cero (cobrado, devuelto o anulado) primero.</p>
        <dl className="space-y-1">{balanceRows.map(([label, value]) => <div key={label} data-anonymize-balance={label} className="flex flex-wrap justify-between gap-x-4"><dt>{label}</dt><dd className="font-semibold">{formatPesos(value)}</dd></div>)}</dl></>}
      {hasOpen && <p className="font-semibold">No se puede anonimizar: tiene {[preview.openOrders ? plural(preview.openOrders, "pedido sin terminar", "pedidos sin terminar") : "", preview.openSales ? plural(preview.openSales, "venta sin terminar", "ventas sin terminar") : "", preview.openServiceOrders ? plural(preview.openServiceOrders, "orden de servicio sin terminar", "órdenes de servicio sin terminar") : ""].filter(Boolean).join(" y ")}. Entrégalos, cancélalos o resuélvelos primero.</p>}
    </div>}
    {warranties.length > 0 && <div role="status" data-anonymize-warranties className="space-y-1 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-[#7A2E0E]">
      <p className="font-semibold">Tiene {plural(warranties.length, "reparación en garantía", "reparaciones en garantía")}. También se borran el IMEI y el serial de los equipos que trajo a reparar: después no podrás comprobar la garantía con ellos.</p>
      <ul>{warranties.map(w => <li key={w.orderId}>{orderNumber(w.number)}, hasta el {dayOf(w.endsOn)}</li>)}</ul>
    </div>}
    {error && <p role="alert" className="text-[#B42318]">{error}</p>}
    {!open ? <button type="button" data-open-anonymize disabled={disabled || busy || !preview.canAnonymize} onClick={() => { setOpen(true); setTyped(""); setError(""); }} className={`${secondary} w-full`}><ShieldOff aria-hidden="true" className="size-4" />Anonimizar cliente</button>
      : <div data-anonymize-confirm className="space-y-3">
        <p className="font-semibold text-[#B42318]">Esta acción es irreversible.</p>
        <label htmlFor="anonymize-confirmation" className="grid gap-1 font-medium">Escribe {CONFIRMATION} para confirmar
          <input id="anonymize-confirmation" autoComplete="off" disabled={busy} value={typed} onChange={event => setTyped(event.target.value)} className={field} /></label>
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" disabled={busy} onClick={() => { setOpen(false); setTyped(""); }} className={`${secondary} text-[var(--vy-text)]`}>Cancelar</button>
          <button type="button" data-submit-anonymize disabled={busy || typed !== CONFIRMATION} onClick={() => void submit()} className={danger}>{busy ? "Anonimizando…" : "Sí, anonimizar"}</button>
        </div>
      </div>}
  </section>;
}
