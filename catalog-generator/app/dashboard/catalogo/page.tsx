import { Suspense } from "react";
import StorePage from "@/components/store/StorePage";

// Catálogo (C-6, design docs/diseno/catalogo.png). The open tab lives in the link: ?seccion=diseno. useSearchParams needs Suspense.
export default function CatalogoPage() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-7xl px-4 pt-5 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando tu tienda…</p></main>}><StorePage /></Suspense>;
}
