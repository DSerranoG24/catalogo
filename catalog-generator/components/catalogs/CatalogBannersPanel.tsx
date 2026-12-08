"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { Button } from "@/components/ui/Button";
import { AlertDialog, AlertDialogCancel, DialogActions } from "@/components/ui/Dialog";
import { apiRequest, ApiError, } from "@/lib/api";
import { parseStoreCategories } from "@/lib/owner-store-ui.mjs";
import { readBanners, type CatalogBanner } from "@/lib/catalog-highlights";

const BannerEditor = dynamic(() => import("./CatalogBannerEditor"), { ssr: false, loading: () => <p role="status">Cargando editor de banners…</p> });
/** Up to three banners of 16:9. Each goes to a reference or a category of the inventory, or to a link; one whose target is not shown is left out. */
export default function CatalogBannersPanel({ catalogId, archived, onChanged }: { catalogId: string; archived: boolean; onChanged: () => void }) {
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [banners, setBanners] = useState<CatalogBanner[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editor, setEditor] = useState<{ banner: CatalogBanner | null } | null>(null);
  const [deleting, setDeleting] = useState<CatalogBanner | null>(null);
  const busyRef = useRef(false), mounted = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null), returnFocus = useRef(false);
  useEffect(() => {
    if (!editor && !deleting && !busy && returnFocus.current) {
      returnFocus.current = false;
      if (addButton.current && !addButton.current.disabled) addButton.current.focus(); else heading.current?.focus();
    }
  }, [editor, deleting, busy]);
  const read = useCallback(async (signal?: AbortSignal) => readBanners(await apiRequest<unknown>(`/catalogs/${catalogId}/banners`, { signal })), [catalogId]);
  useEffect(() => {
    mounted.current = true; const controller = new AbortController();
    async function load() {
      try { const rows = await read(controller.signal); if (!controller.signal.aborted) { setBanners(rows); setReady(true); } }
      catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "No se pudieron cargar los banners."); }
    }
    void load(); return () => { mounted.current = false; controller.abort(); };
  }, [read]);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/store/categories").then(parseStoreCategories).then(value => { if (active) setCategories(value.categories); }, () => undefined);
    return () => { active = false; };
  }, []);
  async function refresh() {
    try { const rows = await read(); if (mounted.current) { setBanners(rows); setReady(true); } return rows; }
    catch (failure) { if (mounted.current) { setReady(false); setError(failure instanceof Error ? failure.message : "No se pudo confirmar el estado de los banners."); } return null; }
  }
  async function mutate(work: () => Promise<unknown>, success: string, creating = false) {
    if (busyRef.current || archived || !ready) return false;
    busyRef.current = true; setBusy(true); setError(""); setMessage("");
    try {
      await work(); await refresh();
      if (mounted.current) { setMessage(success); onChanged(); }
      return true;
    } catch (failure) {
      await refresh();
      if (mounted.current) {
        setError(failure instanceof Error ? failure.message : "No se pudo completar la operación.");
        // A lost POST response may have committed: require review before another creation.
        if (creating && (!(failure instanceof ApiError) || failure.status >= 500)) {
          setReady(false); setError("No se pudo confirmar la creación. Consulta los banners y revisa si se guardó antes de reintentar.");
        }
      }
      return false;
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }
  function closeEditor() { returnFocus.current = true; setEditor(null); }
  async function save(data: FormData, id?: string) {
    const ok = await mutate(() => apiRequest<unknown>(`/catalogs/${catalogId}/banners${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body: data }), "Banner guardado.", !id);
    if (ok && mounted.current) closeEditor();
    return ok;
  }
  async function move(index: number, delta: number) {
    const ids = banners.map(banner => banner.id); const destination = index + delta;
    if (destination < 0 || destination >= ids.length) return;
    [ids[index], ids[destination]] = [ids[destination], ids[index]];
    await mutate(() => apiRequest<unknown>(`/catalogs/${catalogId}/banners/order`, { method: "PUT", body: JSON.stringify({ ids }) }), "Orden de los banners actualizado.");
  }
  return <section aria-labelledby="catalog-banners-heading" className="min-w-0 rounded-3xl bg-white p-4 text-[var(--vy-text)] shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 ref={heading} tabIndex={-1} id="catalog-banners-heading" className="text-lg font-bold">Banners</h2><span className="text-sm">{ready ? `${banners.length} de 3 banners` : "Consultando banners…"}</span></div>
    <p className="mt-2 text-sm">Imágenes grandes al inicio de tu tienda. Cada una lleva a un producto, una categoría o un enlace.</p>
    {archived && <p className="mt-2 text-sm">Publica la tienda para cambiar sus banners.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-[#9f1239]">{error}</p>}
    {message && <p role="status" className="mt-3 text-sm">{message}</p>}
    {!ready && <Button variant="outline" disabled={busy} className="mt-3" onClick={() => void refresh()}>Consultar banners antes de reintentar</Button>}
    {ready && banners.length === 3 && <p id="banner-limit" className="mt-3 text-sm">Límite de 3 banners alcanzado. Elimina uno para agregar otro; los inactivos también cuentan.</p>}
    <Button ref={addButton} variant="outline" className="mt-4" disabled={archived || busy || !ready || banners.length >= 3 || editor !== null} aria-describedby={banners.length >= 3 ? "banner-limit" : undefined} onClick={() => setEditor({ banner: null })}>Agregar banner</Button>
    <ul className="mt-4 grid gap-4 sm:grid-cols-2">{banners.map((banner, index) => <li key={banner.id} className="min-w-0 rounded-xl border border-[#cbd5e1] p-3">
      <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-[#e2e8f0]"><Image src={banner.imageUrl} alt="" fill unoptimized sizes="(max-width: 640px) 90vw, 500px" className="object-cover object-center" /></div>
      <h3 className="mt-2 break-words font-semibold">{banner.title}</h3><p className="text-sm">Posición {index + 1} · {banner.active ? "Activo" : "Inactivo"}</p>
      {banner.target !== undefined && banner.linkType !== "EXTERNAL" && <p data-banner-target className="break-words text-sm text-[var(--vy-text-muted)]">Lleva a {banner.target ? banner.target.name : "un destino que ya no existe"}</p>}
      {banner.target !== undefined && banner.linkType !== "EXTERNAL" && !banner.target?.visible && <p data-banner-hidden className="mt-1 rounded-lg bg-[#FFF6ED] px-3 py-2 text-sm font-medium text-[#B93815]">No sale: su destino no se ve en la tienda.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={archived || busy || !ready || editor !== null || index === 0} aria-label={`Subir ${banner.title}`} onClick={() => void move(index, -1)}>Subir</Button>
        <Button variant="outline" size="sm" disabled={archived || busy || !ready || editor !== null || index === banners.length - 1} aria-label={`Bajar ${banner.title}`} onClick={() => void move(index, 1)}>Bajar</Button>
        <Button variant="secondary" size="sm" disabled={archived || busy || !ready || editor !== null} aria-label={`Editar ${banner.title}`} onClick={() => setEditor({ banner })}>Editar</Button>
        <Button variant="outline" size="sm" disabled={archived || busy || !ready || editor !== null} aria-label={`${banner.active ? "Desactivar" : "Activar"} ${banner.title}`} onClick={() => void mutate(() => apiRequest<unknown>(`/catalogs/${catalogId}/banners/${banner.id}`, { method: "PUT", body: JSON.stringify({ active: !banner.active }) }), "Estado del banner actualizado.")}>{banner.active ? "Desactivar" : "Activar"}</Button>
        <Button variant="destructive-ghost" size="sm" disabled={archived || busy || !ready || editor !== null} aria-label={`Eliminar ${banner.title}`} onClick={() => setDeleting(banner)}>Eliminar</Button>
      </div>
    </li>)}</ul>
    {editor && <BannerEditor key={editor.banner?.id ?? "new"} banner={editor.banner} categories={categories} disabled={busy || archived || !ready} onSave={save} onCancel={closeEditor} />}
    <AlertDialog open={deleting !== null} onOpenChange={open => { if (!busy && !open) setDeleting(null); }} busy={busy} title="Eliminar banner" description={`¿Eliminar “${deleting?.title ?? ""}”?`}>
      {error && <p role="alert">{error}</p>}
      <DialogActions><AlertDialogCancel disabled={busy} /><Button variant="destructive" disabled={busy || archived} onClick={async () => { if (!deleting) return; const ok = await mutate(() => apiRequest<unknown>(`/catalogs/${catalogId}/banners/${deleting.id}`, { method: "DELETE" }), "Banner eliminado."); if (ok) { returnFocus.current = true; setDeleting(null); } }}>Eliminar banner</Button></DialogActions>
    </AlertDialog>
  </section>;
}
