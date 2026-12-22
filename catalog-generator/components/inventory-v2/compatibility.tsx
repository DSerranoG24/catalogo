"use client";

import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { History, Plus, Search, Smartphone, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import { COMPATIBILITY_MAX, addedText, confirmedText, storeNote, createBody, historyText, limitText, modelLabel, parseCompatibilityAdd, parseCompatibilityHistory, parseDeviceSuggest, suggestionOptions,
  type CompatibilityHistoryItem, type DeviceSuggest, type PickedModelInput } from "@/lib/item-compatibilities-ui.mjs";
import { inventoryFailure, variantLabel, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { MODELS_MAX } from "@/lib/quick-models-ui.mjs";
import { field, focus, ghost, label, primary, secondary, useInventoryCommand } from "./shared";

// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». The owner never sees statuses nor evidences.
const compactField = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-2.5 text-[var(--vy-text)] ${focus}`;
type Command = ReturnType<typeof useInventoryCommand>;
export type PickedModel = PickedModelInput;

/**
 * The brand and the model of a new one. Not a <form>: the quick creation (I-10b) shows it inside its own. Enter saves it.
 */
export function NewModelEditor({ id, initial, title, action, disabled = false, narrow = false, onSave, onCancel }: { id: string; initial: { brand: string; model: string }; title: string; action: string; disabled?: boolean; narrow?: boolean;
  onSave: (body: { brandName: string; modelName: string }) => void; onCancel: () => void }) {
  const [brand, setBrand] = useState(initial.brand), [model, setModel] = useState(initial.model);
  const body = createBody(brand, model);
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (body && !disabled) onSave(body); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
  };
  return <div role="group" aria-label={title} data-create-model data-escape-local
    className={`grid grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] items-end gap-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3 ${narrow ? "" : "sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_auto_auto]"}`}>
    <p className="col-span-full text-sm font-semibold">{title}</p>
    <label htmlFor={`${id}-brand`} className={label}>Marca<input id={`${id}-brand`} data-create-brand maxLength={100} value={brand} onChange={event => setBrand(event.target.value)} onKeyDown={onKey} className={field} /></label>
    <label htmlFor={`${id}-model`} className={label}>Modelo<input id={`${id}-model`} data-create-name maxLength={160} value={model} onChange={event => setModel(event.target.value)} onKeyDown={onKey} className={field} /></label>
    <button type="button" data-create-confirm disabled={!body || disabled} onClick={() => { if (body) onSave(body); }} className={`${primary} min-h-11 rounded-xl px-4`}>{action}</button>
    <button type="button" onClick={onCancel} className={`${ghost} justify-center`}>Cancelar</button>
    {!brand.trim() && <p className="col-span-full text-sm text-[#B42318]">Escribe la marca del modelo.</p>}
  </div>;
}

/**
 * «Agregar modelo»: one field with the account's models and brands (by name or alias, without accents nor spaces) and, when the
 * model is not there, «Crear "Samsung A37"» with the brand on one line that can be changed. `compact`: a cell of the list (I-10b).
 * `lookup` (I-10c): only to look a model up: one that the account does not have is given back by name and nothing is created.
 */
export function AddModelField({ id, label: title = "Agregar modelo", compact = false, lookup = false, existingIds = [], disabled = false, onPick, onPaste, onEmptyEnter }: { id: string; label?: string; compact?: boolean; lookup?: boolean; existingIds?: string[]; disabled?: boolean;
  onPick: (picked: PickedModel) => void; onPaste?: (event: ClipboardEvent<HTMLInputElement>) => boolean; onEmptyEnter?: () => void }) {
  const [query, setQuery] = useState(""), [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const [result, setResult] = useState<{ query: string; value: DeviceSuggest | null; error: string } | null>(null);
  const [creating, setCreating] = useState<{ brand: string; model: string; brandExists: boolean } | null>(null);
  const listId = useId();
  const typed = query.trim();
  useEffect(() => {
    if (!typed) return;
    let live = true;
    const timer = setTimeout(() => {
      apiRequest<unknown>(`/inventory/device-models/suggest?q=${encodeURIComponent(typed)}`).then(parseDeviceSuggest).then(
        value => { if (live) setResult({ query: typed, value, error: "" }); },
        cause => { if (live) { const failure = inventoryFailure(cause); setResult({ query: typed, value: null, error: `${failure.title}. ${failure.detail}` }); } });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [typed]);
  const current = typed && result?.query === typed ? result : null;
  const options = current?.value ? suggestionOptions(typed, current.value, existingIds) : { models: [], create: null };
  const entries = [...options.models.map(model => ({ kind: "model" as const, model })), ...(options.create ? [{ kind: "create" as const, create: options.create }] : [])];
  const shown = open && Boolean(typed) && !creating;
  function choose(index: number) {
    const entry = entries[index];
    if (!entry) return;
    if (entry.kind === "model") { onPick({ model: { modelId: entry.model.modelId }, label: modelLabel(entry.model) }); setQuery(""); setOpen(false); return; }
    const body = lookup ? createBody(entry.create.brand, entry.create.model) : null;
    if (body) { onPick({ model: body, label: `${body.brandName} ${body.modelName}` }); setQuery(""); setOpen(false); return; }
    setCreating({ ...entry.create }); setOpen(false);
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true); if (entries.length) setActive(value => (value + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length); }
    else if (event.key === "Enter") { event.preventDefault(); if (shown && entries.length) choose(Math.min(active, entries.length - 1)); else if (!typed) onEmptyEnter?.(); }
    else if (event.key === "Escape") setOpen(false);
  }
  return <div data-add-model-field data-escape-local={shown || undefined} className="relative space-y-2">
    {!creating && <label htmlFor={id} className={compact ? "grid min-w-0 gap-1 text-xs font-medium" : label}><span className={compact ? "lg:sr-only" : undefined}>{title}</span>
      <input id={id} role="combobox" aria-expanded={shown} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={shown && entries[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" maxLength={160} disabled={disabled} value={query} placeholder="Ej.: Samsung A37" data-add-model
        onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={event => { if (!event.currentTarget.closest("[data-add-model-field]")?.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={onKey} onPaste={event => { if (onPaste?.(event)) setQuery(""); }} className={compact ? compactField : field} /></label>}
    {shown && <ul id={listId} role="listbox" aria-label="Modelos" data-model-options className="absolute left-0 top-full z-20 mt-1 max-h-72 w-full min-w-64 overflow-y-auto rounded-2xl border border-[var(--vy-border)] bg-white p-1 shadow-xl">
      {!current && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-[var(--vy-text-muted)]">Buscando…</li>}
      {current?.error && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-[#B42318]">{current.error}</li>}
      {entries.map((entry, index) => <li key={entry.kind === "model" ? entry.model.modelId : "create"} id={`${listId}-${index}`} role="option" aria-selected={index === active}
        data-model-option={entry.kind === "model" ? entry.model.modelId : "create"} onMouseDown={event => { event.preventDefault(); choose(index); }} onMouseEnter={() => setActive(index)}
        className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm ${index === active ? "bg-[#E8EFFE]" : ""}`}>
        {entry.kind === "model" ? <><Smartphone aria-hidden="true" className="size-4 shrink-0 text-[var(--vy-text-muted)]" /><span className="min-w-0"><span className="block font-semibold">{modelLabel(entry.model)}</span>
          {entry.model.alias && <span className="block text-xs text-[var(--vy-text-muted)]">También «{entry.model.alias}»</span>}</span></>
          : <>{lookup ? <Search aria-hidden="true" className="size-4 shrink-0 text-[var(--vy-blue-600)]" /> : <Plus aria-hidden="true" className="size-4 shrink-0 text-[var(--vy-blue-600)]" />}<span className="font-semibold text-[var(--vy-blue-700)]">{lookup ? "Buscar" : "Crear"} «{[entry.create.brand, entry.create.model].filter(Boolean).join(" ")}»</span></>}
      </li>)}
      {current?.value && !entries.length && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-[var(--vy-text-muted)]">Ya está en la lista.</li>}
    </ul>}
    {creating && <NewModelEditor id={id} initial={creating} title={lookup ? "Escribe la marca para buscarlo." : `Modelo nuevo${creating.brandExists ? "" : " y marca nueva"}: revisa la marca antes de crearlo.`} action={lookup ? "Buscar" : "Crear"} disabled={disabled} narrow={compact}
      onSave={body => { onPick({ model: body, label: `${body.brandName} ${body.modelName}` }); setCreating(null); setQuery(""); }} onCancel={() => setCreating(null)} />}
  </div>;
}

/** «También sirve para» of one variant, in the ficha: chips with ×, «Agregar modelo» and a discreet «Historial». */
export function AlsoFits({ product, variant, command, onSaved }: { product: Product; variant: Variant; command: Command; onSaved: (text: string) => void }) {
  const archived = product.status === "ARCHIVED", busy = Boolean(command.busy);
  const name = variantLabel(variant, product);
  const ownFailure = command.failure?.code === "COMPATIBILITY_OWN_MODEL" && command.failure.command.action === "compatibilityAdd" && command.failure.command.resourceId === variant.id ? command.failure : null;
  // I-14: at most MODELS_MAX (30) per variant, as the API: with that many, the field gives way to how to go on; one more from a stale ficha is refused next to it.
  const full = variant.compatibleModels.length >= MODELS_MAX;
  const fullFailure = command.failure?.code === "VARIANT_MODELS_FULL" && command.failure.command.action === "compatibilityAdd" && command.failure.command.resourceId === variant.id ? command.failure : null;
  function add(picked: PickedModel) {
    void command.send({ action: "compatibilityAdd", resourceId: variant.id, path: "/inventory/compatibilities", label: "Agregando modelo…", body: { itemIds: [variant.id], model: picked.model } },
      reply => onSaved(addedText(parseCompatibilityAdd(reply), picked.label)));
  }
  function confirm(modelId: string, text: string) {
    void command.send({ action: "compatibilityConfirm", resourceId: `${variant.id}:${modelId}`, path: "/inventory/compatibilities", label: "Confirmando modelo…", body: { itemIds: [variant.id], model: { modelId } } },
      () => onSaved(confirmedText(text)));
  }
  function remove(modelId: string, text: string) {
    void command.send({ action: "compatibilityRemove", resourceId: `${variant.id}:${modelId}`, path: `/inventory/variants/${variant.id}/compatibilities/remove`, label: "Quitando modelo…", body: { modelId } },
      () => onSaved(`${name} ya no aparece como compatible con ${text}.`));
  }
  return <section aria-labelledby="also-fits-title" data-also-fits={variant.id} className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <h3 id="also-fits-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">También sirve para</h3>
      <HistoryLink key={variant.id} variantId={variant.id} />
    </div>
    {variant.compatibleModels.length ? <ul aria-label={`Modelos de ${name}`} className="flex flex-wrap gap-2">{variant.compatibleModels.map(model => { const text = modelLabel(model);
      return <li key={model.modelId} data-model-chip={model.modelId} data-pending={model.pending || undefined}
        className={`inline-flex min-h-9 max-w-full items-center gap-1 rounded-full py-1 pl-3 pr-1 text-sm font-semibold ${model.pending ? "border border-dashed border-[#B54708] bg-[#FFFAEB] text-[#93370D]" : "bg-[#F4F3FF] text-[#5925DC]"}`}>
        <span className="truncate">{text}</span>
        {model.pending && <span className="shrink-0 text-xs font-medium">sin confirmar</span>}
        {model.pending && !archived && <button type="button" data-confirm-model={model.modelId} disabled={busy} onClick={() => confirm(model.modelId, text)} aria-label={`Confirmar ${text}`}
          className={`ml-1 min-h-8 shrink-0 rounded-full bg-white px-3 text-xs font-bold text-[#93370D] ring-1 ring-[#FEC84B] hover:bg-[#FEF0C7] disabled:opacity-50 ${focus}`}>Confirmar</button>}
        {!archived && <button type="button" aria-label={`Quitar ${text}`} data-remove-model={model.modelId} disabled={busy} onClick={() => remove(model.modelId, text)}
          className={`grid size-8 shrink-0 place-items-center rounded-full hover:bg-[#E9E5FF] disabled:opacity-50 ${focus}`}><X aria-hidden="true" className="size-4" /></button>}
      </li>; })}</ul>
      : <p className="text-sm text-[var(--vy-text-muted)]">Agrega otros modelos en los que sirve: {product.internalUse ? "aparecerá cuando los busques en Repuestos y en las órdenes de esos equipos." : "aparecerá cuando los busquen en Inventario, en Vender y en tu tienda."}</p>}
    {variant.compatibleModels.length > 0 && <p data-store-note className="text-xs text-[var(--vy-text-muted)]">{storeNote(variant.compatibleModels)}</p>}
    {!archived && (full ? <p data-models-full className="text-sm font-semibold text-[#93370D]">Máximo {MODELS_MAX} modelos por variante. Esta ya tiene {variant.compatibleModels.length}: quita uno para agregar otro.</p>
      : <AddModelField id={`add-model-${variant.id}`} existingIds={variant.compatibleModels.map(model => model.modelId)} disabled={busy} onPick={add} />)}
    {fullFailure && <p role="alert" data-models-full-failure className="text-sm font-semibold text-[#B42318]">{fullFailure.title}. {fullFailure.detail}</p>}
    {/* I-12: the refusal also next to the field, where the model was written (the ficha says it at the top too). */}
    {ownFailure && <p role="alert" data-own-model-failure className="text-sm font-semibold text-[#B42318]">{ownFailure.title}. {ownFailure.detail}</p>}
  </section>;
}

/** «Historial»: when each model was added or taken out (the history is kept, nothing is erased). */
function HistoryLink({ variantId }: { variantId: string }) {
  const [open, setOpen] = useState(false), [page, setPage] = useState(1);
  const [state, setState] = useState<{ key: string; items: CompatibilityHistoryItem[]; hasMore: boolean; error: string } | null>(null);
  const key = `${variantId}:${page}`;
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiRequest<unknown>(`/inventory/variants/${variantId}/compatibilities/history?page=${page}`).then(parseCompatibilityHistory).then(
      value => { if (live) setState({ key, items: value.items, hasMore: value.hasMore, error: "" }); },
      cause => { if (live) { const failure = inventoryFailure(cause); setState({ key, items: [], hasMore: false, error: `${failure.title}. ${failure.detail}` }); } });
    return () => { live = false; };
  }, [open, variantId, page, key]);
  const current = state?.key === key ? state : null;
  return <>
    <button type="button" data-compat-history aria-expanded={open} onClick={() => setOpen(value => !value)} className={`${ghost} min-h-9 text-sm font-medium text-[var(--vy-text-muted)]`}><History aria-hidden="true" className="size-4" />Historial</button>
    <Sheet open={open} onOpenChange={setOpen} title="Historial de «También sirve para»">
      <div className="space-y-3" data-compat-history-list>
        {!current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando historial…</p>}
        {current?.error && <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>}
        {current && !current.error && !current.items.length && <p className="text-sm text-[var(--vy-text-muted)]">Aún no hay cambios.</p>}
        {current && current.items.length > 0 && <ol className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)]">{current.items.map(item =>
          <li key={item.id} className="flex items-center justify-between gap-3 p-3 text-sm"><span className={`font-semibold ${item.action === "REMOVED" ? "text-[var(--vy-text-muted)]" : ""}`}>{historyText(item)}</span>
            <time className="shrink-0 text-xs text-[var(--vy-text-muted)]" dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })}</time></li>)}</ol>}
        {(page > 1 || current?.hasMore) && <div className="flex items-center gap-2">
          <button type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)} className={secondary}>Anteriores</button>
          <button type="button" disabled={!current?.hasMore} onClick={() => setPage(value => value + 1)} className={secondary}>Siguientes</button></div>}
      </div>
    </Sheet>
  </>;
}

/** «Agregar compatibilidad» to the chosen variants (up to 100): one idempotent operation. */
export function BulkCompatibilityDialog({ open, onOpenChange, variants, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; variants: Variant[]; onDone: (message: string) => void }) {
  const command = useInventoryCommand();
  const [picked, setPicked] = useState<PickedModel | null>(null);
  const tooMany = variants.length > COMPATIBILITY_MAX;
  const done = useRef(false);
  function save() {
    if (!picked || tooMany || done.current) return;
    void command.send({ action: "compatibilityBulkAdd", resourceId: "bulk", path: "/inventory/compatibilities", label: "Agregando modelo…",
      body: { itemIds: variants.map(variant => variant.id), model: picked.model } }, reply => { done.current = true; onDone(addedText(parseCompatibilityAdd(reply), picked.label)); });
  }
  const count = variants.length === 1 ? "1 variante" : `${variants.length} variantes`;
  return <Sheet open={open} onOpenChange={onOpenChange} title="Agregar compatibilidad" description={`Las ${count} elegidas también servirán para el modelo que agregues.`}>
    <div className="space-y-4" data-bulk-compatibility>
      {tooMany && <p role="alert" className="rounded-2xl bg-[#FEF3F2] p-3 text-sm font-semibold text-[#B42318]">{limitText(variants.length)}</p>}
      {picked ? <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3">
        <span className="text-sm">Modelo:</span><span data-picked-model className="rounded-full bg-[#F4F3FF] px-3 py-1 text-sm font-semibold text-[#5925DC]">{picked.label}</span>
        <button type="button" onClick={() => setPicked(null)} disabled={Boolean(command.busy)} className={`${ghost} ml-auto text-sm`}>Cambiar</button></div>
        : <AddModelField id="bulk-add-model" disabled={tooMany} onPick={setPicked} />}
      {command.failureView}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <button type="button" data-bulk-compatibility-save disabled={!picked || tooMany || Boolean(command.busy)} onClick={save} className={`${primary} w-full`}>
        {picked ? `Agregar ${picked.label} a ${count}` : "Elige un modelo"}</button>
    </div>
  </Sheet>;
}
