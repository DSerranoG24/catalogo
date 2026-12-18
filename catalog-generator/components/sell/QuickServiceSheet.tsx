"use client";

import { useState } from "react";
import { Sheet, AmountInput } from "@/components/expenses/Sheet";
import { DevicePicker } from "@/components/service/fields";
import type { PickedModel } from "@/components/inventory-v2/compatibility";
import { servicePrice } from "@/lib/sell-catalog.mjs";
import { amountText } from "@/lib/pos-ui.mjs";
import CustomerField, { focus } from "./CustomerField";
import type { TicketCustomer } from "./useSellDraft";

/** F4-7: the quick service of the ticket. It is not a line of the draft: it is charged with POST /service-orders/quick-sale. */
export type QuickService = { work: string; price: string; model: PickedModel | null };

/** What the sheet checks before adding it: what is done (3 to 1000 characters) and a price in whole pesos above $ 0. */
export function quickServiceErrors(work: string, price: string) {
  const errors: { work?: string; price?: string } = {}, parsed = servicePrice(price);
  if (work.trim().length < 3) errors.work = "Escribe qué servicio vas a hacer (al menos 3 letras).";
  if (parsed.error) errors.price = price.trim() ? parsed.error : "Escribe el precio del servicio.";
  else if (parsed.price === "0") errors.price = "El precio del servicio debe ser mayor que $ 0.";
  return errors;
}

/**
 * «Servicio rápido» in Vender (F4-7, docs/service-contract.md, 23): what is done at the counter, charged with the sale. Description, price,
 * customer (the one of the ticket: optional, needed for fiado) and device (optional). It is saved in Servicio técnico with its OS- number
 * when the ticket is charged, together with the products of the ticket.
 */
export default function QuickServiceSheet({ open, initial, customer, onCustomer, onClose, onSave }: { open: boolean; initial: QuickService | null; customer: TicketCustomer | null;
  onCustomer: (customer: TicketCustomer | null) => void; onClose: () => void; onSave: (service: QuickService) => void }) {
  const [work, setWork] = useState(initial?.work ?? ""), [price, setPrice] = useState(initial ? amountText(initial.price) : ""), [model, setModel] = useState<PickedModel | null>(initial?.model ?? null);
  const [tried, setTried] = useState(false);
  const errors = tried ? quickServiceErrors(work, price) : {};
  const field = `min-h-12 w-full rounded-2xl border border-[var(--vy-border)] bg-white px-4 text-base text-[var(--vy-text)] ${focus}`;
  function save() {
    setTried(true);
    const found = quickServiceErrors(work, price);
    if (found.work || found.price) { document.getElementById(found.work ? "quick-sell-work" : "quick-sell-price")?.focus(); return; }
    onSave({ work: work.trim(), price: servicePrice(price).price!, model });
  }
  return <Sheet open={open} onOpenChange={next => { if (!next) onClose(); }} title="Servicio rápido" description="Lo que haces en el momento: quitar una cuenta, pasar datos, instalar un vidrio. Se cobra con la venta y queda en Servicio técnico.">
    <form data-quick-sell-form noValidate onSubmit={event => { event.preventDefault(); save(); }} className="space-y-5">
      <label htmlFor="quick-sell-work" className="block space-y-1.5 text-sm font-semibold text-[var(--vy-text)]">¿Qué vas a hacer?
        <input id="quick-sell-work" maxLength={1000} value={work} autoComplete="off" onChange={event => setWork(event.target.value)} placeholder="Ej.: quitar cuenta de Google"
          aria-invalid={errors.work ? true : undefined} aria-describedby={errors.work ? "quick-sell-work-error" : undefined} className={field} />
        {errors.work && <span id="quick-sell-work-error" role="alert" className="block text-sm font-semibold text-[#B42318]">{errors.work}</span>}</label>
      <div className="space-y-1.5 text-sm font-semibold text-[var(--vy-text)]"><label htmlFor="quick-sell-price">Precio</label>
        <AmountInput id="quick-sell-price" value={price} onChange={setPrice} placeholder="30.000" />
        {errors.price && <span id="quick-sell-price-error" role="alert" className="block text-sm font-semibold text-[#B42318]">{errors.price}</span>}</div>
      <section className="space-y-2"><h3 className="text-sm font-semibold text-[var(--vy-text)]">Cliente</h3>
        <CustomerField idPrefix="quick-sell" value={customer} onChange={onCustomer} />
        <p className="text-xs text-[var(--vy-text-muted)]">Es el mismo cliente del ticket. Opcional; para fiar, hace falta.</p></section>
      <section className="space-y-2"><h3 className="text-sm font-semibold text-[var(--vy-text)]">Equipo (opcional)</h3><DevicePicker id="quick-sell-model" value={model} onChange={setModel} /></section>
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <button type="submit" data-quick-sell-save className={`min-h-12 flex-1 rounded-2xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white hover:bg-[var(--vy-blue-700)] ${focus}`}>{initial ? "Guardar cambios" : "Agregar al ticket"}</button>
        <button type="button" onClick={onClose} className={`min-h-12 flex-1 rounded-2xl border border-[var(--vy-border)] bg-white px-4 font-semibold text-[var(--vy-text)] hover:bg-[var(--vy-surface-soft)] ${focus}`}>Cancelar</button>
      </div>
    </form>
  </Sheet>;
}
