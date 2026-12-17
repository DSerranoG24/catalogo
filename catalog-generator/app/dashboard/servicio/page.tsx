import { Suspense } from "react";
import ServicePage from "@/components/service/ServicePage";

// Servicio técnico (F4-4, docs/service-contract.md, 20). The filter and the open order live in the link: useSearchParams needs Suspense.
export default function Page() {
  return <Suspense fallback={<main className="vy-theme mx-auto w-full max-w-[90rem] px-4 pt-5 sm:px-8"><p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando el taller…</p></main>}><ServicePage /></Suspense>;
}
