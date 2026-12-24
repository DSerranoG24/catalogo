"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import CatalogSettings from "@/components/catalogs/CatalogSettings";
import DeleteCatalogDialog from "@/components/catalogs/DeleteCatalogDialog";
import { focus, secondary } from "@/components/inventory-v2/shared";
import { BUSINESS_PATH } from "@/lib/business-profile-ui.mjs";
import { whatsappText } from "@/lib/whatsapp-phone.mjs";
import type { Catalog } from "@/lib/api";
import type { OwnerStore } from "@/lib/owner-store-ui.mjs";
import type { Design } from "./StorePreview";
import { heading, panel } from "./ui";

/** What the store shows of the business. It is changed in «Mi negocio» (C-7). */
function BusinessSummary({ store }: { store: OwnerStore }) {
  const networks = [store.instagramUrl && "Instagram", store.facebookUrl && "Facebook", store.tiktokUrl && "TikTok"].filter(Boolean).join(", ");
  const rows = [["WhatsApp", store.whatsappPhone && whatsappText(store.whatsappPhone)], ["Teléfono", store.phone], ["Correo", store.email], ["Dirección", store.address], ["Horario", store.businessHours], ["Redes", networks]].filter((row): row is [string, string] => Boolean(row[1]));
  return <section data-business-summary aria-labelledby="store-business-title" className={panel}>
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h2 id="store-business-title" className={heading}>Datos del negocio</h2><p className="mt-1 text-sm text-[var(--vy-text-muted)]">{store.businessSaved === false ? "Todavía son los de la tienda. Revísalos y guárdalos en Mi negocio." : "Tu tienda muestra los de Mi negocio."}</p></div>
      <Link href={BUSINESS_PATH} data-edit-business className={`${secondary} w-full sm:w-auto`}>Editar en Mi negocio</Link></div>
    <div className="mt-4 flex min-w-0 items-center gap-3">{store.logoUrl && <Image src={store.logoUrl} alt="Logo del negocio" width={56} height={56} unoptimized className="size-14 shrink-0 rounded-xl border border-[var(--vy-border)] bg-white object-contain" />}
      <div className="min-w-0"><p className="break-words font-semibold text-[var(--vy-text)]">{store.name}</p>{store.description && <p className="line-clamp-2 break-words text-sm text-[var(--vy-text-muted)]">{store.description}</p>}</div></div>
    {!store.whatsappPhone && <p className="mt-3 text-sm font-medium text-[#B93815]">Falta el WhatsApp: ahí te llegan los pedidos.</p>}
    {rows.length > 0 && <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">{rows.map(([title, text]) => <div key={title} className="min-w-0"><dt className="text-[var(--vy-text-muted)]">{title}</dt><dd className="whitespace-pre-line break-words font-medium text-[var(--vy-text)]">{text}</dd></div>)}</dl>}
  </section>;
}

/** Template, colours and layout, and a summary of the business. At the end, what takes the store away. */
export default function DesignTab({ shown, store, chosen, publishing, onDesign, onUnpublish, onUpdated, onDeleted }: {
  shown: boolean; store: OwnerStore; chosen: { template: Catalog["template"] } | null; publishing: string | null;
  onDesign: (design: Design | null) => void; onUnpublish: () => void; onUpdated: (patch: Partial<Catalog>) => void; onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  return <div hidden={!shown} className="space-y-5">
    <CatalogSettings catalog={store} shown={shown} chosen={chosen} onDesign={onDesign} onUpdated={onUpdated} />
    <BusinessSummary store={store} />
    <section data-danger-zone aria-labelledby="store-danger-title" className="space-y-4 rounded-3xl border border-[#FDA29B] bg-white p-4 sm:p-6"><h2 id="store-danger-title" className={`${heading} text-[#B42318]`}>Zona de peligro</h2>
      {store.published && <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h3 className="font-semibold text-[var(--vy-text)]">Pasar a borrador</h3><p className="text-sm text-[var(--vy-text-muted)]">Tus clientes dejan de ver la tienda. No se borra nada y la puedes publicar otra vez.</p></div>
        <button type="button" data-unpublish disabled={Boolean(publishing)} onClick={onUnpublish} className={`${secondary} w-full sm:w-auto`}>{publishing ?? "Pasar a borrador"}</button></div>}
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1 basis-64"><h3 className="font-semibold text-[var(--vy-text)]">Eliminar la tienda</h3><p className="text-sm text-[var(--vy-text-muted)]">Borra su diseño, sus banners y sus pedidos. Tu inventario, tus ventas y tus clientes se conservan.</p></div>
        <button type="button" data-delete-store onClick={() => setDeleting(true)} className={`inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-[#B42318] bg-white px-4 font-semibold text-[#B42318] hover:bg-[#FEF3F2] sm:w-auto ${focus}`}>Eliminar tienda</button></div>
    </section>
    {deleting && <DeleteCatalogDialog catalog={store} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
  </div>;
}
