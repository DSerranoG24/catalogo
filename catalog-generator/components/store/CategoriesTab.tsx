"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Notice, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { apiRequest } from "@/lib/api";
import { parseStoreCategories, storeFailure, type StoreCategories, type StoreCategory } from "@/lib/owner-store-ui.mjs";
import { Empty, heading, panel, plural, Switch } from "./ui";

const shownText = (row: { productCount: number; visibleCount: number }) => row.productCount ? `${row.visibleCount} de ${plural(row.productCount, "producto", "productos")} en tienda` : "Sin productos";

/** The categories of the inventory in the store: which ones are shown and in what order. Their names are edited in Inventario. */
export default function CategoriesTab({ onChanged }: { onChanged: (message?: string) => void }) {
  const [data, setData] = useState<StoreCategories | null>(null), [failure, setFailure] = useState<ReturnType<typeof storeFailure> | null>(null), [attempt, setAttempt] = useState(0);
  const command = useSafeCommand(storeFailure);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/store/categories").then(parseStoreCategories).then(value => { if (active) { setData(value); setFailure(null); } }, error => { if (active) setFailure(storeFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  const reload = () => { command.clearFailure(); setAttempt(value => value + 1); };
  // The whole list goes each time: a list that changed elsewhere is refused, never overwritten. The counts come back with a reading.
  const save = (categories: StoreCategory[], message: string) => void command.run({ action: "storeCategories", resourceId: "store", path: "/store/categories", method: "PUT", withRequestId: true, label: "Guardando…", body: { categories: categories.map(({ id, hidden }) => ({ id, hidden })) } },
    () => { setData(current => current && { ...current, categories }); setAttempt(value => value + 1); onChanged(message); });
  const rows = data?.categories ?? [], busy = Boolean(command.busy);
  function move(index: number, step: -1 | 1) {
    const next = [...rows], row = next[index]!;
    next[index] = next[index + step]!; next[index + step] = row;
    save(next, `${row.name} pasó al puesto ${index + step + 1}.`);
  }
  return <section aria-labelledby="store-categories-title" className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h2 id="store-categories-title" className={heading}>Categorías de la tienda</h2><p className="text-sm text-[var(--vy-text-muted)]">Elige cuáles se muestran y en qué orden. Si ocultas una, sus productos tampoco salen. Las que no tienen productos en tienda no aparecen.</p></div>
      <Link href="/dashboard/inventario" className={secondary}>Editarlas en Inventario</Link></div>
    {failure && <div className="mt-4"><Notice title={failure.title} detail={failure.action === "retry" ? "Comprueba tu conexión e inténtalo de nuevo." : failure.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice></div>}
    {command.failure && <div className="mt-4"><Notice title={command.failure.title} detail={command.failure.detail}>{command.failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={secondary}>Reintentar</button>}<button type="button" onClick={reload} className={secondary}>Recargar</button></Notice></div>}
    {!data && !failure && <p role="status" className="mt-4 text-sm text-[var(--vy-text-muted)]">Cargando categorías…</p>}
    {data && rows.length === 0 && <div className="mt-4"><Empty><p>Tu inventario no tiene categorías. Créalas en Inventario para ordenar la tienda.</p></Empty></div>}
    {rows.length > 0 && <ol aria-label="Categorías en el orden de la tienda" className="mt-3 divide-y divide-[var(--vy-border)]">{rows.map((row, index) => <li key={row.id} data-store-category={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
      <span className="flex shrink-0 gap-1"><button type="button" aria-label={`Subir ${row.name}`} disabled={busy || index === 0} onClick={() => move(index, -1)} className={`${secondary} w-11 !px-0`}><ArrowUp aria-hidden="true" className="size-5" /></button>
        <button type="button" aria-label={`Bajar ${row.name}`} disabled={busy || index === rows.length - 1} onClick={() => move(index, 1)} className={`${secondary} w-11 !px-0`}><ArrowDown aria-hidden="true" className="size-5" /></button></span>
      <div className="min-w-0 flex-1 basis-32"><p className="break-words font-bold text-[var(--vy-text)]">{row.name}</p><p className="text-sm text-[var(--vy-text-muted)]">{shownText(row)}</p></div>
      <span className="flex items-center gap-2"><Switch checked={!row.hidden} busy={busy} label={`Mostrar la categoría ${row.name}`} describedBy={`category-state-${row.id}`} onToggle={() => save(rows.map(item => item.id === row.id ? { ...item, hidden: !item.hidden } : item), row.hidden ? `${row.name} se muestra en la tienda.` : `${row.name} quedó oculta, con sus productos.`)} />
        <span id={`category-state-${row.id}`} className="w-14 text-sm font-medium text-[var(--vy-text)]">{row.hidden ? "Oculta" : "Visible"}</span></span></li>)}</ol>}
    {data && data.withoutCategory.productCount > 0 && <p data-store-others className="border-t border-[var(--vy-border)] pt-3 text-sm text-[var(--vy-text-muted)]"><strong className="text-[var(--vy-text)]">Otros</strong> · {shownText(data.withoutCategory)}. Reúne los productos sin categoría y va siempre al final.</p>}
  </section>;
}
