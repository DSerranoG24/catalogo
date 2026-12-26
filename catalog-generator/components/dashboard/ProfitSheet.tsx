import type { RefObject } from "react";
import { costLines, formatCop, isNegative, plural, type DashboardPeriod } from "@/lib/dashboard-ui.mjs";
import { Sheet } from "@/components/expenses/Sheet";

/** R2b: how the profit of the period is made, one plain line per figure. Every figure comes from the server. */
export default function ProfitSheet({ period, caption, open, onOpenChange, returnTo }: { period: DashboardPeriod; caption: string; open: boolean; onOpenChange: (open: boolean) => void; returnTo: RefObject<HTMLButtonElement | null> }) {
  const cost = costLines(period);
  const rows: { name: string; value: string; note: string; sign?: string; total?: boolean }[] = [
    { name: "Ventas", value: period.salesTotal, note: `Lo que vendiste y entregaste, menos las devoluciones. ${plural(period.salesCount, "venta", "ventas")}.` },
    { name: "Costo de lo vendido", value: cost.sold, sign: "−", note: "Lo que te costó esa mercancía, más los repuestos de arreglos que terminaron sin cobro." },
    ...(cost.loss === null ? [] : [{ name: "Pérdida en devoluciones al proveedor", value: cost.loss, sign: "−", note: "Lo que el proveedor no te reconoció de la mercancía que le devolviste estos días." }]),
    ...(cost.writeOff === null ? [] : [{ name: "Pérdida por bajas de inventario", value: cost.writeOff, sign: "−", note: "El costo de lo que diste de baja estos días. Lo que un cliente te devolvió dañado ya se restó el día de esa devolución." }]),
    { name: "Utilidad bruta", value: period.grossProfit, sign: "=", total: true, note: "Lo que te queda de las ventas después de pagar su costo." },
    ...(period.expensesTotal === null ? [] : [
      { name: "Gastos", value: period.expensesTotal, sign: "−", note: "Los gastos registrados con fecha de estos días: arriendo, servicios, nómina…" },
      { name: "Utilidad neta", value: period.netProfit, sign: "=", total: true, note: "Lo que ganaste después de los gastos." }]),
  ];
  return <Sheet open={open} onOpenChange={onOpenChange} returnTo={returnTo} title="Cómo se calcula tu utilidad" description={caption}>
    <dl data-profit-breakdown className="divide-y divide-[var(--vy-border)]">
      {rows.map(row => <div key={row.name} className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 ${row.total ? "-mx-3 rounded-xl bg-[var(--vy-surface-soft)] px-3" : ""}`}>
        <dt className="min-w-0 flex-1 basis-40"><span className={row.total ? "font-bold" : "font-medium"}>{row.name}</span>
          <span className="block text-sm font-normal text-[var(--vy-text-muted)]">{row.note}</span></dt>
        <dd className={`text-lg ${row.total ? "font-bold" : "font-semibold"} ${isNegative(row.value) ? "text-[#B42318]" : ""}`}>
          {row.sign && <span aria-hidden="true" className="mr-1.5 text-[var(--vy-text-muted)]">{row.sign}</span>}{formatCop(row.value)}</dd>
      </div>)}
    </dl>
    {period.salesWithoutCostCount > 0 && <p className="mt-4 rounded-xl border border-[#F5D9B8] bg-[#FFF8EF] px-4 py-3 text-sm text-[#8A3B0C]">{plural(period.salesWithoutCostCount, "venta", "ventas")} sin costo: la utilidad puede verse más alta.</p>}
    {period.undelivered.count > 0 && <p className="mt-3 text-sm text-[var(--vy-text-muted)]">{plural(period.undelivered.count, "venta confirmada", "ventas confirmadas")} por {formatCop(period.undelivered.total)} todavía sin entregar: {period.undelivered.count === 1 ? "contará" : "contarán"} el día de la entrega.</p>}
  </Sheet>;
}
