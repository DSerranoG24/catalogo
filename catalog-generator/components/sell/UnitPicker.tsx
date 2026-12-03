"use client";

import { useEffect, useRef, useState } from "react";
import { ScanLine, Smartphone } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import { CONDITIONS } from "@/lib/inventory-v2-ui.mjs";
import { normalizeImei, parseUnitList, type PickedUnit, type Unit } from "@/lib/inventory-units-ui.mjs";
import { focus } from "./CustomerField";

export type UnitNeed = { itemId: string; quantity: number; name?: string; picked?: PickedUnit[] };

/**
 * Selector of phones (I-5b, contract 5.1): for each UNIT line, its available units (GET /inventory/variants/:id/units?status=AVAILABLE)
 * with IMEI and condition; exactly as many as the line's quantity. A reader can scan an IMEI to tick it. Used by Vender before
 * «Cobrar y entregar» / «Confirmar, entregar después» and by the order conversion. `notice` explains why it opened again (a phone
 * another sale took).
 */
export default function UnitPicker({ needs, notice, onConfirm, onClose }: { needs: UnitNeed[]; notice?: string; onConfirm: (picks: Map<string, PickedUnit[]>) => void; onClose: () => void }) {
  const [lists, setLists] = useState<Map<string, { name: string; units: Unit[]; hasMore: boolean }> | null>(null), [error, setError] = useState("");
  const [picked, setPicked] = useState<Map<string, Set<string>>>(() => new Map(needs.map(need => [need.itemId, new Set((need.picked ?? []).map(unit => unit.id))])));
  const [scan, setScan] = useState(""), [scanMessage, setScanMessage] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    Promise.all(needs.map(need => apiRequest<unknown>(`/inventory/variants/${need.itemId}/units?status=AVAILABLE`).then(parseUnitList).then(list => [need.itemId, { name: need.name ?? list.variant.name, units: list.units, hasMore: list.hasMore }] as const)))
      .then(rows => { if (!active) return; setLists(new Map(rows));
        // A chosen phone that is no longer available is dropped from the choice.
        setPicked(current => new Map([...current].map(([itemId, ids]) => [itemId, new Set([...ids].filter(id => rows.find(([key]) => key === itemId)?.[1].units.some(unit => unit.id === id)))])));
      }, () => { if (active) setError("No pudimos cargar los equipos disponibles. Cierra y vuelve a intentarlo."); });
    return () => { active = false; };
  }, [needs]);
  const toggle = (itemId: string, unitId: string, on: boolean) => setPicked(current => { const next = new Map(current); const ids = new Set(next.get(itemId) ?? []); if (on) ids.add(unitId); else ids.delete(unitId); next.set(itemId, ids); return next; });
  function scanned() {
    const imei = normalizeImei(scan); setScan("");
    if (!imei || !lists) return;
    for (const need of needs) {
      const unit = lists.get(need.itemId)?.units.find(row => row.imei1 === imei || row.imei2 === imei || row.serial === imei);
      if (!unit) continue;
      const ids = picked.get(need.itemId) ?? new Set();
      if (!ids.has(unit.id) && ids.size >= need.quantity) { setScanMessage(`Ya elegiste ${need.quantity} ${need.quantity === 1 ? "equipo" : "equipos"} de ${lists.get(need.itemId)!.name}. Quita uno para cambiarlo.`); return; }
      toggle(need.itemId, unit.id, true); setScanMessage(`Equipo ${imei} elegido.`); scanRef.current?.focus(); return;
    }
    setScanMessage(`El IMEI ${imei} no está entre los equipos disponibles de esta venta.`);
  }
  const complete = needs.every(need => (picked.get(need.itemId)?.size ?? 0) === need.quantity);
  function confirm() {
    if (!complete || !lists) return;
    onConfirm(new Map(needs.map(need => [need.itemId, lists.get(need.itemId)!.units.filter(unit => picked.get(need.itemId)?.has(unit.id)).map(unit => ({ id: unit.id, imei1: unit.imei1, condition: unit.condition }))])));
  }
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title="Elige los equipos" description="Cada celular de la venta es un equipo con su IMEI. Elige cuáles entregas o apartas.">
    <div data-unit-picker className="space-y-4">
      {notice && <p role="alert" data-picker-notice className="rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-3 text-sm font-semibold text-[#B42318]">{notice}</p>}
      <label htmlFor="picker-scan" className="grid gap-1 text-sm font-medium">Escanear IMEI (opcional)
        <span className="flex items-center gap-2 rounded-xl border border-[var(--vy-field-border)] bg-white px-3"><ScanLine aria-hidden="true" className="size-5 text-[var(--vy-blue-600)]" />
          <input id="picker-scan" ref={scanRef} inputMode="numeric" autoComplete="off" maxLength={24} value={scan} onChange={e => setScan(e.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); scanned(); } }} className="min-h-11 w-full min-w-0 bg-transparent outline-none" /></span></label>
      <p role="status" className="text-sm text-[var(--vy-blue-700)] empty:hidden">{scanMessage}</p>
      {error && <p role="alert" className="text-sm text-[#B42318]">{error}</p>}
      {!lists && !error && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando equipos disponibles…</p>}
      {lists && needs.map(need => { const list = lists.get(need.itemId)!, ids = picked.get(need.itemId) ?? new Set<string>();
        return <fieldset key={need.itemId} data-picker-line={need.itemId} className="space-y-2">
          <legend className="mb-1 text-sm font-bold">{list.name} · {ids.size} de {need.quantity}</legend>
          {list.units.length === 0 && <p className="text-sm text-[#B42318]">No hay equipos disponibles de este producto. Quítalo del ticket o registra equipos en Inventario.</p>}
          {list.units.length > 0 && list.units.length < need.quantity && <p className="text-sm text-[#B42318]">Solo hay {list.units.length} disponibles: ajusta la cantidad del ticket.</p>}
          {list.units.map(unit => { const on = ids.has(unit.id);
            return <label key={unit.id} data-pick={unit.imei1} className={`flex min-h-12 items-center gap-3 rounded-xl border px-3 text-sm ${on ? "border-[var(--vy-blue-600)] bg-[#E8EFFE]" : "border-[var(--vy-border)] bg-white"}`}>
              <input type="checkbox" checked={on} disabled={!on && ids.size >= need.quantity} onChange={event => toggle(need.itemId, unit.id, event.target.checked)} className="size-5" />
              <Smartphone aria-hidden="true" className="size-4 shrink-0 text-[var(--vy-blue-600)]" />
              <span className="min-w-0 flex-1"><span className="block font-mono font-semibold">{unit.imei1}</span>
                <span className="block text-xs text-[var(--vy-text-muted)]">{[CONDITIONS[unit.condition as keyof typeof CONDITIONS] ?? unit.condition, unit.serial ? `Serial ${unit.serial}` : null].filter(Boolean).join(" · ")}</span></span>
            </label>; })}
          {list.hasMore && <p className="text-xs text-[var(--vy-text-muted)]">Se muestran los 50 más recientes; escanea el IMEI para elegir otro.</p>}
        </fieldset>; })}
      <button type="button" data-picker-confirm disabled={!complete} onClick={confirm} className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-4 font-semibold text-white disabled:bg-[#A9B5CC] ${focus}`}>Usar estos equipos</button>
    </div>
  </Sheet>;
}
