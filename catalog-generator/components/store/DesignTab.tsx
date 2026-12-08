"use client";

import { useEffect, useRef, useState } from "react";
import CatalogSettings from "@/components/catalogs/CatalogSettings";
import DeleteCatalogDialog from "@/components/catalogs/DeleteCatalogDialog";
import { focus, secondary } from "@/components/inventory-v2/shared";
import type { Catalog } from "@/lib/api";
import type { OwnerStore } from "@/lib/owner-store-ui.mjs";
import type { Design } from "./StorePreview";
import { heading } from "./ui";

/** Template, colours and layout, and the data of the business until «Mi negocio» (C-7). At the end, what takes the store away. */
export default function DesignTab({ shown, store, chosen, askWhatsapp, publishing, onDesign, onUnpublish, onUpdated, onDeleted }: {
  shown: boolean; store: OwnerStore; chosen: { template: Catalog["template"] } | null; askWhatsapp: number; publishing: string | null;
  onDesign: (design: Design | null) => void; onUnpublish: () => void; onUpdated: (patch: Partial<Catalog>) => void; onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const asked = useRef(0);
  useEffect(() => {
    if (!shown || askWhatsapp === asked.current) return;
    asked.current = askWhatsapp;
    const input = document.getElementById("store-whatsapp");
    input?.scrollIntoView({ block: "center" }); input?.focus({ preventScroll: true });
  }, [askWhatsapp, shown]);
  return <div hidden={!shown} className="space-y-5">
    <CatalogSettings catalog={store} chosen={chosen} onDesign={onDesign} onUpdated={onUpdated} />
    <section data-danger-zone aria-labelledby="store-danger-title" className="space-y-4 rounded-3xl border border-[#FDA29B] bg-white p-4 sm:p-6"><h2 id="store-danger-title" className={`${heading} text-[#B42318]`}>Zona de peligro</h2>
      {store.published && <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h3 className="font-semibold text-[var(--vy-text)]">Pasar a borrador</h3><p className="text-sm text-[var(--vy-text-muted)]">Tus clientes dejan de ver la tienda. No se borra nada y la puedes publicar otra vez.</p></div>
        <button type="button" data-unpublish disabled={Boolean(publishing)} onClick={onUnpublish} className={`${secondary} w-full sm:w-auto`}>{publishing ?? "Pasar a borrador"}</button></div>}
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h3 className="font-semibold text-[var(--vy-text)]">Eliminar la tienda</h3><p className="text-sm text-[var(--vy-text-muted)]">Borra su diseño, sus banners y sus pedidos. Tu inventario, tus ventas y tus clientes se conservan.</p></div>
        <button type="button" data-delete-store onClick={() => setDeleting(true)} className={`inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-[#B42318] bg-white px-4 font-semibold text-[#B42318] hover:bg-[#FEF3F2] sm:w-auto ${focus}`}>Eliminar tienda</button></div>
    </section>
    {deleting && <DeleteCatalogDialog catalog={store} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
  </div>;
}
