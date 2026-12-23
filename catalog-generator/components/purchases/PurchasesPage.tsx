"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Ban, ClipboardList, PackageMinus } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { focusRing as focus, panelSelect, Sheet } from "@/components/expenses/Sheet";
import { Input } from "@/components/ui/Input";
import { bogotaToday, describePurchaseFailure, fichaPath, formatCop, formatDay, PAYMENT_LABELS, parsePurchaseDetail, parsePurchaseList, parseSupplierList, periodRange,
  type Period, type PurchaseDetail, type PurchaseFailure, type PurchaseRow, type Supplier } from "@/lib/purchases-ui.mjs";
import PurchasesHeader, { NewPurchaseLink, card, secondaryButton } from "./PurchasesHeader";
import { InactivePill, PurchaseNotice } from "./shared";
import { ReturnGoods, ReturnList } from "./SupplierReturns";
import VoidPurchase, { costText } from "./VoidPurchase";

const PERIODS: [Period, string][] = [["all", "Todas"], ["today", "Hoy"], ["month", "Este mes"], ["range", "Rango"]];

/** Compras (F2c-3): the list with filters by supplier, dates and, from F2c-5, voided ones, and the detail of a purchase (?compra=<id>). */
export default function PurchasesPage() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const selectedId = params.get("compra");
  const [today] = useState(() => bogotaToday());
  const [supplierId, setSupplierId] = useState(() => params.get("proveedor") ?? "");
  const [period, setPeriod] = useState<Period>("all");
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [voided, setVoided] = useState(false);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/suppliers?status=all").then(parseSupplierList).then(page => { if (active) setSuppliers(page.items); }, () => undefined);
    return () => { active = false; };
  }, []);

  const range = periodRange(period, today, from, to);
  const query = range ? new URLSearchParams({ ...(supplierId ? { supplierId } : {}), ...(voided ? { status: "VOIDED" } : {}), ...range }).toString() : null;
  const key = `${query}:${revision}`;
  const [list, setList] = useState<{ key: string; items: PurchaseRow[]; hasMore: boolean; page: number; error: PurchaseFailure | null } | null>(null);
  useEffect(() => {
    if (query === null) return;
    let active = true;
    apiRequest<unknown>(`/purchases?${query}`).then(parsePurchaseList).then(
      page => { if (active) setList({ key, items: page.items, hasMore: page.hasMore, page: 1, error: null }); },
      cause => { if (active) setList({ key, items: [], hasMore: false, page: 1, error: describePurchaseFailure(cause) }); });
    return () => { active = false; };
  }, [key, query]);
  const current = list?.key === key ? list : null;
  async function more() {
    if (!current || query === null) return;
    const next = current.page + 1;
    try {
      const page = parsePurchaseList(await apiRequest<unknown>(`/purchases?${query}&page=${next}`));
      setList(prev => prev && prev.key === key ? { ...prev, items: [...prev.items, ...page.items], hasMore: page.hasMore, page: next } : prev);
    } catch (cause) { setList(prev => prev && prev.key === key ? { ...prev, error: describePurchaseFailure(cause) } : prev); }
  }
  const open = (id: string) => router.replace(`${pathname}?compra=${id}`, { scroll: false });
  const close = () => router.replace(pathname, { scroll: false });
  // A voided purchase stays in the list, marked, but adds nothing to the total (except when only they are asked for).
  const counted = current?.items.filter(p => voided || p.status !== "VOIDED") ?? [], pageTotal = counted.reduce((sum, p) => sum + BigInt(p.total), BigInt(0));
  const filtered = Boolean(supplierId) || period !== "all" || voided;

  return <main className="vy-theme mx-auto w-full max-w-6xl space-y-6 px-5 pb-28 pt-6 sm:px-8 lg:pb-8 lg:pt-4">
    <PurchasesHeader current="purchases" title="Compras" subtitle="La mercancía que le compras a tus proveedores" action={<NewPurchaseLink className="max-lg:hidden" />} />
    <p role="status" data-purchases-message className="text-sm font-medium text-[#067647] empty:hidden">{message}</p>

    <div className="flex flex-wrap items-end gap-3" data-purchase-filters>
      <label htmlFor="purchase-supplier" className="grid min-w-[14rem] flex-1 gap-1 text-sm font-medium sm:flex-none">Proveedor
        <select id="purchase-supplier" value={supplierId} onChange={e => setSupplierId(e.target.value)} className={panelSelect}>
          <option value="">Todos los proveedores</option>
          {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}{s.active ? "" : " (inactivo)"}</option>)}
        </select></label>
      <div role="group" aria-label="Fechas y anuladas" className="flex flex-wrap gap-2">
        {PERIODS.map(([value, label]) => <button key={value} type="button" aria-pressed={period === value} data-period={value} onClick={() => setPeriod(value)}
          className={`min-h-11 rounded-xl px-4 font-semibold transition ${focus} ${period === value ? "bg-[var(--vy-blue-600)] text-white" : "border border-[var(--vy-border)] bg-white text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)]"}`}>{label}</button>)}
        <button type="button" aria-pressed={voided} data-voided-filter onClick={() => setVoided(value => !value)}
          className={`min-h-11 rounded-xl px-4 font-semibold transition ${focus} ${voided ? "bg-[#B42318] text-white" : "border border-[var(--vy-border)] bg-white text-[#B42318] hover:bg-[var(--vy-surface-soft)]"}`}>Anuladas</button>
      </div>
      {period === "range" && <div className="flex flex-wrap gap-3">
        <label htmlFor="purchase-from" className="grid gap-1 text-sm font-medium">Desde<Input id="purchase-from" type="date" max={today} value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label htmlFor="purchase-to" className="grid gap-1 text-sm font-medium">Hasta<Input id="purchase-to" type="date" max={today} value={to} onChange={e => setTo(e.target.value)} /></label>
      </div>}
    </div>
    {range === null && <p role="alert" className="text-sm text-[#B42318]">La fecha «Hasta» es anterior a «Desde».</p>}

    <section aria-labelledby="purchases-title" className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="purchases-title" className="flex items-center gap-3 text-lg font-semibold"><ClipboardList aria-hidden="true" className="size-6 text-[#C2410C]" />{voided ? "Compras anuladas" : "Compras registradas"}</h2>
        {current && !current.error && counted.length > 0 && <p className="text-sm text-[var(--vy-text-muted)]" data-purchases-total>{counted.length} {counted.length === 1 ? "compra" : "compras"} · {formatCop(pageTotal)}{current.hasMore ? " (hay más)" : ""}</p>}
      </div>
      {!current && range !== null && <div aria-hidden="true" className="mt-4 space-y-3">{[0, 1, 2].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-[var(--vy-surface-soft)]" />)}</div>}
      {current?.error && <div className="mt-3"><PurchaseNotice failure={current.error} onRetry={refresh} onReload={refresh} /></div>}
      {current && !current.error && <>
        {!current.items.length && <div className="mt-4 space-y-3"><p className="text-[var(--vy-text-muted)]">{filtered ? (voided && !supplierId && period === "all" ? "No tienes compras anuladas." : "No hay compras con esos filtros.") : "Aún no has registrado compras. Registra la primera y el costo de tus productos se actualiza solo."}</p>
          {!filtered && <NewPurchaseLink className="max-lg:hidden" />}</div>}
        {current.items.length > 0 && <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm" data-purchases-table>
            <caption className="sr-only">Compras</caption>
            <thead className="text-xs uppercase tracking-wide text-[var(--vy-text-muted)]"><tr><th scope="col" className="py-2 pr-3">Número</th><th scope="col" className="py-2 pr-3">Fecha</th><th scope="col" className="py-2 pr-3">Proveedor</th><th scope="col" className="py-2 pr-3 text-right">Unidades</th><th scope="col" className="py-2 text-right">Total</th></tr></thead>
            <tbody className="divide-y divide-[var(--vy-border)]">{current.items.map(p => <tr key={p.id} data-purchase-row={p.id} className="hover:bg-[var(--vy-surface-soft)]">
              <th scope="row" className="py-3 pr-3"><button type="button" onClick={() => open(p.id)} aria-label={`Abrir compra ${p.label}`} className={`rounded-lg font-semibold text-[var(--vy-blue-600)] underline-offset-2 hover:underline ${focus}`}>{p.label}</button>{p.status === "VOIDED" && <span className="ml-2 rounded-full bg-[#FDECEA] px-2 py-0.5 text-xs font-semibold text-[#B42318]">Anulada</span>}</th>
              <td className="whitespace-nowrap py-3 pr-3">{formatDay(p.purchasedOn)}</td>
              <td className="py-3 pr-3"><span className="break-words">{p.supplier.name}</span></td>
              <td className="py-3 pr-3 text-right">{p.units ?? `${p.lines} ${p.lines === 1 ? "línea" : "líneas"}`}</td>
              <td className="whitespace-nowrap py-3 text-right font-semibold"><span className={p.status === "VOIDED" ? "text-[var(--vy-text-subtle)] line-through" : ""}>{formatCop(p.total)}</span>{p.balance !== "0" && <span data-row-balance className="block text-xs text-[#B93815]">Debes {formatCop(p.balance)}</span>}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {current.hasMore && <button type="button" onClick={() => void more()} className={`${secondaryButton} mt-3`}>Más compras</button>}
      </>}
    </section>

    <div className="fixed inset-x-0 z-30 flex justify-end px-4 lg:hidden" style={{ bottom: "calc(4.75rem + env(safe-area-inset-bottom))" }}><NewPurchaseLink /></div>

    <Sheet open={selectedId !== null} onOpenChange={value => { if (!value) close(); }} title="Detalle de la compra" wide>
      {selectedId && <PurchaseDetailView key={selectedId} purchaseId={selectedId} onVoided={text => { setMessage(text); refresh(); }} />}
    </Sheet>
  </main>;
}

/** One purchase: supplier, date, payment, each line with its freight and how its cost moved, the phones and, from F2c-5, «Anular compra». */
export function PurchaseDetailView({ purchaseId, onVoided }: { purchaseId: string; onVoided?: (text: string) => void }) {
  const [voiding, setVoiding] = useState(false), [returning, setReturning] = useState(false), [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ purchase: PurchaseDetail | null; error: PurchaseFailure | null } | null>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/purchases/${purchaseId}`).then(parsePurchaseDetail).then(
      reply => { if (active) setState({ purchase: reply.purchase, error: null }); },
      cause => { if (active) setState({ purchase: null, error: describePurchaseFailure(cause) }); });
    return () => { active = false; };
  }, [purchaseId, revision]);
  if (!state) return <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando la compra…</p>;
  const p = state.purchase;
  if (!p) return <PurchaseNotice failure={state.error!} onRetry={() => setRevision(v => v + 1)} onReload={() => setRevision(v => v + 1)} />;
  return <div data-purchase-detail={p.id} className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h3 className="text-2xl font-bold text-[var(--vy-text)]" data-purchase-label>{p.label}</h3>
        <p className="flex flex-wrap items-center gap-2 text-[var(--vy-text-muted)]"><span>{formatDay(p.purchasedOn)}</span><span>·</span>
          <Link href={`/dashboard/compras/proveedores?proveedor=${p.supplier.id}`} className="font-semibold text-[var(--vy-blue-600)] underline">{p.supplier.name}</Link>{!p.supplier.active && <InactivePill />}</p>
        {p.invoiceReference && <p className="text-sm text-[var(--vy-text-muted)]">Factura del proveedor: {p.invoiceReference}</p>}
      </div>
      <div className="text-right">
        <p className="text-3xl font-bold tracking-tight" data-purchase-total>{formatCop(p.total)}</p>
        <p className="text-sm text-[var(--vy-text-muted)]" data-purchase-payment>{p.creditAmount === "0" ? "De contado" : p.paidAmount === "0" ? "Fiado" : "Una parte y otra"}{p.paidMethod ? ` · ${PAYMENT_LABELS[p.paidMethod as keyof typeof PAYMENT_LABELS] ?? p.paidMethod}${p.paidMethodNote ? ` (${p.paidMethodNote})` : ""}` : ""}</p>
      </div>
    </div>
    <p role="status" data-void-message className="text-sm font-medium text-[#067647] empty:hidden">{notice}</p>
    {p.status === "VOIDED" && <div data-purchase-voided className="rounded-xl bg-[#FDECEA] px-3 py-2 text-sm text-[#B42318]"><p className="font-semibold">Anulada{p.voidedOn ? ` el ${formatDay(p.voidedOn)}` : ""}</p>{p.voidReason && <p className="whitespace-pre-line break-words">Motivo: {p.voidReason}</p>}</div>}
    {p.status === "REGISTERED" && voiding && <VoidPurchase purchaseId={p.id} onCancel={() => setVoiding(false)} onStale={() => { setVoiding(false); setRevision(v => v + 1); }}
      onVoided={() => { const text = `Compra ${p.label} anulada.`; setVoiding(false); setNotice(text); setRevision(v => v + 1); onVoided?.(text); }} />}
    {p.status === "REGISTERED" && returning && <ReturnGoods purchaseId={p.id} onCancel={() => setReturning(false)} onDone={text => { setReturning(false); setNotice(text); setRevision(v => v + 1); onVoided?.(text); }} />}
    <dl className="grid grid-cols-3 gap-3 rounded-2xl bg-[var(--vy-surface-soft)] p-4 text-sm">
      <div><dt className="text-[var(--vy-text-muted)]">Subtotal</dt><dd className="font-semibold">{formatCop(p.subtotal)}</dd></div>
      <div><dt className="text-[var(--vy-text-muted)]">Flete</dt><dd className="font-semibold">{formatCop(p.freight)}</dd></div>
      <div><dt className="text-[var(--vy-text-muted)]">Total</dt><dd className="font-semibold">{formatCop(p.total)}</dd></div>
    </dl>
    {p.creditAmount !== "0" && <section aria-label="Pago de la compra" data-purchase-credit className="space-y-2 rounded-2xl bg-[#FFF6ED] p-4 text-sm">
      <dl className="grid grid-cols-3 gap-3">
        <div><dt className="text-[#7A2E0E]">Pagaste al comprar</dt><dd className="font-semibold">{formatCop(p.paidAmount)}</dd></div>
        <div><dt className="text-[#7A2E0E]">Quedó fiado</dt><dd className="font-semibold">{formatCop(p.creditAmount)}</dd></div>
        <div><dt className="text-[#7A2E0E]">Falta por pagar</dt><dd className="font-semibold" data-purchase-balance>{formatCop(p.balance)}</dd></div>
      </dl>
      {p.paidWithCredit !== "0" && <p data-purchase-favour>Con saldo a favor o devoluciones: {formatCop(p.paidWithCredit)}.</p>}
      <p>{p.dueDate ? `Vence el ${formatDay(p.dueDate)}. ` : ""}<Link href={`/dashboard/compras/debo?proveedor=${p.supplier.id}`} className="font-semibold text-[var(--vy-blue-600)] underline">Ver la cuenta de {p.supplier.name}</Link></p>
    </section>}
    <ul aria-label="Líneas de la compra" className="space-y-3">{p.lines.map(line => <li key={line.id} data-purchase-line={line.itemId} className="space-y-2 rounded-2xl border border-[var(--vy-border)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="min-w-0">{line.productId ? <Link data-line-ficha href={fichaPath({ productId: line.productId, itemId: line.itemId, part: line.part })} aria-label={`Abrir la ficha de ${line.itemName}`} className="inline-flex min-h-11 items-center break-words font-semibold text-[var(--vy-blue-700)] underline">{line.itemName}</Link>
          : <span className="break-words font-semibold">{line.itemName}</span>} <span className="text-sm text-[var(--vy-text-muted)]">· {line.sku}</span></p>
        <p className="font-semibold">{formatCop(line.lineValue)}</p>
      </div>
      <p className="text-sm text-[var(--vy-text-muted)]">{line.quantity} × {formatCop(line.unitCost)}{line.freightShare !== "0" ? ` + flete ${formatCop(line.freightShare)}` : ""} = {formatCop(line.landedTotal)} · {formatCop(line.landedUnitCost)} c/u con flete</p>
      <p className="flex flex-wrap items-center gap-2 text-sm" data-cost-move>Costo promedio: <span className="font-semibold">{line.costBefore === null ? "sin costo" : formatCop(line.costBefore)}</span>
        <ArrowRight aria-label="pasó a" className="size-4" /><span className="font-semibold text-[#067647]">{line.costAfter === null ? "—" : formatCop(line.costAfter)}</span>
        <span className="text-[var(--vy-text-muted)]">(tenías {line.stockBefore})</span></p>
      {line.returned > 0 && <p data-line-returned className="text-sm font-semibold text-[#7A2E0E]">Devolviste {line.returned} de {line.quantity} al proveedor</p>}
      {line.voided && <p className="flex flex-wrap items-center gap-2 text-sm text-[#B42318]" data-void-move>Al anular: <span className="font-semibold">{costText(line.voided.costBefore)}</span><ArrowRight aria-label="pasó a" className="size-4" /><span className="font-semibold">{costText(line.voided.costAfter)}</span><span>({line.voided.stockAfter === 1 ? "quedó" : "quedaron"} {line.voided.stockAfter})</span></p>}
      {line.newSalePrice && <p className="text-sm">Precio de venta puesto en la compra: <span className="font-semibold">{formatCop(line.newSalePrice)}</span></p>}
      {line.units.length > 0 && <ul aria-label="Equipos" className="grid gap-1 text-sm sm:grid-cols-2">{line.units.map(u => <li key={u.unitId} className="rounded-lg bg-[var(--vy-surface-soft)] px-3 py-1.5">IMEI {u.imei1}{u.serial ? ` · ${u.serial}` : ""} · <span className="font-semibold">{formatCop(u.landedUnitCost)}</span></li>)}</ul>}
    </li>)}</ul>
    {p.returns && <ReturnList returns={p.returns} onChanged={text => { setNotice(text); setRevision(v => v + 1); onVoided?.(text); }} />}
    {p.note && <p className="whitespace-pre-line break-words text-sm text-[var(--vy-text-muted)]">Nota: {p.note}</p>}
    {p.status === "REGISTERED" && !voiding && !returning && <div className="flex flex-wrap gap-2 border-t border-[var(--vy-border)] pt-4">{p.returns && p.lines.some(line => line.returned < line.quantity) && <button type="button" data-open-return onClick={() => { setNotice(""); setReturning(true); }} className={`${secondaryButton} max-sm:w-full`}><PackageMinus aria-hidden="true" className="size-5" />Devolver al proveedor</button>}<button type="button" data-open-void onClick={() => { setNotice(""); setVoiding(true); }} className={`${secondaryButton} text-[#B42318] max-sm:w-full`}><Ban aria-hidden="true" className="size-5" />Anular compra</button></div>}
  </div>;
}
