"use client";

import { useState, type FormEvent } from "react";
import { CalendarDays } from "lucide-react";
import { MAX_RANGE_DAYS, PERIODS, rangeError, rangeOf, type PeriodChoice } from "@/lib/dashboard-ui.mjs";
import { focusRing } from "@/components/expenses/Sheet";

const chip = (active: boolean) => `min-h-11 rounded-full px-3 text-sm font-semibold transition sm:px-4 ${focusRing} ${active ? "bg-[var(--vy-blue-600)] text-white" : "text-[var(--vy-text-muted)] hover:text-[var(--vy-text)]"}`;

/** R2b: the period of the figure cards. «Elegir fechas» opens the two dates; nothing changes until «Aplicar». */
export default function PeriodPicker({ choice, today, caption, onChoice }: { choice: PeriodChoice; today: string; caption: string; onChoice: (choice: PeriodChoice) => void }) {
  const chosen = rangeOf(choice);
  const [open, setOpen] = useState(false), [error, setError] = useState<string | null>(null);
  const dates = open || chosen !== null;
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget), from = String(form.get("desde") ?? ""), to = String(form.get("hasta") ?? "");
    const problem = rangeError(from, to, today);
    setError(problem);
    if (!problem) { setOpen(false); onChoice(`rango:${from}:${to}`); }
  }
  const field = `min-h-11 w-full rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-base text-[var(--vy-text)] ${focusRing}`;
  return <section aria-labelledby="period-title" className="space-y-3">
    <h2 id="period-title" className="sr-only">Periodo de las cifras</h2>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div role="group" aria-labelledby="period-title" className="grid w-full grid-cols-3 rounded-3xl border border-[var(--vy-border)] bg-white p-1 sm:flex sm:w-auto sm:rounded-full">
        {PERIODS.map(({ key, label }) => <button key={key} type="button" aria-pressed={!dates && choice === key} className={chip(!dates && choice === key)}
          onClick={() => { setOpen(false); setError(null); onChoice(key); }}>{label}</button>)}
        <button type="button" aria-pressed={dates} aria-expanded={dates} className={`inline-flex items-center justify-center gap-1.5 ${chip(dates)}`} onClick={() => setOpen(true)}>
          <CalendarDays aria-hidden="true" className="hidden size-4 sm:block" />Fechas</button>
      </div>
      <p data-period-caption className="text-sm text-[var(--vy-text-muted)]">{caption}</p>
    </div>
    {dates && <form key={choice} onSubmit={apply} noValidate className="grid gap-3 rounded-2xl border border-[var(--vy-border)] bg-white p-4 sm:grid-cols-[minmax(0,13rem)_minmax(0,13rem)_auto] sm:items-end sm:justify-start">
      <label className="grid gap-1 text-sm font-medium">Desde<input name="desde" type="date" min="2000-01-01" max={today} defaultValue={chosen?.from ?? ""} aria-invalid={Boolean(error)} aria-describedby="period-help" className={field} /></label>
      <label className="grid gap-1 text-sm font-medium">Hasta<input name="hasta" type="date" min="2000-01-01" max={today} defaultValue={chosen?.to ?? today} aria-invalid={Boolean(error)} aria-describedby="period-help" className={field} /></label>
      <button type="submit" className={`min-h-11 rounded-xl bg-[var(--vy-blue-600)] px-5 font-semibold text-white hover:bg-[var(--vy-blue-700)] ${focusRing}`}>Aplicar</button>
      <p id="period-help" role={error ? "alert" : undefined} className={`text-sm sm:col-span-3 ${error ? "font-medium text-[#B42318]" : "text-[var(--vy-text-muted)]"}`}>{error ?? `Los dos días cuentan. Máximo ${MAX_RANGE_DAYS} días.`}</p>
    </form>}
  </section>;
}
