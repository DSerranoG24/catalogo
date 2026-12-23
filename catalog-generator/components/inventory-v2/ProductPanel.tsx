"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Archive, Link2, Minus, Plus, RotateCcw, Smartphone, Tag, Trash2, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { isEnabled } from "@/lib/panel-navigation";
import { AmountInput, panelSelect, Sheet } from "@/components/expenses/Sheet";
import { amountText, formatPesos, parseAmountText } from "@/lib/pos-ui.mjs";
import { BUCKET_ACTIONS, CONDITIONS, KINDS, bucketAvailable, bucketsText, inventoryFailure, movementLines, parseMovements, parseProductDetail, stockTone, variantLabel, variantStoreText,
  type BucketAction, type Category, type Condition, type Movement, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { BucketActionDialog, BulkPriceDialog, QuickAdjustDialog, RemoveVariantDialog } from "./dialogs";
import { AlsoFits, BulkCompatibilityDialog } from "./compatibility";
import { QuickProductSheet } from "./quick";
import { GeneralPhotos, VariantPhotos } from "./photos";
import { Notice, Pill, Thumb, field, focus, ghost, label, primary, secondary, useInventoryCommand } from "./shared";
import { ConvertDialog, UnitsTab } from "./units";
import { MoveSection } from "./parts";
import { partEntryInput } from "@/lib/spare-parts-ui.mjs";
import { entryCostMove, entryInput } from "@/lib/entry-cost-ui.mjs";
import { OfferSection, OfferState, PauseNotice, StoreSwitch } from "./store";
import VariantSuppliers from "@/components/purchases/VariantSuppliers";
import { ReturnGoods } from "@/components/purchases/SupplierReturns";

// I-5b: a UNIT product shows «Equipos» where a QUANTITY one shows «Existencias» (same tab id: the link and the tests keep working).
const TAB_SETS = {
  SERVICE: [{ id: "variants", text: "Variantes" }, { id: "stock", text: "Existencias" }, { id: "card", text: "Ficha" }, { id: "movements", text: "Movimientos" }],
  QUANTITY: [{ id: "variants", text: "Variantes" }, { id: "stock", text: "Existencias" }, { id: "card", text: "Ficha" }, { id: "movements", text: "Movimientos" }],
  UNIT: [{ id: "variants", text: "Variantes" }, { id: "stock", text: "Equipos" }, { id: "card", text: "Ficha" }, { id: "movements", text: "Movimientos" }],
} as const;
type TabId = "variants" | "stock" | "card" | "movements";
const toneText = { ok: "text-[var(--vy-text)]", low: "text-[#B93815]", out: "text-[#B42318]" } as const;

/** History of one variant (published route GET /inventory/items/:id/movements), paginated by 24; `limit` shows only the latest. */
function MovementList({ itemId, revision, limit }: { itemId: string; revision: number; limit?: number }) {
  const [page, setPage] = useState(1);
  const key = `${itemId}:${page}:${revision}`;
  const [state, setState] = useState<{ key: string; total: number; rows: Movement[]; error: string } | null>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/inventory/items/${itemId}/movements?page=${page}`).then(parseMovements).then(
      value => { if (active) setState({ key, total: value.total, rows: value.movements, error: "" }); },
      cause => { if (active) { const failure = inventoryFailure(cause); setState({ key, total: 0, rows: [], error: `${failure.title}. ${failure.detail}` }); } });
    return () => { active = false; };
  }, [itemId, page, key]);
  const current = state?.key === key ? state : null;
  const lines = movementLines(current?.rows ?? []);
  const rows = limit ? lines.slice(0, limit) : lines;
  return <div className="space-y-2">
    {!current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando movimientos…</p>}
    {current?.error && <p role="alert" className="text-sm text-[#B42318]">{current.error}</p>}
    {current && !current.error && rows.length === 0 && <p className="text-sm text-[var(--vy-text-muted)]">Aún no hay movimientos.</p>}
    {rows.length > 0 && <ol data-movements className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)] bg-white">{rows.map(row =>
      <li key={row.id} className="flex items-start justify-between gap-3 p-3 text-sm">
        <span className="min-w-0"><span className="block font-semibold">{row.title}</span>
          <span className="block break-words text-[var(--vy-text-muted)]">{row.purchaseId && isEnabled("compras") ? <Link data-movement-purchase href={`/dashboard/compras?compra=${encodeURIComponent(row.purchaseId)}`} className="inline-flex min-h-11 items-center font-semibold text-[var(--vy-blue-700)] underline">{row.reason}</Link> : row.reason}{row.supplierName ? ` · ${row.supplierName}` : ""}</span>
          {row.cost && <span data-movement-cost className="block text-[var(--vy-text-muted)]">{row.cost}</span>}
          {row.loss && <span className="block font-semibold text-[#B42318]">Pérdida {formatPesos(row.loss)}</span>}
          {row.writeOffWithoutCost && <span className="block text-[var(--vy-text-muted)]">Baja sin costo</span>}
          <time className="block text-xs text-[var(--vy-text-muted)]" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" })}</time></span>
        <span className="shrink-0 text-right"><span className={`block font-bold ${row.sign === "in" ? "text-[#067647]" : row.sign === "out" ? "text-[#B42318]" : "text-[var(--vy-blue-700)]"}`}>{row.sign === "in" ? "+" : row.sign === "out" ? "−" : ""}{row.delta}</span>
          <span className="block text-xs text-[var(--vy-text-muted)]">{row.detail}</span></span>
      </li>)}</ol>}
    {!limit && current && current.total > 24 && <div className="flex items-center gap-2">
      <button type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)} className={secondary}>Anteriores</button>
      <span className="text-sm">Página {page}</span>
      <button type="button" disabled={page * 24 >= current.total} onClick={() => setPage(value => value + 1)} className={secondary}>Siguientes</button></div>}
  </div>;
}

/**
 * Ficha of one reference (I-3, design docs/diseno/inventario.png): tabs Variantes, Existencias, Ficha and Movimientos.
 * Side panel on desktop, bottom sheet on mobile. Every write goes through useSafeCommand.
 */
export default function ProductPanel({ productId, variantId, unitId = null, categories, onClose, onChanged, onMoved, inSheet = false, refreshKey = 0 }: {
  /** F4-3: it went to the other section: this list no longer has it. */ onMoved: (message: string) => void;
  productId: string; variantId: string | null; unitId?: string | null; categories: Category[]; onClose: () => void; onChanged: (message?: string) => void; inSheet?: boolean;
  /** C-5: the list changed this product (shown or hidden in the store): read it again, keeping the tab. */ refreshKey?: number;
}) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; product: Product | null; error: ReturnType<typeof inventoryFailure> | null } | null>(null);
  const [tab, setTab] = useState<TabId>(variantId || unitId ? "stock" : "variants");
  const [currentId, setCurrentId] = useState<string | null>(variantId);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  // I-8b: «Agregar variantes» opens the quick form with the values of a variant to copy; a key per opening starts it clean.
  const [adding, setAdding] = useState<number | null>(null), [errors, setErrors] = useState<string[]>([]);
  const [bulk, setBulk] = useState(false), [fits, setFits] = useState<number | null>(null);
  const [quick, setQuick] = useState<{ variant: Variant; direction: "IN" | "OUT"; nonce: number } | null>(null);
  const [bucket, setBucket] = useState<{ variant: Variant; action: BucketAction; nonce: number } | null>(null);
  const [movement, setMovement] = useState<{ type: string; quantity: string; reason: string; cost: string | null; price?: string }>({ type: "IN", quantity: "1", reason: "", cost: null });
  const [convert, setConvert] = useState<number | null>(null);
  // I-12: «Quitar variante», a key per opening.
  const [returning, setReturning] = useState<{ variant: Variant; nonce: number } | null>(null);
  const [removing, setRemoving] = useState<{ variant: Variant; nonce: number } | null>(null);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  const command = useInventoryCommand(reload);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let active = true;
    apiRequest<unknown>(`/inventory/products/${productId}`).then(parseProductDetail).then(
      value => { if (active) setState({ revision, product: value.product, error: null }); },
      cause => { if (active) setState(current => ({ revision, product: current?.product ?? null, error: inventoryFailure(cause) })); });
    return () => { active = false; };
  }, [productId, revision, refreshKey]);
  const product = state?.product ?? null;
  const variant = product?.variants.find(row => row.id === currentId) ?? product?.variants[0] ?? null;

  // Ficha forms, reset when the reference or the variant changes (key of the form).
  const changed = (text?: string) => { if (text) setMessage(text); reload(); onChanged(); };
  if (!product) return <section aria-label="Ficha del producto" className="space-y-3 p-1">
    {state?.error ? <Notice title={state.error.title} detail={state.error.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice>
      : <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando el producto…</p>}
    <button type="button" onClick={onClose} className={secondary}>Cerrar</button>
  </section>;

  const selected = product.variants.filter(row => checked.has(row.id));
  const archived = product.status === "ARCHIVED";
  const unitKind = product.kind === "UNIT";
  const service = product.kind === "SERVICE";
  // F4-3: a spare part: no price, offer nor store; its entries bring their cost (the last one is proposed).
  const part = Boolean(product.internalUse), partEntry = part && movement.type === "IN";
  // F2c-2b: any entry may bring its cost, which is averaged; optional in a product, which also needs a sale price to keep it.
  const entry = movement.type === "IN", entryCost = movement.cost ?? (part && variant?.cost ? amountText(variant.cost) : ""), needsPrice = !part && variant?.price === null;
  const costMove = entry && variant ? entryCostMove(variant, movement.quantity, entryCost, parseAmountText) : null;
  const TABS = unitKind ? TAB_SETS.UNIT : service ? TAB_SETS.SERVICE : TAB_SETS.QUANTITY;
  function onTabKey(event: KeyboardEvent, index: number) {
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = (next + TABS.length) % TABS.length;
    setTab(TABS[target]!.id); tabs.current[target]?.focus();
  }
  function saveMovement() {
    if (!variant) return;
    if (partEntry) {
      const input = partEntryInput({ quantity: movement.quantity, cost: entryCost, reason: movement.reason }, parseAmountText);
      setErrors(input.errors);
      if (input.body) void command.send({ action: "partEntry", resourceId: variant.id, path: `/inventory/variants/${variant.id}/part-entries`, label: "Guardando entrada…", body: input.body },
        () => { setMovement({ type: "IN", quantity: "1", reason: "", cost: null }); changed("Entrada registrada con su costo."); });
      return;
    }
    if (entry) {
      const input = entryInput({ quantity: movement.quantity, cost: entryCost, price: movement.price ?? "", reason: movement.reason }, needsPrice, parseAmountText);
      setErrors(input.errors);
      if (input.body) void command.send({ action: "movement", resourceId: variant.id, path: `/inventory/items/${variant.id}/movements`, keyField: "key", withRequestId: false, label: "Guardando movimiento…", body: input.body },
        () => { setMovement({ type: "IN", quantity: "1", reason: "", cost: null }); changed(input.body!.unitCost === undefined ? "Movimiento registrado." : "Entrada registrada con su costo."); });
      return;
    }
    const quantity = Number(movement.quantity);
    if (!/^\d{1,9}$/.test(movement.quantity.trim()) || (movement.type !== "ADJUSTMENT" && quantity < 1)) { setErrors([movement.type === "ADJUSTMENT" ? "Escribe el conteo final, 0 o más." : "Escribe una cantidad de 1 o más."]); return; }
    if (movement.reason.trim().length < 3) { setErrors(["El motivo es obligatorio (3 a 300 caracteres)."]); return; }
    setErrors([]);
    void command.send({ action: "movement", resourceId: variant.id, path: `/inventory/items/${variant.id}/movements`, keyField: "key", withRequestId: false, label: "Guardando movimiento…",
      body: { type: movement.type, quantity, reason: movement.reason.trim() } }, () => { setMovement({ type: movement.type, quantity: "1", reason: "", cost: null }); changed("Movimiento registrado."); });
  }

  return <section aria-labelledby="inventory-product-title" data-inventory-product={product.id} className="min-w-0 space-y-4">
    <div className="flex items-start gap-3">
      <Thumb url={variant?.imageUrl ?? product.primaryImage?.imageUrl ?? null} size="size-16" />
      <div className="min-w-0 flex-1 space-y-1">
        <h2 id="inventory-product-title" className="break-words text-xl font-bold">{product.name}</h2>
        <p className="flex flex-wrap gap-1.5"><Pill tone="muted">{part ? "Repuesto" : KINDS[product.kind]}</Pill>{product.category && <Pill tone="muted">{product.category.name}</Pill>}{archived && <Pill tone="out">Archivado</Pill>}</p>
        {variant && <p className="text-sm text-[var(--vy-text-muted)]">Garantía: {variant.warrantyDays ? `${variant.warrantyDays} días` : "sin garantía"}</p>}
      </div>
      {!inSheet && <button type="button" onClick={onClose} aria-label="Cerrar la ficha del producto" className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-[var(--vy-surface-soft)] ${focus}`}><X aria-hidden="true" className="size-5" /></button>}
    </div>
    <p role="status" data-panel-message className="text-sm font-semibold text-[#067647] empty:hidden">{message}</p>
    {state?.revision !== revision && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Actualizando…</p>}
    {command.failureView}
    {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}

    {!part && <StoreSwitch product={product} command={command} onSaved={changed} />}
    <div role="tablist" aria-label="Secciones del producto" className="grid grid-cols-4 gap-1 rounded-2xl bg-[var(--vy-surface-soft)] p-1">
      {TABS.map((item, index) => <button key={item.id} ref={element => { tabs.current[index] = element; }} type="button" role="tab" id={`tab-${item.id}`} aria-controls={`panel-${item.id}`} aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1}
        onClick={() => setTab(item.id)} onKeyDown={event => onTabKey(event, index)} className={`min-h-11 rounded-xl px-0.5 text-xs font-semibold sm:px-1 sm:text-sm ${tab === item.id ? "bg-white text-[var(--vy-text)] shadow-sm" : "text-[var(--vy-text-muted)]"} ${focus}`}>{item.text}</button>)}
    </div>

    {tab === "variants" && <div role="tabpanel" id="panel-variants" aria-labelledby="tab-variants" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">{product.variants.length} {product.variants.length === 1 ? "variante" : "variantes"}</h3>
        {!archived && <button type="button" data-add-variant onClick={() => setAdding(Date.now())} className={ghost}><Plus aria-hidden="true" className="size-4" />Agregar variantes</button>}
      </div>
      {adding !== null && <QuickProductSheet key={adding} open onOpenChange={value => { if (!value) setAdding(null); }} categories={categories} product={product} part={part}
        onDone={(_id, _kind, text) => { setAdding(null); changed(text); }} />}
      <table className="w-full text-sm" aria-label="Variantes"><thead><tr className="text-left text-xs uppercase tracking-wide text-[var(--vy-text-muted)]">
        <th className="w-10 py-2"><span className="sr-only">Seleccionar</span></th><th className="py-2 font-semibold">Diseño · código</th><th className="py-2 text-right font-semibold">{part ? "Costo" : "Precio / costo"}</th><th className="py-2 pl-3 text-right font-semibold">Stock</th></tr></thead>
        <tbody>{product.variants.map(row => <tr key={row.id} data-variant-row={row.id} aria-current={row.id === variant?.id ? "true" : undefined} className={`border-t border-[var(--vy-border)] ${row.id === variant?.id ? "bg-[#F5F8FF]" : ""}`}>
          <td className="py-2"><input type="checkbox" aria-label={`Seleccionar ${variantLabel(row, product)}`} checked={checked.has(row.id)} disabled={archived}
            onChange={event => setChecked(current => { const next = new Set(current); if (event.target.checked) next.add(row.id); else next.delete(row.id); return next; })} className="size-5" /></td>
          <td className="py-2 pr-2"><button type="button" onClick={() => setCurrentId(row.id)} className={`text-left ${focus}`}><span className="block font-semibold">{variantLabel(row, product)}</span><span className="block text-xs text-[var(--vy-text-muted)]">{row.sku}{row.condition !== "NEW" ? ` · ${CONDITIONS[row.condition]}` : ""}</span>
            {/* I-10: the models it also fits, at a glance before choosing variants for «Agregar compatibilidad». */}
            {row.compatibleModels.length > 0 && <span data-row-fits className="block text-xs font-semibold text-[#5925DC]">También: {row.compatibleModels.map(model => model.name).join(", ")}</span>}</button>
            {!part && (row.offer || (!service && variantStoreText(row))) && <span className="mt-1 flex flex-wrap gap-1">{row.offer && <OfferState offer={row.offer} short />}
              {!service && variantStoreText(row) && <span data-variant-store className="rounded-full border border-[#F9DBAF] bg-[#FFF6ED] px-2 py-0.5 text-xs font-semibold text-[#B93815]">{variantStoreText(row)}</span>}</span>}</td>
          {part ? <td className="py-2 text-right font-semibold">{row.cost ? formatPesos(row.cost) : "Sin costo"}</td> : <td className="py-2 text-right"><span className="block font-semibold">{row.currentPrice ? formatPesos(row.currentPrice) : "Sin precio"}</span>
            {row.offerApplied && row.price && <s className="block text-xs text-[var(--vy-text-muted)]"><span className="sr-only">Precio de lista </span>{formatPesos(row.price)}</s>}<span className="block text-xs text-[var(--vy-text-muted)]">{row.cost ? formatPesos(row.cost) : "—"}</span></td>}
          {service ? <td className="py-2 pl-3 text-right text-[var(--vy-text-muted)]">—</td> : <td className={`py-2 pl-3 text-right text-base font-bold ${toneText[stockTone(row)]}`}>{row.stock}</td>}</tr>)}</tbody></table>
      {selected.length > 0 && <div data-selection-bar className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#E8EFFE] p-3">
        <span className="flex items-center gap-2 font-semibold text-[var(--vy-blue-700)]"><Tag aria-hidden="true" className="size-5" />{selected.length} {selected.length === 1 ? "seleccionada" : "seleccionadas"}</span>
        <span className="flex flex-wrap gap-2">
          {/* I-10: one model to the chosen variants at once. */}
          <button type="button" data-open-bulk-compatibility onClick={() => setFits(Date.now())} className={`${secondary} min-h-11`}><Link2 aria-hidden="true" className="size-4" />Agregar compatibilidad</button>
          <button type="button" data-open-bulk onClick={() => setBulk(true)} className={`${primary} min-h-11`}>{part ? "Editar costo o mínimo" : "Editar precio, costo o mínimo"}</button></span>
      </div>}
      {/* I-12: the variants taken out with «Quitar variante» and archived: they stay in the history; «Reactivar» brings one back as it was. */}
      {product.archivedVariants && product.archivedVariants.length > 0 && <details data-archived-variants className="rounded-2xl border border-[var(--vy-border)] bg-white p-3 text-sm">
        <summary className={`cursor-pointer font-semibold ${focus}`}>Variantes quitadas ({product.archivedVariants.length})</summary>
        <p className="mt-2 text-[var(--vy-text-muted)]">Siguen en el historial de ventas y movimientos, pero no se venden ni aparecen en la tienda ni en las búsquedas.</p>
        <ul className="mt-2 divide-y divide-[var(--vy-border)]">{product.archivedVariants.map(row => <li key={row.id} data-archived-variant={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-0"><span className="block font-semibold">{variantLabel(row, product)}</span><span className="block text-xs text-[var(--vy-text-muted)]">{row.sku}</span>
            {row.stock + row.damagedStock + row.atSupplierStock > 0 && <span className="block text-xs font-semibold text-[#B93815]">Tiene {bucketsText(row)} (por una devolución o un regreso).</span>}</span>
          {!archived && <button type="button" data-reactivate={row.id} disabled={Boolean(command.busy)} aria-label={`Reactivar ${variantLabel(row, product)}`}
            onClick={() => void command.send({ action: "reactivateVariant", resourceId: row.id, path: `/inventory/variants/${row.id}/reactivate`, label: "Reactivando…", body: {} }, () => { setCurrentId(row.id); changed("Variante reactivada."); })}
            className={`${secondary} min-h-11`}><RotateCcw aria-hidden="true" className="size-4" />Reactivar</button>}
        </li>)}</ul>
      </details>}
      {fits !== null && <BulkCompatibilityDialog key={fits} open onOpenChange={value => { if (!value) setFits(null); }} variants={selected} onDone={text => { setFits(null); setChecked(new Set()); changed(text); }} />}
      {bulk && <BulkPriceDialog open onOpenChange={setBulk} product={product} variants={selected} onReload={reload} onDone={text => { setBulk(false); setChecked(new Set()); changed(text); }} />}
    </div>}

    {tab === "stock" && variant && unitKind && <div role="tabpanel" id="panel-stock" aria-labelledby="tab-stock" className="space-y-4">
      {product.variants.length > 1 && <label htmlFor="units-variant" className={label}>Variante<select id="units-variant" value={variant.id} onChange={e => setCurrentId(e.target.value)} className={panelSelect}>
        {product.variants.map(row => <option key={row.id} value={row.id}>{variantLabel(row, product)} · {row.sku}</option>)}</select></label>}
      <UnitsTab key={variant.id} product={product} variant={variant} focusUnitId={unitId} revision={revision} onChanged={changed} onReturnGoods={isEnabled("compras") ? () => setReturning({ variant, nonce: Date.now() }) : undefined} />
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Últimos movimientos</h3>
      <MovementList key={`m-${variant.id}`} itemId={variant.id} revision={revision} limit={5} />
    </div>}
    {tab === "stock" && variant && service && <div role="tabpanel" id="panel-stock" aria-labelledby="tab-stock" data-service-stock className="space-y-2 rounded-2xl bg-[var(--vy-surface-soft)] p-4 text-sm">
      <p className="font-semibold">Un servicio no lleva existencias.</p>
      <p className="text-[var(--vy-text-muted)]">No se agota ni registra entradas, salidas o ajustes. En Vender se cobra en cualquier cantidad y su precio de lista se puede cambiar en cada venta.</p>
    </div>}
    {tab === "stock" && variant && !unitKind && !service && <div role="tabpanel" id="panel-stock" aria-labelledby="tab-stock" className="space-y-4">
      {product.variants.length > 1 && <label htmlFor="stock-variant" className={label}>Variante<select id="stock-variant" value={variant.id} onChange={e => { setCurrentId(e.target.value); setMovement(current => ({ ...current, cost: null, price: undefined })); }} className={panelSelect}>
        {product.variants.map(row => <option key={row.id} value={row.id}>{variantLabel(row, product)} · {row.sku}</option>)}</select></label>}
      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#ECFDF3] p-4">
        <div><p data-stock-now className={`text-4xl font-bold ${toneText[stockTone(variant)]}`}>{variant.stock}</p><p className="text-sm text-[var(--vy-text-muted)]">Disponibles · mínimo {variant.minimumStock}</p></div>
        <div className="flex gap-2">
          <button type="button" data-quick="OUT" aria-label={`Restar una unidad de ${variant.name}`} disabled={variant.stock <= 0} onClick={() => setQuick({ variant, direction: "OUT", nonce: Date.now() })} className={`${secondary} size-12 p-0`}><Minus aria-hidden="true" className="size-5" /></button>
          <button type="button" data-quick="IN" aria-label={`Sumar una unidad a ${variant.name}`} onClick={() => setQuick({ variant, direction: "IN", nonce: Date.now() })} className={`${secondary} size-12 p-0`}><Plus aria-hidden="true" className="size-5" /></button>
        </div>
      </div>
      <section aria-labelledby="buckets-title" data-buckets className="space-y-3">
        <h3 id="buckets-title" className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Existencias por estado</h3>
        <div className="grid grid-cols-3 gap-2">
          {([["Disponibles", variant.stock, "bg-[#ECFDF3] text-[#067647]"], ["Averiados", variant.damagedStock, "bg-[#FEF3F2] text-[#B42318]"], ["En proveedor", variant.atSupplierStock, "bg-[#F4F3FF] text-[#5925DC]"]] as const)
            .map(([name, value, tone]) => <div key={name} data-bucket={name} className={`min-w-0 rounded-2xl p-3 ${tone}`}><p className="text-2xl font-bold">{value}</p><p className="break-words text-xs font-semibold sm:text-sm">{name}</p></div>)}
        </div>
        {product.kind === "QUANTITY" && !archived && <div className="grid grid-cols-2 gap-2">
          {(Object.keys(BUCKET_ACTIONS) as BucketAction[]).map(action => <button key={action} type="button" data-bucket-open={action} disabled={bucketAvailable(variant, action) < 1}
            onClick={() => setBucket({ variant, action, nonce: Date.now() })} className={`${secondary} min-h-11 text-sm ${action === "WRITE_OFF" || action === "SUPPLIER_WRITE_OFF" || action === "DAMAGE" ? "text-[#B42318]" : ""}`}>{BUCKET_ACTIONS[action].label}</button>)}
          {/* F2c-7: what is at the supplier and does not come back. */}
          {isEnabled("compras") && <button type="button" data-return-goods-open disabled={variant.atSupplierStock < 1} onClick={() => setReturning({ variant, nonce: Date.now() })} className={`${secondary} col-span-2 min-h-11 text-sm`}>Devolver al proveedor (crédito o reembolso)</button>}
        </div>}
      </section>
      <form data-movement-form onSubmit={event => { event.preventDefault(); saveMovement(); }} className="grid gap-3 sm:grid-cols-2">
        <label htmlFor="movement-type" className={label}>Tipo<select id="movement-type" value={movement.type} onChange={e => setMovement(current => ({ ...current, type: e.target.value }))} className={panelSelect}>
          <option value="IN">Entrada</option><option value="OUT">Salida</option><option value="ADJUSTMENT">Ajuste (conteo)</option></select></label>
        <label htmlFor="movement-quantity" className={label}>{movement.type === "ADJUSTMENT" ? "Existencia contada" : "Cantidad"}<input id="movement-quantity" inputMode="numeric" maxLength={9} value={movement.quantity} onChange={e => setMovement(current => ({ ...current, quantity: e.target.value }))} className={field} /></label>
        {entry && <label htmlFor="movement-cost" className={`${label} sm:col-span-2`}>Costo de cada uno{part ? "" : " (opcional)"}<AmountInput id="movement-cost" value={entryCost} onChange={value => setMovement(current => ({ ...current, cost: value }))} placeholder={part ? "95.000" : "9.500"} />
          <span className="text-sm font-normal text-[var(--vy-text-muted)]">{part ? "Se promedia con lo que ya tienes. Las órdenes donde ya lo usaste conservan el que tenían." : "Con costo, se promedia con lo que ya tienes. Vacío, el costo no cambia."}</span></label>}
        {entry && needsPrice && entryCost.trim() !== "" && <label htmlFor="movement-price" className={`${label} sm:col-span-2`}>Precio de venta<AmountInput id="movement-price" value={movement.price ?? ""} onChange={value => setMovement(current => ({ ...current, price: value }))} placeholder="20.000" />
          <span className="text-sm font-normal text-[var(--vy-text-muted)]">Este producto no tiene precio: el costo se guarda junto con él.</span></label>}
        {costMove && <p data-cost-move role="status" className="rounded-2xl bg-[var(--vy-surface-soft)] p-3 text-sm font-semibold sm:col-span-2">Costo: {costMove.before === null ? "sin costo" : formatPesos(costMove.before)} → {formatPesos(costMove.after)}</p>}
        <label htmlFor="movement-reason" className={`${label} sm:col-span-2`}>Motivo (obligatorio)<input id="movement-reason" maxLength={300} value={movement.reason} onChange={e => setMovement(current => ({ ...current, reason: e.target.value }))} placeholder="Compra al proveedor" className={field} /></label>
        {movement.type === "ADJUSTMENT" && <p className="text-sm text-[var(--vy-text-muted)] sm:col-span-2">El ajuste reemplaza las existencias por la cantidad contada.</p>}
        {errors.length > 0 && <ul role="alert" className="text-sm text-[#B42318] sm:col-span-2">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
        <button type="submit" data-submit-movement disabled={Boolean(command.busy)} className={`${primary} sm:col-span-2`}>Registrar {movement.type === "IN" ? "entrada" : movement.type === "OUT" ? "salida" : "ajuste"}</button>
      </form>
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Últimos movimientos</h3>
      <MovementList key={variant.id} itemId={variant.id} revision={revision} limit={5} />
    </div>}

    {tab === "card" && variant && <div role="tabpanel" id="panel-card" aria-labelledby="tab-card" className="space-y-5">
      <ReferenceForm key={`${product.id}:${product.version}`} product={product} categories={categories} command={command} onSaved={changed} />
      <GeneralPhotos product={product} command={command} onSaved={changed} />
      {product.variants.length > 1 && <label htmlFor="card-variant" className={label}>Variante<select id="card-variant" value={variant.id} onChange={e => setCurrentId(e.target.value)} className={panelSelect}>
        {product.variants.map(row => <option key={row.id} value={row.id}>{variantLabel(row, product)} · {row.sku}</option>)}</select></label>}
      {/* Keyed by what each form edits: saving the offer does not clear an unsaved change of the variant, nor the other way round. */}
      <VariantForm key={`${variant.id}:${variant.dataVersion}:${variant.price}:${variant.cost}`} product={product} variant={variant} command={command} onSaved={changed} />
      {/* F2c-3: «A quién le compro esto», from the purchases. Not for a service, which is not bought. */}
      {!service && !archived && <VariantSuppliers key={`suppliers-${variant.id}`} productId={product.id} variantId={variant.id} revision={revision} />}
      {product.store && !part && <OfferSection key={`offer-${variant.id}:${variant.offer ? `${variant.offer.price}:${variant.offer.startsOn}:${variant.offer.endsOn}` : ""}`} product={product} variant={variant} command={command} onSaved={changed} />}
      <VariantPhotos key={`photos-${variant.id}`} product={product} variant={variant} command={command} onSaved={changed} />
      {/* I-10: «También sirve para», per variant (the old section with statuses and «pendiente» was retired). */}
      <AlsoFits key={`fits-${variant.id}`} product={product} variant={variant} command={command} onSaved={changed} />
      {/* I-12: one button for the owner's rule; the dialog says what will happen before confirming. Not with an API before I-12 (no archivedVariants). */}
      {!archived && product.archivedVariants !== null && <button type="button" data-remove-variant onClick={() => setRemoving({ variant, nonce: Date.now() })} aria-label={`Quitar variante ${variantLabel(variant, product)}`}
        className={`${secondary} w-full text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" />Quitar variante</button>}
      {/* I-5b: a product by quantity can become one by unit (phones with their IMEI). */}
      {!archived && product.kind === "QUANTITY" && !part && <button type="button" data-open-convert onClick={() => setConvert(Date.now())} className={`${secondary} w-full`}><Smartphone aria-hidden="true" className="size-4" />Convertir a por unidad (IMEI)</button>}
      {/* F4-3: «Pasar a Repuestos» and back. Not with an API before it. */}
      {!archived && product.kind === "QUANTITY" && product.internalUse !== null && <MoveSection key={`move-${product.version}`} product={product} onReload={reload} onMoved={onMoved} />}
      {!archived && <button type="button" data-archive onClick={() => void command.send({ action: "archive", resourceId: product.id, path: `/inventory/products/${product.id}/archive`, label: "Archivando…", body: { expectedVersion: product.version } }, () => changed(part ? "Repuesto archivado." : "Producto archivado."))}
        className={`${secondary} w-full text-[#B42318]`}><Archive aria-hidden="true" className="size-4" />Archivar {part ? "repuesto" : "producto"}</button>}
      {command.failure?.code === "PRODUCT_HAS_STOCK" && <p className="text-sm text-[#7A271A]">Tiene {String((command.failure.details as { stock?: number })?.stock ?? "")} unidades en existencia.</p>}
    </div>}

    {tab === "movements" && variant && <div role="tabpanel" id="panel-movements" aria-labelledby="tab-movements" className="space-y-3">
      {product.variants.length > 1 && <label htmlFor="history-variant" className={label}>Variante<select id="history-variant" value={variant.id} onChange={e => setCurrentId(e.target.value)} className={panelSelect}>
        {product.variants.map(row => <option key={row.id} value={row.id}>{variantLabel(row, product)} · {row.sku}</option>)}</select></label>}
      <MovementList key={variant.id} itemId={variant.id} revision={revision} />
    </div>}

    {/* C-1: «Publicar en la tienda» is hidden because it never worked (docs/catalog-diagnosis.md, 4.2 and 4.3). C-7 brings the new one. */}
    {bucket && <BucketActionDialog key={`${bucket.variant.id}:${bucket.action}:${bucket.nonce}`} variant={bucket.variant} action={bucket.action} onClose={() => setBucket(null)} onDone={text => { setBucket(null); changed(text); }} />}
    {returning && <Sheet key={returning.nonce} open onOpenChange={value => { if (!value) setReturning(null); }} title={returning.variant.name} description={`${returning.variant.units?.atSupplier ?? returning.variant.atSupplierStock} donde el proveedor`}>
      <ReturnGoods itemId={returning.variant.id} onDone={text => { setReturning(null); changed(text); }} /></Sheet>}
    {convert !== null && <ConvertDialog key={convert} product={product} onClose={() => setConvert(null)} onDone={text => { setConvert(null); setTab("stock"); changed(text); }} />}
    {removing && <RemoveVariantDialog key={`${removing.variant.id}:${removing.nonce}`} product={product} variant={removing.variant} onClose={() => setRemoving(null)}
      onDone={text => { setRemoving(null); setCurrentId(null); changed(text); }} />}
    {quick && <QuickAdjustDialog key={`${quick.variant.id}:${quick.direction}:${quick.nonce}`} variant={quick.variant} direction={quick.direction} onClose={() => setQuick(null)} onDone={text => { setQuick(null); changed(text); }} />}
  </section>;
}

type Command = ReturnType<typeof useInventoryCommand>;
function ReferenceForm({ product, categories, command, onSaved }: { product: Product; categories: Category[]; command: Command; onSaved: (text: string) => void }) {
  const [name, setName] = useState(product.name), [categoryId, setCategoryId] = useState(product.category?.id ?? ""), [brand, setBrand] = useState(product.brand ?? ""), [description, setDescription] = useState(product.description ?? "");
  const body: Record<string, unknown> = {};
  if (name.trim() !== product.name) body.name = name.trim();
  if ((categoryId || null) !== (product.category?.id ?? null)) body.categoryId = categoryId || null;
  if ((brand.trim() || null) !== product.brand) body.brand = brand.trim() || null;
  if ((description.trim() || null) !== product.description) body.description = description.trim() || null;
  const archived = product.status === "ARCHIVED";
  return <form data-reference-form onSubmit={event => { event.preventDefault(); if (!Object.keys(body).length || !name.trim()) return;
    void command.send({ action: "productUpdate", resourceId: product.id, path: `/inventory/products/${product.id}`, method: "PATCH", label: "Guardando producto…", body: { expectedVersion: product.version, ...body } }, () => onSaved("Producto guardado.")); }}
    className="space-y-3"><fieldset disabled={archived} className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Producto</legend>
    <label htmlFor="card-name" className={`${label} sm:col-span-2`}>Nombre<input id="card-name" maxLength={160} value={name} onChange={e => setName(e.target.value)} className={field} /></label>
    <label htmlFor="card-category" className={label}>Categoría<select id="card-category" value={categoryId} onChange={e => setCategoryId(e.target.value)} className={panelSelect}><option value="">Sin categoría</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
    <label htmlFor="card-brand" className={label}>Marca<input id="card-brand" maxLength={80} value={brand} onChange={e => setBrand(e.target.value)} className={field} /></label>
    <label htmlFor="card-description" className={`${label} sm:col-span-2`}>Descripción<textarea id="card-description" rows={3} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} className={`${field} py-2`} /></label>
    <button type="submit" data-save-reference disabled={Boolean(command.busy) || !Object.keys(body).length || !name.trim()} className={`${primary} sm:col-span-2`}>Guardar producto</button>
  </fieldset></form>;
}
function VariantForm({ product, variant, command, onSaved }: { product: Product; variant: Variant; command: Command; onSaved: (text: string) => void }) {
  const part = Boolean(product.internalUse);
  const [sku, setSku] = useState(variant.sku), [barcode, setBarcode] = useState(variant.barcode ?? ""), [condition, setCondition] = useState<Condition>(variant.condition);
  const [warranty, setWarranty] = useState(String(variant.warrantyDays)), [minimum, setMinimum] = useState(String(variant.minimumStock));
  const [attrName, setAttrName] = useState(variant.attributes[0]?.name ?? "Diseño"), [attrValue, setAttrValue] = useState(variant.attributes[0]?.value ?? "");
  const [price, setPrice] = useState(variant.price ? amountText(variant.price) : ""), [cost, setCost] = useState(variant.cost ? amountText(variant.cost) : ""), [errors, setErrors] = useState<string[]>([]);
  function save() {
    const problems: string[] = [], body: Record<string, unknown> = {};
    if (!sku.trim()) problems.push("Escribe el SKU.");
    if (barcode.trim() && !/^[!-~]{1,64}$/.test(barcode.trim())) problems.push("El código de barras va sin espacios, hasta 64 caracteres.");
    if (!/^\d{1,4}$/.test(warranty.trim()) || Number(warranty) > 3650) problems.push("La garantía va de 0 a 3650 días.");
    if (!/^\d{1,9}$/.test(minimum.trim())) problems.push("El mínimo es un número entero, 0 o más.");
    if (attrValue.trim() && !attrName.trim()) problems.push("Escribe el nombre del atributo.");
    const priceValue = price.trim() ? parseAmountText(price) : null, costValue = cost.trim() ? parseAmountText(cost) : null;
    // F4-3: a part has no price here: the cost goes with the one it had before being a part, or with 0.
    if (part && cost.trim() && costValue === null) problems.push("Escribe el costo en pesos.");
    if (!part && price.trim() && priceValue === null) problems.push("Escribe el precio en pesos.");
    if (!part && cost.trim() && (costValue === null || priceValue === null)) problems.push("El costo necesita un precio de venta.");
    setErrors(problems);
    if (problems.length) return;
    if (sku.trim().toUpperCase() !== variant.sku) body.sku = sku.trim();
    if ((barcode.trim() || null) !== variant.barcode) body.barcode = barcode.trim() || null;
    if (condition !== variant.condition) body.condition = condition;
    if (Number(warranty) !== variant.warrantyDays) body.warrantyDays = Number(warranty);
    if (Number(minimum) !== variant.minimumStock) body.minimumStock = Number(minimum);
    const attributes = attrValue.trim() ? [{ name: attrName.trim(), value: attrValue.trim() }, ...variant.attributes.slice(1)] : [];
    if (JSON.stringify(attributes) !== JSON.stringify(variant.attributes)) body.attributes = attributes;
    const nextPrice = part ? variant.price ?? (costValue === null ? null : "0") : priceValue?.toString() ?? null, nextCost = costValue?.toString() ?? null;
    if (nextPrice !== null && (nextPrice !== variant.price || nextCost !== variant.cost)) body.terms = { expectedVersion: variant.termsVersion, price: nextPrice, cost: nextCost };
    if (!Object.keys(body).length) { setErrors(["No hay cambios que guardar."]); return; }
    void command.send({ action: "variantUpdate", resourceId: variant.id, path: `/inventory/variants/${variant.id}`, method: "PATCH", label: "Guardando variante…", body: { expectedDataVersion: variant.dataVersion, ...body } }, () => onSaved("Variante guardada."));
  }
  return <form data-variant-card onSubmit={event => { event.preventDefault(); save(); }} className="space-y-3">
    <fieldset disabled={product.status === "ARCHIVED"} className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Variante · {variantLabel(variant, product)}</legend>
      <label htmlFor="card-attr-name" className={label}>Atributo<input id="card-attr-name" maxLength={40} value={attrName} onChange={e => setAttrName(e.target.value)} className={field} /></label>
      <label htmlFor="card-attr-value" className={label}>Valor<input id="card-attr-value" maxLength={80} value={attrValue} onChange={e => setAttrValue(e.target.value)} className={field} /></label>
      <label htmlFor="card-sku" className={label}>SKU<input id="card-sku" maxLength={80} value={sku} onChange={e => setSku(e.target.value)} className={field} /></label>
      <label htmlFor="card-barcode" className={label}>Código de barras<input id="card-barcode" maxLength={64} value={barcode} onChange={e => setBarcode(e.target.value)} className={field} /></label>
      {!part && <label htmlFor="card-price" className={label}>Precio de venta<AmountInput id="card-price" value={price} onChange={setPrice} placeholder="0" /></label>}
      <label htmlFor="card-cost" className={label}>Costo<AmountInput id="card-cost" value={cost} onChange={setCost} placeholder="0" /></label>
      {!part && <PauseNotice variant={variant} nextPrice={parseAmountText(price)?.toString() ?? null} className="sm:col-span-2" />}
      <label htmlFor="card-condition" className={label}>Condición<select id="card-condition" value={condition} onChange={e => setCondition(e.target.value as Condition)} className={panelSelect}>{Object.entries(CONDITIONS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
      <label htmlFor="card-warranty" className={label}>Garantía (días)<input id="card-warranty" inputMode="numeric" maxLength={4} value={warranty} onChange={e => setWarranty(e.target.value)} className={field} /></label>
      <label htmlFor="card-minimum" className={label}>Stock mínimo<input id="card-minimum" inputMode="numeric" maxLength={9} value={minimum} onChange={e => setMinimum(e.target.value)} className={field} /></label>
      {errors.length > 0 && <ul role="alert" className="text-sm text-[#B42318] sm:col-span-2">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      <button type="submit" data-save-variant disabled={Boolean(command.busy)} className={`${primary} sm:col-span-2`}>Guardar variante</button>
    </fieldset></form>;
}
