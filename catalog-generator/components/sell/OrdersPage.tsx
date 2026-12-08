"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import OrdersPanel from "@/components/catalogs/OrdersPanel";
import { Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { apiRequest, type Catalog } from "@/lib/api";
import { storeFailure } from "@/lib/owner-store-ui.mjs";
import VenderHeader from "./VenderHeader";

/** Vender → Pedidos (C-6): the list of orders as it was inside the catalog, now of the only store of the account. */
export default function OrdersPage() {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ catalogId: string | null } | { failure: ReturnType<typeof storeFailure> } | null>(null);
  useEffect(() => {
    let active = true;
    // The list of catalogs is the route that both versions of the API have.
    apiRequest<{ catalogs: Catalog[] }>("/catalogs").then(reply => { if (active) setState({ catalogId: reply.catalogs[0]?.id ?? null }); }, error => { if (active) setState({ failure: storeFailure(error) }); });
    return () => { active = false; };
  }, [revision]);
  return <main className="vy-theme mx-auto w-full max-w-7xl space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4">
    <VenderHeader current="orders" title="Pedidos" subtitle="Lo que te piden desde la tienda" />
    {!state ? <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando pedidos…</p>
      : "failure" in state ? <Notice title="No se pudieron cargar los pedidos" detail={state.failure.action === "login" ? state.failure.detail : "Comprueba tu conexión e inténtalo de nuevo."}>
        {state.failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={() => { setState(null); setRevision(value => value + 1); }} className={secondary}>Reintentar</button>}</Notice>
      : state.catalogId ? <OrdersPanel catalogId={state.catalogId} />
      : <div data-orders-without-store className="space-y-4 rounded-3xl bg-white px-5 py-12 text-center"><p className="text-lg font-semibold">Todavía no tienes una tienda</p><p className="text-[var(--vy-text-muted)]">Créala y los pedidos de tus clientes llegarán aquí.</p><Link href="/dashboard/catalogo" className={primary}>Crear tienda</Link></div>}
  </main>;
}
