"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Phone, Plus, Search, Truck } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { focusRing as focus, Sheet } from "@/components/expenses/Sheet";
import { describePurchaseFailure, formatCop, formatDay, parsePurchaseList, parseSupplierList, parseSupplierReply, type PurchaseFailure, type PurchaseRow, type Supplier } from "@/lib/purchases-ui.mjs";
import PurchasesHeader, { NewPurchaseLink, card, secondaryButton } from "./PurchasesHeader";
import { InactivePill, PurchaseNotice, SupplierFields, usePurchaseCommand } from "./shared";
import SupplierAccount from "./SupplierAccount";

type Status = "active" | "inactive";
const FILTERS: [Status, string][] = [["active", "Activos"], ["inactive", "Inactivos"]];

/** Proveedores (F2c-3): the list with search by name or phone, Activos/Inactivos, create, and the detail with edit, state and its purchases. */
export default function SuppliersPage() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const selectedId = params.get("proveedor");
  const [status, setStatus] = useState<Status>("active");
  const [query, setQuery] = useState(""), [search, setSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const [message, setMessage] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 250); return () => clearTimeout(timer); }, [query]);

  const key = `${status}:${search}:${revision}`;
  const [list, setList] = useState<{ key: string; items: Supplier[]; hasMore: boolean; page: number; error: PurchaseFailure | null } | null>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/suppliers?${new URLSearchParams({ status, ...(search ? { q: search } : {}) })}`).then(parseSupplierList).then(
      page => { if (active) setList({ key, items: page.items, hasMore: page.hasMore, page: 1, error: null }); },
      cause => { if (active) setList({ key, items: [], hasMore: false, page: 1, error: describePurchaseFailure(cause) }); });
    return () => { active = false; };
  }, [key, status, search]);
  const current = list?.key === key ? list : null;
  async function more() {
    if (!current) return;
    const next = current.page + 1;
    try {
      const page = parseSupplierList(await apiRequest<unknown>(`/suppliers?${new URLSearchParams({ status, page: String(next), ...(search ? { q: search } : {}) })}`));
      setList(prev => prev && prev.key === key ? { ...prev, items: [...prev.items, ...page.items], hasMore: page.hasMore, page: next } : prev);
    } catch (cause) { setList(prev => prev && prev.key === key ? { ...prev, error: describePurchaseFailure(cause) } : prev); }
  }

  const [creating, setCreating] = useState(false);
  const create = usePurchaseCommand();
  const open = (id: string) => router.replace(`${pathname}?proveedor=${id}`, { scroll: false });
  const close = () => router.replace(pathname, { scroll: false });

  return <main className="vy-theme mx-auto w-full max-w-6xl space-y-6 px-5 pb-28 pt-6 sm:px-8 lg:pb-8 lg:pt-4">
    <PurchasesHeader current="suppliers" title="Proveedores" subtitle="A quién le compras la mercancía" action={<NewPurchaseLink className="max-lg:hidden" />} />
    <p role="status" data-suppliers-message className="text-sm font-medium text-[#067647] empty:hidden">{message}</p>

    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Filtrar proveedores" className="flex gap-2">
        {FILTERS.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value} data-supplier-filter={value} onClick={() => setStatus(value)}
          className={`min-h-11 rounded-xl px-5 font-semibold transition ${focus} ${status === value ? "bg-[var(--vy-blue-600)] text-white" : "border border-[var(--vy-border)] bg-white text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)]"}`}>{label}</button>)}
      </div>
      <label className="relative min-w-[14rem] flex-1">
        <span className="sr-only">Buscar proveedor por nombre o teléfono</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-[var(--vy-text-muted)]" />
        <input id="supplier-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar por nombre o teléfono"
          className="min-h-11 w-full rounded-xl border border-[var(--vy-field-border)] bg-white py-2 pl-12 pr-4 text-base text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)] focus:border-[var(--vy-blue-600)] focus:ring-4 focus:ring-[#0450E5]/25" />
      </label>
      <button type="button" data-new-supplier onClick={() => { create.clearFailure(); setMessage(""); setCreating(true); }} className={secondaryButton}><Plus aria-hidden="true" className="size-5" />Nuevo proveedor</button>
    </div>

    <section aria-labelledby="suppliers-title" className={card}>
      <h2 id="suppliers-title" className="flex items-center gap-3 text-lg font-semibold"><Truck aria-hidden="true" className="size-6 text-[#C2410C]" />{status === "active" ? "Proveedores activos" : "Proveedores inactivos"}</h2>
      {!current && <div aria-hidden="true" className="mt-4 space-y-3">{[0, 1, 2].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-[var(--vy-surface-soft)]" />)}</div>}
      {current?.error && <div className="mt-3"><PurchaseNotice failure={current.error} onRetry={refresh} onReload={refresh} /></div>}
      {current && !current.error && <>
        {!current.items.length && <p className="mt-4 text-[var(--vy-text-muted)]">{search ? `Ningún proveedor coincide con «${search}».` : status === "active" ? "Aún no tienes proveedores. Créalo aquí o al registrar una compra." : "No tienes proveedores inactivos."}</p>}
        <ul aria-label="Proveedores" className="mt-2 divide-y divide-[var(--vy-border)]">{current.items.map(s => <li key={s.id}>
          <button type="button" data-supplier-row={s.id} onClick={() => open(s.id)} aria-label={`Abrir proveedor ${s.name}`} className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-1 py-3 text-left hover:bg-[var(--vy-surface-soft)] ${focus}`}>
            <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[#FFF4EA] text-[#C2410C]"><Truck className="size-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 font-semibold text-[var(--vy-text)]"><span className="break-words">{s.name}</span>{!s.active && <InactivePill />}</span>
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-[var(--vy-text-muted)]">{s.phone && <span className="inline-flex items-center gap-1"><Phone aria-hidden="true" className="size-3.5" />{s.phone}</span>}
                <span>{s.purchases === 0 ? "Sin compras" : `${s.purchases} ${s.purchases === 1 ? "compra" : "compras"}`}{s.lastPurchasedOn ? ` · última ${formatDay(s.lastPurchasedOn)}` : ""}</span></span>
            </span>
          </button>
        </li>)}</ul>
        {current.hasMore && <button type="button" onClick={() => void more()} className={`${secondaryButton} mt-3`}>Más proveedores</button>}
      </>}
    </section>

    <div className="fixed inset-x-0 z-30 flex justify-end px-4 lg:hidden" style={{ bottom: "calc(4.75rem + env(safe-area-inset-bottom))" }}><NewPurchaseLink /></div>

    <Sheet open={creating} onOpenChange={value => { if (!value && create.busy === null) setCreating(false); }} title="Nuevo proveedor" description="El nombre no se repite en tu cuenta. El teléfono y la nota son solo para ti.">
      <SupplierFields idPrefix="new-supplier" busy={create.busy !== null} submitLabel="Guardar proveedor"
        onSubmit={body => void create.run({ action: "createSupplier", resourceId: "new", path: "/suppliers", method: "POST", body, withRequestId: true, label: "Guardando proveedor…" },
          reply => { const saved = parseSupplierReply(reply); setCreating(false); setMessage(`Proveedor «${saved.name}» guardado.`); refresh(); })} />
      {create.failure && <div className="mt-3"><PurchaseNotice failure={create.failure} busy={create.busy !== null} onRetry={() => void create.retry()}
        onUseExisting={() => { const other = create.failure?.details?.supplierId; create.clearFailure(); setCreating(false); if (typeof other === "string") open(other); }} onDismiss={create.clearFailure} /></div>}
    </Sheet>

    <Sheet open={selectedId !== null} onOpenChange={value => { if (!value) close(); }} title="Proveedor">
      {selectedId && <SupplierDetail key={selectedId} supplierId={selectedId} onChanged={text => { setMessage(text); refresh(); }} />}
    </Sheet>
  </main>;
}

/** The detail: its data, edit, deactivate or reactivate, what is owed to it (F2c-4) and its last purchases. */
function SupplierDetail({ supplierId, onChanged }: { supplierId: string; onChanged: (text: string) => void }) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ supplier: Supplier | null; error: PurchaseFailure | null } | null>(null);
  const [purchases, setPurchases] = useState<{ items: PurchaseRow[]; hasMore: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const command = usePurchaseCommand();
  const [notice, setNotice] = useState("");
  const [debt, setDebt] = useState("0");
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/suppliers/${supplierId}`).then(parseSupplierReply).then(
      supplier => { if (active) setState({ supplier, error: null }); },
      cause => { if (active) setState({ supplier: null, error: describePurchaseFailure(cause) }); });
    apiRequest<unknown>(`/purchases?${new URLSearchParams({ supplierId })}`).then(parsePurchaseList).then(
      page => { if (active) setPurchases({ items: page.items.slice(0, 5), hasMore: page.items.length > 5 || page.hasMore }); }, () => { if (active) setPurchases({ items: [], hasMore: false }); });
    return () => { active = false; };
  }, [supplierId, revision]);
  const supplier = state?.supplier;
  if (!state) return <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando el proveedor…</p>;
  if (!supplier) return <PurchaseNotice failure={state.error ?? { title: "Proveedor no encontrado", detail: "No encontramos ese proveedor en tu cuenta.", action: "reload" }} onReload={() => setRevision(v => v + 1)} onRetry={() => setRevision(v => v + 1)} />;
  const done = (text: string) => { setEditing(false); setNotice(text); setRevision(v => v + 1); onChanged(text); };
  const toggle = () => void command.run({ action: supplier.active ? "deactivate" : "reactivate", resourceId: supplier.id, path: `/suppliers/${supplier.id}/${supplier.active ? "deactivate" : "reactivate"}`, method: "POST",
    body: { expectedVersion: supplier.version }, withRequestId: true, label: supplier.active ? "Desactivando…" : "Reactivando…" },
    () => done(supplier.active ? `«${supplier.name}» quedó inactivo: no se le registran compras nuevas.${debt !== "0" ? ` Le debes ${formatCop(debt)}: sigue en «Lo que debo».` : ""}` : `«${supplier.name}» está activo de nuevo.`));

  return <div data-supplier-detail={supplier.id} className="space-y-5">
    <div className="space-y-1">
      <h3 className="flex flex-wrap items-center gap-2 text-2xl font-bold text-[var(--vy-text)]"><span className="break-words">{supplier.name}</span>{!supplier.active && <InactivePill />}</h3>
      {supplier.phone && <p className="flex items-center gap-1 text-[var(--vy-text-muted)]"><Phone aria-hidden="true" className="size-4" />{supplier.phone}</p>}
      {supplier.note && <p className="whitespace-pre-line break-words text-sm text-[var(--vy-text-muted)]">{supplier.note}</p>}
    </div>
    <p role="status" className="text-sm font-medium text-[#067647] empty:hidden">{notice}</p>
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
    {command.failure && <PurchaseNotice failure={command.failure} busy={command.busy !== null} onRetry={() => void command.retry()} onReload={() => { command.clearFailure(); setRevision(v => v + 1); }} onDismiss={command.clearFailure} />}
    {editing ? <SupplierFields idPrefix="edit-supplier" initial={supplier} busy={command.busy !== null} submitLabel="Guardar cambios" onCancel={() => setEditing(false)}
      onSubmit={body => void command.run({ action: "editSupplier", resourceId: supplier.id, path: `/suppliers/${supplier.id}`, method: "PATCH", body: { expectedVersion: supplier.version, ...body }, withRequestId: true, label: "Guardando cambios…" },
        () => done("Cambios guardados."))} />
      : <div className="flex flex-wrap gap-2">
        <button type="button" data-edit-supplier onClick={() => { command.clearFailure(); setEditing(true); }} className={secondaryButton}>Editar</button>
        <button type="button" data-toggle-supplier={supplier.active ? "deactivate" : "reactivate"} disabled={command.busy !== null} onClick={toggle} className={`${secondaryButton} ${supplier.active ? "text-[#B42318]" : ""}`}>{supplier.active ? "Desactivar" : "Reactivar"}</button>
        {supplier.active && <Link href={`/dashboard/compras/nueva?proveedor=${supplier.id}`} className={secondaryButton}>Registrar compra</Link>}
      </div>}
    {!supplier.active && <p className="text-sm text-[var(--vy-text-muted)]">Un proveedor inactivo conserva sus compras, pero no recibe compras nuevas hasta que lo reactives. Lo que le debes sigue en «Lo que debo» y le puedes abonar.</p>}

    <section aria-label="Lo que le debes" className="border-t border-[var(--vy-border)] pt-4"><SupplierAccount supplierId={supplier.id} onChanged={onChanged} onDebt={setDebt} /></section>

    <section aria-labelledby="supplier-purchases" className="space-y-2">
      <h4 id="supplier-purchases" className="font-semibold">Últimas compras</h4>
      {!purchases ? <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando compras…</p>
        : !purchases.items.length ? <p className="text-sm text-[var(--vy-text-muted)]">Aún no le has registrado compras.</p>
        : <ul className="divide-y divide-[var(--vy-border)] rounded-xl border border-[var(--vy-border)]">{purchases.items.map(p => <li key={p.id}>
          <Link href={`/dashboard/compras?compra=${p.id}`} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 hover:bg-[var(--vy-surface-soft)] ${focus}`}>
            <span><span className="font-semibold">{p.label}</span> <span className="text-sm text-[var(--vy-text-muted)]">· {formatDay(p.purchasedOn)}</span>{p.status === "VOIDED" && <span className="ml-2 rounded-full bg-[#FDECEA] px-2 py-0.5 text-xs font-semibold text-[#B42318]">Anulada</span>}</span><span className={`font-semibold ${p.status === "VOIDED" ? "text-[var(--vy-text-subtle)] line-through" : ""}`}>{formatCop(p.total)}</span></Link></li>)}</ul>}
      {purchases?.hasMore && <Link href={`/dashboard/compras?proveedor=${supplier.id}`} className="text-sm font-semibold text-[var(--vy-blue-600)] underline">Ver todas sus compras</Link>}
    </section>
  </div>;
}
