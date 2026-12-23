"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { History, PackagePlus, ScanLine, Smartphone, Trash2, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, Sheet, panelSelect } from "@/components/expenses/Sheet";
import { formatPesos, parseAmountText } from "@/lib/pos-ui.mjs";
import { BUCKETS, BUCKET_ACTIONS, CONDITIONS, inventoryFailure, variantLabel, writeResult, type BucketAction, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { addScan, checkUnitRows, normalizeImei, parseUnitDetail, parseUnitList, UNIT_ACTION_FROM, UNIT_EVENTS, UNIT_FILTERS, UNIT_STATUS, unitsBody,
  type RowCheck, type Unit, type UnitDetail, type UnitRow, type UnitStatus } from "@/lib/inventory-units-ui.mjs";
import { noSupplier, supplierBody, SupplierChoice } from "./SupplierChoice";
import { Notice, Pill, field, focus, ghost, label, primary, secondary, useInventoryCommand } from "./shared";

// Inventario v2, I-5b (docs/inventory-v2-contract.md 9.6): phones by IMEI in the ficha of a product. Every write goes through
// useSafeCommand (useInventoryCommand); IMEIs and costs are only shown here, in the private dashboard.

const parseCost = (text: string) => parseAmountText(text);
let rowSeq = 0;
const nextKey = () => `u${++rowSeq}`;
const when = (value: string | null) => value ? new Date(value).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" }) : "";

/** Who the server named for a taken IMEI: «Está en iPhone 13 · 128 GB». */
function takenDetail(details: unknown) {
  const info = details as { imei?: string; serial?: string; productName?: string; variantName?: string } | undefined;
  if (!info?.productName) return null;
  return `${info.imei ? `El IMEI ${info.imei}` : `El serial ${info.serial}`} ya está en «${info.variantName ?? info.productName}».`;
}

/**
 * Rows of phones to register, fed by a reader: the scan field adds a row with each Enter (what the reader sends) and keeps the
 * focus. Each row has IMEI 1 (editable), and optional IMEI 2, serial and cost. Repeated IMEIs and malformed ones are marked
 * before sending; a failing Luhn digit only warns.
 */
export function UnitRowsEditor({ id, rows, onChange, checks, withCost = true, limit }: { id: string; rows: UnitRow[]; onChange: (rows: UnitRow[]) => void; checks: RowCheck[]; withCost?: boolean; limit?: number }) {
  const [scan, setScan] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);
  const full = limit !== undefined && rows.length >= limit;
  const set = (key: string, patch: Partial<UnitRow>) => onChange(rows.map(row => row.key === key ? { ...row, ...patch } : row));
  return <div className="space-y-3">
    <label htmlFor={`${id}-scan`} className={label}>Escanea o escribe el IMEI y pulsa Enter
      <span className="flex items-center gap-2 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
        <ScanLine aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />
        <input id={`${id}-scan`} ref={scanRef} data-unit-scan inputMode="numeric" autoComplete="off" enterKeyHint="next" maxLength={24} value={scan} disabled={full}
          onChange={event => setScan(event.target.value)} placeholder={full ? "Ya están todos los IMEI" : "356938035643809"}
          onKeyDown={event => { if (event.key !== "Enter") return; event.preventDefault(); if (!normalizeImei(scan)) return; onChange(addScan(rows, scan, nextKey())); setScan(""); scanRef.current?.focus(); }}
          className="min-h-11 w-full min-w-0 bg-transparent outline-none" /></span></label>
    {limit !== undefined && <p data-unit-progress className="text-sm font-semibold text-[var(--vy-text-muted)]">{rows.length} de {limit} IMEI</p>}
    {rows.length > 0 && <ol aria-label="Equipos a registrar" className="space-y-2">{rows.map((row, index) => {
      const check = checks.find(entry => entry.key === row.key);
      return <li key={row.key} data-unit-row={index} data-row-error={check?.errors.length ? "true" : undefined} className={`space-y-2 rounded-2xl border p-3 ${check?.errors.length ? "border-[#FECDCA] bg-[#FEF3F2]" : "border-[var(--vy-border)] bg-white"}`}>
        <div className="flex items-end gap-2">
          <span className="mb-3 w-6 shrink-0 text-sm font-bold text-[var(--vy-text-muted)]">{index + 1}</span>
          <label htmlFor={`${id}-imei-${row.key}`} className={`${label} flex-1`}>IMEI<input id={`${id}-imei-${row.key}`} inputMode="numeric" maxLength={24} value={row.imei1} onChange={e => set(row.key, { imei1: e.target.value })} className={`${field} font-mono`} /></label>
          <button type="button" aria-label={`Quitar el equipo ${index + 1}`} onClick={() => onChange(rows.filter(entry => entry.key !== row.key))} className={`grid size-11 shrink-0 place-items-center rounded-xl text-[var(--vy-text-muted)] hover:bg-white ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
        </div>
        <details className="text-sm"><summary className={`min-h-9 cursor-pointer font-semibold text-[var(--vy-blue-600)] ${focus}`}>IMEI 2, serial{withCost ? " y costo" : ""} (opcional)</summary>
          <div className={`mt-2 grid gap-2 ${withCost ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
            <label htmlFor={`${id}-imei2-${row.key}`} className={label}>IMEI 2<input id={`${id}-imei2-${row.key}`} inputMode="numeric" maxLength={24} value={row.imei2} onChange={e => set(row.key, { imei2: e.target.value })} className={`${field} font-mono`} /></label>
            <label htmlFor={`${id}-serial-${row.key}`} className={label}>Serial<input id={`${id}-serial-${row.key}`} maxLength={64} value={row.serial} onChange={e => set(row.key, { serial: e.target.value })} className={field} /></label>
            {withCost && <label htmlFor={`${id}-cost-${row.key}`} className={label}>Costo de este equipo<AmountInput id={`${id}-cost-${row.key}`} value={row.cost} onChange={cost => set(row.key, { cost })} placeholder="Opcional" /></label>}
          </div></details>
        {check?.errors.map(error => <p key={error} role="alert" className="text-sm font-semibold text-[#B42318]">{error}</p>)}
        {check?.warnings.map(warning => <p key={warning} data-luhn-warning className="text-sm text-[#B93815]">{warning}</p>)}
      </li>; })}</ol>}
  </div>;
}

/** «Registrar equipos»: N phones, each with its IMEI, into a UNIT variant (POST /inventory/variants/:id/units). Mounted per opening. */
export function ReceiveUnitsDialog({ product, variant, onClose, onDone }: { product: Product; variant: Variant; onClose: () => void; onDone: (message: string) => void }) {
  const [rows, setRows] = useState<UnitRow[]>([]), [reason, setReason] = useState(""), [tried, setTried] = useState(false);
  const command = useInventoryCommand();
  const checks = useMemo(() => checkUnitRows(rows, parseCost), [rows]);
  const blocked = checks.some(check => check.errors.length);
  function submit() {
    setTried(true);
    if (!rows.length || blocked) return;
    void command.send({ action: "unitsReceive", resourceId: variant.id, path: `/inventory/variants/${variant.id}/units`, label: "Registrando equipos…",
      body: { units: unitsBody(rows, parseCost), ...(reason.trim().length >= 3 ? { reason: reason.trim() } : {}) } }, reply => {
      const result = writeResult(reply) as { units: unknown[]; warnings: unknown[] };
      onDone(`${result.units.length} ${result.units.length === 1 ? "equipo registrado" : "equipos registrados"} en ${variantLabel(variant, product)}.${result.warnings.length ? " Revisa los IMEI con aviso de verificación." : ""}`);
    });
  }
  const taken = command.failure ? takenDetail(command.failure.details) : null;
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title="Registrar equipos" description={`${product.name} · ${variantLabel(variant, product)}. Un equipo por IMEI: escanéalos uno tras otro.`}>
    <form data-receive-units onSubmit={event => { event.preventDefault(); submit(); }} className="space-y-4">
      <UnitRowsEditor id="receive" rows={rows} onChange={next => { setRows(next); command.clearFailure(); }} checks={checks} />
      <label htmlFor="receive-reason" className={label}>Motivo (opcional)<input id="receive-reason" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="Compra al proveedor" className={field} /></label>
      {tried && !rows.length && <p role="alert" className="text-sm text-[#B42318]">Escanea al menos un IMEI.</p>}
      {tried && blocked && <p role="alert" className="text-sm font-semibold text-[#B42318]">Corrige los equipos marcados en rojo antes de registrar.</p>}
      {command.failureView}{taken && <p data-taken className="text-sm text-[#7A271A]">{taken}</p>}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <button type="submit" data-receive-confirm disabled={Boolean(command.busy)} className={`${primary} w-full`}><PackagePlus aria-hidden="true" className="size-5" />Registrar {rows.length || ""} {rows.length === 1 ? "equipo" : "equipos"}</button>
    </form>
  </Sheet>;
}

/** The history of one unit (GET /inventory/units/:id), loaded when opened. */
function UnitHistory({ unitId, revision }: { unitId: string; revision: number }) {
  const [state, setState] = useState<{ key: string; detail: UnitDetail | null; error: string } | null>(null);
  const key = `${unitId}:${revision}`;
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/inventory/units/${unitId}`).then(parseUnitDetail).then(detail => { if (active) setState({ key, detail, error: "" }); },
      cause => { if (active) { const failure = inventoryFailure(cause); setState({ key, detail: null, error: `${failure.title}. ${failure.detail}` }); } });
    return () => { active = false; };
  }, [unitId, key]);
  const current = state?.key === key ? state : null;
  if (!current) return <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando historial…</p>;
  if (current.error) return <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>;
  return <ol data-unit-history className="space-y-2 border-l-2 border-[#D6E2FF] pl-3">{current.detail!.events.slice().reverse().map(event =>
    <li key={event.version} className="text-sm"><span className="block font-semibold">{UNIT_EVENTS[event.action] ?? event.action}</span>
      <span className="block text-[var(--vy-text-muted)]">{event.fromStatus ? `${UNIT_STATUS[event.fromStatus].label} → ` : ""}{UNIT_STATUS[event.toStatus].label}{event.reason ? ` · ${event.reason}` : ""}</span>
      {event.saleId && <a href={`/dashboard/ventas/historial?venta=${event.saleId}`} className={`text-xs font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Ver la venta</a>}
      <time className="block text-xs text-[var(--vy-text-muted)]" dateTime={event.createdAt}>{when(event.createdAt)}</time></li>)}</ol>;
}

/**
 * «Equipos» tab of a UNIT product: the variant's figures, «Registrar equipos», the six actions by phone, the list with status and
 * filter, and the history of each phone. `focusUnitId` (from a search by IMEI) opens that phone's history.
 */
export function UnitsTab({ product, variant, focusUnitId, revision, onChanged, onReturnGoods }: { product: Product; variant: Variant; focusUnitId: string | null; revision: number; onChanged: (message: string) => void; /** F2c-7: what is at the supplier goes back for good. */ onReturnGoods?: () => void }) {
  const [status, setStatus] = useState(""), [page, setPage] = useState(1), [openUnit, setOpenUnit] = useState<string | null>(focusUnitId);
  const [dialog, setDialog] = useState<null | { kind: "receive"; nonce: number } | { kind: "action"; action: BucketAction; nonce: number }>(null);
  const key = `${variant.id}:${status}:${page}:${revision}`;
  const [state, setState] = useState<{ key: string; units: Unit[]; hasMore: boolean; error: string } | null>(null);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ page: String(page), ...(status ? { status } : {}) });
    apiRequest<unknown>(`/inventory/variants/${variant.id}/units?${query}`).then(parseUnitList).then(list => { if (active) setState({ key, units: list.units, hasMore: list.hasMore, error: "" }); },
      cause => { if (active) { const failure = inventoryFailure(cause); setState({ key, units: [], hasMore: false, error: `${failure.title}. ${failure.detail}` }); } });
    return () => { active = false; };
  }, [variant.id, status, page, key]);
  const current = state?.key === key ? state : null;
  const counts = variant.units;
  const archived = product.status === "ARCHIVED";
  const fromCount = (action: BucketAction) => counts ? UNIT_ACTION_FROM[action].reduce((total, from) => total + ({ AVAILABLE: counts.available, DAMAGED: counts.damaged, IN_REPAIR: counts.inRepair, AT_SUPPLIER: counts.atSupplier } as Record<string, number>)[from]!, 0) : 0;
  return <div data-units-tab className="space-y-4">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {([["Disponibles", counts?.available ?? variant.stock, "bg-[#ECFDF3] text-[#067647]"], ["Apartados", counts?.reserved ?? 0, "bg-[#FFF6ED] text-[#B93815]"],
        ["Averiados", (counts?.damaged ?? 0) + (counts?.inRepair ?? 0), "bg-[#FEF3F2] text-[#B42318]"], ["En proveedor", counts?.atSupplier ?? 0, "bg-[#F4F3FF] text-[#5925DC]"]] as const)
        .map(([name, value, tone]) => <div key={name} data-unit-count={name} className={`min-w-0 rounded-2xl p-3 ${tone}`}><p className="text-2xl font-bold">{value}</p><p className="text-xs font-semibold sm:text-sm">{name}</p></div>)}
    </div>
    {!archived && <button type="button" data-open-receive onClick={() => setDialog({ kind: "receive", nonce: Date.now() })} className={`${primary} w-full`}><ScanLine aria-hidden="true" className="size-5" />Registrar equipos</button>}
    {!archived && <div className="grid grid-cols-2 gap-2">
      {(Object.keys(BUCKET_ACTIONS) as BucketAction[]).map(action => <button key={action} type="button" data-unit-action-open={action} disabled={fromCount(action) < 1}
        onClick={() => setDialog({ kind: "action", action, nonce: Date.now() })} className={`${secondary} min-h-11 text-sm ${action === "WRITE_OFF" || action === "SUPPLIER_WRITE_OFF" || action === "DAMAGE" ? "text-[#B42318]" : ""}`}>{BUCKET_ACTIONS[action].label}</button>)}
      {onReturnGoods && <button type="button" data-return-goods-open disabled={(counts?.atSupplier ?? 0) < 1} onClick={onReturnGoods} className={`${secondary} col-span-2 min-h-11 text-sm`}>Devolver al proveedor (crédito o reembolso)</button>}
    </div>}
    <div className="flex flex-wrap items-end justify-between gap-2">
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Equipos</h3>
      <label htmlFor="units-filter" className="grid gap-1 text-sm font-medium">Estado<select id="units-filter" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} className={panelSelect}>
        {UNIT_FILTERS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
    </div>
    {!current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando equipos…</p>}
    {current?.error && <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>}
    {current && !current.error && current.units.length === 0 && <p data-units-empty className="rounded-2xl border border-dashed border-[var(--vy-border)] p-4 text-center text-sm text-[var(--vy-text-muted)]">{status ? "Ningún equipo en ese estado." : "Aún no hay equipos registrados. Usa «Registrar equipos»."}</p>}
    {current && current.units.length > 0 && <ul aria-label="Equipos" className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)] bg-white">{current.units.map(unit =>
      <li key={unit.id} data-unit={unit.imei1} className="space-y-2 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <span className="min-w-0"><span className="flex items-center gap-1.5 font-mono font-semibold"><Smartphone aria-hidden="true" className="size-4 shrink-0 text-[var(--vy-blue-600)]" />{unit.imei1}</span>
            <span className="block text-xs text-[var(--vy-text-muted)]">{[unit.imei2 ? `IMEI 2 ${unit.imei2}` : null, unit.serial ? `Serial ${unit.serial}` : null, CONDITIONS[unit.condition as keyof typeof CONDITIONS] ?? unit.condition, unit.purchaseCost ? `Costo ${formatPesos(unit.purchaseCost)}` : null].filter(Boolean).join(" · ")}</span>
            {unit.note && <span className="block text-xs text-[var(--vy-text-muted)]">{unit.note}</span>}</span>
          <Pill tone={UNIT_STATUS[unit.status].tone}>{UNIT_STATUS[unit.status].label}</Pill>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-unit-history-open aria-expanded={openUnit === unit.id} onClick={() => setOpenUnit(current => current === unit.id ? null : unit.id)} className={`${ghost} min-h-9 text-sm`}><History aria-hidden="true" className="size-4" />Historial</button>
          {unit.saleId && <a href={`/dashboard/ventas/historial?venta=${unit.saleId}`} className={`${ghost} min-h-9 text-sm`}>Ver la venta</a>}
        </div>
        {openUnit === unit.id && <UnitHistory unitId={unit.id} revision={revision} />}
      </li>)}</ul>}
    {current && (page > 1 || current.hasMore) && <div className="flex items-center gap-2">
      <button type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)} className={secondary}>Anteriores</button><span className="text-sm">Página {page}</span>
      <button type="button" disabled={!current.hasMore} onClick={() => setPage(value => value + 1)} className={secondary}>Siguientes</button></div>}
    {dialog?.kind === "receive" && <ReceiveUnitsDialog key={dialog.nonce} product={product} variant={variant} onClose={() => setDialog(null)} onDone={text => { setDialog(null); onChanged(text); }} />}
    {dialog?.kind === "action" && <UnitActionDialog key={dialog.nonce} variant={variant} action={dialog.action} onClose={() => setDialog(null)} onDone={text => { setDialog(null); onChanged(text); }} />}
  </div>;
}

/**
 * One action of section 4 on chosen phones (POST /inventory/variants/:id/buckets with unitIds). The phones listed are the ones in a
 * status the action takes. «Vuelve del proveedor» can bring a replacement: a new phone with its IMEI (one at a time); the old one is
 * written off as «Reemplazada por el proveedor». A write-off shows its loss: each phone's cost, or the reference cost.
 */
export function UnitActionDialog({ variant, action, onClose, onDone }: { variant: Variant; action: BucketAction; onClose: () => void; onDone: (message: string) => void }) {
  const rule = BUCKET_ACTIONS[action];
  const [units, setUnits] = useState<Unit[] | null>(null), [loadError, setLoadError] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set()), [reason, setReason] = useState(""), [supplier, setSupplier] = useState(noSupplier), [note, setNote] = useState("");
  const [replace, setReplace] = useState(false), [replacement, setReplacement] = useState<UnitRow[]>([]), [errors, setErrors] = useState<string[]>([]);
  const command = useInventoryCommand();
  useEffect(() => {
    let active = true;
    Promise.all(UNIT_ACTION_FROM[action].map(status => apiRequest<unknown>(`/inventory/variants/${variant.id}/units?status=${status}`).then(parseUnitList)))
      .then(lists => { if (active) setUnits(lists.flatMap(list => list.units)); }, cause => { if (active) { const failure = inventoryFailure(cause); setLoadError(`${failure.title}. ${failure.detail}`); } });
    return () => { active = false; };
  }, [variant.id, action]);
  const checks = useMemo(() => checkUnitRows(replacement, parseCost), [replacement]);
  const picked = (units ?? []).filter(unit => chosen.has(unit.id));
  const loss = rule.to === null ? picked.reduce<{ total: bigint; missing: number }>((sum, unit) => { const cost = unit.purchaseCost ?? variant.cost; return cost === null ? { ...sum, missing: sum.missing + 1 } : { ...sum, total: sum.total + BigInt(cost) }; }, { total: BigInt(0), missing: 0 }) : null;
  function confirm() {
    const problems: string[] = [];
    if (!picked.length) problems.push("Elige al menos un equipo.");
    if (reason.trim().length < 3) problems.push("El motivo es obligatorio (3 a 300 caracteres).");
    if (replace) {
      if (picked.length !== 1) problems.push("La reposición es de un equipo a la vez: elige solo el que vuelve reemplazado.");
      if (replacement.length !== 1) problems.push("Escanea el IMEI del equipo nuevo.");
      if (checks.some(check => check.errors.length)) problems.push("Corrige el IMEI del equipo nuevo.");
    }
    setErrors(problems);
    if (problems.length) return;
    void command.send({ action: `unitBucket:${action}`, resourceId: variant.id, path: `/inventory/variants/${variant.id}/buckets`, label: "Guardando…",
      body: { action, quantity: picked.length, unitIds: picked.map(unit => unit.id), reason: reason.trim(), ...(rule.supplier ? { ...supplierBody(supplier), supplierNote: note.trim() || null } : {}),
        ...(replace ? { replacement: unitsBody(replacement, parseCost)[0] } : {}) } }, reply => {
      const result = writeResult(reply) as { loss: { total: string } | null; replacement: { imei1: string } | null };
      onDone(result.replacement ? `Reposición registrada: el equipo ${result.replacement.imei1} queda disponible y el anterior, dado de baja (reemplazado por el proveedor).`
        : `${rule.done}: ${picked.length} ${picked.length === 1 ? "equipo" : "equipos"}${result.loss ? ` · pérdida ${formatPesos(result.loss.total)}` : ""}.`);
    });
  }
  const taken = command.failure ? takenDetail(command.failure.details) : null;
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title={rule.label} description={`${variant.name} · ${rule.to ? `${BUCKETS[rule.from]} → ${BUCKETS[rule.to]}` : `baja desde «${BUCKETS[rule.from]}»`}`}>
    <form data-unit-action={action} onSubmit={event => { event.preventDefault(); confirm(); }} className="space-y-4">
      {loadError && <Notice title="No pudimos cargar los equipos" detail={loadError} />}
      {!units && !loadError && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando equipos…</p>}
      {units && units.length === 0 && <p className="text-sm text-[var(--vy-text-muted)]">No hay equipos en ese estado.</p>}
      {units && units.length > 0 && <fieldset className="space-y-2"><legend className="mb-1 text-sm font-bold">Equipos ({chosen.size} de {units.length})</legend>
        {units.map(unit => <label key={unit.id} data-unit-choice={unit.imei1} className="flex min-h-11 items-center gap-3 rounded-xl border border-[var(--vy-border)] px-3 text-sm">
          <input type="checkbox" checked={chosen.has(unit.id)} onChange={event => setChosen(current => { const next = new Set(current); if (event.target.checked) next.add(unit.id); else next.delete(unit.id); return next; })} className="size-5" />
          <span className="min-w-0 flex-1"><span className="block font-mono font-semibold">{unit.imei1}</span><span className="block text-xs text-[var(--vy-text-muted)]">{UNIT_STATUS[unit.status].label}{unit.purchaseCost ? ` · costo ${formatPesos(unit.purchaseCost)}` : ""}</span></span>
        </label>)}</fieldset>}
      <label htmlFor="unit-action-reason" className={label}>Motivo (obligatorio)<input id="unit-action-reason" maxLength={300} value={reason} onChange={e => setReason(e.target.value)}
        placeholder={action === "DAMAGE" ? "No enciende" : action === "WRITE_OFF" ? "Placa dañada, no tiene arreglo" : "Garantía del proveedor"} className={field} /></label>
      {rule.supplier && <div className="grid gap-3 sm:grid-cols-2">
        <SupplierChoice id="unit-action-supplier" value={supplier} onChange={setSupplier} />
        <label htmlFor="unit-action-note" className={label}>Nota (opcional)<input id="unit-action-note" maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="Guía de envío" className={field} /></label></div>}
      {action === "RETURN_FROM_SUPPLIER" && <fieldset className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3"><legend className="px-1 text-sm font-bold">¿Cómo vuelve?</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="return-kind" checked={!replace} onChange={() => setReplace(false)} className="size-4" />Reparado: el mismo equipo vuelve a disponible</label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="return-kind" data-replacement checked={replace} onChange={() => setReplace(true)} className="size-4" />Reposición: el proveedor envió un equipo nuevo</label>
        {replace && <><p className="text-sm text-[var(--vy-text-muted)]">El equipo elegido queda dado de baja («Reemplazado por el proveedor») y el nuevo entra disponible con su IMEI.</p>
          <UnitRowsEditor id="replacement" rows={replacement} onChange={next => { setReplacement(next); command.clearFailure(); }} checks={checks} limit={1} /></>}
      </fieldset>}
      {loss && <p data-loss-preview className={`rounded-2xl px-4 py-3 text-sm font-semibold ${loss.total > BigInt(0) ? "bg-[#FEF3F2] text-[#B42318]" : "bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]"}`}>
        {!picked.length ? "Elige los equipos para ver la pérdida." : `Pérdida: ${formatPesos(loss.total.toString())}${loss.missing ? ` · ${loss.missing} sin costo` : ""} (costo de cada equipo o, si no tiene, el de referencia)`}</p>}
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      {command.failureView}{taken && <p data-taken className="text-sm text-[#7A271A]">{taken}</p>}
      <button type="submit" data-unit-action-confirm disabled={Boolean(command.busy) || !units?.length} className={`${rule.to === null ? `inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[#B42318] px-5 font-semibold text-white hover:bg-[#912018] disabled:bg-[#A9B5CC] ${focus}` : primary} w-full`}>
        {rule.to === null ? "Dar de baja" : replace ? "Registrar la reposición" : `Confirmar · ${rule.label.toLowerCase()}`}{picked.length ? ` · ${picked.length} ${picked.length === 1 ? "equipo" : "equipos"}` : ""}</button>
    </form>
  </Sheet>;
}

/**
 * «Convertir a por unidad» (POST /inventory/products/:id/convert): a QUANTITY product becomes UNIT with one IMEI per available
 * unit of each variant. It first says what the server will require (no damaged or at-supplier units, no sale to deliver, one IMEI
 * each) and explains every refusal.
 */
export function ConvertDialog({ product, onClose, onDone }: { product: Product; onClose: () => void; onDone: (message: string) => void }) {
  const [rows, setRows] = useState<Record<string, UnitRow[]>>(() => Object.fromEntries(product.variants.map(variant => [variant.id, []])));
  const [tried, setTried] = useState(false);
  const command = useInventoryCommand();
  const checks = useMemo(() => checkUnitRows(product.variants.flatMap(variant => rows[variant.id] ?? []), parseCost), [rows, product.variants]);
  const damaged = product.variants.filter(variant => variant.damagedStock > 0 || variant.atSupplierStock > 0);
  const missing = product.variants.filter(variant => (rows[variant.id]?.length ?? 0) !== variant.stock);
  const blocked = damaged.length > 0 || missing.length > 0 || checks.some(check => check.errors.length);
  function submit() {
    setTried(true);
    if (blocked) return;
    void command.send({ action: "convertToUnit", resourceId: product.id, path: `/inventory/products/${product.id}/convert`, label: "Convirtiendo…",
      body: { expectedVersion: product.version, kind: "UNIT", variants: product.variants.map(variant => ({ itemId: variant.id, expectedStockVersion: variant.stockVersion, units: unitsBody(rows[variant.id] ?? [], parseCost) })) } },
      () => onDone(`«${product.name}» ahora es por unidad: ${product.variants.reduce((total, variant) => total + variant.stock, 0)} equipos registrados con su IMEI.`));
  }
  const failure = command.failure;
  const details = failure?.details as { saleIds?: string[]; variants?: { itemId: string; stock: number; units: number }[] } | undefined;
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title="Convertir a por unidad" description={`${product.name}: cada unidad disponible pasa a ser un equipo con su IMEI.`}>
    <form data-convert onSubmit={event => { event.preventDefault(); submit(); }} className="space-y-4">
      <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--vy-text-muted)]">
        <li>Necesitas un IMEI por cada unidad disponible de cada variante.</li>
        <li>No puede haber unidades averiadas ni en el proveedor.</li>
        <li>No puede haber ventas confirmadas sin entregar con este producto.</li>
        <li>Después, sus existencias solo cambian al registrar, vender o marcar equipos. La garantía de las variantes sin garantía pasa a 180 días (nuevo) o 30 (usado o reacondicionado).</li>
      </ul>
      {damaged.length > 0 && <Notice title="Hay unidades averiadas o en el proveedor" detail={`${damaged.map(variant => variantLabel(variant, product)).join(", ")}: repáralas, recíbelas o dalas de baja en la pestaña Existencias antes de convertir.`} />}
      {product.variants.map(variant => <fieldset key={variant.id} data-convert-variant={variant.sku} className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3">
        <legend className="px-1 text-sm font-bold">{variantLabel(variant, product)} · {variant.stock} {variant.stock === 1 ? "disponible" : "disponibles"}</legend>
        {variant.stock === 0 ? <p className="text-sm text-[var(--vy-text-muted)]">Sin existencias: no necesita IMEI.</p>
          : <UnitRowsEditor id={`convert-${variant.id}`} rows={rows[variant.id] ?? []} onChange={next => { setRows(current => ({ ...current, [variant.id]: next })); command.clearFailure(); }}
            checks={checks} limit={variant.stock} />}
      </fieldset>)}
      {tried && missing.length > 0 && <p role="alert" className="text-sm font-semibold text-[#B42318]">Faltan IMEI: {missing.map(variant => `${variantLabel(variant, product)} (${rows[variant.id]?.length ?? 0} de ${variant.stock})`).join(", ")}.</p>}
      {command.failureView}
      {failure?.code === "VARIANT_HAS_OPEN_SALES" && details?.saleIds && <p className="text-sm text-[#7A271A]">Ventas por entregar: {details.saleIds.map((id, index) => <a key={id} href={`/dashboard/ventas/historial?venta=${id}`} className={`font-semibold underline ${focus}`}>{index ? ", " : ""}venta {index + 1}</a>)}.</p>}
      {failure?.code === "UNITS_COUNT_MISMATCH" && details?.variants && <p className="text-sm text-[#7A271A]">{details.variants.map(entry => `${variantLabel(product.variants.find(variant => variant.id === entry.itemId) ?? product.variants[0]!, product)}: hay ${entry.stock} y enviaste ${entry.units}`).join(" · ")}.</p>}
      {failure && takenDetail(failure.details) && <p data-taken className="text-sm text-[#7A271A]">{takenDetail(failure.details)}</p>}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <button type="submit" data-convert-confirm disabled={Boolean(command.busy) || damaged.length > 0} className={`${primary} w-full`}><Smartphone aria-hidden="true" className="size-5" />Convertir a por unidad</button>
      <button type="button" onClick={onClose} className={`${secondary} w-full`}><X aria-hidden="true" className="size-4" />Cancelar</button>
    </form>
  </Sheet>;
}

export type { UnitStatus };
