"use client";

import { useState } from "react";
import { AlertTriangle, Package, Wrench } from "lucide-react";
import type { Product } from "@/lib/inventory-v2-ui.mjs";
import { moveNotice, type MoveImpact } from "@/lib/spare-parts-ui.mjs";
import { primary, secondary, useInventoryCommand } from "./shared";

/**
 * F4-3 (docs/service-contract.md, 19): «Pasar a Repuestos» or back to Inventario. It says what changes before anything; if the product has
 * sales, orders or a missing price, the server refuses once with those counts and the second confirmation (`accept`) is a new operation.
 */
export function MoveSection({ product, onReload, onMoved }: { product: Product; onReload: () => void; onMoved: (message: string) => void }) {
  const toParts = !product.internalUse, name = toParts ? "Repuestos" : "Inventario";
  const [open, setOpen] = useState(false);
  const command = useInventoryCommand(onReload);
  const asked = command.failure?.code === "PRODUCT_MOVE_CONFIRM";
  const notices = asked ? moveNotice((command.failure?.details as { impact?: Partial<MoveImpact> } | undefined)?.impact, toParts) : [];
  const Icon = toParts ? Wrench : Package;
  function move(accept: boolean) {
    command.clearFailure();
    void command.send({ action: accept ? "moveSectionAccepted" : "moveSection", resourceId: product.id, path: `/inventory/products/${product.id}/internal-use`, label: `Pasando a ${name}…`,
      body: { expectedVersion: product.version, internalUse: toParts, ...(accept ? { accept: true } : {}) } }, () => onMoved(`«${product.name}» pasó a ${name}.`));
  }
  if (!open) return <button type="button" data-move-section onClick={() => setOpen(true)} className={`${secondary} w-full`}><Icon aria-hidden="true" className="size-4" />Pasar a {name}</button>;
  return <section aria-labelledby="move-section-title" data-move-confirm className="space-y-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]">
    <h3 id="move-section-title" className="flex items-center gap-2 font-bold"><AlertTriangle aria-hidden="true" className="size-4 shrink-0" /><span className="min-w-0 break-words">¿Pasar «{product.name}» a {name}?</span></h3>
    <p>{toParts ? "Se usará en tus órdenes de servicio. Deja de salir en Vender, en Inventario y en tu tienda. Sus existencias y su historial se conservan."
      : "Vuelve a salir en Inventario y en Vender, y en tu tienda si tiene foto y precio. Ya no se podrá usar en órdenes de servicio."}</p>
    {notices.length > 0 && <ul role="alert" data-move-impact className="list-disc space-y-1 pl-5 font-semibold">{notices.map(text => <li key={text}>{text}</li>)}</ul>}
    {!asked && command.failureView}
    {command.busy && <p role="status" className="font-semibold">{command.busy}</p>}
    <div className="grid gap-2 sm:grid-cols-2">
      <button type="button" onClick={() => { command.clearFailure(); setOpen(false); }} disabled={Boolean(command.busy)} className={secondary}>Cancelar</button>
      <button type="button" data-move-send disabled={Boolean(command.busy)} onClick={() => move(asked)} className={`${primary} min-h-11`}>{asked ? "Pasar de todos modos" : `Pasar a ${name}`}</button>
    </div>
  </section>;
}
