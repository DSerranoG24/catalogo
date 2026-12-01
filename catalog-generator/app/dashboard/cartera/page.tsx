import { Suspense } from "react";
import CarteraPanel from "@/components/cartera/CarteraPanel";

// Cartera (F2-4b). The chosen customer, the filter and «Abonar» live in the link: ?cliente=<id>&filtro=vencidos&abonar=<saleId>.
// useSearchParams needs Suspense.
export default function CarteraPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-7xl px-4 pt-5 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando Cartera…</p></main>}><CarteraPanel /></Suspense>;
}
