"use client";

import { useState } from "react";
import { AlertTriangle, EyeOff, Store as StoreIcon, Tag } from "lucide-react";
import { AmountInput } from "@/components/expenses/Sheet";
import { amountText, formatPesos } from "@/lib/pos-ui.mjs";
import { bogotaToday } from "@/lib/fiado-ui.mjs";
import { offerInput, offerPausedBy, offerStatus, parseStoreVisibility, pauseWarning, shownByOwner, storeDetail, storeTag, variantLabel, visibilityMessage,
  type Offer, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { field, focus, label, primary, secondary, type useInventoryCommand } from "./shared";

type Command = ReturnType<typeof useInventoryCommand>;
export const STORE_VISIBILITY_PATH = "/inventory/products/store-visibility";
const TAG_TONES = { in: "border-[#C7D7FE] bg-[#E8EFFE] text-[var(--vy-blue-700)]", hidden: "border-[var(--vy-border)] bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]", missing: "border-[#F9DBAF] bg-[#FFF6ED] text-[#B93815]" } as const;
const OFFER_TONES = { active: "border-[#C7D7FE] bg-[#E8EFFE] text-[var(--vy-blue-700)]", scheduled: "border-[#D9D6FE] bg-[#F4F3FF] text-[#5925DC]",
  expired: "border-[var(--vy-border)] bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]", paused: "border-[#F9DBAF] bg-[#FFF6ED] text-[#B93815]" } as const;

/** C-5: «En tienda» or why not, on a row of the list. Services have none. */
export function StoreTag({ product }: { product: Product }) {
  const tag = storeTag(product);
  if (!tag) return null;
  const Icon = tag.tone === "in" ? StoreIcon : tag.tone === "hidden" ? EyeOff : AlertTriangle;
  return <span data-store-tag={tag.tone} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TAG_TONES[tag.tone]}`}>
    <Icon aria-hidden="true" className="size-3.5" /><span className="sr-only">Tienda: </span>{tag.label}</span>;
}

/** C-5: «Mostrar en tienda» of the reference, with the reason when it is not there. Hidden with an API before C-5. */
export function StoreSwitch({ product, command, onSaved }: { product: Product; command: Command; onSaved: (text: string) => void }) {
  if (!product.store) return null;
  if (product.kind === "SERVICE") return <p data-store-service className="rounded-2xl bg-[var(--vy-surface-soft)] px-4 py-3 text-sm text-[var(--vy-text-muted)]">Los servicios no salen en la tienda.</p>;
  if (product.status === "ARCHIVED") return <p className="rounded-2xl bg-[var(--vy-surface-soft)] px-4 py-3 text-sm text-[var(--vy-text-muted)]">Un producto archivado no sale en la tienda.</p>;
  const shown = shownByOwner(product.store), busy = Boolean(command.busy);
  const toggle = () => { if (!busy) void command.send({ action: "storeVisibility", resourceId: product.id, path: STORE_VISIBILITY_PATH, label: shown ? "Ocultando de la tienda…" : "Mostrando en la tienda…",
    body: { productIds: [product.id], storeHidden: shown } }, reply => onSaved(visibilityMessage(parseStoreVisibility(reply), shown))); };
  return <div data-store-switch className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--vy-border)] px-4 py-3">
    <div className="min-w-0"><p id="store-switch-label" className="font-semibold">Mostrar en tienda</p>
      <p id="store-switch-detail" data-store-detail className={`text-sm ${shown && !product.store.visible ? "font-medium text-[#B93815]" : "text-[var(--vy-text-muted)]"}`}>{storeDetail(product)}</p></div>
    <button type="button" role="switch" aria-checked={shown} aria-disabled={busy} aria-labelledby="store-switch-label" aria-describedby="store-switch-detail" onClick={toggle} className={`grid h-11 w-14 shrink-0 place-items-center rounded-full ${busy ? "opacity-60" : ""} ${focus}`}>
      <span aria-hidden="true" className={`flex h-7 w-12 items-center rounded-full border-2 px-0.5 ${shown ? "justify-end border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)]" : "justify-start border-[#7A879F] bg-white"}`}><span className={`size-4.5 rounded-full ${shown ? "bg-white" : "bg-[#7A879F]"}`} /></span></button>
  </div>;
}

/** The state of an offer: the short form goes in the table of variants, where a pause only says «Oferta en pausa». */
export function OfferState({ offer, short = false }: { offer: Offer; short?: boolean }) {
  const status = offerStatus(offer);
  return <span data-offer-state={offer.status} className={`inline-flex items-start gap-1 border font-semibold ${short ? "whitespace-nowrap rounded-full px-2 py-0.5 text-xs" : "rounded-xl px-3 py-1.5 text-sm"} ${OFFER_TONES[status.tone]}`}>
    {!short && <Tag aria-hidden="true" className="mt-0.5 size-4 shrink-0" />}{short ? `Oferta ${offer.status === "PAUSED" ? "en pausa" : `${status.label.charAt(0).toLowerCase()}${status.label.slice(1)}`}` : status.label}</span>;
}

/** Lowering the list price to the offer or under it pauses the offer: it is said before saving, and never blocks. */
export function PauseNotice({ variant, nextPrice, className = "" }: { variant: Variant; nextPrice: string | null; className?: string }) {
  const offer = offerPausedBy(variant, nextPrice);
  return offer && <p data-offer-pause className={`flex items-start gap-1.5 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] px-3 py-2 text-sm font-medium text-[#B93815] ${className}`}><AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{pauseWarning(offer)}</p>;
}

/** C-5: the offer of a variant: its price and its days (Bogotá, both included). Mounted with a key per saved offer. */
export function OfferSection({ product, variant, command, onSaved }: { product: Product; variant: Variant; command: Command; onSaved: (text: string) => void }) {
  const offer = variant.offer, status = offer && offerStatus(offer);
  const [price, setPrice] = useState(offer ? amountText(offer.price) : ""), [startsOn, setStartsOn] = useState(() => offer?.startsOn ?? bogotaToday()), [endsOn, setEndsOn] = useState(offer?.endsOn ?? "");
  const [errors, setErrors] = useState<string[]>([]);
  const path = `/inventory/variants/${variant.id}/offer`, busy = Boolean(command.busy);
  function save() {
    const checked = offerInput({ price, startsOn, endsOn, listPrice: variant.price! });
    setErrors(checked.errors);
    if (checked.offer) void command.send({ action: "offerSave", resourceId: variant.id, path, method: "PUT", label: "Guardando la oferta…", body: { expectedTermsVersion: variant.termsVersion, ...checked.offer } }, () => onSaved("Oferta guardada."));
  }
  const remove = () => void command.send({ action: "offerRemove", resourceId: variant.id, path: `${path}/remove`, label: "Quitando la oferta…", body: { expectedTermsVersion: variant.termsVersion } }, () => onSaved("Oferta quitada."));
  return <section aria-labelledby="offer-title" data-offer-section className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-4">
    <h3 id="offer-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Oferta · {variantLabel(variant, product)}</h3>
    {offer && status && <div data-offer-current className="space-y-1.5">
      <p className="flex flex-wrap items-baseline gap-x-2"><strong className="text-xl">{formatPesos(offer.price)}</strong>{variant.price && <span className="text-sm text-[var(--vy-text-muted)]">Precio de lista {formatPesos(variant.price)}</span>}</p>
      <OfferState offer={offer} />{status.detail && <p className="text-sm text-[var(--vy-text-muted)]">{status.detail}</p>}
    </div>}
    {variant.price === null || variant.termsVersion === null ? <p className="text-sm text-[var(--vy-text-muted)]">Ponle un precio de lista para crear una oferta.</p>
      : <form data-offer-form noValidate onSubmit={event => { event.preventDefault(); save(); }}><fieldset disabled={product.status === "ARCHIVED"} className="grid gap-3 sm:grid-cols-2"><legend className="sr-only">Precio y fechas de la oferta</legend>
        <label htmlFor="offer-price" className={`${label} sm:col-span-2`}>Precio de oferta<AmountInput id="offer-price" value={price} onChange={value => { setPrice(value); setErrors([]); }} placeholder="0" /></label>
        <label htmlFor="offer-starts" className={label}>Desde<input id="offer-starts" type="date" value={startsOn} onChange={e => { setStartsOn(e.target.value); setErrors([]); }} className={field} /></label>
        <label htmlFor="offer-ends" className={label}>Hasta (incluido)<input id="offer-ends" type="date" min={startsOn || undefined} value={endsOn} onChange={e => { setEndsOn(e.target.value); setErrors([]); }} className={field} /></label>
        {errors.length > 0 && <ul role="alert" data-offer-errors className="text-sm text-[#B42318] sm:col-span-2">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button type="submit" data-offer-save disabled={busy} className={`${primary} flex-1`}>Guardar</button>
          {offer && <button type="button" data-offer-remove disabled={busy} onClick={remove} className={`${secondary} min-h-12 flex-1 rounded-2xl text-[#B42318]`}>Quitar oferta</button>}
        </div>
      </fieldset></form>}
  </section>;
}
