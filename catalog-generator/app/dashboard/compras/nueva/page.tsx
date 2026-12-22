import { Suspense } from "react";
import NewPurchase from "@/components/purchases/NewPurchase";

// Compras › Nueva compra (F2c-3): ?proveedor=<id> and ?producto=<id>&variante=<id> start it with them.
export default function NuevaCompraPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-6xl px-5 pt-6 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando…</p></main>}><NewPurchase /></Suspense>;
}
