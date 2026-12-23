import Link from "next/link";
import type { ReactNode } from "react";
import { Truck } from "lucide-react";
import { comparedWith, formatCopCompact, isNegative, periodName, plural, type DashboardSummary } from "@/lib/dashboard-ui.mjs";
import { isEnabled } from "@/lib/panel-navigation";
import { Change } from "./SummaryCards";

const link = "inline-flex min-h-11 items-center text-sm font-semibold text-[var(--vy-blue-600)] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]";

/** One figure: a column from sm; on the phone, a compact row with the name at the left and the amount at the right. */
function Figure({ title, value, children }: { title: string; value: string; children: ReactNode }) {
  return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 py-2.5 sm:block sm:space-y-1 sm:px-5 sm:py-1 sm:first:pl-0 sm:last:pr-0">
    <dt className="text-sm font-medium text-[var(--vy-text)]">{title}</dt>
    <dd data-figure={title} className={`text-right text-lg font-bold tracking-tight sm:text-left sm:text-2xl ${isNegative(value) ? "text-[#B42318]" : "text-[var(--vy-text)]"}`}>{formatCopCompact(value)}</dd>
    <dd className="col-span-2 text-[var(--vy-text-muted)]">{children}</dd>
  </div>;
}

/**
 * Compras in Inicio (F2c-6): what was invested in goods and paid to the suppliers in the period, and what is owed today. Apart from the profit,
 * on purpose: the goods are not a cost until they are sold. What was given back to the suppliers goes on its own line and does not lower
 * what was invested (F2c-7). Hidden with an API before F2c-6. Without purchases nor debts from before, one discreet line suggests the first
 * purchase, once the other first steps are done.
 */
export default function PurchasesRow({ data }: { data: DashboardSummary }) {
  const { purchases, payables, period, setup } = data;
  if (!isEnabled("compras") || !purchases || !payables || !period) return null;
  if (!setup.hasPurchases && !setup.hasSupplierDebts) return setup.hasInventoryItems && setup.hasPublishedCatalog && setup.hasSales
    ? <p data-suggest-purchase className="px-1 text-sm text-[var(--vy-text-muted)]">¿Le compras mercancía a un proveedor? <Link href="/dashboard/compras/nueva" className={link}>Registra tu primera compra</Link> y el costo se actualiza solo.</p> : null;
  const name = periodName(period), { against, equal } = comparedWith(period);
  return <section aria-labelledby="purchases-title" data-home-purchases className="rounded-2xl border border-[var(--vy-border)] bg-white p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)]">
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
      <h2 id="purchases-title" className="flex items-center gap-3 text-lg font-semibold text-[var(--vy-text)]"><Truck aria-hidden="true" className="size-6 text-[#C2410C]" />Compras</h2>
      <p className="flex flex-wrap gap-x-5"><Link href="/dashboard/compras" className={link}>Ver compras</Link><Link href="/dashboard/compras/debo" className={link}>Lo que debo</Link></p>
    </div>
    <dl className="mt-1 divide-y divide-[var(--vy-border)] sm:mt-3 sm:grid sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      <Figure title={`Invertido en mercancía ${name}`} value={purchases.invested}>
        <Change neutral current={purchases.invested} previous={purchases.previous.invested} against={against} equal={equal} />
        <p className="text-xs">{plural(purchases.purchasesCount, "compra", "compras")}, con el flete</p>
      </Figure>
      <Figure title={`Pagado a proveedores ${name}`} value={purchases.paid}>
        <Change neutral current={purchases.paid} previous={purchases.previous.paid} against={against} equal={equal} />
        <p className="text-xs">De contado y en abonos</p>
      </Figure>
      <Figure title="Lo que debo hoy" value={payables.balance}>
        <p className="text-sm">{payables.suppliers === 0 ? "No le debes a ningún proveedor" : `A ${plural(payables.suppliers, "proveedor", "proveedores")}`}</p>
        {payables.credit && payables.credit !== "0" && <p data-home-credit className="text-sm font-semibold text-[#067647]">Tienes {formatCopCompact(payables.credit)} a favor</p>}
      </Figure>
    </dl>
    {purchases.returned && purchases.returned.returnsCount > 0 && <p data-home-returned className="mt-3 text-sm text-[var(--vy-text)]"><span className="font-semibold">Devuelto al proveedor {name}: {formatCopCompact(purchases.returned.total)}</span> <span className="text-[var(--vy-text-muted)]">({[purchases.returned.credited !== "0" ? `${formatCopCompact(purchases.returned.credited)} en crédito` : "", purchases.returned.refunded !== "0" ? `${formatCopCompact(purchases.returned.refunded)} en reembolsos` : ""].filter(Boolean).join(" y ") || plural(purchases.returned.returnsCount, "devolución", "devoluciones")})</span></p>}
    <p className="mt-3 text-sm text-[var(--vy-text-muted)]">La inversión no resta de tu utilidad.</p>
  </section>;
}
