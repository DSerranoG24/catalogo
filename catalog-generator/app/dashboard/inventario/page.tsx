import { Suspense } from "react";
import InventoryPage from "@/components/inventory-v2/InventoryPage";

// Inventario v2 (I-3, docs/inventory-v2-contract.md section 9.3). The open product lives in the link:
// ?producto=<id>&variante=<id>. useSearchParams needs Suspense.
export default function InventarioPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-7xl px-4 pt-5 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando inventario…</p></main>}><InventoryPage /></Suspense>;
}
