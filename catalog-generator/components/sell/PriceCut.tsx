"use client";

import { useState } from "react";
import { AlertTriangle, Pencil, Tag } from "lucide-react";
import { AmountInput } from "@/components/expenses/Sheet";
import { amountText, formatPesos } from "@/lib/pos-ui.mjs";
import { belowCost, checkCut, cutText, DISCOUNT_REASONS, parseFinalPrice, type DiscountReasonCode, type TicketCut } from "@/lib/price-cut-ui.mjs";
import { focus } from "./CustomerField";

/** «Por debajo del costo ($ X)»: orange, informative; it never blocks the sale. */
export function BelowCostNotice({ unitCost, preview = false }: { unitCost: string; preview?: boolean }) {
  return <p data-below-cost={preview ? "preview" : "saved"} className="flex items-center gap-1.5 text-xs font-semibold text-[#B93815]">
    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />Por debajo del costo ({formatPesos(unitCost)})</p>;
}

/** C-5: «Oferta» next to a price. The word says it, not only the colour. */
export function OfferTag() {
  return <span data-offer-tag className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#E8EFFE] px-2 py-0.5 text-xs font-bold text-[var(--vy-blue-700)]"><Tag aria-hidden="true" className="size-3" />Oferta</span>;
}
/** The list price crossed out next to the offer; nothing when it is unknown or not above the price. */
export function ListPrice({ listPrice, price }: { listPrice?: string | null; price: string }) {
  return listPrice && BigInt(listPrice) > BigInt(price) ? <s data-list-price className="whitespace-nowrap text-xs font-normal text-[var(--vy-text-muted)]"><span className="sr-only">Precio de lista </span>{formatPesos(listPrice)}</s> : null;
}

/** The price of a product line, tappable: it opens «Precio final». With a cut it reads «$ 65.000 → $ 60.000 · rebaja $ 5.000». */
export function PriceButton({ id, name, price, offerApplied, listPrice, cut, legacyDiscount, open, disabled, onToggle }: { id: string; name: string; price: string; offerApplied?: boolean; listPrice?: string | null; cut?: TicketCut; legacyDiscount: string;
  open: boolean; disabled: boolean; onToggle: () => void }) {
  const final = cut?.finalPrice ?? (legacyDiscount !== "0" ? (BigInt(price) - BigInt(legacyDiscount)).toString() : null);
  return <div className="space-y-0.5">
    <div className="flex flex-wrap items-center gap-x-2">
    <button type="button" data-price-button aria-expanded={open} aria-controls={id} disabled={disabled} onClick={onToggle} aria-label={`Cambiar el precio de ${name}: ${formatPesos(final ?? price)} c/u`}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1 -mx-1 text-xs font-semibold text-[var(--vy-blue-600)] underline decoration-dotted underline-offset-4 hover:bg-[var(--vy-surface-soft)] ${focus}`}>
      {formatPesos(final ?? price)} c/u<Pencil aria-hidden="true" className="size-3.5" /></button>
    {offerApplied && <><ListPrice listPrice={listPrice} price={price} /><OfferTag /></>}</div>
    {final !== null && <p data-line-cut className="text-xs text-[var(--vy-text-muted)]">{cutText(price, final)}</p>}
    {cut && <p data-line-reason className="break-words text-xs text-[var(--vy-text-muted)]">Motivo: {cut.reason}</p>}
    {!cut && final !== null && <p data-line-reason-missing className="text-xs font-semibold text-[#B42318]">Sin motivo: toca el precio para indicarlo.</p>}
  </div>;
}

/**
 * «Precio final» of a product line (V-1). The price of today (the list price, or the offer) is the reference; a lower price needs its reason (quick chips, or «Otro» with
 * a text). Nothing reaches the ticket until «Aplicar»: the draft never holds a cut without its reason. The server computes the cut and
 * the totals; the cost preview uses the reference cost the server returned for the line.
 */
export default function PriceCutEditor({ id, line, unitCost, onApply, onClose }: { id: string; line: { name: string; price: string; offerApplied?: boolean; listPrice?: string | null; cut?: TicketCut };
  unitCost: string | null; onApply: (cut: TicketCut | null) => void; onClose: () => void }) {
  const [finalText, setFinalText] = useState(amountText(line.cut?.finalPrice ?? line.price));
  const [code, setCode] = useState<DiscountReasonCode | null>(line.cut?.reasonCode ?? null);
  const [other, setOther] = useState(line.cut?.reasonCode === "OTHER" ? line.cut.reason : "");
  const [errors, setErrors] = useState<string[]>([]);
  const parsed = parseFinalPrice(finalText, line.price, line.offerApplied);
  const isCut = parsed.price !== undefined && BigInt(parsed.price) < BigInt(line.price);
  function apply() {
    const checked = checkCut({ listPrice: line.price, finalText, code, other, offerApplied: line.offerApplied });
    setErrors(checked.errors);
    if (!checked.errors.length) onApply(checked.cut);
  }
  return <div id={id} data-price-editor className="mt-2 space-y-2 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] p-3">
    <label htmlFor={`${id}-final`} className="block text-xs font-semibold text-[var(--vy-text)]">Precio final (c/u)</label>
    <div className="max-w-48"><AmountInput id={`${id}-final`} value={finalText} placeholder={amountText(line.price)} onChange={value => { setFinalText(value); setErrors([]); }} /></div>
    <p className="text-xs text-[var(--vy-text-muted)]">{line.offerApplied ? `Precio de oferta ${formatPesos(line.price)}${line.listPrice && BigInt(line.listPrice) > BigInt(line.price) ? ` · de lista ${formatPesos(line.listPrice)}` : ""}` : `Precio de lista ${formatPesos(line.price)}`}</p>
    {isCut && <p data-cut-preview className="text-xs font-semibold text-[var(--vy-text)]">{cutText(line.price, parsed.price!)}</p>}
    {isCut && belowCost(parsed.price!, unitCost) && <BelowCostNotice unitCost={unitCost!} preview />}
    {isCut && <fieldset className="space-y-2">
      <legend className="text-xs font-semibold text-[var(--vy-text)]">Motivo de la rebaja <span className="font-normal text-[var(--vy-text-muted)]">(obligatorio)</span></legend>
      <div className="flex flex-wrap gap-1.5">
        {DISCOUNT_REASONS.map(reason => <button key={reason.code} type="button" aria-pressed={code === reason.code} data-reason-chip={reason.code} onClick={() => { setCode(reason.code); setErrors([]); }}
          className={`min-h-9 rounded-xl border px-3 text-xs font-semibold ${code === reason.code ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : "border-[var(--vy-border)] bg-white text-[var(--vy-text)] hover:border-[var(--vy-blue-600)]"} ${focus}`}>{reason.label}</button>)}
      </div>
      {code === "OTHER" && <div className="space-y-1">
        <label htmlFor={`${id}-other`} className="block text-xs font-semibold text-[var(--vy-text)]">Escribe el motivo</label>
        <textarea id={`${id}-other`} value={other} maxLength={200} rows={2} onChange={event => { setOther(event.target.value); setErrors([]); }}
          className="w-full rounded-xl border border-[var(--vy-field-border)] bg-white px-3 py-2 text-sm text-[var(--vy-text)] outline-none focus:border-[var(--vy-blue-600)] focus:ring-4 focus:ring-[#0450E5]/25" />
        <p className="text-right text-xs text-[var(--vy-text-muted)]">{other.trim().length}/200</p>
      </div>}
    </fieldset>}
    {errors.length > 0 && <ul role="alert" className="space-y-0.5 text-xs font-semibold text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
    <div className="flex flex-wrap gap-2">
      <button type="button" data-cut-apply onClick={apply} className={`min-h-10 rounded-xl bg-[var(--vy-blue-600)] px-4 text-sm font-semibold text-white hover:bg-[var(--vy-blue-700)] ${focus}`}>Aplicar</button>
      {line.cut && <button type="button" data-cut-remove onClick={() => onApply(null)} className={`min-h-10 rounded-xl border border-[var(--vy-border)] bg-white px-3 text-sm font-semibold text-[var(--vy-text)] ${focus}`}>Quitar rebaja</button>}
      <button type="button" onClick={onClose} className={`min-h-10 rounded-xl px-3 text-sm font-semibold text-[var(--vy-blue-600)] hover:bg-white ${focus}`}>Cancelar</button>
    </div>
  </div>;
}
