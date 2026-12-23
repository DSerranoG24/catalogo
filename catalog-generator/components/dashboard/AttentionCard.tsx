import Link from "next/link";
import type { ReactNode } from "react";
import { AlertOctagon, AlertTriangle, Bell, CalendarClock, CalendarX2, CheckCircle2, PackageX, PlusCircle, Truck, Wrench } from "lucide-react";
import { formatCop, payableRows, plural, type DashboardPayables, type DashboardReceivables, type DashboardSummary } from "@/lib/dashboard-ui.mjs";
import { isEnabled } from "@/lib/panel-navigation";

type Row = { key: string; icon: ReactNode; text: string; detail?: string; href?: string; action?: string; tone?: string };
/**
 * Rows only for modules that exist; zero rows are hidden. «n cuentas vencidas» (F2-3) comes with the Cartera block and,
 * since F2-4b, «Cobrar» opens Cartera filtered by overdue. Equipos are not shown (no module).
 * F2c-6: the debts with suppliers that are overdue (red) or due in 7 days (orange), one row per supplier; «Abonar» opens its account ready to pay.
 */
export default function AttentionCard({ attention, ordersHref, scheduled = false, receivables = null, payables = null, today }: { attention: DashboardSummary["attention"]; ordersHref: string; scheduled?: boolean; receivables?: DashboardReceivables | null; payables?: DashboardPayables | null; today: string }) {
  const payments = scheduled && isEnabled("gastos");
  const dueSoon = payments ? attention.scheduledDueSoonCount ?? 0 : 0, overdue = payments ? attention.scheduledOverdueCount ?? 0 : 0;
  const accounts = receivables?.overdueCount ?? 0;
  const rows = ([
    accounts > 0 && { key: "receivables", icon: <CalendarX2 className="size-6 text-[#B42318]" />, text: plural(accounts, "cuenta vencida", "cuentas vencidas"),
      ...(isEnabled("cartera") ? { href: "/dashboard/cartera?filtro=vencidos", action: "Cobrar" } : {}) },
    ...(payables && isEnabled("compras") ? payableRows(payables, today).map(row => ({ key: `payable-${row.key}`, icon: <Truck className={`size-6 ${row.overdue ? "text-[#B42318]" : "text-[#C2410C]"}`} />, detail: row.detail,
      text: row.supplierId ? `Le debes ${formatCop(row.total)} a ${row.name}` : row.text, ...(row.supplierId ? { href: `/dashboard/compras/debo?proveedor=${encodeURIComponent(row.supplierId)}&abonar=1`, action: "Abonar" } : { href: "/dashboard/compras/debo", action: "Ver" }), tone: row.overdue ? "text-[#B42318]" : "text-[#C2410C]" })) : []),
    overdue > 0 && { key: "overdue", icon: <AlertOctagon className="size-6 text-[#B42318]" />, text: plural(overdue, "pago vencido", "pagos vencidos"), href: "/dashboard/gastos", action: "Ver" },
    dueSoon > 0 && { key: "due", icon: <CalendarClock className="size-6 text-[#C2410C]" />, text: dueSoon === 1 ? "1 pago vence esta semana" : `${dueSoon} pagos vencen esta semana`, href: "/dashboard/gastos", action: "Ver" },
    isEnabled("servicio") && (attention.serviceRemindersCount ?? 0) > 0 && { key: "service", icon: <Wrench className="size-6 text-[#C2410C]" />, text: plural(attention.serviceRemindersCount!, "equipo listo sin recoger", "equipos listos sin recoger"), href: "/dashboard/servicio?filtro=recordar", action: "Recordar" },
    isEnabled("servicio") && (attention.serviceAbandonCount ?? 0) > 0 && { key: "abandon", icon: <Wrench className="size-6 text-[#B42318]" />, text: plural(attention.serviceAbandonCount!, "equipo para abandono", "equipos para abandono"), href: "/dashboard/servicio?filtro=abandono", action: "Ver" },
    isEnabled("inventario") && attention.lowStockCount > 0 && { key: "low", icon: <AlertTriangle className="size-6 text-[#B45309]" />, text: plural(attention.lowStockCount, "producto con stock bajo", "productos con stock bajo"), href: "/dashboard/inventario", action: "Ver" },
    isEnabled("inventario") && attention.outOfStockCount > 0 && { key: "out", icon: <PackageX className="size-6 text-[#B42318]" />, text: plural(attention.outOfStockCount, "producto agotado", "productos agotados"), href: "/dashboard/inventario", action: "Ver" },
    isEnabled("catalogo") && attention.pendingOrdersCount > 0 && { key: "orders", icon: <PlusCircle className="size-6 text-[#15803D]" />, text: plural(attention.pendingOrdersCount, "pedido nuevo", "pedidos nuevos"), href: ordersHref, action: "Revisar" },
  ] as (Row | false)[]).filter((row): row is Row => row !== false);
  return <section aria-labelledby="attention-title" className="rounded-2xl border border-[var(--vy-border)] bg-white p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)]">
    <h2 id="attention-title" className="flex items-center gap-3 text-lg font-semibold text-[var(--vy-text)]"><Bell aria-hidden="true" className="size-6 text-[var(--vy-blue-600)]" />Requiere tu atención</h2>
    {rows.length ? <ul className="mt-3 divide-y divide-[var(--vy-border)]">
      {rows.map(row => <li key={row.key} className="flex min-h-16 items-center gap-3 py-2.5">
        <span aria-hidden="true" className="shrink-0">{row.icon}</span>
        <span className="min-w-0 flex-1 font-medium text-[var(--vy-text)]"><span className="block break-words">{row.text}</span>{row.detail && <span className={`block text-sm font-semibold ${row.tone}`}>{row.detail}</span>}</span>
        {row.href && <Link href={row.href} aria-label={`${row.action}: ${row.text}`} className="inline-flex min-h-11 min-w-20 items-center justify-center rounded-full bg-[#E6EEFF] px-4 text-sm font-semibold text-[var(--vy-blue-600)] transition hover:bg-[#D6E2FF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]">{row.action}</Link>}
      </li>)}
    </ul> : <p className="mt-4 flex items-center gap-3 rounded-xl bg-[#F2FBF5] px-4 py-4 font-medium text-[#166534]"><CheckCircle2 aria-hidden="true" className="size-6 shrink-0" />Todo en orden</p>}
  </section>;
}
