import { Suspense } from "react";
import SuppliersPage from "@/components/purchases/SuppliersPage";

// Compras › Proveedores (F2c-3). The detail of a supplier: ?proveedor=<id>.
export default function ProveedoresPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-6xl px-5 pt-6 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando proveedores…</p></main>}><SuppliersPage /></Suspense>;
}
