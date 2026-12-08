"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Plus, Search, Star } from "lucide-react";
import CatalogBannersPanel from "@/components/catalogs/CatalogBannersPanel";
import { Notice, Pill, Thumb, field, focus, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { apiRequest } from "@/lib/api";
import { parseFeatured, parseStoreProducts, storeFailure, type OwnerStore, type StoreRow } from "@/lib/owner-store-ui.mjs";
import { heading, panel, plural } from "./ui";

/** Up to five references, the last one first; the store shows them from three. Highlighting changes no data of the product. */
function Featured({ onChanged }: { onChanged: (message?: string) => void }) {
  const [data, setData] = useState<{ products: StoreRow[]; limit: number; minimum: number } | null>(null), [failure, setFailure] = useState<ReturnType<typeof storeFailure> | null>(null), [attempt, setAttempt] = useState(0);
  const [text, setText] = useState(""), [found, setFound] = useState<{ q: string; products: StoreRow[]; error: string } | null>(null);
  const command = useSafeCommand(storeFailure), reload = () => { command.clearFailure(); setAttempt(value => value + 1); };
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/store/featured").then(parseFeatured).then(value => { if (active) { setData(value); setFailure(null); } }, error => { if (active) setFailure(storeFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  const q = text.trim(), full = data ? data.products.length >= data.limit : true;
  useEffect(() => {
    if (q.length < 2 || full) return;
    let active = true;
    const timer = setTimeout(() => void apiRequest<unknown>(`/store/products?${new URLSearchParams({ filter: "visible", q })}`).then(parseStoreProducts)
      .then(value => { if (active) setFound({ q, products: value.products.slice(0, 8), error: "" }); }, error => { if (active) setFound({ q, products: [], error: storeFailure(error).title }); }), 300);
    return () => { active = false; clearTimeout(timer); };
  }, [q, full]);
  const save = (row: StoreRow, featured: boolean) => void command.run({ action: "storeFeatured", resourceId: row.id, path: "/store/featured", method: "PUT", withRequestId: true, label: featured ? "Destacando…" : "Quitando…", body: { productId: row.id, featured } },
    () => { if (featured) setText(""); setAttempt(value => value + 1); onChanged(featured ? `${row.name} está entre los destacados.` : `${row.name} ya no está entre los destacados.`); });
  const visible = data?.products.filter(row => row.store.visible).length ?? 0, options = found && found.q === q ? found.products.filter(row => !data?.products.some(item => item.id === row.id)) : [];
  return <section aria-labelledby="store-featured-title" className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="store-featured-title" className={heading}>Productos destacados</h2>{data && <span data-featured-count className="text-sm font-semibold text-[var(--vy-text-muted)]">{data.products.length} de {data.limit}</span>}</div>
    <p className="text-sm text-[var(--vy-text-muted)]">Salen primero en tu tienda. El último que destacas va de primero.</p>
    {data && visible < data.minimum && <p data-featured-warning className="mt-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] px-4 py-3 text-sm font-medium text-[#B93815]">{`La sección aparece con al menos ${data.minimum} destacados en tienda. ${visible === 0 ? "Ahora no hay ninguno." : `Ahora hay ${visible}.`}`}</p>}
    {failure && <div className="mt-4"><Notice title={failure.title} detail={failure.action === "retry" ? "Comprueba tu conexión e inténtalo de nuevo." : failure.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice></div>}
    {command.failure && <div className="mt-4"><Notice title={command.failure.title} detail={command.failure.detail}>{command.failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={secondary}>Reintentar</button>}<button type="button" onClick={reload} className={secondary}>Recargar</button></Notice></div>}
    {!data && !failure && <p role="status" className="mt-4 text-sm text-[var(--vy-text-muted)]">Cargando destacados…</p>}
    {data && data.products.length > 0 && <ul aria-label="Productos destacados" className="mt-2 divide-y divide-[var(--vy-border)]">{data.products.map(row => <li key={row.id} data-featured={row.id} className="flex flex-wrap items-center gap-3 py-3"><Thumb url={row.imageUrl} size="size-12" />
      <div className="min-w-0 flex-1 basis-36"><p className="flex items-center gap-1.5 font-bold text-[var(--vy-text)]"><Star aria-hidden="true" className="size-4 shrink-0 fill-[#F5A700] text-[#F5A700]" /><Link href={`/dashboard/inventario?producto=${row.id}`} className={`min-w-0 break-words hover:text-[var(--vy-blue-700)] ${focus}`}>{row.name}</Link></p>{!row.store.visible && <Pill tone="low">No sale en la tienda ahora</Pill>}</div>
      <button type="button" aria-label={`Quitar ${row.name} de destacados`} disabled={Boolean(command.busy)} onClick={() => save(row, false)} className={secondary}>Quitar</button></li>)}</ul>}
    {data && (full ? <p className="mt-3 text-sm text-[var(--vy-text-muted)]">Ya tienes {data.limit} destacados. Quita uno para agregar otro.</p> : <div className="mt-4 space-y-2">
      <label htmlFor="featured-search" className="text-sm font-medium text-[var(--vy-text)]">Agregar un producto que está en tienda</label>
      <div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-5 text-[var(--vy-text-muted)]" /><input id="featured-search" maxLength={100} value={text} onChange={event => setText(event.target.value)} autoComplete="off" placeholder="Busca por nombre" className={`${field} !pl-10`} /></div>
      {q.length >= 2 && found?.q === q && <p role="status" className={options.length ? "sr-only" : "text-sm text-[var(--vy-text-muted)]"}>{found.error ? `${found.error}.` : options.length ? plural(options.length, "resultado", "resultados") : "Ningún otro producto en tienda coincide."}</p>}
      {q.length >= 2 && options.length > 0 && <ul aria-label="Resultados para destacar" className="space-y-1">{options.map(row => <li key={row.id}><button type="button" data-add-featured={row.id} disabled={Boolean(command.busy)} onClick={() => save(row, true)} className={`flex min-h-14 w-full items-center gap-3 rounded-2xl border border-[var(--vy-border)] px-3 py-2 text-left hover:border-[var(--vy-blue-600)] ${focus}`}><Thumb url={row.imageUrl} size="size-10" /><span className="min-w-0 flex-1 break-words font-semibold text-[var(--vy-text)]"><span className="sr-only">Destacar </span>{row.name}</span><Plus aria-hidden="true" className="size-5 text-[var(--vy-blue-600)]" /></button></li>)}</ul>}
    </div>)}
  </section>;
}

export default function HighlightsTab({ store, onChanged }: { store: OwnerStore; onChanged: (message?: string) => void }) {
  return <div className="space-y-5"><CatalogBannersPanel catalogId={store.id} archived={Boolean(store.archivedAt)} onChanged={() => onChanged()} /><Featured onChanged={onChanged} /></div>;
}
