"use client";

import Link from "next/link";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { ArrowRight, Info, Search, Star } from "lucide-react";
import { Notice, Thumb, TONES, focus, secondary, useInventoryCommand } from "@/components/inventory-v2/shared";
import { STORE_VISIBILITY_PATH } from "@/components/inventory-v2/store";
import { apiRequest } from "@/lib/api";
import { parseCategories, parseStoreVisibility, shownByOwner, visibilityMessage, type Category } from "@/lib/inventory-v2-ui.mjs";
import { clientView, rowDetail, storePrice, type StoreFilter, type StoreRow } from "@/lib/owner-store-ui.mjs";
import type { ProductList, ProductQuery } from "./StorePage";
import { Empty, panel, Switch } from "./ui";

const CHIPS: { id: StoreFilter; text: string; tone: string }[] = [
  { id: "all", text: "Todos", tone: "text-[var(--vy-text)]" }, { id: "visible", text: "En tienda", tone: "text-[var(--vy-text)]" }, { id: "hidden", text: "Ocultos", tone: "text-[var(--vy-text)]" },
  { id: "noPhoto", text: "Sin foto", tone: "text-[#B93815]" }, { id: "noPrice", text: "Sin precio", tone: "text-[#B42318]" }, { id: "offer", text: "En oferta", tone: "text-[#5925DC]" },
];
const REASONS = [["HIDDEN", "Oculto", TONES.muted], ["CATEGORY_HIDDEN", "Categoría oculta", TONES.muted], ["NO_PHOTO", "Sin foto", TONES.low], ["NO_PRICE", "Sin precio", TONES.out]] as const;
const GRID = "@min-[40rem]:grid-cols-[minmax(0,1fr)_9.25rem_8rem_8.75rem] @min-[40rem]:gap-x-2 @4xl:grid-cols-[minmax(0,1fr)_11rem_10rem_11rem]";

export default function ProductsTab({ query, onQuery, list, current, onChanged, onReload }: { query: ProductQuery; onQuery: Dispatch<SetStateAction<ProductQuery>>; list: ProductList | null; current: boolean; onChanged: (message?: string) => void; onReload: () => void }) {
  const [text, setText] = useState(query.q), [categories, setCategories] = useState<Category[]>([]);
  // What the last switches answered, until the list comes back with it.
  const [saved, setSaved] = useState<{ list: ProductList | null; rows: Map<string, StoreRow["store"]> }>({ list: null, rows: new Map() });
  const command = useInventoryCommand(onReload), [sending, setSending] = useState("");
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/inventory/categories").then(parseCategories).then(value => { if (active) setCategories(value); }, () => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => { const q = text.trim(); onQuery(value => value.q === q ? value : { ...value, q, page: 1 }); }, 300);
    return () => clearTimeout(timer);
  }, [text, onQuery]);
  const counts = list?.data?.counts, rows = (list?.data?.products ?? []).map(row => ({ ...row, store: (saved.list === list ? saved.rows.get(row.id) : undefined) ?? row.store }));
  const filtered = Boolean(query.q || query.categoryId || query.filter !== "all");
  function toggle(row: StoreRow) {
    const shown = shownByOwner(row.store);
    setSending(row.id);
    void command.send({ action: "storeVisibility", resourceId: row.id, path: STORE_VISIBILITY_PATH, label: shown ? "Ocultando de la tienda…" : "Mostrando en la tienda…", body: { productIds: [row.id], storeHidden: shown } }, reply => {
      const answer = parseStoreVisibility(reply);
      setSaved(previous => ({ list, rows: new Map([...(previous.list === list ? previous.rows : []), ...answer.map(item => [item.id, item.store] as const)]) }));
      onChanged(`${row.name}: ${visibilityMessage(answer, shown)}`);
    });
  }
  return <div className="space-y-4">
    <div data-inventory-note className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-[#D6E2FF] bg-[#EEF3FF] px-4 py-2.5 text-[#123A8C]">
      <p className="flex min-w-0 flex-1 basis-72 items-center gap-3 text-sm sm:text-base"><Info aria-hidden="true" className="size-5 shrink-0" /><span>Precio, fotos, ofertas y existencias se editan en <strong>Inventario</strong>. Aquí solo eliges qué se muestra. Los servicios no salen en la tienda.</span></p>
      <Link href="/dashboard/inventario" className={`inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl font-semibold text-[var(--vy-blue-600)] hover:underline ${focus}`}>Ir a Inventario<ArrowRight aria-hidden="true" className="size-4" /></Link></div>
    <div className="flex flex-wrap gap-3">
      <div role="search" className="flex min-h-12 min-w-0 flex-1 basis-72 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25"><Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
        <label htmlFor="store-search" className="sr-only">Buscar un producto de tu inventario</label><input id="store-search" maxLength={100} value={text} onChange={event => setText(event.target.value)} autoComplete="off" enterKeyHint="search" placeholder="Busca un producto de tu inventario" className="min-h-11 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" /></div>
      <label htmlFor="store-category" className="sr-only">Categoría</label>
      <select id="store-category" value={query.categoryId} onChange={event => { const categoryId = event.target.value; onQuery(value => ({ ...value, categoryId, page: 1 })); }} className={`min-h-12 w-full rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 font-semibold text-[var(--vy-text)] sm:w-auto sm:max-w-60 ${focus}`}>
        <option value="">Categoría: Todas</option><option value="none">Sin categoría</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select>
    </div>
    <div role="group" aria-label="Filtrar productos" className="flex flex-wrap gap-2">{CHIPS.map(chip => <button key={chip.id} type="button" data-chip={chip.id} aria-pressed={query.filter === chip.id} onClick={() => onQuery(value => ({ ...value, filter: chip.id, page: 1 }))}
      className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${query.filter === chip.id ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : `border-[var(--vy-border)] bg-white ${chip.tone} hover:border-[var(--vy-blue-600)]`} ${focus}`}>{chip.text}{counts ? ` · ${counts[chip.id]}` : ""}</button>)}</div>
    {command.failureView}
    <section aria-labelledby="store-list-title" aria-busy={!current} className={`@container ${panel}`}><h2 id="store-list-title" className="sr-only">Productos</h2>
      {list?.failure && current && <Notice title={list.failure.title} detail={list.failure.detail}><button type="button" onClick={onReload} className={secondary}>Reintentar</button></Notice>}
      {!list && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando productos…</p>}
      {current && !list?.failure && rows.length === 0 && <Empty><p>{filtered ? "Ningún producto coincide con la búsqueda o el filtro." : "Tu inventario todavía no tiene productos para la tienda."}</p>{!filtered && <Link href="/dashboard/inventario" className={secondary}>Agregar en Inventario</Link>}</Empty>}
      {rows.length > 0 && <>
        <div aria-hidden="true" className={`hidden gap-3 border-b border-[var(--vy-border)] pb-3 text-xs font-bold uppercase tracking-wide text-[var(--vy-text-muted)] @min-[40rem]:grid ${GRID}`}><span>Producto</span><span>Precio en tienda</span><span>Lo que ve el cliente</span><span>Mostrar en tienda</span></div>
        <ul aria-label="Productos de la tienda" className="divide-y divide-[var(--vy-border)]">{rows.map(row => {
          const price = storePrice(row), client = clientView(row), reason = REASONS.find(([code]) => row.store.reasons.includes(code));
          return <li key={row.id} data-store-row={row.id} className={`grid grid-cols-2 items-center gap-x-3 gap-y-2 py-3.5 ${GRID}`}>
            <div className="col-span-2 flex min-w-0 items-center gap-3 @min-[40rem]:col-span-1"><Thumb url={row.imageUrl} />
              <div className="min-w-0"><Link href={`/dashboard/inventario?producto=${row.id}`} className={`font-bold text-[var(--vy-text)] hover:text-[var(--vy-blue-700)] ${focus}`}><span className="break-words">{row.name}</span><span className="sr-only">, abrir en Inventario</span></Link>
                {row.featured && <span data-row-featured className="ml-1.5 inline-block align-text-bottom"><Star aria-hidden="true" className="size-4 fill-[#F5A700] text-[#F5A700]" /><span className="sr-only">Destacado</span></span>}
                <p className="text-sm text-[var(--vy-text-muted)]">{rowDetail(row)}</p></div></div>
            <div data-row-price className="min-w-0"><span className="sr-only">Precio en tienda: </span>{price.main ? <p className="font-bold text-[var(--vy-text)]"><span className="whitespace-nowrap">{price.main}</span>{price.list && <span className="ml-1.5 rounded-full bg-[#FDE7F0] px-2 py-0.5 text-xs font-semibold text-[#B01552]">Oferta</span>}</p> : <p className="font-semibold text-[#B42318]">Sin precio</p>}
              {(price.list || price.detail) && <p className="text-xs text-[var(--vy-text-muted)]">{price.list && <><span className="sr-only">antes </span><s>{price.list}</s> </>}{price.detail}</p>}</div>
            <div data-row-client={row.availability}><span className="sr-only">Lo que ve el cliente: </span><span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${TONES[client.tone]}`}>{client.label}</span>{client.detail && <p className="mt-0.5 text-xs text-[var(--vy-text-muted)]">{client.detail}</p>}</div>
            <div className="col-span-2 flex items-center gap-1 @min-[40rem]:col-span-1"><Switch checked={shownByOwner(row.store)} busy={Boolean(command.busy) && sending === row.id} label={`Mostrar ${row.name} en la tienda`} describedBy={`store-state-${row.id}`} onToggle={() => toggle(row)} />
              <span id={`store-state-${row.id}`} data-row-state className={row.store.visible ? "text-sm font-medium text-[var(--vy-text)]" : `inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${reason?.[2] ?? TONES.muted}`}>{row.store.visible ? "En tienda" : reason?.[1] ?? "No sale"}</span></div>
          </li>;
        })}</ul></>}
      {(query.page > 1 || list?.data?.hasMore) && <div className="mt-3 flex items-center justify-between gap-2"><button type="button" disabled={query.page === 1} onClick={() => onQuery(value => ({ ...value, page: value.page - 1 }))} className={secondary}>Anterior</button><span className="text-sm">Página {query.page}</span>
        <button type="button" data-next-page disabled={!list?.data?.hasMore} onClick={() => onQuery(value => ({ ...value, page: value.page + 1 }))} className={secondary}>Siguiente</button></div>}
    </section>
  </div>;
}
