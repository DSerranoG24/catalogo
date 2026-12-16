import { Suspense } from "react";
import InventoryPage from "@/components/inventory-v2/InventoryPage";

// Repuestos (F4-3, docs/service-contract.md, 19): the same page of Inventario for the references of internal use. The open one lives in
// the link: ?producto=<id>&variante=<id>. useSearchParams needs Suspense.
export default function RepuestosPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-7xl px-4 pt-5 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando repuestos…</p></main>}><InventoryPage section="parts" /></Suspense>;
}
