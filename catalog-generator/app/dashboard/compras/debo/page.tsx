import { Suspense } from "react";
import PayablesPage from "@/components/purchases/PayablesPage";

// Compras › Lo que debo (F2c-4). The account of a supplier: ?proveedor=<id>.
export default function LoQueDeboPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-6xl px-5 pt-6 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando lo que debes…</p></main>}><PayablesPage /></Suspense>;
}
