"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { HandCoins, Truck } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { focusRing as focus, Sheet } from "@/components/expenses/Sheet";
import { describePurchaseFailure, formatCop, formatDay, parsePayables, payablesUnavailable, type PayableRow, type PurchaseFailure, type SupplierCredits } from "@/lib/purchases-ui.mjs";
import PurchasesHeader, { NewPurchaseLink, card, secondaryButton } from "./PurchasesHeader";
import { InactivePill, PurchaseNotice } from "./shared";
import SupplierAccount, { PayablePill, PayablesUnavailable } from "./SupplierAccount";

/** Lo que debo (F2c-4): the total, and the suppliers with a balance from the oldest debt; an inactive one is here too while it is owed. */
export default function PayablesPage() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const selectedId = params.get("proveedor");
  const [paying, setPaying] = useState(params.get("abonar") === "1"); // F2c-6: «Abonar» in Inicio.
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const [message, setMessage] = useState("");
  const [list, setList] = useState<{ items: PayableRow[]; total: string; suppliers: number; credit: SupplierCredits; hasMore: boolean; page: number; error: PurchaseFailure | null; missing: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/payables").then(parsePayables).then(
      page => { if (active) setList({ ...page, page: 1, error: null, missing: false }); },
      cause => { if (active) setList({ items: [], total: "0", suppliers: 0, credit: { total: "0", items: [] }, hasMore: false, page: 1, error: describePurchaseFailure(cause), missing: payablesUnavailable(cause) }); });
    return () => { active = false; };
  }, [revision]);
  async function more() {
    if (!list) return;
    const next = list.page + 1;
    try {
      const page = parsePayables(await apiRequest<unknown>(`/payables?page=${next}`));
      setList(prev => prev && prev.page === next - 1 ? { ...prev, items: [...prev.items, ...page.items.filter(row => !prev.items.some(shown => shown.supplier.id === row.supplier.id))], hasMore: page.hasMore, page: next } : prev);
    } catch (cause) { setList(prev => prev ? { ...prev, error: describePurchaseFailure(cause) } : prev); }
  }
  const open = (id: string, pay: boolean) => { setPaying(pay); setMessage(""); router.replace(`${pathname}?proveedor=${id}`, { scroll: false }); };
  const close = () => { setPaying(false); router.replace(pathname, { scroll: false }); };
  const name = list?.items.find(row => row.supplier.id === selectedId)?.supplier.name ?? list?.credit.items.find(row => row.supplierId === selectedId)?.name;

  return <main className="vy-theme mx-auto w-full max-w-6xl space-y-6 px-5 pb-28 pt-6 sm:px-8 lg:pb-8 lg:pt-4">
    <PurchasesHeader current="payables" title="Lo que debo" subtitle="Lo que les debes a tus proveedores" action={<NewPurchaseLink />} />
    <p role="status" data-payables-message className="text-sm font-medium text-[#067647] empty:hidden">{message}</p>
    {!list && <div aria-hidden="true" className="space-y-3">{[0, 1, 2].map(i => <div key={i} className="h-20 animate-pulse rounded-2xl bg-white" />)}</div>}
    {list?.missing ? <PayablesUnavailable onRetry={refresh} /> : list?.error && <PurchaseNotice failure={list.error} onRetry={refresh} onReload={refresh} />}
    {list && !list.error && <>
      <section aria-labelledby="payables-total-title" className={card}>
        <h2 id="payables-total-title" className="text-sm font-semibold text-[var(--vy-text-muted)]">Debes en total</h2>
        <p data-payables-total className="text-4xl font-bold tracking-tight text-[var(--vy-text)]">{formatCop(list.total)}</p>
        <p className="text-sm text-[var(--vy-text-muted)]">{list.suppliers === 0 ? "No le debes a ningún proveedor." : `A ${list.suppliers} ${list.suppliers === 1 ? "proveedor" : "proveedores"}.`}</p>
      </section>
      {list.credit.items.length > 0 && <section aria-labelledby="payables-credit-title" data-payables-credit className={card}>
        <h2 id="payables-credit-title" className="text-sm font-semibold text-[var(--vy-text-muted)]">Tienes a favor</h2>
        <p data-payables-credit-total className="text-2xl font-bold tracking-tight text-[#067647]">{formatCop(list.credit.total)}</p>
        <ul aria-label="Proveedores con saldo a favor" className="mt-1 divide-y divide-[var(--vy-border)]">{list.credit.items.map(row => <li key={row.supplierId}><button type="button" data-credit-supplier={row.supplierId} onClick={() => open(row.supplierId, false)} aria-label={`Ver la cuenta de ${row.name}`} className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-lg text-left text-sm hover:bg-[var(--vy-surface-soft)] ${focus}`}><span className="min-w-0 break-words font-semibold">{row.name}</span><span className="font-semibold text-[#067647]">{formatCop(row.credit)}</span></button></li>)}</ul>
        <p className="mt-1 text-sm text-[var(--vy-text-muted)]">Se usa en tu próxima compra a ese proveedor o en un abono.</p>
      </section>}
      <section aria-labelledby="payables-title" className={card}>
        <h2 id="payables-title" className="flex items-center gap-3 text-lg font-semibold"><Truck aria-hidden="true" className="size-6 text-[#C2410C]" />A quién le debes</h2>
        {!list.items.length ? <p className="mt-3 text-[var(--vy-text-muted)]">Aquí aparecen las compras fiadas y las deudas iniciales. Para cargar lo que ya debías, abre un proveedor y elige «Registrar deuda inicial».</p>
          : <><p className="mt-1 text-sm text-[var(--vy-text-muted)]">Primero, la deuda más antigua.</p>
          <ul aria-label="Proveedores a los que les debes" className="mt-2 divide-y divide-[var(--vy-border)]">{list.items.map(row => <li key={row.supplier.id} data-payable-row={row.supplier.id} className="flex flex-wrap items-center gap-3 py-3">
            <button type="button" data-open-account onClick={() => open(row.supplier.id, false)} aria-label={`Ver lo que le debes a ${row.supplier.name}`} className={`flex min-w-0 flex-1 basis-64 flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-xl p-1 text-left hover:bg-[var(--vy-surface-soft)] ${focus}`}>
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2 font-semibold"><span className="break-words">{row.supplier.name}</span>{!row.supplier.active && <InactivePill />}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-[var(--vy-text-muted)]"><span data-payable-since>Desde el {formatDay(row.oldest.since)} · {row.oldest.label}</span><PayablePill document={row.oldest} /></span>
                {row.oldestPurchase && row.oldestPurchase.id !== row.oldest.id && <span className="block text-sm text-[var(--vy-text-muted)]">Compra más antigua sin pagar: {row.oldestPurchase.label}, {formatDay(row.oldestPurchase.since)}</span>}
                <span className="block text-sm text-[var(--vy-text-muted)]">{row.lastPayment ? `Último abono: ${formatCop(row.lastPayment.amount)}, ${formatDay(row.lastPayment.paidOn)}` : "Sin abonos"}</span>
              </span>
              <span className="text-right"><span data-payable-debt className="block text-xl font-bold">{formatCop(row.debt)}</span>{row.overdue !== "0" && <span className="block text-sm font-semibold text-[#B42318]">Vencido {formatCop(row.overdue)}</span>}</span>
            </button>
            <button type="button" data-pay-supplier onClick={() => open(row.supplier.id, true)} aria-label={`Abonar a ${row.supplier.name}`} className={`${secondaryButton} w-full border-[var(--vy-blue-600)] text-[var(--vy-blue-700)] sm:w-auto`}><HandCoins aria-hidden="true" className="size-5" />Abonar</button>
          </li>)}</ul></>}
        {list.hasMore && <button type="button" onClick={() => void more()} className={`${secondaryButton} mt-3`}>Más proveedores</button>}
      </section>
    </>}
    <Sheet open={selectedId !== null} onOpenChange={value => { if (!value) close(); }} title={name ?? "Cuenta del proveedor"}>
      {selectedId && <SupplierAccount key={selectedId} supplierId={selectedId} startPaying={paying} onChanged={text => { setMessage(text); refresh(); }} />}
    </Sheet>
  </main>;
}
