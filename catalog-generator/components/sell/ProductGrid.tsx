"use client";

import Link from "next/link";
import { forwardRef, useState } from "react";
import { AlertTriangle, Ban, Check, ChevronUp, Layers, Link2, Minus, Package, Plus, ScanBarcode, Search, ShoppingCart, Wrench } from "lucide-react";
import { availability, formatPesos } from "@/lib/pos-ui.mjs";
import { chipText, groupPrice, groupServesFor, type SellGroup, type SellVariant } from "@/lib/sell-catalog.mjs";
import { focus } from "./CustomerField";
import { ListPrice, OfferTag } from "./PriceCut";
import { servesForText } from "@/lib/item-compatibilities-ui.mjs";

/** I-10: the card was found by a model it also fits: «Sirve para A37». */
function ServesFor({ names }: { names: string[] }) {
  const text = servesForText(names);
  return text ? <p data-serves className="flex min-w-0 items-center gap-1 text-xs font-semibold text-[#5925DC]"><Link2 aria-hidden="true" className="size-3.5 shrink-0" /><span className="truncate">{text}</span></p> : null;
}

const TONES = { out: "bg-[#FEF3F2] text-[#B42318]", low: "bg-[#FFF6ED] text-[#B93815]", ok: "text-[var(--vy-blue-700)]" } as const;

export const ProductSearch = forwardRef<HTMLInputElement, { value: string; onChange: (value: string) => void; onEnter?: () => void }>(function ProductSearch({ value, onChange, onEnter }, ref) {
  return <div className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-4 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
    <Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
    <label htmlFor="sell-search" className="sr-only">Buscar por modelo, nombre, diseño o código, o escanear (F1)</label>
    <input ref={ref} id="sell-search" type="search" value={value} maxLength={160} autoComplete="off" placeholder="Buscar por modelo, nombre, diseño, código o IMEI"
      onChange={event => onChange(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && onEnter) { event.preventDefault(); onEnter(); } }} className="min-h-12 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" />
    {/* I-7: the barcode reader types the code and Enter: an exact code adds it to the ticket. */}
    <ScanBarcode aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />
    <kbd aria-hidden="true" className="hidden shrink-0 rounded-md border border-[var(--vy-border)] px-1.5 text-xs font-semibold text-[var(--vy-text-muted)] sm:inline">F1</kbd>
  </div>;
});

/** Thumbnail: the variant's (or reference's) photo, signed by the API since I-2; else the product's initial on a soft tile. */
function Thumb({ name, size = "lg", url = null }: { name: string; size?: "lg" | "sm"; url?: string | null }) {
  const box = size === "lg" ? "h-24 w-full text-3xl" : "size-12 text-lg";
  // eslint-disable-next-line @next/next/no-img-element -- signed private URLs of the API; next/image would need every Storage host configured.
  if (url) return <img loading="lazy" decoding="async" src={url} alt="" className={`shrink-0 rounded-2xl bg-[#EEF3FF] object-contain ${box}`} />;
  return <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF3FF,#DCE6FF)] font-bold text-[var(--vy-blue-600)] ${box}`}>
    {name.trim().charAt(0).toUpperCase() || <Package className="size-6" />}</span>;
}
export { Thumb };

/** The one availability fact of a variant: «n disponibles», «Quedan n», «Agotado», or «Servicio» (never out of stock). */
function Availability({ variant }: { variant: SellVariant }) {
  if (variant.kind === "SERVICE") return <span data-availability="service" className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold text-[#5925DC]"><Wrench aria-hidden="true" className="size-3.5" />Servicio</span>;
  const stock = availability(variant.stock, variant.minimumStock);
  return <span data-availability={stock.tone} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${TONES[stock.tone]}`}>
    {stock.tone === "out" ? <Ban aria-hidden="true" className="size-3.5" /> : stock.tone === "low" ? <AlertTriangle aria-hidden="true" className="size-3.5" /> : <Package aria-hidden="true" className="size-3.5" />}{stock.label}</span>;
}
const canSell = (variant: SellVariant, inTicket: number) => variant.price !== null && (variant.kind === "SERVICE" || variant.stock > inTicket);
const addLabel = (variant: SellVariant) => variant.price === null ? `${variant.name}: sin precio, configúralo en Inventario` : variant.kind !== "SERVICE" && variant.stock <= 0 ? `${variant.name}: agotado` : `Agregar ${variant.name} al ticket`;

/**
 * The grid by reference (I-7, contract 5.1): each card with its photo and price range. A reference with one variant adds it with +
 * (and − n + once in the ticket), as before; one with several opens its chips «diseño · precio · disponible» to pick one with a tap.
 * A service is never out of stock.
 */
export default function ProductGrid({ groups, quantities, onAdd, onStep, disabled }: {
  groups: SellGroup[]; quantities: Map<string, number>; disabled: boolean;
  onAdd: (variant: SellVariant) => void; onStep: (variant: SellVariant, delta: number) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return <ul aria-label="Productos" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
    {groups.map(group => {
      const single = group.variants.length === 1 ? group.variants[0]! : null;
      const inTicket = group.variants.reduce((total, variant) => total + (quantities.get(variant.id) ?? 0), 0);
      const price = groupPrice(group);
      if (single) {
        const item = single, canAdd = !disabled && canSell(item, inTicket);
        // The ticket asks for more than there is now (another sale took it): the availability fact wins over «En el ticket».
        const short = item.kind !== "SERVICE" && inTicket > 0 && inTicket > item.stock;
        return <li key={group.id} data-product={item.sku} data-kind={item.kind} className={`relative flex flex-col gap-2 rounded-3xl border bg-white p-3 shadow-[0_18px_40px_-34px_rgba(1,28,79,0.6)] ${inTicket ? "border-2 border-[var(--vy-blue-600)]" : "border-[var(--vy-border)]"}`}>
          {inTicket > 0 && <span aria-hidden="true" className="absolute right-3 top-3 z-10 grid size-7 place-items-center rounded-full bg-[var(--vy-blue-600)] text-white"><Check className="size-4" /></span>}
          <Thumb name={item.name} url={item.imageUrl} />
          <h3 className="min-w-0 break-words font-semibold leading-snug text-[var(--vy-text)]">{item.name}</h3>
          <p className="-mt-1 truncate text-xs text-[var(--vy-text-muted)]">{item.kind === "SERVICE" ? "Precio de lista · editable" : `SKU ${item.sku}`}</p>
          <ServesFor names={groupServesFor(group)} />
          <div className="mt-auto flex flex-wrap items-end justify-between gap-2">
            <div className="min-w-0 space-y-1">
            <p className="text-lg font-bold text-[var(--vy-blue-600)]">{item.price === null ? <span className="text-sm font-semibold text-[var(--vy-text-muted)]">Sin precio</span> : formatPesos(item.price)}</p>
            {item.offerApplied && item.price !== null && <p className="flex flex-wrap items-center gap-1.5"><ListPrice listPrice={item.listPrice} price={item.price} /><OfferTag /></p>}
            {inTicket > 0 && !short
              ? <span className="flex items-center gap-1 text-xs font-semibold text-[var(--vy-blue-700)]"><ShoppingCart aria-hidden="true" className="size-4" />En el ticket: {inTicket}</span>
              : <Availability variant={item} />}
            </div>
            {inTicket > 0
              ? <span className="flex items-center gap-1 rounded-full bg-[var(--vy-surface-soft)] p-0.5">
                <button type="button" disabled={disabled} onClick={() => onStep(item, -1)} aria-label={`Quitar una unidad de ${item.name}`} className={`grid size-9 place-items-center rounded-full text-[var(--vy-text)] hover:bg-white ${focus}`}><Minus aria-hidden="true" className="size-4" /></button>
                <span className="min-w-5 text-center font-semibold" aria-label={`${inTicket} en el ticket`}>{inTicket}</span>
                <button type="button" disabled={!canAdd} onClick={() => onStep(item, 1)} aria-label={`Agregar una unidad de ${item.name}`} className={`grid size-9 place-items-center rounded-full bg-[var(--vy-blue-600)] text-white disabled:opacity-40 ${focus}`}><Plus aria-hidden="true" className="size-4" /></button>
              </span>
              : <button type="button" disabled={!canAdd} onClick={() => onAdd(item)} aria-label={addLabel(item)}
                className={`grid size-11 place-items-center rounded-full bg-[var(--vy-blue-600)] text-white shadow-[0_10px_20px_-12px_rgba(4,80,229,0.9)] hover:bg-[var(--vy-blue-700)] disabled:bg-[#A9B5CC] disabled:shadow-none ${focus}`}><Plus aria-hidden="true" className="size-5" /></button>}
          </div>
        </li>;
      }
      const expanded = open === group.id;
      const stock = group.variants.reduce((total, variant) => total + variant.stock, 0);
      return <li key={group.id} data-product-group={group.id} data-kind={group.kind} className={`relative flex flex-col gap-2 rounded-3xl border bg-white p-3 shadow-[0_18px_40px_-34px_rgba(1,28,79,0.6)] ${expanded ? "col-span-2 sm:col-span-3 lg:col-span-2 xl:col-span-3" : ""} ${inTicket ? "border-2 border-[var(--vy-blue-600)]" : "border-[var(--vy-border)]"}`}>
        {inTicket > 0 && <span aria-hidden="true" className="absolute right-3 top-3 z-10 grid size-7 place-items-center rounded-full bg-[var(--vy-blue-600)] text-white"><Check className="size-4" /></span>}
        <div className={expanded ? "flex items-start gap-3" : "contents"}>
          <Thumb name={group.name} url={group.imageUrl ?? group.variants.find(v => v.imageUrl)?.imageUrl ?? null} size={expanded ? "sm" : "lg"} />
          <div className="min-w-0 space-y-1">
            <h3 className="min-w-0 break-words font-semibold leading-snug text-[var(--vy-text)]">{group.name}</h3>
            <p className="text-xs text-[var(--vy-text-muted)]">{group.variants.length} {group.kind === "UNIT" ? "versiones" : "diseños"}{group.kind !== "SERVICE" ? ` · ${stock} disponibles` : ""}</p>
            <p className="text-lg font-bold text-[var(--vy-blue-600)]">{price ?? <span className="text-sm font-semibold text-[var(--vy-text-muted)]">Sin precio</span>}</p>
            {group.variants.some(variant => variant.offerApplied) && <OfferTag />}
            <ServesFor names={groupServesFor(group)} />
          </div>
        </div>
        {inTicket > 0 && !expanded && <span className="flex items-center gap-1 text-xs font-semibold text-[var(--vy-blue-700)]"><ShoppingCart aria-hidden="true" className="size-4" />En el ticket: {inTicket}</span>}
        <button type="button" data-open-variants aria-expanded={expanded} disabled={disabled} onClick={() => setOpen(expanded ? null : group.id)}
          className={`mt-auto inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--vy-blue-600)] px-3 text-sm font-semibold text-[var(--vy-blue-700)] hover:bg-[#E8EFFE] ${focus}`}>
          {expanded ? <><ChevronUp aria-hidden="true" className="size-4" />Cerrar</> : <><Layers aria-hidden="true" className="size-4" />Elegir {group.kind === "UNIT" ? "versión" : "diseño"}</>}</button>
        {expanded && <div role="group" aria-label={`Variantes de ${group.name}`} className="flex flex-wrap gap-2">
          {group.variants.map(variant => { const count = quantities.get(variant.id) ?? 0, can = !disabled && canSell(variant, count);
            const tone = variant.kind === "SERVICE" || variant.price === null ? "ok" : availability(variant.stock, variant.minimumStock).tone;
            return <button key={variant.id} type="button" data-variant-chip={variant.sku} disabled={!can} onClick={() => onAdd(variant)}
              aria-label={`${addLabel(variant)}${variant.price ? `, ${formatPesos(variant.price)}` : ""}${variant.offerApplied ? `, en oferta${variant.listPrice ? `, precio de lista ${formatPesos(variant.listPrice)}` : ""}` : ""}${variant.kind !== "SERVICE" ? `, ${variant.stock} disponibles` : ""}`}
              className={`inline-flex min-h-11 max-w-full flex-wrap items-center gap-1.5 rounded-xl border px-3 py-1 text-sm disabled:opacity-50 ${count ? "border-[var(--vy-blue-600)] bg-[#E8EFFE]" : tone === "out" ? "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]" : tone === "low" ? "border-[#F9DBAF] bg-[#FFF6ED] text-[#B93815]" : "border-[var(--vy-border)] bg-white"} ${focus}`}>
              <span className="font-semibold">{chipText(variant)}</span><span aria-hidden="true">·</span><strong>{variant.price ? formatPesos(variant.price) : "Sin precio"}</strong>
              {variant.offerApplied && variant.price && <><ListPrice listPrice={variant.listPrice} price={variant.price} /><OfferTag /></>}
              {variant.kind !== "SERVICE" && <><span aria-hidden="true">·</span><span>{variant.stock}<span className="sr-only"> disponibles</span></span></>}
              {count > 0 && <span className="rounded-full bg-[var(--vy-blue-600)] px-1.5 text-xs font-bold text-white">{count}</span>}</button>; })}
        </div>}
      </li>;
    })}
    <li className="flex">
      <Link href="/dashboard/inventario" className={`flex min-h-48 w-full flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-[#A9B5CC] bg-white/60 p-4 text-center hover:border-[var(--vy-blue-600)] ${focus}`}>
        <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-[#E8EFFE] text-[var(--vy-blue-600)]"><Plus className="size-7" /></span>
        <span className="font-semibold text-[var(--vy-text)]">Producto nuevo</span><span className="text-sm text-[var(--vy-text-muted)]">Agregar al inventario</span>
      </Link>
    </li>
  </ul>;
}
