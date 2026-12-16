"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Star, Trash2, Upload } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { cardPhoto, inventoryFailure, photoAlt, photoImpactText, variantLabel, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { PhotoError } from "@/lib/photo-compress.mjs";
import { uploadProductPhoto } from "@/lib/photo-upload";
import { Thumb, ghost, secondary, type useInventoryCommand } from "./shared";

// I-8a (docs/inventory-v2-contract.md 9.12): the general photos of a product and the photos of one variant. A variant with photos of
// its own shows them; one without shows the general ones. The store's card shows the main general photo (the first one).
type Command = ReturnType<typeof useInventoryCommand>;
type Photo = { id: string; imageUrl: string | null; alt: string | null };
const GENERAL_MAX = 8;
// I-8c: up to 8 photos of its own per variant (the API checks it again: IMAGE_LIMIT).
const VARIANT_MAX = 8;
const heading = "text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]";
const ACCEPT = "image/jpeg,image/png,image/webp";
const errorText = (cause: unknown) => { if (cause instanceof PhotoError) return cause.message; const failure = inventoryFailure(cause); return `${failure.title}. ${failure.detail}`; };

/** Asks the server what deleting a photo would do, then confirms. */
function useRemoval(impactPath: (id: string) => string) {
  const [pending, setPending] = useState<{ id: string; text: string } | null>(null), [error, setError] = useState("");
  async function ask(id: string) {
    setError("");
    try {
      const reply = await apiRequest<{ result?: { impact?: unknown } }>(impactPath(id));
      setPending({ id, text: photoImpactText(reply.result?.impact) });
    } catch (cause) { setError(errorText(cause)); }
  }
  return { pending, error, ask, cancel: () => setPending(null) };
}
function RemoveConfirm({ text, onConfirm, onCancel, busy }: { text: string; onConfirm: () => void; onCancel: () => void; busy: boolean }) {
  return <div role="alertdialog" aria-labelledby="photo-remove-title" aria-describedby="photo-remove-detail" data-photo-confirm className="space-y-2 rounded-2xl border border-[#FECDCA] bg-[#FEF3F2] p-3 text-sm">
    <p id="photo-remove-title" className="font-semibold text-[#7A271A]">¿Quitar esta foto?</p>
    <p id="photo-remove-detail" data-photo-impact className="text-[#7A271A]">{text}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" data-photo-confirm-remove disabled={busy} onClick={onConfirm} className={`${secondary} text-[#B42318]`}>Quitar foto</button>
      <button type="button" onClick={onCancel} className={ghost}>Cancelar</button>
    </div>
  </div>;
}

/** Reduces (P-1) and uploads files one by one; on the I-8a route each with its own operation (a retry of the same file does not duplicate it). */
async function uploadAll(files: File[], path: string, extra: (index: number) => Record<string, string>, operation: boolean) {
  for (const [index, file] of files.entries()) {
    await uploadProductPhoto(path, file, { ...(operation ? { operationId: crypto.randomUUID(), requestId: crypto.randomUUID() } : {}), ...extra(index) });
  }
}

/** «Fotos para todas las variantes»: upload, order (the first is the main one), make main and delete. */
export function GeneralPhotos({ product, command, onSaved }: { product: Product; command: Command; onSaved: (text: string) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const removal = useRemoval(id => `/inventory/products/${product.id}/images/${id}/impact`);
  const photos = product.images, archived = product.status === "ARCHIVED", room = GENERAL_MAX - photos.length;
  const card = cardPhoto(product);
  async function upload(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    if (files.length > room) { setError(`Puedes subir ${room === 1 ? "1 foto más" : `${room} fotos más`}: el máximo es ${GENERAL_MAX}.`); return; }
    setBusy(true); setError("");
    try { await uploadAll(files, `/inventory/products/${product.id}/images`, () => ({}), true); onSaved(files.length === 1 ? "Foto guardada." : `${files.length} fotos guardadas.`); }
    catch (cause) { setError(errorText(cause)); onSaved(""); }
    finally { setBusy(false); }
  }
  const order = (ids: string[], text: string) => void command.send({ action: "photoOrder", resourceId: product.id, path: `/inventory/products/${product.id}/images/order`, method: "PUT", label: "Ordenando fotos…", body: { imageIds: ids } }, () => onSaved(text));
  const move = (index: number, step: -1 | 1) => { const ids = photos.map(photo => photo.id); [ids[index], ids[index + step]] = [ids[index + step]!, ids[index]!]; order(ids, "Orden de las fotos guardado."); };
  const makeMain = (photo: Photo) => void command.send({ action: "photoPrimary", resourceId: photo.id, path: `/inventory/products/${product.id}/images/${photo.id}/primary`, label: "Guardando foto principal…", body: {} }, () => onSaved("Foto principal actualizada."));
  const remove = (id: string) => void command.send({ action: "photoDelete", resourceId: id, path: `/inventory/products/${product.id}/images/${id}/delete`, label: "Quitando foto…", body: {} }, () => { removal.cancel(); onSaved("Foto quitada."); });

  return <section aria-labelledby="general-photos-title" data-general-photos className="space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="general-photos-title" className={heading}>Fotos para todas las variantes</h3>
      <span className="text-sm text-[var(--vy-text-muted)]">{photos.length} de {GENERAL_MAX}</span>
    </div>
    <p className="text-sm text-[var(--vy-text-muted)]">Las variantes sin fotos propias muestran estas. La primera es la principal.</p>
    {photos.length > 0 && <ol className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">{photos.map((photo, index) => <li key={photo.id} data-general-photo={photo.id} className="min-w-0 space-y-1.5 rounded-2xl border border-[var(--vy-border)] p-2">
      <div className="relative"><Thumb url={photo.imageUrl} size="aspect-square w-full" alt={photoAlt(product)} />
        {index === 0 && <span data-photo-main className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-xs font-semibold text-[var(--vy-blue-700)]"><Star aria-hidden="true" className="size-3" />Principal</span>}</div>
      {!archived && <div className="flex flex-wrap items-center gap-1">
        <button type="button" data-photo-left disabled={index === 0 || Boolean(command.busy)} onClick={() => move(index, -1)} aria-label={`Mover la foto ${index + 1} antes`} className={`${ghost} size-11 justify-center p-0`}><ArrowLeft aria-hidden="true" className="size-4" /></button>
        <button type="button" data-photo-right disabled={index === photos.length - 1 || Boolean(command.busy)} onClick={() => move(index, 1)} aria-label={`Mover la foto ${index + 1} después`} className={`${ghost} size-11 justify-center p-0`}><ArrowRight aria-hidden="true" className="size-4" /></button>
        <button type="button" data-photo-remove disabled={Boolean(command.busy)} onClick={() => void removal.ask(photo.id)} aria-label={`Quitar la foto ${index + 1}`} className={`${ghost} size-11 justify-center p-0 text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" /></button>
        {index > 0 && <button type="button" data-photo-make-main disabled={Boolean(command.busy)} onClick={() => makeMain(photo)} className={`${ghost} min-h-11 text-sm`}>Hacer principal</button>}
      </div>}
    </li>)}</ol>}
    {removal.pending && <RemoveConfirm text={removal.pending.text} busy={Boolean(command.busy)} onConfirm={() => remove(removal.pending!.id)} onCancel={removal.cancel} />}
    {!archived && <label className={`${secondary} ${room <= 0 || busy ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
      <Upload aria-hidden="true" className="size-4" />{busy ? "Subiendo fotos…" : room <= 0 ? "Ya tiene 8 fotos" : "Subir fotos"}
      <input type="file" multiple accept={ACCEPT} data-general-upload disabled={busy || room <= 0} className="sr-only" onChange={event => { void upload(event.target.files); event.currentTarget.value = ""; }} /></label>}
    {(error || removal.error) && <p role="alert" className="text-sm text-[#B42318]">{error || removal.error}</p>}
    {!product.internalUse && <div data-card-photo className="flex items-center gap-3 rounded-2xl bg-[var(--vy-surface-soft)] p-3">
      <Thumb url={card?.imageUrl ?? null} size="size-14" alt="Foto de la tarjeta en la tienda" />
      <p className="min-w-0 text-sm"><span className="block font-semibold">Foto de la tarjeta en la tienda</span>
        <span data-card-photo-source className="block text-[var(--vy-text-muted)]">{!card ? "Sin foto: el producto no sale en la tienda hasta que tenga una." : card.source === "GENERAL" ? "La foto principal de arriba." : "La de la primera variante con foto. Sube una foto general para elegirla tú."}</span></p>
    </div>}
  </section>;
}

/** «Fotos de esta variante»: its own photos (published routes to upload), «Usar para todas» and delete. */
export function VariantPhotos({ product, variant, command, onSaved }: { product: Product; variant: Variant; command: Command; onSaved: (text: string) => void }) {
  const [state, setState] = useState<{ key: string; photos: Photo[]; error: string } | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const key = `${variant.id}:${variant.dataVersion}:${product.version}`;
  const removal = useRemoval(id => `/inventory/variants/${variant.id}/images/${id}/impact`);
  useEffect(() => {
    let active = true;
    apiRequest<{ result?: { images?: Photo[] } }>(`/inventory/variants/${variant.id}/images`).then(
      reply => { if (active) setState({ key, photos: Array.isArray(reply.result?.images) ? reply.result.images.map(photo => ({ id: photo.id, imageUrl: photo.imageUrl ?? null, alt: photo.alt ?? null })) : [], error: "" }); },
      cause => { if (active) setState({ key, photos: [], error: errorText(cause) }); });
    return () => { active = false; };
  }, [variant.id, key]);
  const current = state?.key === key ? state : null, archived = product.status === "ARCHIVED", label = variantLabel(variant, product);
  const full = product.images.length >= GENERAL_MAX;
  const own = current?.photos.length ?? 0, room = VARIANT_MAX - own, loaded = Boolean(current && !current.error);
  async function upload(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    if (files.length > room) { setError(room <= 0 ? `Esta variante ya tiene ${VARIANT_MAX} fotos propias. Quita una antes de agregar otra.` : `Puedes subir ${room === 1 ? "1 foto más" : `${room} fotos más`} a esta variante: el máximo es ${VARIANT_MAX}.`); return; }
    setBusy(true); setError("");
    // The published route: the first photo of a variant without photos is its main one.
    try { await uploadAll(files, `/inventory/items/${variant.id}/images`, (index): Record<string, string> => (index === 0 && !current?.photos.length ? { isPrimary: "true" } : {}), false); onSaved(files.length === 1 ? "Foto de la variante guardada." : `${files.length} fotos de la variante guardadas.`); }
    catch (cause) { setError(errorText(cause)); onSaved(""); }
    finally { setBusy(false); }
  }
  const promote = (photo: Photo) => void command.send({ action: "photoPromote", resourceId: photo.id, path: `/inventory/variants/${variant.id}/images/${photo.id}/promote`, label: "Pasando la foto a todas…", body: {} }, () => onSaved("La foto pasó a «Fotos para todas las variantes»."));
  const remove = (id: string) => void command.send({ action: "variantPhotoDelete", resourceId: id, path: `/inventory/variants/${variant.id}/images/${id}/delete`, label: "Quitando foto…", body: {} }, () => { removal.cancel(); onSaved("Foto quitada."); });

  return <section aria-labelledby="variant-photos-title" data-variant-photos className="space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="variant-photos-title" className={heading}>Fotos de esta variante · {label}</h3>
      {loaded && <span data-variant-photo-count className="text-sm text-[var(--vy-text-muted)]">{own} de {VARIANT_MAX}</span>}
    </div>
    {!current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando fotos…</p>}
    {current?.error && <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>}
    {current && !current.error && current.photos.length === 0 && <p data-variant-photo-source className="text-sm text-[var(--vy-text-muted)]">
      {product.images.length ? "Sin fotos propias: muestra las fotos para todas las variantes." : product.internalUse ? "Sin fotos propias ni generales." : "Sin fotos propias ni generales: no sale en la tienda hasta que tenga una."}</p>}
    {current && current.photos.length > 0 && <>
      <p data-variant-photo-source className="text-sm text-[var(--vy-text-muted)]">Muestra sus propias fotos, no las generales.</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">{current.photos.map((photo, index) => <li key={photo.id} data-variant-photo={photo.id} className="min-w-0 space-y-1.5 rounded-2xl border border-[var(--vy-border)] p-2">
        <Thumb url={photo.imageUrl} size="aspect-square w-full" alt={photoAlt(product, variant)} />
        {!archived && <div className="flex flex-wrap items-center gap-1">
          <button type="button" data-photo-promote disabled={full || Boolean(command.busy)} title={full ? "Ya hay 8 fotos generales" : undefined} onClick={() => promote(photo)} className={`${ghost} min-h-11 text-sm`}>Usar para todas</button>
          <button type="button" data-variant-photo-remove disabled={Boolean(command.busy)} onClick={() => void removal.ask(photo.id)} aria-label={`Quitar la foto ${index + 1} de ${label}`} className={`${ghost} size-11 justify-center p-0 text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" /></button>
        </div>}
      </li>)}</ul></>}
    {removal.pending && <RemoveConfirm text={removal.pending.text} busy={Boolean(command.busy)} onConfirm={() => remove(removal.pending!.id)} onCancel={removal.cancel} />}
    {!archived && <label className={`${secondary} ${busy || room <= 0 ? "pointer-events-none opacity-50" : "cursor-pointer"}`}><Upload aria-hidden="true" className="size-4" />{busy ? "Subiendo fotos…" : room <= 0 ? `Ya tiene ${VARIANT_MAX} fotos` : "Subir fotos de esta variante"}
      <input type="file" multiple accept={ACCEPT} data-variant-upload disabled={busy || room <= 0} className="sr-only" onChange={event => { void upload(event.target.files); event.currentTarget.value = ""; }} /></label>}
    {(error || removal.error) && <p role="alert" className="text-sm text-[#B42318]">{error || removal.error}</p>}
  </section>;
}
