"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Layers, Minus, Plus, Tag, Trash2 } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, Sheet } from "@/components/expenses/Sheet";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { bulkEditRequest } from "@/lib/inventory-quick-ui.mjs";
import { BUCKETS, BUCKET_ACTIONS, bucketAvailable, inventoryFailure, lossPreview, offerPausedBy, parseCategories, parseVariantRemoval, previewPrice, priceChange, removalBody, removalUnavailable, removalView, variantLabel, writeResult,
  type BucketAction, type Category, type PriceChange, type Product, type Variant, type VariantRemoval } from "@/lib/inventory-v2-ui.mjs";
import { field, focus, label, primary, secondary, ghost, useInventoryCommand, Notice } from "./shared";


// ---- Editar varias variantes: precio, costo y stock mínimo (I-8b amplía el cambio de precio) ----
const MODES: { id: PriceChange["mode"]; text: string; hint: string }[] = [
  { id: "SET", text: "Precio fijo", hint: "35.000" }, { id: "ADD", text: "Sumar o restar pesos", hint: "-2.000" }, { id: "PERCENT", text: "Porcentaje", hint: "10 o -15,5" },
];
/** Each part is optional: an empty field does not change. The preview shows now and after; nothing is applied until «Confirmar». */
export function BulkPriceDialog({ open, onOpenChange, product, variants, onDone, onReload }: { open: boolean; onOpenChange: (open: boolean) => void; product: Product; variants: Variant[]; onDone: (message: string) => void; onReload: () => void }) {
  const [mode, setMode] = useState<PriceChange["mode"]>("SET"), [value, setValue] = useState(""), [cost, setCost] = useState(""), [minimum, setMinimum] = useState("");
  const [preview, setPreview] = useState<{ change: PriceChange | null; body: Record<string, unknown>; cost: string | null; minimum: number | null } | null>(null), [errors, setErrors] = useState<string[]>([]);
  const command = useInventoryCommand(() => { onOpenChange(false); onReload(); });
  const service = product.kind === "SERVICE", part = Boolean(product.internalUse); // F4-3: a part has no sale price
  // C-5: an offer the new price would pause is said per row and above, before confirming.
  const rows = preview ? variants.map(variant => { const next = preview.change ? previewPrice(variant.price, preview.change) : variant.price; return { variant, next, paused: preview.change ? offerPausedBy(variant, next) : null }; }) : [];
  const pausedCount = rows.filter(row => row.paused).length;
  const blocked = rows.some(row => preview?.change && (row.next === null || row.next === "PRICE_REQUIRED"));
  const reset = () => { setPreview(null); setErrors([]); };
  function review() {
    const problems: string[] = [];
    let change: PriceChange | null = null;
    if (value.trim()) {
      const parsed = mode === "SET" ? priceChange(mode, value.replace(/\./g, "")) : priceChange(mode, value);
      if (parsed.error) problems.push(parsed.error); else change = parsed.change!;
    }
    const request = bulkEditRequest(variants, { change, cost, minimumStock: minimum }, product.kind, part);
    if (problems.length || !request.body) { setErrors([...problems, ...request.errors]); setPreview(null); return; }
    setErrors([]);
    setPreview({ change, body: request.body, cost: typeof request.body.cost === "string" ? request.body.cost : null, minimum: typeof request.body.minimumStock === "number" ? request.body.minimumStock : null });
  }
  function confirm() {
    if (!preview || blocked) return;
    const priceOnly = preview.cost === null && preview.minimum === null;
    void command.send({ action: "bulkPrice", resourceId: product.id, path: "/inventory/prices", label: priceOnly ? "Cambiando precios…" : "Guardando cambios…", body: preview.body }, reply => {
      const result = writeResult(reply) as { changed: number };
      const count = `${result.changed} ${result.changed === 1 ? "variante" : "variantes"}`;
      reset(); setValue(""); setCost(""); setMinimum(""); onDone(priceOnly ? `Precio cambiado en ${count}.` : `Cambios guardados en ${count}.`);
    });
  }
  return <Sheet open={open} onOpenChange={onOpenChange} title={`Editar ${variants.length} ${variants.length === 1 ? "variante" : "variantes"}`} description="Deja vacío lo que no quieras cambiar. Revisa la vista previa antes de confirmar: si algo cambió mientras tanto, no se aplica nada.">
    <div data-bulk-price className="space-y-4">
      {!part && <fieldset className="space-y-2"><legend className="mb-1 text-sm font-bold">Precio de venta</legend>
        <div className="flex flex-wrap gap-2">
          {MODES.map(option => <label key={option.id} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-semibold ${mode === option.id ? "border-[var(--vy-blue-600)] bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "border-[var(--vy-border)] bg-white"}`}>
            <input type="radio" name="bulk-mode" value={option.id} checked={mode === option.id} onChange={() => { setMode(option.id); reset(); }} className="size-4" />{option.text}</label>)}
        </div>
        <label htmlFor="bulk-value" className={label}>{mode === "SET" ? "Precio nuevo (vacío: no cambia)" : mode === "ADD" ? "Pesos a sumar (o restar con -)" : "Porcentaje (o descuento con -)"}
          {mode === "SET" ? <AmountInput id="bulk-value" value={value} onChange={next => { setValue(next); reset(); }} placeholder="Sin cambio" />
            : <input id="bulk-value" inputMode="decimal" maxLength={16} value={value} onChange={e => { setValue(e.target.value); reset(); }} placeholder={MODES.find(option => option.id === mode)!.hint} className={field} />}</label>
      </fieldset>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="bulk-cost" className={label}>Costo nuevo (vacío: no cambia)<AmountInput id="bulk-cost" value={cost} onChange={next => { setCost(next); reset(); }} placeholder="Sin cambio" /></label>
        {!service && <label htmlFor="bulk-minimum" className={label}>Stock mínimo nuevo (vacío: no cambia)<input id="bulk-minimum" inputMode="numeric" maxLength={9} value={minimum} onChange={e => { setMinimum(e.target.value); reset(); }} placeholder="Sin cambio" className={field} /></label>}
      </div>
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      {!preview && <button type="button" data-bulk-review onClick={review} className={`${secondary} w-full`}>Ver vista previa</button>}
      {preview && <>
        {pausedCount > 0 && <p role="status" data-bulk-pause className="flex items-start gap-1.5 rounded-xl border border-[#F9DBAF] bg-[#FFF6ED] px-3 py-2 text-sm font-medium text-[#B93815]"><AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {pausedCount === 1 ? "1 oferta quedará en pausa" : `${pausedCount} ofertas quedarán en pausa`}: el precio nuevo es igual o menor que la oferta. No se borran: vuelven a aplicar si subes el precio y siguen en fecha.</p>}
        <div className="overflow-x-auto"><table className="w-full min-w-[22rem] text-sm" aria-label="Vista previa de los cambios"><thead><tr className="text-left text-xs uppercase tracking-wide text-[var(--vy-text-muted)]">
          <th className="py-2 font-semibold">Variante</th>{!part && <th className="py-2 text-right font-semibold">Precio</th>}{preview.cost !== null && <th className="py-2 pl-3 text-right font-semibold">Costo</th>}{preview.minimum !== null && <th className="py-2 pl-3 text-right font-semibold">Mínimo</th>}</tr></thead>
          <tbody>{rows.map(({ variant, next, paused }) => <tr key={variant.id} data-preview-row={variant.id} className="border-t border-[var(--vy-border)]">
            <td className="py-2 pr-2">{variantLabel(variant, product)}</td>
            {!part && <td className="py-2 text-right">{!preview.change ? <span className="text-[var(--vy-text-muted)]">{variant.price ? formatPesos(variant.price) : "Sin precio"}</span>
              : <><span className="block text-xs text-[var(--vy-text-muted)]">{variant.price ? formatPesos(variant.price) : "Sin precio"}</span>
                <span className="font-bold">{next === "PRICE_REQUIRED" ? <span className="text-[#B42318]">Necesita precio</span> : next === null ? <span className="text-[#B42318]">Quedaría negativo</span> : formatPesos(next)}</span></>}
              {paused && <span data-row-pause className="block text-xs font-semibold text-[#B93815]">La oferta de {formatPesos(paused.price)} quedará en pausa</span>}</td>}
            {preview.cost !== null && <td className="py-2 pl-3 text-right"><span className="block text-xs text-[var(--vy-text-muted)]">{variant.cost ? formatPesos(variant.cost) : "Sin costo"}</span><span className="font-bold">{formatPesos(preview.cost)}</span></td>}
            {preview.minimum !== null && <td className="py-2 pl-3 text-right"><span className="block text-xs text-[var(--vy-text-muted)]">{variant.minimumStock}</span><span className="font-bold">{preview.minimum}</span></td>}</tr>)}</tbody></table></div>
        {blocked && <p role="alert" className="text-sm text-[#B42318]">Corrige el ajuste: alguna variante no tiene precio o quedaría por debajo de cero.</p>}
        {command.failureView}
        {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={reset} className={secondary}>Cambiar los valores</button>
          <button type="button" data-bulk-confirm disabled={blocked || Boolean(command.busy)} onClick={confirm} className={primary}><Tag aria-hidden="true" className="size-5" />{preview.cost === null && preview.minimum === null ? "Confirmar precios" : "Confirmar cambios"}</button>
        </div>
      </>}
    </div>
  </Sheet>;
}

// ---- Ajuste rápido − / + ----
/** Mounted with a key per variant and direction, so every opening starts with «Conteo rápido». */
export function QuickAdjustDialog({ variant, direction, onClose, onDone }: { variant: Variant | null; direction: "IN" | "OUT"; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("Conteo rápido"), [error, setError] = useState("");
  const command = useInventoryCommand();
  if (!variant) return null;
  const next = variant.stock + (direction === "IN" ? 1 : -1);
  function confirm() {
    if (reason.trim().length < 3) { setError("El motivo es obligatorio (3 a 300 caracteres)."); return; }
    void command.send({ action: "quickAdjust", resourceId: variant!.id, path: `/inventory/items/${variant!.id}/movements`, keyField: "key", withRequestId: false,
      label: "Guardando…", body: { type: direction, quantity: 1, reason: reason.trim() } }, () => onDone(`Stock de ${variant!.name}: ${next}.`));
  }
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title={direction === "IN" ? "Sumar una unidad" : "Restar una unidad"} description={variant.name}>
    <div data-quick-adjust className="space-y-4">
      <p className="text-center text-3xl font-bold" aria-live="polite">{variant.stock} → {next}</p>
      <label htmlFor="quick-reason" className={label}>Motivo (obligatorio)<input id="quick-reason" maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setError(""); }} className={field} /></label>
      {error && <p role="alert" className="text-sm text-[#B42318]">{error}</p>}
      {command.failureView}
      <button type="button" data-quick-confirm disabled={Boolean(command.busy) || next < 0} onClick={confirm} className={`${primary} w-full`}>{direction === "IN" ? <Plus aria-hidden="true" className="size-5" /> : <Minus aria-hidden="true" className="size-5" />}Confirmar</button>
    </div>
  </Sheet>;
}

// ---- I-12: «Quitar variante» (contract 9.21) ----
function changedPlan(details: unknown) {
  try { return parseVariantRemoval({ result: (details as { removal?: unknown } | undefined)?.removal }); } catch { return null; }
}
/**
 * One button for the owner's rule: first what will happen and why (deleted, initial entry corrected and archived, or archived; or why it
 * cannot), then the action. If the variant changed meanwhile, the API answers with the new plan and the dialog shows it before a new
 * confirmation. Mounted with a key per opening.
 */
export function RemoveVariantDialog({ product, variant, onClose, onDone }: { product: Product; variant: Variant; onClose: () => void; onDone: (message: string) => void }) {
  const [state, setState] = useState<{ plan: VariantRemoval | null; error: { title: string; detail: string } | null; changed?: boolean }>({ plan: null, error: null });
  const [nonce, setNonce] = useState(0);
  const command = useInventoryCommand(() => setNonce(value => value + 1));
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/inventory/variants/${variant.id}/removal`).then(parseVariantRemoval).then(
      plan => { if (active) setState({ plan, error: null }); },
      cause => { if (active) setState({ plan: null, error: removalUnavailable(cause)
        ? { title: "Esta acción todavía no está disponible", detail: "El servidor aún no tiene «Quitar variante». Inténtalo más tarde: no se cambió nada." } : inventoryFailure(cause) }); });
    return () => { active = false; };
  }, [variant.id, nonce]);
  // The variant changed while the owner read: the API sends what it would do now, which replaces the plan (kept when it is confirmed).
  const fresh = command.failure?.code === "REMOVAL_CHANGED" ? changedPlan(command.failure.details) : null;
  const changed = Boolean(fresh || state.changed), plan = fresh ?? state.plan, view = plan ? removalView(plan) : null;
  function confirm() {
    if (!plan) return;
    if (fresh) setState({ plan: fresh, error: null, changed: true });
    void command.send({ action: "removeVariant", resourceId: variant.id, path: `/inventory/variants/${variant.id}/remove`, label: "Quitando la variante…", body: removalBody(plan) }, () => onDone(view!.done));
  }
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title="Quitar variante" description={variantLabel(variant, product)}>
    <div data-remove-variant-dialog className="space-y-4">
      {!plan && !state.error && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Revisando su historial…</p>}
      {state.error && !plan && <Notice title={state.error.title} detail={state.error.detail}><button type="button" onClick={onClose} className={secondary}>Cerrar</button></Notice>}
      {changed && <p role="status" data-removal-changed className="text-sm font-semibold text-[#B93815]">La variante cambió mientras la revisabas. Esto es lo que se hará ahora:</p>}
      {command.failure && !changed && command.failureView}
      {view && <div data-removal={plan!.blocked ?? plan!.action} className={`space-y-2 rounded-2xl p-4 text-sm ${view.confirm ? "bg-[var(--vy-surface-soft)]" : "border border-[#F9DBAF] bg-[#FFF6ED]"}`}>
        <p className="flex items-center gap-2 text-base font-bold">{!view.confirm && <AlertTriangle aria-hidden="true" className="size-5 text-[#B93815]" />}{view.title}</p>
        <p>{view.detail}</p>
      </div>}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className={secondary}>{view?.confirm ? "Cancelar" : "Cerrar"}</button>
        {view?.confirm && <button type="button" data-removal-confirm disabled={Boolean(command.busy)} onClick={confirm}
          className={`${primary} ${plan!.action === "DELETE" ? "bg-[#B42318] hover:bg-[#912018]" : ""}`}><Trash2 aria-hidden="true" className="size-4" />{view.confirm}</button>}
      </div>
    </div>
  </Sheet>;
}

// ---- I-4: averiados (contract section 4) ----
/**
 * One action on the buckets of a QUANTITY variant: quantity, reason (3 to 300, required) and, to or from the supplier, its name and
 * a note. A write-off shows its loss before confirming (the reference cost × quantity, or «baja sin costo»). Mounted with a key per
 * opening.
 */
export function BucketActionDialog({ variant, action, onClose, onDone }: { variant: Variant; action: BucketAction; onClose: () => void; onDone: (message: string) => void }) {
  const rule = BUCKET_ACTIONS[action], available = bucketAvailable(variant, action);
  const [quantity, setQuantity] = useState(String(Math.min(1, available))), [reason, setReason] = useState(""), [supplier, setSupplier] = useState(""), [note, setNote] = useState(""), [errors, setErrors] = useState<string[]>([]);
  const command = useInventoryCommand();
  const amount = /^\d{1,9}$/.test(quantity.trim()) ? Number(quantity.trim()) : NaN;
  const loss = rule.to === null ? lossPreview(variant.cost, amount) : null;
  function confirm() {
    const problems: string[] = [];
    if (!Number.isSafeInteger(amount) || amount < 1) problems.push("Escribe una cantidad de 1 o más.");
    else if (amount > available) problems.push(`Solo hay ${available} ${available === 1 ? "unidad" : "unidades"} en «${BUCKETS[rule.from]}».`);
    if (reason.trim().length < 3) problems.push("El motivo es obligatorio (3 a 300 caracteres).");
    setErrors(problems);
    if (problems.length) return;
    void command.send({ action: `bucket:${action}`, resourceId: variant.id, path: `/inventory/variants/${variant.id}/buckets`, label: "Guardando…",
      body: { action, quantity: amount, reason: reason.trim(), ...(rule.supplier ? { supplierName: supplier.trim() || null, supplierNote: note.trim() || null } : {}) } },
      reply => { const result = writeResult(reply) as { loss: { total: string } | null }; onDone(`${rule.done}: ${amount} ${amount === 1 ? "unidad" : "unidades"}${result.loss ? ` · pérdida ${formatPesos(result.loss.total)}` : ""}.`); });
  }
  return <Sheet open onOpenChange={value => { if (!value) onClose(); }} title={rule.label} description={`${variant.name} · ${BUCKETS[rule.from]}: ${available}`}>
    <form data-bucket-action={action} onSubmit={event => { event.preventDefault(); confirm(); }} className="space-y-4">
      <p className="text-sm font-semibold text-[var(--vy-text-muted)]">{rule.to ? `${BUCKETS[rule.from]} → ${BUCKETS[rule.to]}` : `Sale de «${BUCKETS[rule.from]}» como baja: no vuelve al inventario.`}</p>
      <label htmlFor="bucket-quantity" className={label}>Cantidad<input id="bucket-quantity" inputMode="numeric" maxLength={9} value={quantity} onChange={e => { setQuantity(e.target.value); setErrors([]); }} className={field} /></label>
      <label htmlFor="bucket-reason" className={label}>Motivo (obligatorio)<input id="bucket-reason" maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setErrors([]); }}
        placeholder={action === "DAMAGE" ? "Se cayó en vitrina" : action === "WRITE_OFF" ? "Pantalla rota, no tiene arreglo" : "Garantía del proveedor"} className={field} /></label>
      {rule.supplier && <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="bucket-supplier" className={label}>Proveedor (opcional)<input id="bucket-supplier" maxLength={120} value={supplier} onChange={e => setSupplier(e.target.value)} className={field} /></label>
        <label htmlFor="bucket-note" className={label}>Nota (opcional)<input id="bucket-note" maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="Guía de envío" className={field} /></label>
      </div>}
      {rule.to === null && <p data-loss-preview className={`rounded-2xl px-4 py-3 text-sm font-semibold ${loss ? "bg-[#FEF3F2] text-[#B42318]" : "bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]"}`}>
        {loss ? `Pérdida: ${formatPesos(loss)} (${formatPesos(variant.cost!)} de costo por unidad)` : variant.cost === null ? "Sin costo de referencia: se registra como baja sin costo." : "Escribe la cantidad para ver la pérdida."}</p>}
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      {command.failureView}
      <button type="submit" data-bucket-confirm disabled={Boolean(command.busy) || available < 1} className={`${rule.to === null ? `inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[#B42318] px-5 font-semibold text-white hover:bg-[#912018] disabled:bg-[#A9B5CC] ${focus}` : primary} w-full`}>
        {rule.to === null ? `Dar de baja${loss ? ` · ${formatPesos(loss)}` : ""}` : `Confirmar · ${rule.label.toLowerCase()}`}</button>
    </form>
  </Sheet>;
}

// ---- Categorías ----
export function CategoriesDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; onChanged: () => void }) {
  const [list, setList] = useState<Category[] | null>(null), [loadError, setLoadError] = useState(""), [revision, setRevision] = useState(0);
  const [names, setNames] = useState<Record<string, string>>({}), [fresh, setFresh] = useState(""), [message, setMessage] = useState("");
  const reload = () => setRevision(value => value + 1);
  const command = useInventoryCommand(reload);
  useEffect(() => {
    if (!open) return;
    let active = true;
    apiRequest<unknown>("/inventory/categories").then(parseCategories).then(rows => { if (active) { setList(rows); setNames(Object.fromEntries(rows.map(row => [row.id, row.name]))); setLoadError(""); } },
      () => { if (active) setLoadError("No pudimos cargar las categorías."); });
    return () => { active = false; };
  }, [open, revision]);
  const done = (text: string) => () => { setMessage(text); reload(); onChanged(); };
  function move(index: number, by: number) {
    if (!list) return;
    const ids = list.map(row => row.id), target = index + by;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    void command.send({ action: "categoryOrder", resourceId: "order", path: "/inventory/categories/order", method: "PUT", label: "Ordenando…", body: { ids } }, done("Orden guardado."));
  }
  return <Sheet open={open} onOpenChange={onOpenChange} title="Categorías" description="Tus categorías de inventario. Una categoría con productos no se elimina.">
    <div data-categories className="space-y-4">
      <p role="status" className="text-sm font-semibold text-[#067647] empty:hidden">{message}</p>
      {loadError && <Notice title={loadError} detail="Vuelve a intentarlo."><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice>}
      {command.failureView}
      {list && list.length === 0 && <p className="text-sm text-[var(--vy-text-muted)]">Aún no tienes categorías.</p>}
      {list && list.length > 0 && <ol className="space-y-2">{list.map((row, index) => <li key={row.id} data-category={row.id} className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--vy-border)] p-2">
        <label htmlFor={`category-${row.id}`} className="sr-only">Nombre de la categoría {row.name}</label>
        <input id={`category-${row.id}`} maxLength={80} value={names[row.id] ?? row.name} onChange={e => setNames(current => ({ ...current, [row.id]: e.target.value }))} className={`${field} flex-1 basis-40`} />
        <span className="text-xs text-[var(--vy-text-muted)]">{row.productCount} {row.productCount === 1 ? "producto" : "productos"}</span>
        <button type="button" disabled={Boolean(command.busy) || !(names[row.id] ?? "").trim() || names[row.id] === row.name} onClick={() => void command.send({ action: "categoryRename", resourceId: row.id, path: `/inventory/categories/${row.id}`, method: "PATCH", label: "Guardando…", body: { expectedVersion: row.version, name: names[row.id]!.trim() } }, done("Categoría renombrada."))} className={ghost}>Guardar</button>
        <button type="button" aria-label={`Subir ${row.name}`} disabled={Boolean(command.busy) || index === 0} onClick={() => move(index, -1)} className={ghost}><ArrowUp aria-hidden="true" className="size-4" /></button>
        <button type="button" aria-label={`Bajar ${row.name}`} disabled={Boolean(command.busy) || index === list.length - 1} onClick={() => move(index, 1)} className={ghost}><ArrowDown aria-hidden="true" className="size-4" /></button>
        <button type="button" aria-label={`Eliminar ${row.name}`} disabled={Boolean(command.busy)} onClick={() => void command.send({ action: "categoryDelete", resourceId: row.id, path: `/inventory/categories/${row.id}/delete`, label: "Eliminando…", body: { expectedVersion: row.version } }, done("Categoría eliminada."))} className={`${ghost} text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" /></button>
      </li>)}</ol>}
      {command.failure?.code === "CATEGORY_IN_USE" && <p className="text-sm text-[#7A271A]">Esa categoría tiene {String((command.failure.details as { productCount?: number })?.productCount ?? "")} productos.</p>}
      <form onSubmit={event => { event.preventDefault(); if (!fresh.trim()) return; void command.send({ action: "categoryCreate", resourceId: "new", path: "/inventory/categories", label: "Creando…", body: { name: fresh.trim() } }, () => { setFresh(""); done("Categoría creada.")(); }); }} className="flex flex-wrap items-end gap-2">
        <label htmlFor="category-new" className={`${label} flex-1 basis-48`}>Nueva categoría<input id="category-new" maxLength={80} value={fresh} onChange={e => setFresh(e.target.value)} placeholder="Accesorios" className={field} /></label>
        <button type="submit" disabled={Boolean(command.busy) || !fresh.trim()} className={primary}><Plus aria-hidden="true" className="size-5" />Crear</button>
      </form>
    </div>
  </Sheet>;
}

// ---- Agrupar en una referencia ----
type GroupConflict = { itemId: string; modelId: string; reason: string };
/** Mounted with a key per opening: its state starts from the selected products. */
export function GroupDialog({ open, onOpenChange, products, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; products: Product[]; onDone: (productId: string, message: string) => void }) {
  const first = [...products].sort((a, b) => b.variants.length - a.variants.length)[0];
  const [targetId, setTargetId] = useState(first?.id ?? ""), [name, setName] = useState(first?.name ?? ""), [attribute, setAttribute] = useState("Diseño");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(products.flatMap(product => product.variants.map(variant => [variant.id, variant.attributes[0]?.value ?? ""]))));
  const [conflicts, setConflicts] = useState<{ variant: string; model: string; reason: string }[] | null>(null), [resultId, setResultId] = useState<string | null>(null);
  // Steps already done in this opening: «Reintentar» resumes from the first one pending (each keeps its operationId).
  const stage = useRef<{ version?: number; product?: Product; conflicts?: GroupConflict[]; attributes: Set<string> }>({ attributes: new Set() });
  const command = useInventoryCommand(undefined, () => void run());
  const target = products.find(product => product.id === targetId) ?? products[0];
  if (!target) return null;
  const moved = products.filter(product => product.id !== target.id).flatMap(product => product.variants);
  const attributesFor = (variant: Variant) => values[variant.id]?.trim() ? [{ name: attribute.trim() || "Diseño", value: values[variant.id]!.trim() }] : undefined;

  /** Steps, each idempotent: rename the reference (if asked), group, then give the kept variants their attribute. */
  async function run() {
    const done = stage.current;
    if (done.version === undefined) {
      if (name.trim() && name.trim() !== target!.name) {
        const ok = await command.send({ action: "groupRename", resourceId: target!.id, path: `/inventory/products/${target!.id}`, method: "PATCH", label: "Renombrando…", body: { expectedVersion: target!.version, name: name.trim() } },
          reply => { done.version = (writeResult(reply) as { product: { version: number } }).product.version; });
        if (!ok) return;
      } else done.version = target!.version;
    }
    if (!done.product) {
      const ok = await command.send({ action: "group", resourceId: target!.id, path: `/inventory/products/${target!.id}/group`, label: "Agrupando…",
        body: { expectedVersion: done.version, variants: moved.map(variant => ({ itemId: variant.id, expectedDataVersion: variant.dataVersion, ...(attributesFor(variant) ? { attributes: attributesFor(variant) } : {}) })) } }, reply => {
        const result = writeResult(reply) as { product: Product; compatibilities: { conflicts: GroupConflict[] } };
        done.product = result.product; done.conflicts = result.compatibilities.conflicts;
      });
      if (!ok || !done.product) return;
    }
    const product = done.product, found = done.conflicts ?? [];
    for (const variant of product.variants.filter(row => target!.variants.some(kept => kept.id === row.id))) {
      const wanted = attributesFor(variant);
      if (!wanted || done.attributes.has(variant.id) || variant.attributes[0]?.value === wanted[0]!.value) continue;
      const ok = await command.send({ action: "groupAttribute", resourceId: variant.id, path: `/inventory/variants/${variant.id}`, method: "PATCH", label: "Guardando atributos…", body: { expectedDataVersion: variant.dataVersion, attributes: wanted } });
      if (!ok) return;
      done.attributes.add(variant.id);
    }
    const names = new Map(product.variants.map(variant => [variant.id, variant.name]));
    const models = new Map<string, string>();
    for (const modelId of new Set(found.map(conflict => conflict.modelId))) {
      try { const reply = await apiRequest<{ result?: { name?: string } }>(`/device-models/${modelId}`); models.set(modelId, reply.result?.name ?? "un modelo"); } catch { models.set(modelId, "un modelo"); }
    }
    const reasons: Record<string, string> = { REJECTED: "estaba rechazada en esa variante", WITHDRAWN: "estaba retirada en esa variante", SET_RETIRED: "su conjunto está retirado" };
    const list = found.map(conflict => ({ variant: names.get(conflict.itemId) ?? "Una variante", model: models.get(conflict.modelId) ?? "un modelo", reason: reasons[conflict.reason] ?? "no se copió" }));
    setResultId(product.id);
    if (list.length) setConflicts(list);
    else onDone(product.id, `Agrupado en «${name.trim() || product.name}» con ${product.variants.length} variantes.`);
  }
  return <Sheet open={open} onOpenChange={onOpenChange} title="Agrupar en una referencia" description="Las variantes pasan a un solo producto. Las compatibilidades se copian a todas; los productos que quedan vacíos se archivan.">
    {conflicts ? <div data-group-conflicts className="space-y-3">
      <p className="font-semibold text-[#B93815]">Agrupado. Algunas compatibilidades no se copiaron:</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">{conflicts.map((conflict, index) => <li key={index}>{conflict.variant}: {conflict.model} {conflict.reason}.</li>)}</ul>
      <p className="text-sm text-[var(--vy-text-muted)]">Revísalas en la pestaña Ficha de cada variante.</p>
      <button type="button" onClick={() => onDone(resultId!, "Agrupado con compatibilidades por revisar.")} className={`${primary} w-full`}>Entendido</button>
    </div> : <form data-group onSubmit={event => { event.preventDefault(); void run(); }} className="space-y-4">
      <fieldset className="space-y-2"><legend className="text-sm font-bold">¿Qué producto se queda?</legend>
        {products.map(product => <label key={product.id} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="group-target" checked={product.id === target.id} onChange={() => { setTargetId(product.id); setName(product.name); }} className="size-4" />{product.name} · {product.variants.length} {product.variants.length === 1 ? "variante" : "variantes"}</label>)}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="group-name" className={label}>Nombre de la referencia<input id="group-name" maxLength={160} value={name} onChange={e => setName(e.target.value)} className={field} /></label>
        <label htmlFor="group-attribute" className={label}>Atributo<input id="group-attribute" maxLength={40} value={attribute} onChange={e => setAttribute(e.target.value)} className={field} /></label>
      </div>
      <fieldset className="space-y-2"><legend className="text-sm font-bold">{attribute.trim() || "Atributo"} de cada variante</legend>
        {products.flatMap(product => product.variants).map(variant => <label key={variant.id} htmlFor={`group-value-${variant.id}`} className="grid gap-1 text-sm sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-center">
          <span className="min-w-0 break-words">{variant.name} <span className="text-[var(--vy-text-muted)]">· {variant.sku}</span></span>
          <input id={`group-value-${variant.id}`} maxLength={80} value={values[variant.id] ?? ""} onChange={e => setValues(current => ({ ...current, [variant.id]: e.target.value }))} placeholder="Sin atributo: conserva su nombre" className={field} /></label>)}
      </fieldset>
      {command.failureView}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <button type="submit" data-group-confirm disabled={Boolean(command.busy) || !name.trim()} className={`${primary} w-full`}><Layers aria-hidden="true" className="size-5" />Agrupar {moved.length + target.variants.length} variantes</button>
    </form>}
  </Sheet>;
}
