"use client";

import { useState, type FormEvent } from "react";
import { AlertDialog, AlertDialogCancel, DialogActions } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { apiRequest } from "@/lib/api";

type StoredFile = { path: string; bytes: number | null; uploadedAt: string | null };
type Review = { listId: string; listHash: string; bucket: string; reviewed: number; recent: number; queued: number; limit: number; total: number; totalBytes: number; files: StoredFile[]; unknown: { total: number; files: StoredFile[] } };
const number = (value: number) => value.toLocaleString("es-CO");
const size = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB` : `${number(Math.ceil(bytes / 1024))} KB`;
const date = (value: string | null) => value ? new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeZone: "America/Bogota" }).format(new Date(value)) : "Sin fecha";
const files = (value: number) => `${number(value)} ${value === 1 ? "archivo" : "archivos"}`;

function FileTable({ label, rows }: { label: string; rows: StoredFile[] }) {
  return <div role="region" aria-label={label} tabIndex={0} className="mt-3 max-h-80 overflow-auto rounded-xl border border-[var(--vy-border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]">
    <table className="w-full text-left text-sm"><caption className="sr-only">{label}</caption>
      <thead className="sticky top-0 bg-[var(--vy-surface-soft)]"><tr><th scope="col" className="px-3 py-2">Archivo</th><th scope="col" className="px-3 py-2">Subido</th><th scope="col" className="px-3 py-2 text-right">Tamaño</th></tr></thead>
      <tbody>{rows.map(file => <tr key={file.path} className="border-t border-[var(--vy-border)]"><td className="break-all px-3 py-2 font-mono text-xs">{file.path}</td><td className="whitespace-nowrap px-3 py-2">{date(file.uploadedAt)}</td><td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{file.bytes === null ? "—" : size(file.bytes)}</td></tr>)}</tbody>
    </table>
  </div>;
}

/** Platform administrator: files that no row uses. Reviewing only reads; deleting needs the list on screen and the word ELIMINAR. */
export default function StorageOrphansPanel() {
  const [review, setReview] = useState<Review | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true); setError(""); setNotice(""); setReview(null);
    try { setReview((await apiRequest<{ review: Review }>("/admin/storage/orphans")).review); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo revisar el almacenamiento."); }
    finally { setLoading(false); }
  }
  async function remove(event: FormEvent) {
    event.preventDefault();
    if (!review || word !== "ELIMINAR" || busy) return;
    setBusy(true); setError("");
    try {
      const result = await apiRequest<{ queued: number; remaining: number }>("/admin/storage/orphans/delete", { method: "POST", body: JSON.stringify({ listId: review.listId, listHash: review.listHash, confirmation: word }) });
      setNotice(`${files(result.queued)} en cola para borrarse en los próximos minutos.${result.remaining ? ` Quedan ${number(result.remaining)}: vuelve a revisar para continuar.` : ""}`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "No se pudo completar el borrado. Vuelve a revisar el almacenamiento."); }
    // Used or refused, this list is no longer valid.
    finally { setReview(null); setBusy(false); setConfirming(false); setWord(""); }
  }

  return <section className="vy-theme mt-10 min-w-0 rounded-3xl border border-[var(--vy-border)] bg-white p-5 text-[var(--vy-text)] sm:p-7" aria-labelledby="orphans-title" aria-busy={loading}>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="orphans-title" className="text-xl font-semibold">Imágenes sin uso</h2><Button onClick={() => void load()} loading={loading}>{loading ? "Revisando…" : "Revisar almacenamiento"}</Button></div>
    <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--vy-text-muted)]">Compara los archivos guardados con los productos, banners, logos, categorías y fotos del inventario de todas las cuentas. Revisar no borra nada. Los archivos de las últimas 24 horas nunca aparecen.</p>
    {loading && <p role="status" className="mt-4 text-sm">Revisando todos los archivos. Puede tardar hasta un minuto.</p>}
    {error && <p role="alert" className="mt-4 rounded-xl border border-[#F3C5C0] bg-[#FDF1F0] p-3 text-sm text-[#A3261B]">{error}</p>}
    {notice && <p role="status" className="mt-4 rounded-xl bg-[var(--vy-blue-100)] p-3 text-sm">{notice}</p>}
    {review && <div className="mt-5">
      <p className="font-semibold">{review.total ? `${files(review.total)} sin uso (${size(review.totalBytes)})` : "No hay imágenes sin uso."}</p>
      <p className="mt-1 text-sm text-[var(--vy-text-muted)]">{files(review.reviewed)} en «{review.bucket}». Recientes, sin revisar: {number(review.recent)}. Ya en cola de borrado: {number(review.queued)}.</p>
      {review.total > 0 && <>
        {review.total > review.files.length && <p className="mt-2 text-sm">Se muestran y se borran de a {number(review.limit)} por vez.</p>}
        <FileTable label="Imágenes sin uso" rows={review.files} />
        <div className="mt-4"><Button variant="destructive" onClick={() => setConfirming(true)}>Borrar {review.files.length === 1 ? "este archivo" : `estos ${number(review.files.length)} archivos`}</Button></div>
      </>}
      {review.unknown.total > 0 && <div className="mt-6"><h3 className="font-semibold">{files(review.unknown.total)} con una ruta desconocida</h3><p className="mt-1 text-sm text-[var(--vy-text-muted)]">La aplicación no guarda archivos con esta ruta. No se borran desde aquí: revísalos a mano en Cloudflare R2 o en Supabase.</p><FileTable label="Archivos con una ruta desconocida" rows={review.unknown.files} /></div>}
    </div>}
    <AlertDialog theme="panel" open={confirming && review !== null} onOpenChange={open => { if (!open && !busy) { setConfirming(false); setWord(""); } }} busy={busy} title="¿Borrar las imágenes sin uso?"
      description={<>Se {review?.files.length === 1 ? "borrará" : "borrarán"} {files(review?.files.length ?? 0)} de la lista que acabas de ver. No se puede deshacer.</>}>
      <form onSubmit={remove}>
        <label htmlFor="orphans-word" className="mt-4 block text-sm font-medium">Escribe <strong>ELIMINAR</strong> para confirmar</label>
        <Input id="orphans-word" className="mt-2" value={word} onChange={event => setWord(event.target.value)} disabled={busy} autoComplete="off" spellCheck={false} />
        <DialogActions><AlertDialogCancel disabled={busy} /><Button type="submit" variant="destructive" disabled={word !== "ELIMINAR"} loading={busy}>{busy ? "Borrando…" : "Borrar"}</Button></DialogActions>
      </form>
    </AlertDialog>
  </section>;
}
