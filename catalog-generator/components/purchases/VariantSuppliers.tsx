"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Truck } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { formatCop, formatDay, parseVariantSuppliers, type VariantSupplier } from "@/lib/purchases-ui.mjs";
import { InactivePill } from "./shared";

/**
 * «A quién le compro esto» (F2c-3) in the ficha of a variant: each supplier with its last cost and day, from the purchases
 * (GET /inventory/variants/:id/suppliers). A failure stays here: the ficha keeps working.
 */
export default function VariantSuppliers({ productId, variantId, revision = 0 }: { productId: string; variantId: string; revision?: number }) {
  const [state, setState] = useState<{ key: string; suppliers: VariantSupplier[] | null } | null>(null);
  const key = `${variantId}:${revision}`;
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/inventory/variants/${variantId}/suppliers`).then(parseVariantSuppliers).then(
      reply => { if (active) setState({ key, suppliers: reply.suppliers }); }, () => { if (active) setState({ key, suppliers: null }); });
    return () => { active = false; };
  }, [key, variantId]);
  const current = state?.key === key ? state : null;
  const buy = `/dashboard/compras/nueva?${new URLSearchParams({ producto: productId, variante: variantId })}`;
  return <section aria-labelledby={`variant-suppliers-${variantId}`} data-variant-suppliers className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={`variant-suppliers-${variantId}`} className="flex items-center gap-2 font-semibold"><Truck aria-hidden="true" className="size-5 text-[#C2410C]" />A quién le compro esto</h3>
      <Link href={buy} data-buy-variant className="text-sm font-semibold text-[var(--vy-blue-600)] underline">Registrar compra</Link>
    </div>
    {!current ? <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando proveedores…</p>
      : current.suppliers === null ? <p className="text-sm text-[var(--vy-text-muted)]">No pudimos cargar sus proveedores ahora.</p>
      : !current.suppliers.length ? <p className="text-sm text-[var(--vy-text-muted)]">Aún no le has comprado esta variante a ningún proveedor. Al registrar una compra aparece aquí con su costo.</p>
      : <ul className="divide-y divide-[var(--vy-border)]">{current.suppliers.map(s => <li key={s.supplierId} data-variant-supplier={s.supplierId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
        <span className="flex min-w-0 flex-wrap items-center gap-2"><Link href={`/dashboard/compras/proveedores?proveedor=${s.supplierId}`} className="break-words font-semibold text-[var(--vy-text)] underline-offset-2 hover:underline">{s.name}</Link>{!s.active && <InactivePill />}</span>
        {s.last ? <span className="text-sm"><span className="font-semibold">{formatCop(s.last.unitCost)}</span><span className="text-[var(--vy-text-muted)]">{s.last.landedUnitCost !== s.last.unitCost ? ` (${formatCop(s.last.landedUnitCost)} con flete)` : ""} · {formatDay(s.last.purchasedOn)} · </span>
          <Link href={`/dashboard/compras?compra=${s.last.purchaseId}`} className="font-semibold text-[var(--vy-blue-600)] underline">{s.last.label}</Link></span>
          : <span className="text-sm text-[var(--vy-text-muted)]">Sin compras registradas</span>}
      </li>)}</ul>}
  </section>;
}
