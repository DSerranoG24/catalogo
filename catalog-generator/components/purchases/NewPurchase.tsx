"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowRight, CheckCircle2, Package, Plus, ScanBarcode, Search, Smartphone, Trash2, Truck, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, focusRing as focus, panelSelect } from "@/components/expenses/Sheet";
import { Input, Textarea } from "@/components/ui/Input";
import { parseProductDetail, variantLabel } from "@/lib/inventory-v2-ui.mjs";
import { averageBase, bodyForTotal, bogotaToday, describePurchaseFailure, DUE_DATE_MAX, emptyUnit, failedItems, formatCop, formatDay, lastWith, minExpenseDate, needsPrice, PAYMENT_LABELS, PAYMENT_METHODS, PAYMENT_MODES,
  parsePurchaseDetail, parseSupplierList, parseSupplierPayables, parseSupplierReply, parseVariantSearch, parseVariantSuppliers, serverTotal, validatePurchase,
  type PurchaseFailure, type PurchaseForm, type PurchaseLine, type Supplier, type VariantHit } from "@/lib/purchases-ui.mjs";
import PurchasesHeader, { card, primaryButton, secondaryButton } from "./PurchasesHeader";
import { InactivePill, PurchaseNotice, SupplierFields, usePurchaseCommand } from "./shared";

const keyOf = () => crypto.randomUUID();
const emptyForm = (today: string, supplierId = ""): PurchaseForm => ({ supplierId, purchasedOn: today, freight: "", invoiceReference: "", note: "", mode: "CASH", paidAmount: "", dueDate: "", method: "CASH", methodNote: "", lines: [] });
const amount = (value: string | null) => value === null ? "" : BigInt(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/**
 * «Nueva compra» (F2c-3, docs/purchases-contract.md 6 and 16): supplier, date, the lines found as in Vender, freight, a summary that
 * repeats the server's arithmetic, and one idempotency key for the whole form: a double click, «Reintentar» after a cut or the confirm
 * after TOTAL_CHANGED reuse it, so the purchase is never registered twice. A new key only with «Hacer otra compra».
 */
export default function NewPurchase() {
  const params = useSearchParams();
  const [today] = useState(() => bogotaToday());
  const [form, setForm] = useState<PurchaseForm>(() => emptyForm(today));
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [shown, setShown] = useState<{ errors: string[]; lineErrors: Record<string, string[]> } | null>(null);
  const formKey = useRef(keyOf());
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PurchaseFailure | null>(null);
  const lastBody = useRef<Record<string, unknown> | null>(null);
  const [done, setDone] = useState<{ id: string; label: string; total: string; balance: string; supplier: { id: string; name: string } } | null>(null);
  const [note, setNote] = useState("");

  const checked = useMemo(() => validatePurchase(form, today), [form, today]);
  const covered = checked.split.favour > BigInt(0) && checked.split.paid === BigInt(0) && checked.split.credit === BigInt(0); // F2c-7: the credit in favour pays all of it
  const preview = checked.preview;
  const set = (patch: Partial<PurchaseForm>) => { setForm(current => ({ ...current, ...patch })); setShown(null); };
  const setLine = (key: string, patch: Partial<PurchaseLine>) => { setForm(current => ({ ...current, lines: current.lines.map(line => line.key === key ? { ...line, ...patch } : line) })); setShown(null); };
  const removeLine = (key: string) => { setForm(current => ({ ...current, lines: current.lines.filter(line => line.key !== key) })); setShown(null); };

  // A supplier or a variant chosen before (?proveedor=, ?producto=&variante=): from Proveedores and the ficha of the variant.
  const preset = useRef(false);
  useEffect(() => {
    if (preset.current) return; preset.current = true;
    const supplierId = params.get("proveedor"), productId = params.get("producto"), variantId = params.get("variante");
    if (supplierId) apiRequest<unknown>(`/suppliers/${supplierId}`).then(parseSupplierReply).then(found => { if (found.active) { setSupplier(found); setForm(current => ({ ...current, supplierId: found.id })); } }, () => undefined);
    if (productId && variantId) void addVariant({ productId, variantId });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [creditRead, setCreditRead] = useState(0);
  // F2c-7: what this supplier owes the owner, to pay with it. Without it (an older API, or a failure) the form is the one of always.
  useEffect(() => {
    if (!form.supplierId) return;
    let active = true;
    apiRequest<unknown>(`/suppliers/${form.supplierId}/payables`).then(parseSupplierPayables).then(account => { if (active) setForm(current => current.supplierId === account.supplier.id ? { ...current, credit: account.credit } : current); }, () => undefined);
    return () => { active = false; };
  }, [form.supplierId, done, creditRead]);

  const [adding, setAdding] = useState(false), [addError, setAddError] = useState("");
  /** Adds a variant: the same one again adds a unit (or a phone) to its line, as the server wants one line per variant. */
  async function addVariant(hit: Pick<VariantHit, "productId" | "variantId">) {
    const existing = form.lines.find(line => line.itemId === hit.variantId);
    if (existing) {
      if (existing.kind === "UNIT") setLine(existing.key, { units: [...existing.units, emptyUnit(keyOf())] });
      else setLine(existing.key, { quantity: String((Number(existing.quantity) || 0) + 1) });
      setNote(`«${existing.name}» ya estaba: se sumó una unidad a su línea.`);
      return;
    }
    setAdding(true); setAddError("");
    try {
      const { product } = parseProductDetail(await apiRequest<unknown>(`/inventory/products/${hit.productId}`));
      const variant = product.variants.find(row => row.id === hit.variantId);
      if (!variant) throw new Error("missing");
      if (product.kind === "SERVICE") { setAddError("Los servicios no se compran: no tienen existencias."); return; }
      const kind = product.kind === "UNIT" ? "UNIT" : "QUANTITY", key = keyOf();
      const line: PurchaseLine = { key, itemId: variant.id, productId: product.id, name: variantLabel(variant, product), sku: variant.sku, kind, part: product.internalUse === true,
        price: variant.price, cost: variant.cost, base: averageBase(variant, kind), quantity: "1", unitCost: "", newSalePrice: "", units: kind === "UNIT" ? [emptyUnit(keyOf())] : [], suppliers: null };
      setForm(current => current.lines.some(row => row.itemId === line.itemId) ? current : { ...current, lines: [...current.lines, line] }); setShown(null); setNote("");
      // «A quién le compro esto»: the last cost with each supplier; the one of this purchase's supplier fills the cost.
      apiRequest<unknown>(`/inventory/variants/${variant.id}/suppliers`).then(parseVariantSuppliers).then(reply => {
        setForm(current => ({ ...current, lines: current.lines.map(row => {
          if (row.key !== key) return row;
          const last = lastWith(reply.suppliers, current.supplierId);
          return { ...row, suppliers: reply.suppliers, unitCost: row.unitCost || (last ? amount(last.unitCost) : "") };
        }) }));
      }, () => setForm(current => ({ ...current, lines: current.lines.map(row => row.key === key ? { ...row, suppliers: [] } : row) })));
      requestAnimationFrame(() => document.getElementById(kind === "UNIT" ? `imei-${key}-0` : `cost-${key}`)?.focus());
    } catch { setAddError("No pudimos cargar ese producto. Búscalo de nuevo."); }
    finally { setAdding(false); }
  }

  function choose(next: Supplier | null) {
    setSupplier(next); setFailure(null);
    setForm(current => ({ ...current, supplierId: next?.id ?? "", credit: "0", useCredit: false, lines: current.lines.map(line => {
      // A cost still empty takes the last one with the new supplier.
      const last = next ? lastWith(line.suppliers, next.id) : null;
      return line.unitCost || !last ? line : { ...line, unitCost: amount(last.unitCost) };
    }) }));
    setShown(null);
  }

  async function send(body: Record<string, unknown>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setFailure(null); lastBody.current = body;
    try {
      const reply = parsePurchaseDetail(await apiRequest<unknown>("/purchases", { method: "POST", body: JSON.stringify({ operationId: formKey.current, requestId: keyOf(), ...body }) }));
      setDone({ id: reply.purchase.id, label: reply.purchase.label, total: reply.purchase.total, balance: reply.purchase.balance, supplier: reply.purchase.supplier });
      window.scrollTo({ top: 0 });
    } catch (cause) { setFailure(describePurchaseFailure(cause)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function register() {
    setShown({ errors: checked.errors, lineErrors: checked.lineErrors });
    if (checked.body) void send(checked.body);
    else requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-purchase-errors], [data-line-errors]")?.scrollIntoView({ block: "center" }));
  }
  function another() {
    formKey.current = keyOf(); lastBody.current = null;
    setForm(emptyForm(today, supplier?.active ? supplier.id : "")); setDone(null); setFailure(null); setShown(null); setNote("");
  }
  /** SUPPLIER_INACTIVE: reactivate it here (its current version first), then the owner registers again with the same key. */
  async function reactivate() {
    if (!form.supplierId || inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try {
      const current = parseSupplierReply(await apiRequest<unknown>(`/suppliers/${form.supplierId}`));
      const saved = current.active ? current : parseSupplierReply(await apiRequest<unknown>(`/suppliers/${current.id}/reactivate`, { method: "POST", body: JSON.stringify({ operationId: keyOf(), requestId: keyOf(), expectedVersion: current.version }) }));
      setSupplier(saved); setFailure(null); setNote(`«${saved.name}» está activo de nuevo. Revisa y registra la compra.`);
    } catch (cause) { setFailure(describePurchaseFailure(cause)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const marked = new Set(failedItems(failure));
  const lineErrors = shown?.lineErrors ?? {};
  const units = form.lines.reduce((sum, line) => sum + (line.kind === "UNIT" ? line.units.length : Number(line.quantity) || 0), 0);

  if (done) return <main className="vy-theme mx-auto w-full max-w-3xl space-y-6 px-5 pb-28 pt-6 sm:px-8 lg:pb-8 lg:pt-4">
    <PurchasesHeader current={null} title="Nueva compra" subtitle="Lo que entra a tu inventario y lo que te costó" />
    <section role="status" data-purchase-done={done.id} className={`${card} space-y-4 text-center`}>
      <CheckCircle2 aria-hidden="true" className="mx-auto size-12 text-[#067647]" />
      <h2 className="text-2xl font-bold">Compra {done.label} registrada</h2>
      <p className="text-[var(--vy-text-muted)]">Por {formatCop(done.total)}. El stock y el costo de cada producto ya se actualizaron.</p>
      {done.balance !== "0" && <p data-done-credit className="font-semibold text-[#B93815]">Quedas debiendo {formatCop(done.balance)} a {done.supplier.name}. <Link href={`/dashboard/compras/debo?proveedor=${done.supplier.id}`} className="underline">Ver lo que le debo</Link></p>}
      <div className="flex flex-wrap justify-center gap-3">
        <Link href={`/dashboard/compras?compra=${done.id}`} data-open-done className={secondaryButton}>Ver la compra</Link>
        <button type="button" data-another onClick={another} className={primaryButton}><Plus aria-hidden="true" className="size-5" />Hacer otra compra</button>
      </div>
    </section>
  </main>;

  return <main className="vy-theme mx-auto w-full max-w-6xl space-y-6 px-5 pb-28 pt-6 sm:px-8 lg:pb-8 lg:pt-4">
    <PurchasesHeader current={null} title="Nueva compra" subtitle="Lo que entra a tu inventario y lo que te costó" action={<Link href="/dashboard/compras" className={secondaryButton}>Volver a compras</Link>} />

    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start">
      <div className="min-w-0 space-y-6">
        <section aria-labelledby="purchase-who" className={`${card} space-y-4`}>
          <h2 id="purchase-who" className="flex items-center gap-3 text-lg font-semibold"><Truck aria-hidden="true" className="size-6 text-[#C2410C]" />Proveedor y fecha</h2>
          <SupplierPicker supplier={supplier} onChoose={choose} disabled={busy} />
          <label htmlFor="purchase-date" className="grid max-w-xs gap-1 text-sm font-medium">Fecha de la compra
            <Input id="purchase-date" type="date" min={minExpenseDate(today)} max={today} value={form.purchasedOn} onChange={e => set({ purchasedOn: e.target.value })} disabled={busy} /></label>
        </section>

        <section aria-labelledby="purchase-lines" className={`${card} space-y-4`}>
          <h2 id="purchase-lines" className="flex items-center gap-3 text-lg font-semibold"><Package aria-hidden="true" className="size-6 text-[var(--vy-blue-600)]" />Productos</h2>
          <VariantSearch onPick={hit => void addVariant(hit)} disabled={busy} adding={adding} />
          <p role="status" className="text-sm text-[var(--vy-blue-700)] empty:hidden">{note}</p>
          {addError && <p role="alert" className="text-sm text-[#B42318]">{addError}</p>}
          {!form.lines.length ? <p className="rounded-2xl bg-[var(--vy-surface-soft)] p-4 text-sm text-[var(--vy-text-muted)]">Busca por nombre, SKU o código de barras, o escanéalo. Si el producto no existe, créalo primero en <Link href="/dashboard/inventario" className="font-semibold text-[var(--vy-blue-600)] underline">Inventario</Link> con stock 0.</p>
            : <ul aria-label="Productos de la compra" className="space-y-3">{form.lines.map(line => <LineEditor key={line.key} line={line} supplierId={form.supplierId} supplierName={supplier?.name ?? null} busy={busy}
              preview={preview.lines.find(row => row.key === line.key) ?? null} errors={lineErrors[line.key] ?? []} warnings={checked.warnings[line.key] ?? []} marked={marked.has(line.itemId)}
              onChange={patch => setLine(line.key, patch)} onRemove={() => removeLine(line.key)} />)}</ul>}
        </section>

        <section aria-labelledby="purchase-more" className={`${card} space-y-4`}>
          <h2 id="purchase-more" className="text-lg font-semibold">Flete y pago</h2>
          <label htmlFor="purchase-freight" className="grid max-w-sm gap-1 text-sm font-medium">Flete (opcional)
            <AmountInput id="purchase-freight" value={form.freight} onChange={value => set({ freight: value })} placeholder="0" /></label>
          <p className="-mt-2 text-xs text-[var(--vy-text-muted)]">Se reparte entre los productos según su valor y entra en su costo.</p>
          <fieldset className="space-y-3" disabled={busy}>
            <legend className="text-sm font-medium">Forma de pago</legend>
            <div className="flex flex-wrap gap-2">{PAYMENT_MODES.map(mode => { const chosen = form.mode === mode.id; return <label key={mode.id} className={`flex min-h-11 w-full items-center gap-2 rounded-xl border px-4 py-2 font-semibold sm:w-auto ${chosen ? "border-[var(--vy-blue-600)] bg-[#EEF3FF]" : "border-[var(--vy-border)] bg-white"}`}>
              <input type="radio" name="payment-mode" value={mode.id} checked={chosen} onChange={() => { set({ mode: mode.id }); setFailure(null); }} className="size-4 shrink-0 accent-[var(--vy-blue-600)]" /><span>{mode.label} <span className="font-normal text-[var(--vy-text-muted)]">· {mode.detail}</span></span></label>; })}</div>
            {form.credit && form.credit !== "0" && <label data-use-credit className="flex min-h-11 items-center gap-3 rounded-xl bg-[#ECFDF3] px-4 py-2 text-sm font-semibold text-[#067647]">
              <input type="checkbox" checked={form.useCredit === true} onChange={e => { set({ useCredit: e.target.checked }); setFailure(null); }} className="size-5 shrink-0 accent-[#067647]" /><span className="min-w-0">Usar tu saldo a favor: {formatCop(form.credit)}<span className="block font-normal">Paga primero esa parte; la forma de pago es para lo que falte.</span></span></label>}
            {form.mode === "MIXED" && !covered && <label htmlFor="purchase-paid" className="grid max-w-sm gap-1 text-sm font-medium">¿Cuánto pagaste?
              <AmountInput id="purchase-paid" value={form.paidAmount} onChange={value => { set({ paidAmount: value }); setFailure(null); }} placeholder="0" /></label>}
            {form.mode === "MIXED" && form.paidAmount && checked.split.error && <p role="status" data-split-error className="text-sm text-[#B42318]">{checked.split.error}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              {form.mode !== "CREDIT" && !covered && <label htmlFor="purchase-method" className="grid gap-1 text-sm font-medium">Medio de pago
                <select id="purchase-method" value={form.method} onChange={e => set({ method: e.target.value as PurchaseForm["method"] })} className={panelSelect}>
                  {PAYMENT_METHODS.map(m => <option key={m} value={m}>{PAYMENT_LABELS[m]}</option>)}</select></label>}
              {form.mode !== "CREDIT" && !covered && form.method === "OTHER" && <label htmlFor="purchase-method-note" className="grid gap-1 text-sm font-medium">¿Qué medio de pago?
                <Input id="purchase-method-note" maxLength={80} value={form.methodNote} onChange={e => set({ methodNote: e.target.value })} /></label>}
              {form.mode !== "CASH" && !covered && <label htmlFor="purchase-due" className="grid gap-1 text-sm font-medium">Lo que debes vence el (opcional)
                <Input id="purchase-due" type="date" min={form.purchasedOn} max={DUE_DATE_MAX} value={form.dueDate} onChange={e => set({ dueDate: e.target.value })} /></label>}
            </div>
          </fieldset>
          <details className="rounded-xl border border-[var(--vy-border)] px-4 py-2">
            <summary className={`min-h-11 cursor-pointer content-center font-semibold ${focus}`}>Factura y nota (opcional)</summary>
            <div className="grid gap-3 py-3 sm:grid-cols-2">
              <label htmlFor="purchase-invoice" className="grid gap-1 text-sm font-medium">Número de factura del proveedor
                <Input id="purchase-invoice" maxLength={60} value={form.invoiceReference} onChange={e => set({ invoiceReference: e.target.value })} disabled={busy} /></label>
              <label htmlFor="purchase-note" className="grid gap-1 text-sm font-medium sm:col-span-2">Nota
                <Textarea id="purchase-note" maxLength={300} value={form.note} onChange={e => set({ note: e.target.value })} disabled={busy} /></label>
            </div>
          </details>
        </section>
      </div>

      <aside aria-labelledby="purchase-summary" className={`${card} space-y-4 lg:sticky lg:top-4`} data-purchase-summary>
        <h2 id="purchase-summary" className="text-lg font-semibold">Resumen</h2>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-[var(--vy-text-muted)]">Productos</dt><dd>{form.lines.length} {form.lines.length === 1 ? "línea" : "líneas"} · {units} {units === 1 ? "unidad" : "unidades"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-[var(--vy-text-muted)]">Subtotal</dt><dd data-summary-subtotal>{preview.subtotal === null ? "—" : formatCop(preview.subtotal)}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-[var(--vy-text-muted)]">Flete</dt><dd data-summary-freight>{preview.freight === null ? "—" : formatCop(preview.freight)}</dd></div>
          <div className="flex items-baseline justify-between gap-3 border-t border-[var(--vy-border)] pt-2"><dt className="font-semibold">Total</dt><dd className="text-2xl font-bold" data-summary-total>{preview.total === null ? "—" : formatCop(preview.total)}</dd></div>
          {checked.split.favour > BigInt(0) && <div className="flex justify-between gap-3 text-[#067647]"><dt>Con tu saldo a favor</dt><dd data-summary-favour>{formatCop(checked.split.favour)}</dd></div>}
          {(form.mode === "MIXED" || checked.split.favour > BigInt(0)) && checked.split.paid !== null && <div className="flex justify-between gap-3"><dt className="text-[var(--vy-text-muted)]">Pagas ahora</dt><dd data-summary-paid>{formatCop(checked.split.paid)}</dd></div>}
        </dl>
        {form.mode !== "CASH" && checked.split.credit !== null && checked.split.credit > BigInt(0) && <p data-summary-credit className="break-words rounded-xl bg-[#FFF6ED] px-3 py-2 font-semibold text-[#B93815]">Queda debiendo {formatCop(checked.split.credit)} a {supplier?.name ?? "este proveedor"}</p>}
        {preview.complete && <ul aria-label="Cómo queda el costo" className="space-y-2 border-t border-[var(--vy-border)] pt-3 text-sm" data-summary-costs>{preview.lines.map(row => {
          const line = form.lines.find(l => l.key === row.key)!;
          return <li key={row.key} className="space-y-0.5">
            <p className="break-words font-medium">{line.name}</p>
            <p className="text-[var(--vy-text-muted)]">{formatCop(row.landedUnit)} c/u con flete{row.share > BigInt(0) ? ` (flete ${formatCop(row.share)})` : ""}</p>
            <p className="flex flex-wrap items-center gap-1.5">Costo: <span>{row.costBefore === null ? "sin costo" : formatCop(row.costBefore)}</span><ArrowRight aria-label="queda en" className="size-3.5" /><span className="font-semibold text-[#067647]">{formatCop(row.costAfter)}</span></p>
          </li>;
        })}</ul>}
        {!preview.complete && form.lines.length > 0 && <p className="text-sm text-[var(--vy-text-muted)]">Completa la cantidad y el costo de cada producto para ver el total.</p>}
        <p className="text-xs text-[var(--vy-text-muted)]">Las cifras son una vista previa: el servidor las calcula de nuevo al registrar.</p>
        {shown && shown.errors.length > 0 && <ul role="alert" data-purchase-errors className="list-disc space-y-1 rounded-xl border border-[#efc2bd] bg-[#fdf0ee] p-4 pl-8 text-sm text-[#5e1f17]">{shown.errors.map(e => <li key={e}>{e}</li>)}</ul>}
        {shown && !shown.errors.length && Object.keys(shown.lineErrors).length > 0 && <p role="alert" data-purchase-errors className="rounded-xl border border-[#efc2bd] bg-[#fdf0ee] p-3 text-sm text-[#5e1f17]">Revisa los productos marcados.</p>}
        {failure && <PurchaseNotice failure={failure} busy={busy} confirmTotal={serverTotal(failure)}
          onRetry={() => { if (lastBody.current) void send(lastBody.current); }} onReload={() => { setFailure(null); setCreditRead(value => value + 1); }} onReactivate={() => void reactivate()}
          onConfirmTotal={() => { const total = serverTotal(failure); const body = total && checked.body ? bodyForTotal(checked.body, total) : null;
            if (body) void send(body); else setShown({ errors: ["Lo que pagaste ya no es menor que el total: corrígelo o elige «De contado»."], lineErrors: {} }); }} onDismiss={() => setFailure(null)}>
          {(failure.code === "TOTAL_CHANGED" || failure.code === "CREDIT_AMOUNT_MISMATCH") && serverTotal(failure) && <p className="text-sm">El servidor calcula <span className="font-semibold">{formatCop(serverTotal(failure)!)}</span>{preview.total !== null && preview.total.toString() !== serverTotal(failure) ? ` y aquí veías ${formatCop(preview.total)}` : ""}. Revisa los productos y confirma.</p>}
        </PurchaseNotice>}
        <button type="button" data-register-purchase onClick={register} disabled={busy} aria-busy={busy} className={`${primaryButton} w-full`}>{busy ? "Registrando compra…" : preview.total !== null ? `Registrar compra por ${formatCop(preview.total)}` : "Registrar compra"}</button>
        <p role="status" className="sr-only">{busy ? "Registrando compra…" : ""}</p>
      </aside>
    </div>
  </main>;
}

/** One product of the purchase: the cost now and the last one with this supplier, quantity or the IMEI of each phone, cost and, if it has none, the price. */
function LineEditor({ line, supplierId, supplierName, preview, errors, warnings, marked, busy, onChange, onRemove }: {
  line: PurchaseLine; supplierId: string; supplierName: string | null; preview: ReturnType<typeof validatePurchase>["preview"]["lines"][number] | null; errors: string[]; warnings: string[]; marked: boolean; busy: boolean;
  onChange: (patch: Partial<PurchaseLine>) => void; onRemove: () => void;
}) {
  const last = lastWith(line.suppliers, supplierId);
  const setUnit = (index: number, patch: Partial<PurchaseLine["units"][number]>) => onChange({ units: line.units.map((unit, i) => i === index ? { ...unit, ...patch } : unit) });
  const addUnit = () => { const key = keyOf(); onChange({ units: [...line.units, emptyUnit(key)] }); requestAnimationFrame(() => document.getElementById(`imei-${line.key}-${line.units.length}`)?.focus()); };
  return <li data-line={line.itemId} className={`space-y-3 rounded-2xl border p-4 ${errors.length || marked ? "border-[#F4C7C2] bg-[#FFFBFA]" : "border-[var(--vy-border)]"}`}>
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#E0EAFF)] text-[var(--vy-blue-600)]">{line.kind === "UNIT" ? <Smartphone className="size-5" /> : <Package className="size-5" />}</span>
      <div className="min-w-0 flex-1">
        <p className="break-words font-semibold">{line.name}</p>
        <p className="text-sm text-[var(--vy-text-muted)]">{line.sku}{line.part ? " · Repuesto" : ""}{line.kind === "UNIT" ? " · Con IMEI" : ""}</p>
        <p className="mt-1 text-sm" data-line-costs>Costo actual: <span className="font-semibold">{line.cost === null ? "sin costo" : formatCop(line.cost)}</span>
          {supplierId && <> · Último con {supplierName ?? "este proveedor"}: <span className="font-semibold" data-last-cost>{line.suppliers === null ? "…" : last ? `${formatCop(last.unitCost)} (${formatDay(last.purchasedOn)})` : "nunca le compraste"}</span></>}</p>
      </div>
      <button type="button" onClick={onRemove} disabled={busy} aria-label={`Quitar ${line.name} de la compra`} className={`grid size-11 shrink-0 place-items-center rounded-xl text-[#B42318] hover:bg-[#FEF3F2] ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      {line.kind === "QUANTITY" && <label htmlFor={`quantity-${line.key}`} className="grid gap-1 text-sm font-medium">Cantidad
        <Input id={`quantity-${line.key}`} inputMode="numeric" autoComplete="off" value={line.quantity} disabled={busy} onChange={e => onChange({ quantity: e.target.value })} /></label>}
      <label htmlFor={`cost-${line.key}`} className="grid gap-1 text-sm font-medium">Costo por unidad, sin flete
        <AmountInput id={`cost-${line.key}`} value={line.unitCost} onChange={value => onChange({ unitCost: value })} placeholder="0" /></label>
      {needsPrice(line) && <label htmlFor={`price-${line.key}`} className="grid gap-1 text-sm font-medium" data-needs-price>Precio de venta (no tiene)
        <AmountInput id={`price-${line.key}`} value={line.newSalePrice} onChange={value => onChange({ newSalePrice: value })} placeholder="0" /></label>}
    </div>
    {line.kind === "UNIT" && <fieldset className="space-y-2" disabled={busy}>
      <legend className="text-sm font-medium">IMEI de cada equipo ({line.units.length} {line.units.length === 1 ? "equipo" : "equipos"})</legend>
      {line.units.map((unit, index) => <div key={unit.key} className="flex items-center gap-2">
        <label htmlFor={`imei-${line.key}-${index}`} className="sr-only">IMEI del equipo {index + 1}</label>
        <Input id={`imei-${line.key}-${index}`} data-imei inputMode="numeric" autoComplete="off" maxLength={20} placeholder={`IMEI del equipo ${index + 1}`} value={unit.imei1}
          onChange={e => setUnit(index, { imei1: e.target.value })} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (index === line.units.length - 1 && unit.imei1.trim()) addUnit(); } }} />
        <button type="button" onClick={() => onChange({ units: line.units.filter((_, i) => i !== index) })} aria-label={`Quitar el equipo ${index + 1}`} className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-[var(--vy-surface-soft)] ${focus}`}><X aria-hidden="true" className="size-4" /></button>
      </div>)}
      <button type="button" data-add-unit onClick={addUnit} className={secondaryButton}><Plus aria-hidden="true" className="size-4" />Agregar equipo</button>
      <p className="text-xs text-[var(--vy-text-muted)]">Con el lector, escanea un IMEI y pulsa Enter: se abre el campo del siguiente.</p>
    </fieldset>}
    {preview && <p className="flex flex-wrap items-center gap-1.5 text-sm" data-line-preview>{formatCop(preview.landedUnit)} c/u con flete · Costo promedio: {preview.costBefore === null ? "sin costo" : formatCop(preview.costBefore)}
      <ArrowRight aria-label="queda en" className="size-3.5" /><span className="font-semibold text-[#067647]">{formatCop(preview.costAfter)}</span>
      {preview.units && preview.units.length > 1 && <span className="text-[var(--vy-text-muted)]">· cada equipo {formatCop(preview.units[0]!)}{preview.units.at(-1) !== preview.units[0] ? `, el último ${formatCop(preview.units.at(-1)!)}` : ""}</span>}</p>}
    {warnings.length > 0 && <ul className="space-y-1 text-sm text-[#7a4f0b]">{warnings.map(w => <li key={w}>{w}</li>)}</ul>}
    {errors.length > 0 && <ul role="alert" data-line-errors className="list-disc space-y-1 pl-5 text-sm text-[#B42318]">{errors.map(e => <li key={e}>{e}</li>)}</ul>}
    {marked && !errors.length && <p role="alert" className="text-sm text-[#B42318]">El servidor señaló este producto: revisa el aviso del resumen.</p>}
  </li>;
}

/** The supplier: search the active ones; if it does not exist, create it here without leaving the purchase. */
function SupplierPicker({ supplier, onChoose, disabled }: { supplier: Supplier | null; onChoose: (supplier: Supplier | null) => void; disabled: boolean }) {
  const [query, setQuery] = useState(""), [found, setFound] = useState<{ q: string; items: Supplier[] } | null>(null);
  const [creating, setCreating] = useState(false);
  const create = usePurchaseCommand();
  const q = query.trim();
  useEffect(() => {
    if (supplier) return;
    let active = true;
    const timer = setTimeout(() => {
      apiRequest<unknown>(`/suppliers?${new URLSearchParams({ status: "active", ...(q ? { q } : {}) })}`).then(parseSupplierList).then(page => { if (active) setFound({ q, items: page.items.slice(0, 8) }); }, () => { if (active) setFound({ q, items: [] }); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [q, supplier]);
  if (supplier) return <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface-soft)] px-4 py-3" data-chosen-supplier={supplier.id}>
    <Truck aria-hidden="true" className="size-5 text-[#C2410C]" />
    <p className="min-w-0 flex-1"><span className="break-words font-semibold">{supplier.name}</span>{supplier.phone && <span className="block text-sm text-[var(--vy-text-muted)]">{supplier.phone}</span>} {!supplier.active && <InactivePill />}</p>
    <button type="button" onClick={() => onChoose(null)} disabled={disabled} className={secondaryButton}>Cambiar</button>
  </div>;
  return <div className="space-y-2" data-supplier-picker>
    <label htmlFor="purchase-supplier-search" className="text-sm font-medium">¿A quién le compraste?</label>
    <div className="flex items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-4 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
      <Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
      <input id="purchase-supplier-search" type="search" autoComplete="off" maxLength={120} value={query} disabled={disabled} onChange={e => { setQuery(e.target.value); setCreating(false); }} placeholder="Buscar proveedor por nombre o teléfono"
        className="min-h-12 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" />
    </div>
    {!creating && <ul aria-label="Proveedores" className="divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)]">
      {found?.items.map(s => <li key={s.id}><button type="button" data-pick-supplier={s.id} onClick={() => onChoose(s)} disabled={disabled} className={`flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-[var(--vy-surface-soft)] ${focus}`}>
        <span className="break-words font-semibold">{s.name}</span><span className="text-sm text-[var(--vy-text-muted)]">{s.phone ?? ""}{s.lastPurchasedOn ? ` · última ${formatDay(s.lastPurchasedOn)}` : ""}</span></button></li>)}
      {found && !found.items.length && <li className="px-4 py-3 text-sm text-[var(--vy-text-muted)]">{found.q ? `No tienes un proveedor activo «${found.q}».` : "Aún no tienes proveedores."}</li>}
      <li><button type="button" data-create-supplier onClick={() => { create.clearFailure(); setCreating(true); }} disabled={disabled} className={`flex w-full items-center gap-2 px-4 py-3 text-left font-semibold text-[var(--vy-blue-600)] hover:bg-[var(--vy-surface-soft)] ${focus}`}>
        <Plus aria-hidden="true" className="size-4" />{q ? `Crear «${q}»` : "Crear un proveedor"}</button></li>
    </ul>}
    {creating && <div className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-4" data-inline-supplier>
      <p className="font-semibold">Nuevo proveedor</p>
      <SupplierFields idPrefix="inline-supplier" initial={{ name: q, phone: null, note: null }} busy={create.busy !== null} submitLabel="Crear y usar" onCancel={() => setCreating(false)}
        onSubmit={body => void create.run({ action: "createSupplier", resourceId: "new", path: "/suppliers", method: "POST", body, withRequestId: true, label: "Creando proveedor…" },
          reply => { setCreating(false); setQuery(""); onChoose(parseSupplierReply(reply)); })} />
      {create.failure && <PurchaseNotice failure={create.failure} busy={create.busy !== null} onRetry={() => void create.retry()} onDismiss={create.clearFailure}
        onUseExisting={() => { const other = create.failure?.details?.supplierId; if (typeof other !== "string") return; void apiRequest<unknown>(`/suppliers/${other}`).then(parseSupplierReply).then(found => { create.clearFailure(); setCreating(false); setQuery(""); onChoose(found); }, () => undefined); }} />}
    </div>}
  </div>;
}

/** The search of Vender (name, SKU, barcode), in Inventario and in Repuestos. Enter with an exact code (a reader) adds it at once. */
function VariantSearch({ onPick, disabled, adding }: { onPick: (hit: VariantHit) => void; disabled: boolean; adding: boolean }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ q: string; hits: VariantHit[]; exact: VariantHit | null; error: boolean } | null>(null);
  const q = query.trim();
  const look = async (text: string) => {
    const [products, parts] = await Promise.all([false, true].map(part => apiRequest<unknown>(`/inventory/search?${new URLSearchParams({ q: text, limit: "10", ...(part ? { section: "parts" } : {}) })}`)
      .then(value => parseVariantSearch(value, part), () => ({ hits: [], exact: null }))));
    return { q: text, hits: [...products.hits, ...parts.hits], exact: products.exact ?? parts.exact, error: false };
  };
  useEffect(() => {
    if (!q) return;
    let active = true;
    const timer = setTimeout(() => { look(q).then(found => { if (active) setResult(found); }, () => { if (active) setResult({ q, hits: [], exact: null, error: true }); }); }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [q]);
  const current = q && result?.q === q ? result : null;
  const pick = (hit: VariantHit) => { onPick(hit); setQuery(""); setResult(null); };
  async function enter() {
    if (!q) return;
    const found = current ?? await look(q);
    const hit = found.exact ?? (found.hits.length === 1 ? found.hits[0] : null);
    if (hit) pick(hit); else setResult(found);
  }
  return <div className="space-y-2">
    <div className="flex items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-4 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
      <Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
      <label htmlFor="purchase-search" className="sr-only">Buscar producto por nombre, SKU o código de barras, o escanear</label>
      <input id="purchase-search" type="search" value={query} maxLength={160} autoComplete="off" disabled={disabled} placeholder="Buscar por nombre, SKU o código de barras"
        onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void enter(); } }} className="min-h-12 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" />
      <ScanBarcode aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />
    </div>
    {adding && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Agregando el producto…</p>}
    {q && !current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Buscando…</p>}
    {current && <ul aria-label="Resultados" data-search-results className="max-h-80 divide-y divide-[var(--vy-border)] overflow-y-auto rounded-2xl border border-[var(--vy-border)]">
      {current.hits.map(hit => <li key={hit.variantId}><button type="button" data-pick-variant={hit.variantId} onClick={() => pick(hit)} disabled={disabled} className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[var(--vy-surface-soft)] ${focus}`}>
        {hit.kind === "UNIT" ? <Smartphone aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" /> : <Package aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />}
        <span className="min-w-0 flex-1"><span className="block break-words font-semibold">{hit.name || hit.productName}</span><span className="block text-sm text-[var(--vy-text-muted)]">{hit.sku}{hit.part ? " · Repuesto" : ""}{hit.price === null && !hit.part ? " · sin precio" : ""}</span></span>
        <Plus aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" /></button></li>)}
      {!current.hits.length && <li className="px-4 py-3 text-sm text-[var(--vy-text-muted)]">{current.error ? "No pudimos buscar. Intenta de nuevo." : `Nada coincide con «${current.q}». Créalo primero en Inventario.`}</li>}
    </ul>}
  </div>;
}
