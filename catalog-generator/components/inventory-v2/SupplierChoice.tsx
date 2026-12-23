"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { isEnabled } from "@/lib/panel-navigation";
import { panelSelect } from "@/components/expenses/Sheet";
import { parseSupplierList } from "@/lib/purchases-ui.mjs";
import { field, label } from "./shared";

export type SupplierValue = { supplierId: string; name: string };
export const noSupplier: SupplierValue = { supplierId: "", name: "" };
/** What the API takes: the registered supplier (it copies the name) or the name typed; both optional. */
export const supplierBody = (value: SupplierValue) => value.supplierId ? { supplierId: value.supplierId } : { supplierName: value.name.trim() || null };
const OTHER = "other";

/**
 * «Proveedor (opcional)» of what goes to, or comes back from, the supplier (F2c-7): one of Compras, or a name typed as before. Without
 * registered suppliers, or if they cannot be read, only the name.
 */
export function SupplierChoice({ id, value, onChange }: { id: string; value: SupplierValue; onChange: (value: SupplierValue) => void }) {
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]), [other, setOther] = useState(false);
  useEffect(() => {
    if (!isEnabled("compras")) return;
    let active = true;
    apiRequest<unknown>("/suppliers").then(parseSupplierList).then(page => { if (active) setSuppliers(page.items); }, () => undefined);
    return () => { active = false; };
  }, []);
  const typed = suppliers.length === 0 || other || value.name !== "";
  return <div className="min-w-0 space-y-3">
    {suppliers.length > 0 && <label htmlFor={`${id}-registered`} className={label}>Proveedor (opcional)<select id={`${id}-registered`} value={value.supplierId || (typed ? OTHER : "")} onChange={e => { setOther(e.target.value === OTHER); onChange(e.target.value === OTHER || !e.target.value ? noSupplier : { supplierId: e.target.value, name: "" }); }} className={panelSelect}>
      <option value="">Sin indicar</option>{suppliers.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}<option value={OTHER}>Otro (escribir el nombre)</option></select></label>}
    {typed && !value.supplierId && <label htmlFor={id} className={label}>{suppliers.length > 0 ? "Nombre del proveedor" : "Proveedor (opcional)"}<input id={id} maxLength={120} value={value.name} onChange={e => onChange({ supplierId: "", name: e.target.value })} className={field} /></label>}
  </div>;
}
