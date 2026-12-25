"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, ChevronRight, Clock, Plus, Search, TrendingUp, Smartphone, Wrench, Zap } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import { useMediaQuery } from "@/components/history/useMediaQuery";
import { focus, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { parseReceivableSettings } from "@/lib/fiado-ui.mjs";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { parseBusiness } from "@/lib/business-profile-ui.mjs";
import { isSaleId } from "@/lib/sale-detail-ui.mjs";
import { filterOf, maskPhone, orderDate, orderName, parseOrders, parseSettings, parseSummary, rowEstimate, rowTotal, serviceFailure, shortName, shownFilters, statusView, type MonthProfit, type ServiceRow, type ServiceSummary, type Signer } from "@/lib/service-ui.mjs";
import { RemindersCard } from "./Extras";
import { StatusPill } from "./fields";
import type { ChargeSetup } from "./Money";
import OrderPanel from "./OrderPanel";
import ReportSheet from "./ReceiptSheet";
import { QuickSheet, ReceiveSheet, type Received } from "./ReceiveSheet";

const CARDS = {
  blue: ["border-[#D6E2FF] bg-[linear-gradient(135deg,#F3F7FF,#E6EEFF)]", "text-[var(--vy-blue-600)]", "text-[var(--vy-blue-700)]"],
  orange: ["border-[#F9DBAF] bg-[linear-gradient(135deg,#FFF9F2,#FFEEDD)]", "text-[#B93815]", "text-[#B93815]"],
  violet: ["border-[#DDD6FE] bg-[linear-gradient(135deg,#FAF8FF,#EDE8FF)]", "text-[#5925DC]", "text-[#5925DC]"],
  red: ["border-[#FECDCA] bg-[linear-gradient(135deg,#FFFAFA,#FEE9E7)]", "text-[#B42318]", "text-[#B42318]"],
  green: ["border-[#CDEBD8] bg-[linear-gradient(135deg,#F2FBF5,#E2F4E9)]", "text-[#15803D]", "text-[#067647]"],
} as const;
function Figure({ tint, icon, title, value, sub }: { tint: keyof typeof CARDS; icon: ReactNode; title: string; value: number | string; sub: string }) {
  const [card, mark, text] = CARDS[tint];
  return <article data-service-figure={title} className={`flex min-w-0 flex-col gap-1 rounded-2xl border p-3 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)] sm:gap-2 sm:p-4 ${card}`}>
    <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2.5"><span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-full bg-white shadow-sm sm:size-10 ${mark}`}>{icon}</span><h3 className="min-w-0 text-sm font-medium leading-tight sm:text-base">{title}</h3></div>
    <p className={`whitespace-nowrap font-bold tabular-nums ${typeof value === "string" ? "text-2xl leading-9" : "text-3xl"} ${text}`}>{value}</p><p className={`text-xs font-semibold leading-tight sm:text-sm ${text}`}>{sub}</p></article>;
}
/** What was charged since the 1st, less what was returned and the internal costs, also the ones of orders without a charge. The API calculates it. */
function MonthFigure({ month }: { month: MonthProfit }) {
  const costs = BigInt(month.costs) + BigInt(month.unchargedCosts);
  return <Figure tint={month.profit.startsWith("-") ? "red" : "violet"} icon={<TrendingUp className="size-5" />} title="Ganancia del mes" value={formatPesos(month.profit)}
    sub={`Cobrado ${formatPesos(BigInt(month.charged) - BigInt(month.returned))} · costos ${formatPesos(costs)}${month.withoutCost ? " · faltan costos" : ""}`} />;
}
const CHIP = { ink: "text-[var(--vy-text)]", orange: "text-[#B93815]", violet: "text-[#5925DC]", red: "text-[#B42318]" };
const COLUMNS = "@xl:grid-cols-[4.9rem_minmax(0,1.35fr)_minmax(0,1fr)_9.3rem_7rem]";

function Row({ order, active, onOpen }: { order: ServiceRow; active: boolean; onOpen: () => void }) {
  const status = statusView(order), name = orderName(order), fault = order.reportedFault ?? order.workDescription ?? "";
  return <li><button type="button" data-service-row={order.code} aria-current={active ? "true" : undefined} onClick={onOpen} className={`grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 rounded-2xl px-3 py-3 text-left text-[0.95rem] @xl:min-h-[4.5rem] ${COLUMNS} ${active ? "bg-[#EEF4FF] shadow-[inset_0_0_0_2px_var(--vy-blue-600)]" : "hover:bg-[var(--vy-surface-soft)]"} ${focus}`}>
    <span className="order-1 flex items-baseline gap-2 @xl:order-none @xl:block"><strong className="whitespace-nowrap">{order.code}</strong><span className="whitespace-nowrap text-sm text-[var(--vy-text-muted)] @xl:block">{order.type === "QUICK" ? "Rápido" : order.type === "WARRANTY" ? "Garantía" : orderDate(order.createdAt)}</span></span>
    <span className="order-3 min-w-0 @xl:order-none"><strong className="block truncate">{name || "Sin equipo"}</strong><span className="block truncate text-[0.8rem] text-[var(--vy-text-muted)]">{order.customer ? [shortName(order.customer.name), order.customer.phone && maskPhone(order.customer.phone)].filter(Boolean).join(" · ") : "Mostrador"}</span></span>
    <span className="order-5 col-span-2 line-clamp-2 min-w-0 break-words text-sm @xl:order-none @xl:col-span-1">{fault}</span>
    <span className="order-2 justify-self-end @xl:order-none @xl:justify-self-start"><StatusPill small tone={status.tone}>{status.label}</StatusPill>{order.colleagueName && <span data-row-colleague className="mt-0.5 block max-w-36 truncate text-right text-xs text-[var(--vy-text-muted)] @xl:text-left">{order.colleagueName}</span>}</span>
    <strong data-row-total className="order-4 justify-self-end whitespace-nowrap text-right @xl:order-none">{rowTotal(order)}{rowEstimate(order) && <span data-row-estimate className="block text-xs font-medium text-[var(--vy-text-muted)]">{rowEstimate(order)}</span>}</strong></button></li>;
}

/** Servicio técnico (F4-4, docs/service-contract.md, 20; design docs/diseno/servicio.png). The link keeps the filter and the open order, never what was searched: it can be a phone. */
export default function ServicePage() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname(), desktop = useMediaQuery("(min-width: 1180px)");
  const selected = isSaleId(params.get("orden")) ? params.get("orden")!.toLowerCase() : null, filter = filterOf(params.get("filtro"));
  const [revision, setRevision] = useState(0), [summary, setSummary] = useState<ServiceSummary | null>(null), [list, setList] = useState<{ key: string; rows: ServiceRow[]; page: number; hasMore: boolean } | null>(null), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null), [more, setMore] = useState(false);
  const [query, setQuery] = useState(""), [q, setQ] = useState(""), [signer, setSigner] = useState<Signer>({ name: "", country: "CO" }), [unlockAvailable, setUnlockAvailable] = useState(false), [estimates, setEstimates] = useState(false), [setup, setSetup] = useState<ChargeSetup>({ charges: false, allowCredit: false, termDays: null }), [form, setForm] = useState<"receive" | "quick" | null>(null), [received, setReceived] = useState<Received | null>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 300); return () => clearTimeout(timer); }, [query]);
  useEffect(() => {
    let live = true;
    apiRequest<unknown>("/service-settings").then(parseSettings).then(value => { if (!live) return;
      setUnlockAvailable(value.unlockAvailable); setEstimates(value.estimates); setSetup({ charges: value.charges, allowCredit: value.allowCredit, termDays: null });
      if (value.allowCredit) apiRequest<unknown>("/receivables/settings").then(parseReceivableSettings).then(({ defaultTermDays }) => { if (live) setSetup(current => ({ ...current, termDays: defaultTermDays })); }, () => undefined);
    }, () => undefined);
    apiRequest<unknown>("/business-profile").then(parseBusiness).then(value => { if (live) setSigner({ name: value.profile.businessName, country: value.profile.country }); }, () => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => { let live = true; apiRequest<unknown>("/service-orders/summary").then(parseSummary).then(value => { if (live) setSummary(value); }, () => undefined); return () => { live = false; }; }, [revision]);
  const path = `/service-orders?${filter.query}${q ? `&q=${encodeURIComponent(q)}` : ""}`, key = `${path}|${revision}`;
  useEffect(() => {
    let live = true;
    apiRequest<unknown>(path).then(parseOrders).then(page => { if (live) { setList({ key, rows: page.orders, page: 1, hasMore: page.hasMore }); setFailure(null); } }, cause => { if (live) setFailure(serviceFailure(cause)); });
    return () => { live = false; };
  }, [path, key]);
  async function loadMore() {
    if (!list || more) return;
    setMore(true);
    try { const page = parseOrders(await apiRequest<unknown>(`${path}&page=${list.page + 1}`)); setList(current => current?.key === list.key ? { ...current, rows: [...current.rows, ...page.orders.filter(row => !current.rows.some(other => other.id === row.id))], page: current.page + 1, hasMore: page.hasMore } : current); }
    catch (cause) { setFailure(serviceFailure(cause)); } finally { setMore(false); }
  }
  const navigate = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [name, value] of Object.entries(patch)) { if (value === null) next.delete(name); else next.set(name, value); }
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const done = (value: Received) => { setForm(null); refresh(); navigate({ orden: value.order.id, filtro: null }); if (value.order.type !== "QUICK" || value.order.status === "DELIVERED") setReceived(value); };
  const loading = !list || list.key !== key, rows = list?.rows ?? [], aside = Boolean(selected) && desktop;
  const panel = selected ? <OrderPanel key={selected} id={selected} revision={received ? 1 : 0} signer={signer} inSheet={!desktop} unlockAvailable={unlockAvailable} onClose={() => navigate({ orden: null })} onChanged={refresh} setup={setup} onReport={order => setReceived({ order, warnings: [], failedPhotos: [] })} onReceived={done} /> : null;

  return <main className={`vy-theme mx-auto grid w-full max-w-[90rem] gap-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4 ${aside ? "grid-cols-[minmax(0,1fr)_26rem] items-start" : ""}`}>
    <div className="min-w-0 space-y-5">
      <div className={`flex flex-wrap items-center justify-between gap-4 ${aside ? "min-[1400px]:flex-nowrap" : ""}`}><div className="flex min-w-0 items-center gap-4"><span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)]"><Wrench className="size-7" /></span>
        <div className="min-w-0"><h1 className={`text-3xl font-bold tracking-tight ${aside ? "" : "sm:text-4xl"}`}>Servicio técnico</h1><p className="text-[var(--vy-text-muted)]">Equipos en taller, presupuestos y entregas</p></div></div>
        <div className={`flex w-full flex-wrap gap-2 sm:w-auto ${aside ? "shrink-0 min-[1400px]:flex-nowrap" : "sm:gap-3"}`}><button type="button" data-open-quick onClick={() => setForm("quick")} className={`${secondary} min-h-12 flex-1 whitespace-nowrap !px-2 text-sm sm:flex-none ${aside ? "sm:!px-3.5" : "sm:!px-5 sm:text-base"}`}><Zap aria-hidden="true" className="size-5" />Servicio rápido</button>
          <button type="button" data-open-receive onClick={() => setForm("receive")} className={`${primary} flex-1 whitespace-nowrap !px-2 text-sm sm:flex-none ${aside ? "sm:!px-3.5" : "sm:!px-5 sm:text-base"}`}><Plus aria-hidden="true" className="size-5" />Recibir equipo</button></div></div>

      <section aria-labelledby="service-figures" className={`grid gap-2 sm:gap-4 ${summary?.monthProfit ? `grid-cols-2 ${aside ? "min-[1700px]:grid-cols-4" : "xl:grid-cols-4"}` : "grid-cols-3"}`}><h2 id="service-figures" className="sr-only">Cifras del taller</h2>{summary ? <>
        <Figure tint="blue" icon={<Smartphone className="size-5" />} title="En taller" value={summary.inWorkshop} sub={summary.atColleague ? `${summary.atColleague} donde un colega` : "En diagnóstico o reparación"} />
        <Figure tint="orange" icon={<Clock className="size-5" />} title="Sin respuesta" value={summary.waitingApproval} sub="Presupuestos sin aprobar" />
        <Figure tint="green" icon={<Check className="size-5" />} title="Listos para entregar" value={summary.ready} sub={`${summary.toAbandon} para abandono`} />
        {summary.monthProfit && <MonthFigure month={summary.monthProfit} />}
      </> : [0, 1, 2].map(item => <div key={item} aria-hidden="true" className="h-32 animate-pulse rounded-2xl bg-[#E6EEFF]" />)}</section>

      {summary?.toRemind !== undefined && ["abiertas", "listas", "recordar"].includes(filter.id) && <RemindersCard count={summary.toRemind} revision={revision} signer={signer} onOpen={id => navigate({ orden: id })} onChanged={refresh} />}
      <div className="flex gap-2 sm:gap-3"><label htmlFor="service-search" className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25"><Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" /><span className="sr-only">Buscar por número, cliente, teléfono, modelo o IMEI</span>
        <input id="service-search" value={query} maxLength={160} autoComplete="off" placeholder="Busca por número, cliente, teléfono, modelo o IMEI" onChange={event => setQuery(event.target.value)} className="min-h-11 w-full min-w-0 bg-transparent outline-none placeholder:text-[var(--vy-text-subtle)]" /></label>
        <Link href="/dashboard/inventario/repuestos" prefetch={false} data-open-parts className={`${secondary} min-h-12`}>Repuestos<ChevronRight aria-hidden="true" className="size-4" /></Link></div>
      <div role="group" aria-label="Filtrar órdenes" className="flex flex-wrap gap-2">{shownFilters(summary, filter.id).map(item => { const active = item.id === filter.id; return <button key={item.id} type="button" data-filter={item.id} aria-pressed={active} onClick={() => navigate({ filtro: item.id === "abiertas" ? null : item.id })} className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${active ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : `border-[var(--vy-border)] bg-white hover:border-[var(--vy-blue-600)] ${CHIP[item.tone]}`} ${focus}`}>{item.label}{item.count && summary ? ` · ${summary[item.count]}` : ""}</button>; })}</div>

      <section aria-labelledby="service-list" className="@container min-w-0 rounded-3xl bg-white p-2 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-3"><h2 id="service-list" className="sr-only">Órdenes</h2>
        {rows.length > 0 && <div aria-hidden="true" className={`hidden gap-x-2.5 border-b border-[var(--vy-border)] px-3 pb-2 text-xs font-bold tracking-wide text-[#5B6B8C] @xl:grid ${COLUMNS}`}><span>ORDEN</span><span>EQUIPO Y CLIENTE</span><span>FALLA</span><span>ESTADO</span><span className="text-right">TOTAL</span></div>}
        {failure && <div className="p-2"><Notice title={failure.title} detail={failure.detail}><button type="button" onClick={refresh} className={secondary}>Reintentar</button></Notice></div>}
        {loading && !failure && !rows.length && <p role="status" className="p-4 text-sm text-[var(--vy-text-muted)]">Cargando órdenes…</p>}
        {!loading && !failure && !rows.length && <div data-service-empty className="space-y-3 px-4 py-10 text-center text-sm text-[var(--vy-text-muted)]"><p>{q ? "Ninguna orden coincide con la búsqueda en este filtro." : filter.id === "abiertas" ? "No hay equipos en el taller. Recibe el primero y te damos el informe para el cliente." : "No hay órdenes en este filtro."}</p></div>}
        {rows.length > 0 && <ul aria-label="Órdenes" aria-busy={loading} className="divide-y divide-[var(--vy-border)]">{rows.map(order => <Row key={order.id} order={order} active={order.id === selected} onOpen={() => navigate({ orden: order.id })} />)}</ul>}
        {list?.hasMore && !loading && <button type="button" disabled={more} onClick={() => void loadMore()} className={`${secondary} mt-3 w-full`}>{more ? "Cargando…" : "Ver más órdenes"}</button>}</section>
    </div>
    {aside && <aside aria-label="Orden abierta" data-service-panel className="rounded-3xl bg-white p-5 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">{panel}</aside>}
    {/* The report takes its place on the phone: two windows at once would hide it. */}
    <Sheet open={Boolean(panel) && !desktop && !received} onOpenChange={open => { if (!open) navigate({ orden: null }); }} title="Orden de servicio" full>{!desktop && panel}</Sheet>
    {form === "receive" && <ReceiveSheet unlockAvailable={unlockAvailable} estimates={estimates} charges={setup.charges} onClose={() => setForm(null)} onDone={done} />}
    {form === "quick" && <QuickSheet setup={setup} onSaved={refresh} onClose={() => setForm(null)} onDone={done} />}
    {received && <ReportSheet received={received} signer={signer} onClose={() => setReceived(null)} onChange={value => { setReceived(value); refresh(); }} />}
  </main>;
}
