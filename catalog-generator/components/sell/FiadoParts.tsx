"use client";

import { AlertTriangle, CalendarClock, UserPlus } from "lucide-react";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { creditLimitNotice, dueDateFor, formatDay, parseTerm, TERM_ERROR } from "@/lib/fiado-ui.mjs";
import { focus } from "./CustomerField";

/**
 * 409 CREDIT_LIMIT_EXCEEDED (decision 5, contract 20.1): the server wrote nothing. «Fiar de todas formas» sends the same
 * sale again with confirmCreditLimit: true. That is another intention (other body), so it travels with another
 * operationId: the rejected attempt left no receipt to replay. «Volver» keeps the ticket as it was.
 */
export function CreditLimitNotice({ details, busy, onConfirm, onBack }: { details: unknown; busy: boolean; onConfirm: () => void; onBack: () => void }) {
  const figures = creditLimitNotice(details);
  return <div role="alert" data-credit-limit className="space-y-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]">
    <p className="flex items-center gap-2 font-semibold text-[#B93815]"><AlertTriangle aria-hidden="true" className="size-5 shrink-0" />Supera su cupo de fiado</p>
    {figures ? <p data-credit-limit-figures>Cupo {formatPesos(figures.creditLimit)}, debe hoy {formatPesos(figures.currentBalance)}, quedaría debiendo {formatPesos(figures.resultingBalance)}.</p>
      : <p>Esta venta deja al cliente por encima de su cupo de fiado.</p>}
    <div className="grid grid-cols-2 gap-2">
      <button type="button" disabled={busy} onClick={onBack} className={`min-h-11 rounded-xl border border-[#A9B5CC] bg-white px-3 font-semibold text-[var(--vy-text)] ${focus}`}>Volver</button>
      <button type="button" disabled={busy} onClick={onConfirm} data-credit-limit-confirm className={`min-h-11 rounded-xl bg-[#B93815] px-3 font-semibold text-white hover:bg-[#93300E] disabled:opacity-60 ${focus}`}>Fiar de todas formas</button>
    </div>
  </div>;
}

/** Fiado needs a customer: a short notice with a button that takes the focus to the customer search of the ticket. */
export function FiadoNeedsCustomer({ searchId }: { searchId: string }) {
  return <p role="alert" data-fiado-needs-customer className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#FFF6ED] px-4 py-3 text-sm font-medium text-[#B93815]">
    Para fiar, la venta necesita un cliente.
    <button type="button" onClick={() => document.getElementById(searchId)?.focus()} className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#F9DBAF] bg-white px-3 font-semibold text-[var(--vy-blue-700)] ${focus}`}>
      <UserPlus aria-hidden="true" className="size-4" />Buscar o crear cliente</button>
  </p>;
}

/**
 * Plazo of the part on credit (business default, editable per sale) and the due date the server will fix at delivery
 * (Bogotá day of delivery + term), shown as dd/mm/aaaa. With `onChange` the term is editable; without it, it is shown.
 */
export function FiadoTerm({ idPrefix, term, onChange, note }: { idPrefix: string; term: string; onChange?: (value: string) => void; note?: string }) {
  const days = parseTerm(term), due = days === null ? null : formatDay(dueDateFor(days));
  return <div data-fiado-term className="grid gap-2 rounded-2xl border border-[var(--vy-border)] bg-white p-3 text-sm">
    <div className="flex flex-wrap items-end gap-3">
      {onChange ? <label htmlFor={`${idPrefix}-fiado-term`} className="grid w-28 gap-1 font-medium text-[var(--vy-text)]">Plazo (días)
        <input id={`${idPrefix}-fiado-term`} inputMode="numeric" maxLength={3} value={term} onChange={event => onChange(event.target.value)}
          aria-invalid={days === null} aria-describedby={`${idPrefix}-fiado-due`} className={`min-h-11 w-full rounded-xl border border-[var(--vy-field-border)] px-3 ${focus}`} /></label>
        : <p className="font-medium text-[var(--vy-text)]">Plazo: {term} {term === "1" ? "día" : "días"}</p>}
      <p id={`${idPrefix}-fiado-due`} data-fiado-due className="flex min-h-11 items-center gap-1.5 font-semibold text-[var(--vy-text)]">
        <CalendarClock aria-hidden="true" className="size-4 text-[var(--vy-blue-600)]" />{due ? `Vence el ${due}` : <span className="text-[#B42318]">{TERM_ERROR}</span>}</p>
    </div>
    {note && <p className="text-xs text-[var(--vy-text-muted)]">{note}</p>}
  </div>;
}
