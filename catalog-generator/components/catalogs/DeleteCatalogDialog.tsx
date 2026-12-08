"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertDialog, AlertDialogCancel, DialogActions, dialogStyles } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ApiError, apiRequest, type Catalog } from "@/lib/api";

type Preview = { name: string; slug: string; products: number; photos: number; categories: number; banners: number; reviews: number; orders: number; ordersWithSale: number };
/** The same reading as the API: HTML collapses spaces, so the owner cannot see them. */
const visibleName = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
const errorText = (failure: unknown, fallback: string) => {
  // During a deployment this page may arrive before its API route.
  if (failure instanceof ApiError && failure.code === "ROUTE_NOT_FOUND") return "Esta función se está publicando. Inténtalo de nuevo en unos minutos.";
  return failure instanceof Error ? failure.message : fallback;
};

/** «Eliminar la tienda»: what is deleted, and the name of the store as confirmation. Mount it only while open. */
export default function DeleteCatalogDialog({ catalog, onClose, onDeleted }: { catalog: Pick<Catalog, "id" | "name"> & { businessSaved?: boolean }; onClose: () => void; onDeleted: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reload, setReload] = useState(0);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // One key per intention: a retry after a lost answer gets the receipt of the first one.
  const operation = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ preview: Preview }>(`/catalogs/${catalog.id}/deletion-preview`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setPreview(result.preview); })
      .catch(failure => { if (!controller.signal.aborted) setError(errorText(failure, "No se pudo leer la tienda.")); });
    return () => controller.abort();
  }, [catalog.id, reload]);

  const blocked = Boolean(preview?.ordersWithSale);
  const matches = preview !== null && visibleName(name) === visibleName(preview.name);

  async function remove(event: FormEvent) {
    event.preventDefault();
    if (!matches || blocked || busy) return;
    setBusy(true); setError("");
    operation.current ??= crypto.randomUUID();
    try {
      await apiRequest(`/catalogs/${catalog.id}/delete-permanently`, { method: "POST", body: JSON.stringify({ operationId: operation.current, name }) });
      onDeleted();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500 && ![408, 429].includes(failure.status)) operation.current = null;
      setError(errorText(failure, "No se pudo eliminar la tienda."));
      setBusy(false);
    }
  }

  const rows: [string, number][] = preview ? [["Pedidos", preview.orders], ["Banners", preview.banners],
    // Of the catalog before the inventory: only the accounts that had one still keep them.
    ...([["Productos del catálogo anterior", preview.products], ["Fotos del catálogo anterior", preview.photos], ["Categorías del catálogo anterior", preview.categories], ["Reseñas", preview.reviews]] as [string, number][]).filter(([, value]) => value > 0)] : [];
  return <AlertDialog theme="panel" open onOpenChange={open => { if (!open && !busy) onClose(); }} busy={busy} title="Eliminar la tienda definitivamente"
    description={<>Vas a borrar «{catalog.name}» con todo su contenido. No se puede deshacer.</>}>
    {!preview && !error && <p role="status" className="mt-4 text-sm text-[var(--vy-text-muted)]">Contando lo que se borrará…</p>}
    {preview && <>
      <dl className="mt-4 grid grid-cols-2 gap-2">
        {rows.map(([label, value]) => <div key={label} className="rounded-xl bg-[var(--vy-surface-soft)] px-3 py-2"><dt className="text-xs text-[var(--vy-text-muted)]">{label}</dt><dd className="text-lg font-semibold tabular-nums text-[var(--vy-text)]">{value.toLocaleString("es-CO")}</dd></div>)}
      </dl>
      <p className="mt-3 text-sm leading-6 text-[var(--vy-text-muted)]">{catalog.businessSaved ? "También se borran las imágenes de los banners. Los datos de Mi negocio, tus clientes, tus ventas y tu inventario se conservan." : "También se borran los datos del negocio, el logo y las imágenes de los banners. Tus clientes, tus ventas y tu inventario se conservan."}</p>
    </>}
    {blocked && <p className={dialogStyles.warning}>{preview!.ordersWithSale === 1 ? "Un pedido de esta tienda se convirtió en venta" : `${preview!.ordersWithSale} pedidos de esta tienda se convirtieron en ventas`}, así que no se puede eliminar. Puedes pasarla a borrador: deja de ser pública y conserva su historial.</p>}
    <form onSubmit={remove}>
      {preview && !blocked && <div className="mt-5">
        <label htmlFor="delete-catalog-name" className="text-sm font-medium text-[var(--vy-text)]">Escribe <strong className="break-words">{visibleName(preview.name)}</strong> para confirmar</label>
        <Input id="delete-catalog-name" className="mt-2" value={name} onChange={event => setName(event.target.value)} disabled={busy} autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </div>}
      {error && <p role="alert" className="mt-4 rounded-xl border border-[#F3C5C0] bg-[#FDF1F0] p-3 text-sm text-[#A3261B]">{error}</p>}
      <DialogActions>
        <AlertDialogCancel disabled={busy} label={blocked ? "Cerrar" : "Cancelar"} />
        {!preview && error && <Button onClick={() => { setError(""); setReload(value => value + 1); }}>Reintentar</Button>}
        {preview && !blocked && <Button type="submit" variant="destructive" disabled={!matches} loading={busy}>{busy ? "Eliminando…" : "Eliminar definitivamente"}</Button>}
      </DialogActions>
    </form>
  </AlertDialog>;
}
