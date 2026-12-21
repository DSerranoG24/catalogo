import type { Range } from "./profit";

/** R2b: the periods of Inicio. Days are Bogotá calendar dates (AAAA-MM-DD), both ends included. */
export const PERIOD_KEYS = ["hoy", "ayer", "7d", "mes", "mes_anterior"] as const;
export type PeriodQuery = { key: (typeof PERIOD_KEYS)[number] } | ({ key: "rango" } & Range);
export type Period = Range & { key: PeriodQuery["key"]; previous: Range };
export const MAX_RANGE_DAYS = 366;

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const text = (date: Date) => date.toISOString().slice(0, 10);
export const plusDays = (day: string, n: number) => { const date = at(day); date.setUTCDate(date.getUTCDate() + n); return text(date); };
/** Days of a range, both ends included. */
export const daysOf = ({ from, to }: Range) => Math.round((at(to).getTime() - at(from).getTime()) / 86_400_000) + 1;
export const monthStart = (day: string) => `${day.slice(0, 8)}01`;
/** The whole calendar month before the one of `day`. */
export function monthBefore(day: string): Range { const to = plusDays(monthStart(day), -1); return { from: monthStart(to), to }; }

/**
 * The days of a period and those it is compared with. Always the previous period of the same length: the day before, the 7 days before, the
 * N days before. «Este mes» is compared with the same days of the previous month (1–21 Dec with 1–21 Nov; a shorter month ends in its last
 * day), and «Mes pasado», with the whole month before it.
 */
export function resolvePeriod(query: PeriodQuery, today: string): Period {
  if (query.key === "mes") {
    const from = monthStart(today), before = monthBefore(today), same = plusDays(before.from, daysOf({ from, to: today }) - 1);
    return { key: "mes", from, to: today, previous: { from: before.from, to: same < before.to ? same : before.to } };
  }
  if (query.key === "mes_anterior") { const month = monthBefore(today); return { key: "mes_anterior", ...month, previous: monthBefore(month.from) }; }
  const range = query.key === "rango" ? { from: query.from, to: query.to }
    : query.key === "ayer" ? { from: plusDays(today, -1), to: plusDays(today, -1) }
      : { from: plusDays(today, query.key === "7d" ? -6 : 0), to: today };
  return { key: query.key, ...range, previous: { from: plusDays(range.from, -daysOf(range)), to: plusDays(range.from, -1) } };
}
