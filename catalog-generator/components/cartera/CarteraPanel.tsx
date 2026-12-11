"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ArrowDown, Heart, ListOrdered, MessageCircle, Plus, Search, Users, Wallet } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import { focus } from "@/components/sell/CustomerField";
import { useMediaQuery } from "@/components/history/useMediaQuery";
import { describeFailure } from "@/lib/sales-ui.mjs";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { bogotaToday } from "@/lib/fiado-ui.mjs";
import { isSaleId } from "@/lib/sale-detail-ui.mjs";
import { FILTERS, filterFromParam, initials, oldestLine, paramOfFilter, parseList, parseSigner, parseSummary, parseTermSettings, reminderMessage, reminderOf, statusLabel, STATUS_TONES, whatsappLink,
  type Signer, type CarteraFilter, type ListRow, type Summary } from "@/lib/cartera-ui.mjs";
import CustomerPanel from "./CustomerPanel";
import OtherCustomers from "./OtherCustomers";
import FitAmount from "@/components/common/FitAmount";

const TINTS = {
  blue: { card: "border-[#D6E2FF] bg-[linear-gradient(135deg,#F3F7FF,#E6EEFF)]", icon: "text-[var(--vy-blue-600)]", sub: "text-[var(--vy-blue-700)]" },
  red: { card: "border-[#FECDCA] bg-[linear-gradient(135deg,#FFF5F4,#FEE4E2)]", icon: "text-[#B42318]", sub: "text-[#B42318]" },
  green: { card: "border-[#CDEBD8] bg-[linear-gradient(135deg,#F2FBF5,#E2F4E9)]", icon: "text-[#15803D]", sub: "text-[#067647]" },
  violet: { card: "border-[#E1DAFE] bg-[linear-gradient(135deg,#F7F5FF,#EDE8FF)]", icon: "text-[#6D28D9]", sub: "text-[#5925DC]" },
} as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Figure({ tint, icon, title, value, sub, valueTone }: { tint: keyof typeof TINTS; icon: ReactNode; title: string; value: string; sub: string; valueTone?: string }) {
  const tone = TINTS[tint];
  return <article data-cartera-figure={title} className={`flex min-w-0 flex-col gap-3 rounded-2xl border p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)] ${tone.card}`}>
    <div className="flex items-center gap-3"><span aria-hidden="true" className={`grid size-11 shrink-0 place-items-center rounded-full bg-white shadow-sm ${tone.icon}`}>{icon}</span><h3 className="font-medium text-[var(--vy-text)]">{title}</h3></div>
    <FitAmount value={value} figure={title} className={valueTone ?? "text-[var(--vy-text)]"} />
    <p className={`text-sm font-semibold ${tone.sub}`}>{sub}</p>
  </article>;
}

/**
 * Cartera › Me deben (F2-4b, design docs/diseno/cartera.png). Four figures (GET /receivables/summary), status chips and a
 * search by name or phone, the customers who owe (GET /receivables, overdue first, 25 per page) and, on the right (a bottom
 * sheet on mobile), the account of the chosen customer. The link keeps the state: ?cliente=<id>, ?filtro=vencidos and
 * ?abonar=<saleId> (from a sale on credit, «Abonar»). «Debo» (suppliers, F2c) and scheduled reminders (F3) are not shown.
 * F2-4c: a search that finds nobody with a balance offers «Otros clientes» (and «Crear cliente»), so a customer who owes
 * nothing can get a limit or an opening debt; ?abonar=elegir (Inicio, «Registrar abono») asks to choose the customer.
 */
export default function CarteraPanel() {
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const selected = isSaleId(params.get("cliente")) ? params.get("cliente")!.toLowerCase() : null;
  const abonar = params.get("abonar"), filter: CarteraFilter = filterFromParam(params.get("filtro"));
  const desktop = useMediaQuery("(min-width: 1024px)");
  const today = bogotaToday();
  const [revision, setRevision] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [list, setList] = useState<{ key: string; rows: ListRow[]; nextCursor: string | null } | null>(null);
  const [listError, setListError] = useState(""), [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState(""), [q, setQ] = useState("");
  const [term, setTerm] = useState<{ defaultTermDays: number; version: number } | null>(null);
  const [signer, setSigner] = useState<Signer>({ name: "", country: "CO" });
  const [termEdit, setTermEdit] = useState<string | null>(null), [termError, setTermError] = useState(""), [termBusy, setTermBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [receiptStart, setReceiptStart] = useState<{ saleId: string | null; nonce: number } | null>(null);
  const search = useRef<HTMLInputElement>(null), nonce = useRef(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  // The search waits until the owner stops typing.
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 300); return () => clearTimeout(timer); }, [query]);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/receivables/summary").then(parseSummary).then(value => { if (active) setSummary(value); }, () => undefined);
    return () => { active = false; };
  }, [revision]);
  const listKey = `${filter}|${q}|${revision}`;
  useEffect(() => {
    let active = true;
    const search = new URLSearchParams({ filter, ...(q ? { q } : {}) });
    apiRequest<unknown>(`/receivables?${search}`).then(parseList).then(
      page => { if (active) { setList({ key: listKey, rows: page.customers, nextCursor: page.nextCursor }); setListError(""); } },
      cause => { if (active) { const failure = describeFailure(cause); setListError(`${failure.title}. ${failure.detail}`); } });
    return () => { active = false; };
  }, [filter, q, listKey]);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/receivables/settings").then(value => { const read = parseTermSettings(value); if (active) { setTerm(read); setSigner(parseSigner(value)); } }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  // «Abonar» from a sale on credit: open the receipt with that sale chosen, once.
  useEffect(() => {
    if (!selected || !abonar) return;
    setReceiptStart({ saleId: isSaleId(abonar) ? abonar.toLowerCase() : null, nonce: ++nonce.current });
  }, [selected, abonar]);
  // «Registrar abono» from Inicio (?abonar=elegir): no customer yet, so ask for one, as the header button does.
  const askCustomer = !selected && abonar === "elegir";
  useEffect(() => {
    if (askCustomer) search.current?.focus();
  }, [askCustomer]);

  const navigate = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) { if (value === null) next.delete(key); else next.set(key, value); }
    const text = next.toString();
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
  }, [params, pathname, router]);
  const choose = (id: string | null, receipt = false) => {
    navigate({ cliente: id, abonar: null });
    if (id && receipt) setReceiptStart({ saleId: null, nonce: ++nonce.current }); else setReceiptStart(null);
  };

  async function loadMore() {
    if (!list?.nextCursor) return;
    setLoadingMore(true);
    try {
      const page = parseList(await apiRequest<unknown>(`/receivables?${new URLSearchParams({ filter, ...(q ? { q } : {}), cursor: list.nextCursor })}`));
      setList(current => current ? { key: current.key, rows: [...current.rows, ...page.customers], nextCursor: page.nextCursor } : current);
    } catch (cause) { const failure = describeFailure(cause); setListError(`${failure.title}. ${failure.detail}`); }
    finally { setLoadingMore(false); }
  }
  /** Business term (PUT /receivables/settings, with its version). It lives here, not in Ajustes. */
  async function saveTerm() {
    const days = termEdit !== null && /^\d{1,3}$/.test(termEdit.trim()) ? Number(termEdit.trim()) : null;
    if (days === null || days > 365 || !term) { setTermError("El plazo va de 0 a 365 días."); return; }
    setTermBusy(true); setTermError("");
    try {
      setTerm(parseTermSettings(await apiRequest<unknown>("/receivables/settings", { method: "PUT", body: JSON.stringify({ expectedVersion: term.version, defaultTermDays: days }) })));
      setTermEdit(null); setNotice(`Plazo de fiado guardado: ${plural(days, "día", "días")}.`);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "VERSION_CONFLICT") {
        setTermError("Otro cambio se guardó antes. Recargamos el plazo actual: revísalo y vuelve a guardar.");
        apiRequest<unknown>("/receivables/settings").then(parseTermSettings).then(setTerm, () => undefined);
      } else setTermError(describeFailure(cause).title);
    } finally { setTermBusy(false); }
  }

  const rows = list && list.key === listKey ? list.rows : list?.rows ?? null;
  const listLoading = !list || list.key !== listKey;
  const selectedRow = useMemo(() => rows?.find(row => row.id === selected) ?? null, [rows, selected]);
  // Kept while the same search reloads (after a limit or a debt is saved), so a customer just created stays on screen.
  const offerOthers = filter === "all" && q !== "" && !listError && Boolean(list?.key.startsWith(`${filter}|${q}|`)) && rows !== null && rows.length === 0;
  const panel = selected ? <CustomerPanel key={selected} customerId={selected} signer={signer} startReceipt={receiptStart} onClose={() => choose(null)} onChanged={refresh} inSheet={!desktop} /> : null;

  return <main className="vy-theme mx-auto w-full max-w-7xl space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-4">
        <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#ECFDF3,#D1FADF)] text-[#067647] shadow-[0_12px_24px_-16px_rgba(6,118,71,0.7)]"><Wallet className="size-7" /></span>
        <div className="min-w-0"><h1 className="text-3xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">Cartera</h1><p className="text-base text-[var(--vy-text-muted)]">Fiados, abonos y deudas</p></div>
      </div>
      <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
        <span role="tablist" aria-label="Cartera" className="flex rounded-2xl bg-white p-1 shadow-[0_12px_30px_-24px_rgba(1,28,79,0.6)]">
          <span role="tab" aria-selected="true" className="flex min-h-12 items-center gap-2 rounded-xl bg-[var(--vy-blue-600)] px-4 text-sm font-semibold text-white"><Users aria-hidden="true" className="size-5" />Me deben</span>
        </span>
        <button type="button" data-header-receipt onClick={() => { if (selected) setReceiptStart({ saleId: null, nonce: ++nonce.current }); else { setNotice("Elige en la lista al cliente que te abonó."); search.current?.focus(); } }}
          className={`inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-5 font-semibold text-white shadow-[0_16px_30px_-18px_rgba(4,80,229,0.9)] hover:bg-[var(--vy-blue-700)] sm:flex-none ${focus}`}>
          <Plus aria-hidden="true" className="size-5" />Registrar abono</button>
      </div>
    </div>

    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--vy-text-muted)]" data-term-setting>
      {termEdit === null ? <>{term ? <span>Plazo de fiado: <strong className="text-[var(--vy-text)]">{plural(term.defaultTermDays, "día", "días")}</strong></span> : <span>Plazo de fiado: …</span>}
        {term && <button type="button" onClick={() => { setTermEdit(String(term.defaultTermDays)); setTermError(""); }} className={`min-h-11 font-semibold text-[var(--vy-blue-600)] ${focus}`}>Cambiar</button>}</>
        : <form onSubmit={event => { event.preventDefault(); void saveTerm(); }} className="flex flex-wrap items-end gap-2">
          <label htmlFor="term-days" className="grid gap-1 font-medium text-[var(--vy-text)]">Plazo de fiado (días)
            <input id="term-days" inputMode="numeric" maxLength={3} value={termEdit} onChange={event => setTermEdit(event.target.value)} className={`min-h-11 w-24 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 ${focus}`} /></label>
          <button type="submit" disabled={termBusy} className={`min-h-11 rounded-xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white ${focus}`}>Guardar</button>
          <button type="button" disabled={termBusy} onClick={() => { setTermEdit(null); setTermError(""); }} className={`min-h-11 rounded-xl border border-[#A9B5CC] bg-white px-4 font-semibold text-[var(--vy-text)] ${focus}`}>Cancelar</button>
        </form>}
      {termError && <span role="alert" className="w-full text-[#B42318]">{termError}</span>}
    </div>
    <p role="status" data-cartera-notice className="text-sm font-medium text-[var(--vy-blue-700)] empty:hidden">{notice || (askCustomer ? "Elige en la lista al cliente que te abonó." : "")}</p>

    <section aria-labelledby="cartera-figures" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <h2 id="cartera-figures" className="sr-only">Cifras de Cartera</h2>
      {summary ? <>
        <Figure tint="blue" icon={<Users className="size-5" />} title="Por cobrar" value={summary.debtTotal} sub={summary.debtCustomers === 0 ? "Nadie te debe" : plural(summary.debtCustomers, "cliente te debe", "clientes te deben")} />
        <Figure tint="red" icon={<AlertCircle className="size-5" />} title="Vencido" value={summary.overdueTotal} valueTone={summary.overdueTotal !== "0" ? "text-[#B42318]" : undefined} sub={plural(summary.overdueCustomers, "cliente", "clientes")} />
        <Figure tint="green" icon={<ArrowDown className="size-5" />} title="Cobrado este mes" value={summary.collectedThisMonth} valueTone="text-[#067647]" sub={plural(summary.receiptsThisMonth, "abono", "abonos")} />
        <Figure tint="violet" icon={<Heart className="size-5" />} title="Saldo a favor" value={summary.creditTotal} sub={plural(summary.creditCustomers, "cliente", "clientes")} />
      </> : [0, 1, 2, 3].map(i => <div key={i} aria-hidden="true" className="h-40 animate-pulse rounded-2xl bg-[#E6EEFF]" />)}
    </section>

    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtrar clientes">
      {FILTERS.map(chip => { const active = chip.id === filter;
        const tone = chip.id === "overdue" ? "text-[#B42318]" : chip.id === "due_soon" ? "text-[#B93815]" : chip.id === "current" ? "text-[#067647]" : chip.id === "credit" ? "text-[#5925DC]" : "text-[var(--vy-text)]";
        return <button key={chip.id} type="button" aria-pressed={active} data-filter={chip.id} onClick={() => navigate({ filtro: chip.id === "all" ? null : paramOfFilter(chip.id) })}
          className={`min-h-12 rounded-2xl border px-4 text-sm font-semibold ${active ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : `border-[var(--vy-border)] bg-white ${tone} hover:border-[var(--vy-blue-600)]`} ${focus}`}>
          {chip.label}{chip.id === "overdue" && summary ? ` · ${summary.overdueCustomers}` : ""}</button>; })}
      <label htmlFor="cartera-search" className="flex min-h-12 min-w-0 flex-1 basis-64 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
        <Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" /><span className="sr-only">Buscar cliente por nombre o teléfono</span>
        <input id="cartera-search" ref={search} maxLength={160} value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar cliente o teléfono" autoComplete="off"
          className="min-h-11 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" /></label>
    </div>

    <div className={`grid gap-5 lg:items-start ${panel && desktop ? "lg:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_30rem]" : ""}`}>
      <section aria-labelledby="cartera-list-title" className="min-w-0 space-y-3 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="cartera-list-title" className="flex items-center gap-2 text-xl font-bold text-[var(--vy-text)]"><ListOrdered aria-hidden="true" className="size-5 text-[var(--vy-blue-600)]" />Clientes que te deben</h2>
          <span className="text-sm font-semibold text-[var(--vy-blue-600)]">Vencidos primero</span>
        </div>
        {listError && <div role="alert" className="space-y-2 rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-4 text-sm text-[#7A271A]"><p>{listError}</p>
          <button type="button" onClick={refresh} className={`min-h-11 rounded-xl border border-[#A9B5CC] bg-white px-3 font-semibold text-[var(--vy-text)] ${focus}`}>Reintentar</button></div>}
        {listLoading && !listError && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando clientes…</p>}
        {rows && rows.length === 0 && !listLoading && <p data-cartera-empty className="rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-6 text-center text-sm text-[var(--vy-text-muted)]">
          {filter === "all" && !q ? "Nadie te debe por ahora. Cuando fíes una venta en Vender, el cliente aparecerá aquí."
            : filter === "all" ? "Nadie con saldo coincide con la búsqueda." : "Ningún cliente coincide con el filtro o la búsqueda."}
          {filter !== "all" && q && <button type="button" data-search-all onClick={() => navigate({ filtro: null })} className={`ml-1 min-h-11 font-semibold text-[var(--vy-blue-600)] ${focus}`}>Buscar en todos</button>}</p>}
        {rows && rows.length > 0 && <ul aria-label="Clientes" className="@container space-y-2">{rows.map(row => {
          const active = row.id === selected, link = BigInt(row.debt) > BigInt(0) ? whatsappLink(row.phone, reminderMessage(reminderOf(row, today), formatPesos, signer.name), signer.country) : null;
          const overLimit = row.creditLimit !== null && BigInt(row.debt) + BigInt(row.pendingOrderBalance) > BigInt(row.creditLimit);
          return <li key={row.id} data-cartera-row={row.id} data-status={row.status} className={`grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-2xl border p-3 @2xl:grid-cols-[auto_minmax(0,1fr)_auto] ${active ? "border-2 border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] bg-white"}`}>
            <span aria-hidden="true" className={`grid size-12 place-items-center rounded-full text-base font-bold ${STATUS_TONES[row.status]}`}>{initials(row.fullName)}</span>
            <button type="button" onClick={() => choose(row.id)} aria-current={active ? "true" : undefined} className={`grid min-w-0 gap-0.5 rounded-xl text-left ${focus}`}>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><span data-row-name title={row.fullName} className="line-clamp-2 min-w-0 max-w-full break-words font-semibold text-[var(--vy-text)]">{row.fullName}</span>
                {overLimit && <span className="rounded-full bg-[#FFF6ED] px-2 py-0.5 text-xs font-semibold text-[#B93815]">Supera cupo</span>}
                {row.archivedAt && <span className="rounded-full bg-[var(--vy-surface-soft)] px-2 py-0.5 text-xs text-[var(--vy-text-muted)]">Archivado</span>}</span>
              <span className="text-sm text-[var(--vy-text-muted)]">{oldestLine(row, today)}</span>
            </button>
            {/* F2-4c: in a narrow list (panel open, ~1160 px) the row has two lines; amount + status and the buttons wrap as groups. */}
            <div data-row-actions className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-2 @2xl:col-span-1">
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                <strong data-row-debt className="whitespace-nowrap text-lg text-[var(--vy-text)]">{formatPesos(BigInt(row.debt) > BigInt(0) ? row.debt : row.credit)}</strong>
                <span data-row-status className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${STATUS_TONES[row.status]}`}>{statusLabel(row)}</span></span>
              {(BigInt(row.debt) > BigInt(0) || link) && <span className="flex shrink-0 items-center gap-2">
                {BigInt(row.debt) > BigInt(0) && <button type="button" data-row-receipt onClick={() => choose(row.id, true)} aria-label={`Registrar abono de ${row.fullName}`}
                  className={`min-h-11 rounded-xl bg-[#E8EFFE] px-4 text-sm font-semibold text-[var(--vy-blue-700)] hover:bg-[#D6E2FF] ${focus}`}>Abono</button>}
                {link && <a href={link} target="_blank" rel="noopener noreferrer" data-row-whatsapp aria-label={`Recordar por WhatsApp a ${row.fullName}`}
                  className={`grid size-11 place-items-center rounded-xl bg-[#ECFDF3] text-[#067647] hover:bg-[#DCFAE6] ${focus}`}><MessageCircle aria-hidden="true" className="size-5" /></a>}</span>}
            </div>
          </li>; })}</ul>}
        {list?.nextCursor && !listLoading && <button type="button" data-load-more disabled={loadingMore} onClick={() => void loadMore()} className={`min-h-11 w-full rounded-xl border border-[#A9B5CC] bg-white px-4 font-semibold text-[var(--vy-text)] ${focus}`}>{loadingMore ? "Cargando…" : "Ver más clientes"}</button>}
        {offerOthers && <OtherCustomers key={q} q={q} revision={revision} selected={selected} onChoose={id => choose(id)} />}
        {selected && selectedRow === null && rows && !listLoading && !offerOthers && <p className="text-xs text-[var(--vy-text-muted)]">El cliente abierto no aparece con este filtro.</p>}
      </section>
      {panel && desktop && <aside aria-label="Cuenta del cliente" data-cartera-panel className="rounded-3xl bg-white p-5 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">{panel}</aside>}
    </div>
    <Sheet open={Boolean(panel) && !desktop} onOpenChange={value => { if (!value) choose(null); }} title="Cuenta del cliente">{!desktop && panel}</Sheet>
  </main>;
}
