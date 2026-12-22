import { Suspense } from "react";
import PurchasesPage from "@/components/purchases/PurchasesPage";

// Compras › Compras (F2c-3). The detail of a purchase has its own link: ?compra=<id>. useSearchParams needs Suspense.
export default function ComprasPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-6xl px-5 pt-6 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando compras…</p></main>}><PurchasesPage /></Suspense>;
}
