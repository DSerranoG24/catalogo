import Link from "next/link";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowDown, ArrowUp, BarChart3, ShieldAlert, ShoppingCart, Wallet } from "lucide-react";
import { compare, comparedWith, formatCopCompact, isNegative, periodName, plural, rangeText, type DashboardSummary } from "@/lib/dashboard-ui.mjs";
import { isEnabled } from "@/lib/panel-navigation";
import ProfitSheet from "./ProfitSheet";

// BigInt() instead of literals: the TypeScript target is lower than ES2020.
const ZERO = BigInt(0), THOUSAND = BigInt(1000);

const TINTS = {
  blue: { card: "border-[#D6E2FF] bg-[linear-gradient(135deg,#F3F7FF,#E6EEFF)]", icon: "text-[var(--vy-blue-600)]", line: "#0450E5" },
  green: { card: "border-[#CDEBD8] bg-[linear-gradient(135deg,#F2FBF5,#E2F4E9)]", icon: "text-[#15803D]", line: "#15803D" },
  violet: { card: "border-[#E1DAFE] bg-[linear-gradient(135deg,#F7F5FF,#EDE8FF)]", icon: "text-[#6D28D9]", line: "#6D28D9" },
  orange: { card: "border-[#FAD9BF] bg-[linear-gradient(135deg,#FFF7F0,#FFEBDC)]", icon: "text-[#EA580C]", line: "#EA580C" },
} as const;
// Static class names (Tailwind only keeps literal classes): one row of cards from lg.
const LG_COLUMNS: Record<number, string> = { 2: "", 3: "lg:grid-cols-3", 4: "lg:grid-cols-4" };

/** Change line: «+12% vs ayer», «+$ 844.600 vs ayer», «Igual que ayer» or «Sin datos para comparar». `neutral`: more is neither good nor bad (F2c-6). */
export function Change({ current, previous, against, equal, neutral = false }: { current: string; previous: string; against: string; equal: string; neutral?: boolean }) {
  const change = compare(current, previous);
  if (!change) return <p className="text-sm text-[var(--vy-text-muted)]">Sin datos para comparar</p>;
  if (change.direction === "equal") return <p className="text-sm text-[var(--vy-text-muted)]">{equal}</p>;
  const up = change.direction === "up";
  return <p className={`text-sm font-medium ${neutral ? "text-[var(--vy-text-muted)]" : up ? "text-[#166534]" : "text-[#B42318]"}`}>
    {up ? <ArrowUp aria-hidden="true" className="mr-1 inline size-4 align-text-bottom" /> : <ArrowDown aria-hidden="true" className="mr-1 inline size-4 align-text-bottom" />}{change.text} {against}
  </p>;
}

/** Decorative trend line from the daily series; the chart section carries the accessible data. */
export function Sparkline({ values, color, width = "w-28" }: { values: string[]; color: string; width?: string }) {
  if (values.length < 2) return null;
  const numbers = values.map(v => BigInt(v));
  const min = numbers.reduce((a, b) => b < a ? b : a), max = numbers.reduce((a, b) => b > a ? b : a), span = max - min;
  // Geometry only: positions are scaled with BigInt into 0..1000 before becoming pixels.
  const y = (v: bigint) => span === ZERO ? 20 : 38 - Number(((v - min) * THOUSAND) / span) * 0.034;
  const points = numbers.map((v, i) => `${(i * 100) / (numbers.length - 1)},${y(v).toFixed(1)}`).join(" ");
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 100 40" preserveAspectRatio="none" className={`h-12 ${width} shrink-0 self-end`}>
    <polyline points={points} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
  </svg>;
}

/** With `href` the whole card is a link (stretched from its title, F2-4b «Te deben» → Cartera), and with `onOpen`, a button; inner links stay above it. */
function Card({ tint, icon, title, value, children, spark, href, onOpen, openRef }: { tint: keyof typeof TINTS; icon: ReactNode; title: string; value: string; children: ReactNode; spark?: string[]; href?: string; onOpen?: () => void; openRef?: RefObject<HTMLButtonElement | null> }) {
  const tone = TINTS[tint];
  return <article className={`relative flex min-w-0 flex-col gap-3 rounded-2xl border p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)] ${tone.card} ${href || onOpen ? "transition hover:shadow-[0_16px_34px_-22px_rgba(1,28,79,0.55)] focus-within:ring-2 focus-within:ring-[var(--vy-blue-600)]" : ""}`}>
    <div className="flex items-center gap-3">
      <span aria-hidden="true" className={`grid size-11 shrink-0 place-items-center rounded-full bg-white shadow-sm ${tone.icon}`}>{icon}</span>
      <h3 className="font-medium text-[var(--vy-text)]">{href ? <Link href={href} className="outline-none after:absolute after:inset-0 after:rounded-2xl after:content-['']">{title}</Link>
        : onOpen ? <button ref={openRef} type="button" aria-haspopup="dialog" onClick={onOpen} className="min-h-11 text-left outline-none after:absolute after:inset-0 after:rounded-2xl after:content-['']">{title}</button> : title}</h3>
    </div>
    {/* The figure takes the whole width (four cards in a row leave ~220 px); the trend line sits beside the notes. */}
    <p className={`break-words text-3xl font-bold tracking-tight ${isNegative(value) ? "text-[#B42318]" : "text-[var(--vy-text)]"}`} data-figure={title}>{formatCopCompact(value)}</p>
    <div className="flex flex-1 items-end justify-between gap-3">
      <div className="min-w-0 space-y-1 self-start">{children}</div>
      {spark && <Sparkline values={spark} color={tone.line} width="w-20" />}
    </div>
  </article>;
}

/**
 * Figure cards of the period chosen (R2b): what was sold, what was earned (the gross profit, with the net one below) and what was spent. The
 * profit opens how it is made. An API before R2b has no period: today's sales and the figures of the month, as before.
 * Gastos only with its module. «Te deben» (F2-3) only when the summary brings the Cartera block; since
 * F2-4b it opens Cartera.
 */
export default function SummaryCards({ data }: { data: DashboardSummary }) {
  const expenses = data.modules.expenses && isEnabled("gastos") && data.month.expensesTotal !== null;
  const { month, receivables, period } = data, [open, setOpen] = useState(false), profitRef = useRef<HTMLButtonElement>(null);
  const name = period ? periodName(period) : "del mes", caption = period ? rangeText(period.from, period.to, data.today.date) : "";
  const { against, equal } = period ? comparedWith(period) : { against: "vs mes anterior", equal: "Igual que el mes anterior" };
  const spent = period ? { value: period.expensesTotal, previous: period.previous.expensesTotal } : { value: month.expensesTotal, previous: month.previousMonth.expensesTotal };
  const withoutCost = period ? period.salesWithoutCostCount : month.salesWithoutCostCount;
  const cards = 2 + (expenses ? 1 : 0) + (receivables ? 1 : 0);
  return <section aria-labelledby="figures-title">
    <h2 id="figures-title" className="sr-only">Cifras</h2>
    {/* Columns follow the visible cards: one on mobile, two on tablet, all of them in one row from lg. */}
    <div data-figure-cards={cards} className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${LG_COLUMNS[cards]}`}>
      {period ? <Card tint="blue" icon={<ShoppingCart className="size-5" />} title={`Ventas ${name}`} value={period.salesTotal} spark={period.key === "hoy" ? data.salesSeries.map(p => p.total) : undefined}>
        <Change current={period.salesTotal} previous={period.previous.salesTotal} against={against} equal={equal} />
        <p className="text-xs text-[var(--vy-text-muted)]">{plural(period.salesCount, "venta entregada", "ventas entregadas")}, menos devoluciones</p>
      </Card> : <Card tint="blue" icon={<ShoppingCart className="size-5" />} title="Ventas hoy" value={data.today.salesTotal} spark={data.salesSeries.map(p => p.total)}>
        <Change current={data.today.salesTotal} previous={data.today.yesterdaySalesTotal} against="vs ayer" equal="Igual que ayer" />
      </Card>}
      <Card tint="green" icon={<BarChart3 className="size-5" />} title={`Utilidad ${name}`} value={period ? period.grossProfit : month.estimatedProfit} onOpen={period ? () => setOpen(true) : undefined} openRef={profitRef}>
        {period && period.expensesTotal !== null && <p data-net-profit className={`text-sm font-semibold ${isNegative(period.netProfit) ? "text-[#B42318]" : "text-[var(--vy-text)]"}`}>Después de gastos: {formatCopCompact(period.netProfit)}</p>}
        <Change current={period ? period.grossProfit : month.estimatedProfit} previous={period ? period.previous.grossProfit : month.previousMonth.estimatedProfit} against={against} equal={equal} />
        <p className="text-xs text-[var(--vy-text-muted)]">{period ? "Ventas menos el costo registrado. Toca para ver el detalle" : "Utilidad estimada con el costo registrado"}</p>
        {withoutCost > 0 && isEnabled("inventario") && <Link href="/dashboard/inventario"
          className="relative inline-flex min-h-11 items-center text-sm font-semibold text-[#7a4f0b] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]">
          {plural(withoutCost, "venta sin costo", "ventas sin costo")}: {period ? "la utilidad puede verse más alta" : "revisa el costo en Inventario"}
        </Link>}
      </Card>
      {receivables && <Card tint="orange" icon={<ShieldAlert className="size-5" />} title="Te deben" value={receivables.debtTotal} href={isEnabled("cartera") ? "/dashboard/cartera" : undefined}>
        {BigInt(receivables.overdueTotal) > ZERO
          ? <p data-receivables-overdue className="text-sm font-semibold text-[#B42318]">Vencido: {formatCopCompact(receivables.overdueTotal)}</p>
          : <p data-receivables-overdue className="text-sm text-[var(--vy-text-muted)]">Nada vencido</p>}
        <p className="text-xs text-[var(--vy-text-muted)]">{receivables.debtCustomers === 0 ? "Ningún cliente te debe" : `${plural(receivables.debtCustomers, "cliente te debe", "clientes te deben")}`}</p>
      </Card>}
      {expenses && spent.value !== null && spent.previous !== null && <Card tint="violet" icon={<Wallet className="size-5" />} title={`Gastos ${name}`} value={spent.value}>
        <Change current={spent.value} previous={spent.previous} against={against} equal={equal} />
      </Card>}
    </div>
    {period && <ProfitSheet period={period} caption={caption} open={open} onOpenChange={setOpen} returnTo={profitRef} />}
  </section>;
}
