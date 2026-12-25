"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Archive, MessageCircle, Package, PackagePlus, Plus, Search, ShieldAlert, Smartphone } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, Sheet } from "@/components/expenses/Sheet";
import { field, focus, ghost, label, secondary } from "@/components/inventory-v2/shared";
import { BelowCostNotice, ListPrice, OfferTag } from "@/components/sell/PriceCut";
import { formatDay } from "@/lib/fiado-ui.mjs";
import { amountText, formatPesos } from "@/lib/pos-ui.mjs";
import { belowCost, cutText, DISCOUNT_REASONS, parseFinalPrice } from "@/lib/price-cut-ui.mjs";
import { amountField, amountInput, atColleague, dateOnly, dayInput, deviceName, inWarranty, parseOrder, parseOrders, parseProductOptions, parseStockOptions, productBody, serviceFailure, statusLabel, stockBody, toDecide, todayInput,
  type Colleague, type Errors, type ProductOption, type ServiceOrder, type ServiceProduct, type ServiceRow, type Signer, type StockOptions } from "@/lib/service-ui.mjs";
import { hint, legend, Problem, useServiceCommand } from "./fields";
import { choice, Decisions, decisionsBody, FormSheet, Reason, useOrderCommand, type Chosen, type FormProps } from "./OrderForms";
import { MessageBox } from "./ReceiptSheet";

// F4-6 (docs/service-contract.md, 22): products of the inventory, a colleague, warranties, reminders and devices that nobody picks up.
export type ExtraMode = "product" | "colleague" | "colleague-return" | "abandon" | "stock" | { returnsProduct: ServiceProduct } | { charged: Colleague };
type Props = FormProps;
const card = "space-y-3 rounded-2xl border border-[var(--vy-border)] p-4";
const Head = ({ title, children }: { title: string; children?: ReactNode }) => <div className="flex flex-wrap items-center justify-between gap-x-2"><h3 className={legend}>{title}</h3>{children}</div>;
const times = (quantity: number) => quantity > 1 ? `${quantity} × ` : "";
const days = (n: number) => `${n} ${n === 1 ? "día" : "días"}`;

export function ExtraForm({ mode, ...props }: Props & { mode: ExtraMode }) {
  if (typeof mode === "object") return "returnsProduct" in mode ? <ReturnProduct {...props} product={mode.returnsProduct} /> : <ColleagueCost {...props} row={mode.charged} />;
  switch (mode) {
    case "product": return <ProductForm {...props} />;
    case "colleague": return <ColleagueForm {...props} />;
    case "colleague-return": return <ColleagueReturn {...props} />;
    case "abandon": return <AbandonForm {...props} />;
    case "stock": return <StockForm {...props} />;
  }
}

/** A search that writes its reply only if it is still the last one. `null`: searching. */
function useSearch<T>(path: string, parse: (value: unknown) => T, wait: number) {
  const [reply, setReply] = useState<{ path: string; value: T | null; error: string } | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => apiRequest<unknown>(path).then(parse).then(value => { if (live) setReply({ path, value, error: "" }); }, cause => { if (live) { const failure = serviceFailure(cause); setReply({ path, value: null, error: `${failure.title}. ${failure.detail}` }); } }), wait);
    return () => { live = false; clearTimeout(timer); };
  }, [path, parse, wait]);
  return reply?.path === path ? reply : null;
}
const SearchBox = ({ id, value, text, onChange }: { id: string; value: string; text: string; onChange: (value: string) => void }) => <label htmlFor={id} className="flex min-h-12 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25"><Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" /><span className="sr-only">{text}</span>
  <input id={id} value={value} maxLength={160} autoComplete="off" placeholder={text} onChange={event => onChange(event.target.value)} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} className="min-h-11 w-full min-w-0 bg-transparent outline-none" /></label>;
const optionClass = (on: boolean) => `flex w-full items-center gap-3 rounded-2xl border p-3 text-left text-sm disabled:opacity-60 ${on ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] bg-white"} ${focus}`;

// ---- Products ----

/** What the order takes from the inventory: a gift or something that is charged. The ones that came back stay crossed out. */
export function ProductsSection({ order, open, onMode }: { order: ServiceOrder; open: boolean; onMode: (mode: ExtraMode) => void }) {
  if (!order.charges || (!open && !order.products.length)) return null;
  return <section className={card} data-service-products><Head title="Productos" />
    {order.products.length ? <ul className="space-y-2">{order.products.map(row => { const back = row.status === "RETURNED";
      return <li key={row.id} data-order-product={row.status} className="flex items-start justify-between gap-3"><span className={`min-w-0 break-words ${back ? "text-[var(--vy-text-muted)]" : ""}`}><span className={back ? "line-through" : ""}>{times(row.quantity)}{row.name}</span>
        {back ? <span className="block text-xs">Volvió al stock{row.returnReason ? `: ${row.returnReason}` : ""}</span> : <span className="block text-xs text-[var(--vy-text-muted)]">{row.billing === "INCLUDED" ? "Incluido: no lo paga el cliente" : row.listPrice !== row.unitPrice && row.listPrice && row.unitPrice ? cutText(row.listPrice, row.unitPrice) : row.quantity > 1 && row.unitPrice ? `${formatPesos(row.unitPrice)} cada uno` : "Se cobra al entregar"}{row.discountReason ? `. ${row.discountReason}` : ""}{row.status === "KEPT" ? " · Se quedó con el equipo" : ""}</span>}</span>
        <span className="shrink-0 text-right font-semibold">{back ? null : row.billing === "INCLUDED" ? <span className="rounded-lg bg-[#E2F6EA] px-2 py-1 text-xs font-bold text-[#067647]">Incluido</span> : formatPesos(row.total ?? "0")}{row.status === "ADDED" && open && <button type="button" data-product-return={row.id} onClick={() => onMode({ returnsProduct: row })} className={`${ghost} ml-1 min-h-9`}>Quitar</button>}</span></li>; })}</ul>
      : <p className={hint}>Un vidrio, un forro o un cargador que se lleva con el equipo.</p>}
    {open && <button type="button" data-open-product onClick={() => onMode("product")} className={secondary}><Plus aria-hidden="true" className="size-5" />Agregar producto</button>}</section>;
}

function ProductForm(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), warranty = order.type === "WARRANTY", [query, setQuery] = useState(""), [option, setOption] = useState<ProductOption | null>(null), [quantity, setQuantity] = useState("1"), [billing, setBilling] = useState<"INCLUDED" | "CHARGED" | null>(warranty ? "INCLUDED" : null);
  const [finalText, setFinalText] = useState(""), [code, setCode] = useState<string | null>(null), [other, setOther] = useState(""), [errors, setErrors] = useState<string[]>([]);
  const q = query.trim(), reply = useSearch(`/service-orders/${order.id}/product-options?q=${encodeURIComponent(q)}`, parseProductOptions, q ? 250 : 0), products = reply?.value?.products ?? [];
  const price = option?.currentPrice && option.currentPrice !== "0" ? option.currentPrice : null, final = price ? parseFinalPrice(finalText, price, option!.offerApplied).price : undefined, cut = Boolean(price && final && BigInt(final) < BigInt(price));
  const pick = (value: ProductOption) => { command.clearFailure(); setOption(value); setErrors([]); setFinalText(amountText(value.currentPrice ?? "0")); setCode(null); setOther(""); };
  function submit() {
    const built = productBody({ option, quantity, billing: billing!, finalText, code, other });
    setErrors(built.errors); if (built.body) save("products", built.body, billing === "INCLUDED" ? "Producto incluido en la orden." : "Producto agregado: se cobra al entregar.");
  }
  const units = /^\d{1,4}$/.test(quantity) ? BigInt(quantity) : BigInt(0);
  return <FormSheet title="Agregar producto" description="Sale de las existencias ahora. Los repuestos tienen su propio botón." action={!option ? "Elige un producto" : !billing ? "Elige si lo paga" : "Agregar a la orden"} disabled={!option || !billing} command={command} onClose={props.onClose} onSubmit={submit}>
    <SearchBox id="product-q" value={query} text="Buscar en el inventario" onChange={value => { setQuery(value); setOption(null); setErrors([]); }} />
    {!reply && <p role="status" className={hint}>Buscando…</p>}{reply?.error && <p role="alert" className="text-sm text-[#B42318]">{reply.error}</p>}
    {reply?.value && !products.length && <p data-product-empty className="rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-5 text-center text-sm text-[var(--vy-text-muted)]">{q ? "Ningún producto coincide." : "Ningún producto dice que sirve para este equipo. Búscalo por su nombre."}</p>}
    {products.length > 0 && <ul aria-label="Productos" className="max-h-64 space-y-2 overflow-y-auto p-1">{products.map(row => { const unit = row.kind === "UNIT";
      return <li key={row.itemId}><button type="button" data-product-option={row.itemId} aria-pressed={option?.itemId === row.itemId} disabled={unit || row.stock < 1} onClick={() => pick(row)} className={optionClass(option?.itemId === row.itemId)}>
        {unit ? <Smartphone aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" /> : <Package aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" />}<span className="min-w-0 flex-1"><span className="block break-words font-semibold">{row.name}</span><span className="block text-xs text-[var(--vy-text-muted)]">{unit ? "Tiene IMEI: véndelo en Vender" : row.stock < 1 ? "Sin existencias" : `Quedan ${row.stock}`}{!unit && row.fitsDevice ? " · Sirve para este equipo" : ""}</span></span>
        <span className="shrink-0 text-right font-semibold">{!row.currentPrice || row.currentPrice === "0" ? <span className="text-xs text-[var(--vy-text-muted)]">Sin precio</span> : <><span className="block">{formatPesos(row.currentPrice)}</span>{row.offerApplied && <span className="flex flex-wrap items-center justify-end gap-1"><ListPrice listPrice={row.listPrice} price={row.currentPrice} /><OfferTag /></span>}</>}</span></button></li>; })}</ul>}
    {option && <div data-product-chosen className="space-y-4 border-t border-[var(--vy-border)] pt-4"><p className="break-words font-semibold">{option.name}</p>
      <label htmlFor="product-quantity" className={`${label} max-w-40`}>Cantidad<input id="product-quantity" inputMode="numeric" maxLength={4} value={quantity} onChange={event => { setQuantity(event.target.value); setErrors([]); }} className={field} /></label>
      {warranty ? <p className={hint}>Es una garantía: va incluido y su costo queda en la orden.</p> : <fieldset className="space-y-2"><legend className="text-sm font-medium">¿Lo paga el cliente?</legend><div className="grid grid-cols-2 gap-2">{([["INCLUDED", "Incluido"], ["CHARGED", "Cobrar"]] as const).map(([value, text]) => <button key={value} type="button" data-billing={value} aria-pressed={billing === value} onClick={() => { setBilling(value); setErrors([]); }} className={choice(billing === value)}>{text}</button>)}</div>
        {billing && <p className={hint}>{billing === "INCLUDED" ? "Es un regalo: el informe lo nombra como incluido, sin precio, y su costo se resta de tu ganancia." : "Se suma a lo que paga el cliente y sale como otra línea de la venta al entregar."}</p>}</fieldset>}
      {billing === "CHARGED" && (price ? <div className="space-y-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3"><label htmlFor="product-final" className="block text-sm font-medium">Precio final (cada uno)</label><div className="max-w-48"><AmountInput id="product-final" value={finalText} placeholder={amountText(price)} onChange={value => { setFinalText(value); setErrors([]); }} /></div>
        <p className="text-xs text-[var(--vy-text-muted)]">{option.offerApplied ? "Precio de oferta" : "Precio de lista"} {formatPesos(price)}. Puedes bajarlo, no subirlo.</p>
        {cut && <><p data-cut-preview className="text-xs font-semibold">{cutText(price, final!)}</p>{belowCost(final!, option.unitCost) && <BelowCostNotice unitCost={option.unitCost!} preview />}
          <fieldset className="space-y-2"><legend className="text-xs font-semibold">Motivo de la rebaja <span className="font-normal text-[var(--vy-text-muted)]">(obligatorio)</span></legend><div className="flex flex-wrap gap-1.5">{DISCOUNT_REASONS.map(reason => <button key={reason.code} type="button" data-reason-chip={reason.code} aria-pressed={code === reason.code} onClick={() => { setCode(reason.code); setErrors([]); }} className={`${choice(code === reason.code)} !text-xs`}>{reason.label}</button>)}</div>
            {code === "OTHER" && <label htmlFor="product-other" className={label}>Escribe el motivo<input id="product-other" maxLength={200} value={other} autoComplete="off" onChange={event => { setOther(event.target.value); setErrors([]); }} className={field} /></label>}</fieldset></>}
        {final && units > BigInt(0) && <p data-product-total className="flex justify-between gap-3 border-t border-[var(--vy-border)] pt-2 text-sm font-bold"><span>Se suma a la orden</span><span>{formatPesos(BigInt(final) * units)}</span></p>}</div>
        : <p className="text-sm font-medium text-[#B93815]">Ese producto no tiene precio de venta. Ponle uno en Inventario, o agrégalo como incluido.</p>)}</div>}
    {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm font-medium text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}</FormSheet>;
}
function ReturnProduct({ product, ...props }: Props & { product: ServiceProduct }) {
  const { command, save } = useOrderCommand(props), [reason, setReason] = useState("No se lo lleva"), [error, setError] = useState("");
  return <FormSheet title="Quitar el producto" description={`${times(product.quantity)}${product.name} vuelve a las existencias${product.billing === "CHARGED" ? " y deja de cobrarse" : ""}.`} action="Devolver al stock" command={command} onClose={props.onClose} onSubmit={() => { if (reason.trim().length < 3) setError("Escribe por qué vuelve."); else save(`products/${product.id}/return`, { reason: reason.trim() }, "El producto volvió a las existencias."); }}>
    <Reason value={reason} error={error} onChange={setReason} text="Motivo" /></FormSheet>;
}

// ---- Colleague ----

export function ColleagueSection({ order, open, onMode }: { order: ServiceOrder; open: boolean; onMode: (mode: ExtraMode) => void }) {
  if (!order.colleague.length) return null;
  return <section className={card} data-service-colleague><Head title="Donde un colega"><span className="rounded-md bg-[var(--vy-surface-soft)] px-2 py-0.5 text-xs font-semibold text-[#4A5A7D]">Solo lo ves tú</span></Head>
    <ul className="space-y-3">{order.colleague.map(row => <li key={row.id} data-colleague={row.returnedAt ? "back" : "away"} className="flex items-start justify-between gap-3"><span className="min-w-0 break-words"><strong>{row.name ?? "Un colega"}</strong><span className="block text-xs text-[var(--vy-text-muted)]">Se envió el {row.sentAt ? dateOnly(row.sentAt) : "—"}{row.returnedAt ? ` · volvió el ${dateOnly(row.returnedAt)}` : ""}</span>{row.note && <span className="block text-xs">{row.note}</span>}</span>
      <span className="shrink-0 text-right">{!row.returnedAt ? <span className="font-semibold text-[#B93815]">Allá</span> : row.amount === null ? <span className="text-xs font-semibold text-[#B93815]">Falta lo que cobró</span> : <span className="font-semibold">{row.amount === "0" ? "No cobró" : `− ${formatPesos(row.amount)}`}</span>}
        {row.returnedAt && open && <button type="button" data-colleague-cost={row.id} onClick={() => onMode({ charged: row })} className={`${ghost} ml-1 min-h-9`}>{row.amount === null ? "Anotar" : "Corregir"}</button>}</span></li>)}</ul></section>;
}
const DayField = ({ id, text, value, min, onChange }: { id: string; text: string; value: string; min?: string; onChange: (value: string) => void }) => <label htmlFor={id} className={`${label} max-w-56`}>{text}<input id={id} type="date" value={value} min={min} max={todayInput()} onChange={event => onChange(event.target.value)} className={field} /></label>;

function ColleagueForm(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), [name, setName] = useState(""), [day, setDay] = useState(() => todayInput()), [note, setNote] = useState(""), [error, setError] = useState("");
  return <FormSheet title="Enviar a un colega" description="El equipo sigue siendo tu responsabilidad: la orden no avanza hasta que registres su regreso." action="Enviar" command={command} onClose={props.onClose} onSubmit={() => { if (name.trim().length < 2) { setError("Escribe a quién se lo llevas."); return; } const sentAt = dayInput(day); save("colleague", { name: name.trim(), ...(note.trim() ? { note: note.trim() } : {}), ...(sentAt ? { sentAt } : {}) }, `El equipo quedó donde ${name.trim()}.`); }}>
    <label htmlFor="colleague-name" className={label}>¿A quién?<input id="colleague-name" maxLength={120} value={name} autoComplete="off" aria-invalid={error ? true : undefined} aria-describedby={error ? "colleague-name-error" : undefined} placeholder="Ej.: Julián, el de las placas" onChange={event => { setName(event.target.value); setError(""); }} className={field} /><Problem id="colleague-name-error" text={error} /></label>
    <DayField id="colleague-day" text="¿Cuándo?" value={day} min={todayInput(new Date(order.createdAt))} onChange={setDay} />
    <label htmlFor="colleague-note" className={label}>Nota (opcional)<input id="colleague-note" maxLength={300} value={note} autoComplete="off" placeholder="Ej.: va sin batería; me avisa el viernes" onChange={event => setNote(event.target.value)} className={field} /></label></FormSheet>;
}
const RESULTS = [["READY", "Volvió reparado", "La orden pasa a «Listo»."], ["IN_REPAIR", "Sigo yo con la reparación", "La orden vuelve a «En reparación»."], ["NOT_REPAIRABLE", "No tiene arreglo", "Solo se cobra el diagnóstico. Después márcala como lista para devolverlo."]] as const;
function ColleagueReturn(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), row = atColleague(order), [result, setResult] = useState<string | null>(null), [amount, setAmount] = useState(""), [day, setDay] = useState(() => todayInput()), [reason, setReason] = useState(""), [error, setError] = useState("");
  function submit() {
    const value = amountInput(amount), returnedAt = dayInput(day);
    if (value === undefined) { setError("Escribe el valor solo con números."); return; }
    if (reason.trim() && reason.trim().length < 3) { setError("Escribe un poco más en la nota, o déjala vacía."); return; }
    save("colleague/return", { result, amount: value, ...(returnedAt ? { returnedAt } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }, result === "READY" ? "El equipo volvió y está listo." : result === "IN_REPAIR" ? "El equipo volvió a reparación." : "El equipo volvió sin arreglo.");
  }
  return <FormSheet title="Registrar el regreso" description={`Lo tiene ${row?.name ?? "un colega"}${row?.sentAt ? ` desde el ${dateOnly(row.sentAt)}` : ""}.`} action="Guardar regreso" command={command} disabled={!result} onClose={props.onClose} onSubmit={submit}>
    <fieldset className="space-y-2"><legend className="text-sm font-medium">¿Cómo volvió?</legend><div className="grid gap-2">{RESULTS.map(([value, text, detail]) => <button key={value} type="button" data-colleague-result={value} aria-pressed={result === value} onClick={() => setResult(value)} className={`${choice(result === value)} py-2 text-left`}>{text}<span className="block text-xs font-normal text-[var(--vy-text-muted)]">{detail}</span></button>)}</div></fieldset>
    <div className={label}><label htmlFor="colleague-amount">¿Cuánto te cobró? (opcional)</label><AmountInput id="colleague-amount" value={amount} onChange={value => { setAmount(value); setError(""); }} placeholder="Sin anotar" /><span className={hint}>Es un costo tuyo: el cliente no lo ve. Escribe 0 si no cobró; si todavía no sabes, déjalo vacío y lo anotas después.</span></div>
    <DayField id="colleague-back" text="¿Cuándo volvió?" value={day} min={row?.sentAt ? todayInput(new Date(row.sentAt)) : undefined} onChange={setDay} />
    <Reason value={reason} onChange={value => { setReason(value); setError(""); }} text="Nota para el historial (opcional)" /><Problem id="colleague-back-error" text={error} /></FormSheet>;
}
function ColleagueCost({ row, ...props }: Props & { row: Colleague }) {
  const { command, save } = useOrderCommand(props), [amount, setAmount] = useState(() => amountField(row.amount)), [reason, setReason] = useState(""), [errors, setErrors] = useState<Errors>({}), fixes = row.amount !== null, value = amountInput(amount);
  function submit() {
    const found: Errors = {}; if (!value) found.amount = "Escribe el valor solo con números. Si no cobró, escribe 0."; if (fixes && reason.trim().length < 3) found.reason = "Escribe por qué cambia.";
    setErrors(found); if (!Object.keys(found).length) save(`colleague/${row.id}/cost`, { amount: value, ...(reason.trim() ? { reason: reason.trim() } : {}) }, "Costo del colega guardado.");
  }
  return <FormSheet title={fixes ? "Corregir lo que cobró" : "Lo que cobró el colega"} description={row.name ?? undefined} action="Guardar" command={command} disabled={value === row.amount} onClose={props.onClose} onSubmit={submit}>
    <div className={label}><label htmlFor="colleague-amount">Cobró</label><AmountInput id="colleague-amount" value={amount} onChange={setAmount} placeholder="Sin anotar" /><Problem id="colleague-amount-error" text={errors.amount} /></div>{fixes && <Reason value={reason} error={errors.reason} onChange={setReason} text="¿Por qué cambia?" />}</FormSheet>;
}

// ---- Warranty ----

/** Where a warranty comes from, and the ones a repair delivered has had. */
export function WarrantySection({ order, onOpen }: { order: ServiceOrder; onOpen: () => void }) {
  const { origin, claim, followUps } = order, delivered = Boolean(order.charges) && order.status === "DELIVERED" && order.outcome === "REPAIRED" && !claim, link = `font-semibold text-[var(--vy-blue-600)] underline underline-offset-2 ${focus}`;
  if (!origin && !claim && !delivered && !followUps.length) return null;
  return <section className={card} data-service-warranty-section><Head title="Garantía" />
    {origin && <p data-warranty-origin>Es la garantía de la reparación <Link href={`/dashboard/servicio?orden=${origin.orderId}`} className={link}>{origin.code}</Link>{origin.warrantyEndsOn ? `, que tenía garantía hasta el ${formatDay(origin.warrantyEndsOn)}` : ""}.</p>}
    {claim && <p data-warranty-claim={claim.status}>Es la garantía de <strong>{claim.product}</strong>. <Link href={`/dashboard/ventas/historial?venta=${claim.saleId}`} className={link}>Ver la venta y el reclamo</Link></p>}
    {order.outOfWarranty && <p className="rounded-xl bg-[#FFF6ED] p-3 text-[#7A2E0E]"><strong>Recibida fuera de plazo:</strong> {order.outOfWarrantyReason}</p>}
    {followUps.length > 0 && <ul className="space-y-1">{followUps.map(row => <li key={row.id}><Link href={`/dashboard/servicio?orden=${row.id}`} className={link}>{row.code}</Link> · {statusLabel(row.status)}</li>)}</ul>}
    {delivered && !followUps.some(row => row.open) && <><p className={hint}>{inWarranty(order.warranty.endsOn) ? "Si el equipo vuelve a fallar, recíbelo aquí: no se cobra nada." : "Ya no está en garantía. Puedes recibirlo igual, con un motivo."}</p><button type="button" data-open-warranty onClick={onOpen} className={secondary}><ShieldAlert aria-hidden="true" className="size-5" />Recibir por garantía</button></>}</section>;
}

// ---- Devices that nobody picks up ----

/** How long it has been ready, and what is left before it can be left as abandoned; after that, where it went. */
export function WaitingSection({ order, onMode }: { order: ServiceOrder; onMode: (mode: ExtraMode) => void }) {
  if (order.status === "ABANDONED") return <section className={card} data-service-abandoned={order.stock ? "stocked" : "pending"}><Head title="Equipo abandonado" /><p>El cliente no lo recogió en {days(order.abandonDays)}. La orden queda en el historial.</p>
    {order.stock ? <p data-stock-name>Está en tu inventario como <Link href={`/dashboard/inventario?producto=${order.stock.productId}${order.stock.unitId ? `&equipo=${order.stock.unitId}` : ""}`} className={`font-semibold text-[var(--vy-blue-600)] underline underline-offset-2 ${focus}`}>{order.stock.name}</Link>.</p>
      : order.charges && <button type="button" data-open-stock onClick={() => onMode("stock")} className={secondary}><PackagePlus aria-hidden="true" className="size-5" />Pasar a inventario</button>}</section>;
  const { waiting } = order;
  if (order.status !== "READY" || !waiting || (!waiting.daysReady && !waiting.lastReminderAt && !order.toAbandon)) return null;
  return <section data-service-waiting={order.toAbandon ? "late" : waiting.toRemind ? "remind" : "waiting"} className={`space-y-2 rounded-2xl p-4 ${order.toAbandon ? "bg-[#FEE4E2] text-[#7A271A]" : "bg-[#FFF6ED] text-[#7A2E0E]"}`}>
    <p className="font-semibold">Listo hace {days(waiting.daysReady)}. {waiting.daysLeft > 0 ? `${waiting.daysLeft === 1 ? "Queda" : "Quedan"} ${days(waiting.daysLeft)} para poder dejarlo como abandonado.` : `Ya pasaron los ${days(order.abandonDays)} para recogerlo.`}</p>
    <p>{waiting.lastReminderAt ? `Último recordatorio: ${dateOnly(waiting.lastReminderAt)}.` : "No le has enviado recordatorios."}</p>
    {order.nextStatuses.includes("ABANDONED") && <button type="button" data-open-abandon onClick={() => onMode("abandon")} className={`${secondary} !text-[#B42318]`}><Archive aria-hidden="true" className="size-5" />Dejar como abandonado</button>}</section>;
}
function AbandonForm(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), rows = toDecide(order, true), [chosen, setChosen] = useState<Chosen>({}), [sure, setSure] = useState(false);
  return <FormSheet title="Dejar como abandonado" description={`${order.customer?.name ?? "El cliente"} no recogió el equipo en ${days(order.abandonDays)}. La orden termina y no se puede volver a abrir.`} action="Dejar como abandonado" danger command={command} disabled={!sure || rows.some(row => !chosen[row.id])} onClose={props.onClose} onSubmit={() => save("abandon", decisionsBody(rows, chosen), "La orden quedó como abandonada.")}>
    <ul className="list-disc space-y-1 pl-5 text-sm"><li>No se cobra nada, y lo que costó la orden queda como costo tuyo.</li>{order.hasUnlockCode && <li>La contraseña guardada se borra.</li>}{order.advances && order.advances.total !== "0" && <li>Los anticipos ({formatPesos(order.advances.total)}) quedan como saldo a favor del cliente.</li>}<li>Después puedes pasar el equipo a tu inventario.</li></ul>
    <Decisions rows={rows} chosen={chosen} text="¿Qué pasa con cada producto?" onChange={setChosen} />
    <label className="flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" data-abandon-sure checked={sure} onChange={event => setSure(event.target.checked)} className="size-5" />Ya le avisé al cliente y no vino</label></FormSheet>;
}

/** «Pasar a inventario»: the same phone that was sold comes back, or it enters as used with a cost of 0, or one more by quantity or for parts. */
function StockForm(props: Props) {
  const { order } = props, { command, save } = useOrderCommand(props), [mode, setMode] = useState<"UNIT" | "QUANTITY">(order.device.imei ? "UNIT" : "QUANTITY"), [imei, setImei] = useState(""), [query, setQuery] = useState(""), [item, setItem] = useState<StockOptions["items"][number] | null>(null), [fresh, setFresh] = useState(true);
  const [name, setName] = useState(() => [deviceName(order.device) || order.product, order.device.color].filter(Boolean).join(" ")), [price, setPrice] = useState(""), [forParts, setForParts] = useState(false), [errors, setErrors] = useState<Errors>({});
  const needsImei = !order.device.imei, typed = imei.replace(/[\s-]/g, ""), q = fresh ? "" : query.trim();
  const reply = useSearch(`/service-orders/${order.id}/stock-options?kind=${mode}&q=${encodeURIComponent(q)}${needsImei && mode === "UNIT" && /^\d{14,16}$/.test(typed) ? `&imei=${typed}` : ""}`, parseStockOptions, 250), known = reply?.value?.known ?? null, items = reply?.value?.items ?? [];
  const change = (patch: () => void) => { command.clearFailure(); setErrors({}); patch(); };
  function submit() {
    const built = stockBody({ mode: known ? "REENTRY" : mode, itemId: fresh ? null : item?.itemId ?? null, name: fresh ? name : "", price, forParts, imei, needsImei });
    if (!known && !fresh && !item) built.errors.name = "Elige el producto.";
    setErrors(built.errors); if (built.body && !Object.keys(built.errors).length) save("stock", built.body, "El equipo pasó a tu inventario.");
  }
  return <FormSheet title="Pasar a inventario" description="Entra con costo 0: no pagaste por él. Queda enlazado a esta orden." action={known ? "Volver a ingresarlo" : "Pasar a inventario"} command={command} disabled={!reply?.value || Boolean(known && !known.canReturn)} onClose={props.onClose} onSubmit={submit}>
    {!reply && <p role="status" className={hint}>Buscando el equipo en tu inventario…</p>}{reply?.error && <p role="alert" className="text-sm text-[#B42318]">{reply.error}</p>}
    {known && <div data-stock-known={known.canReturn ? "yes" : "no"} className="space-y-1 rounded-2xl bg-[#E8EFFE] p-4 text-sm"><p className="font-semibold">{known.canReturn ? "Este equipo lo vendiste tú" : "Este equipo ya está en tu inventario"}</p><p className="break-words">{known.name} · IMEI {known.imei}</p><p>{known.canReturn ? "Vuelve a ingresar con su mismo IMEI y su historial, como usado y disponible para vender. La venta de antes no cambia." : "No figura como vendido, o su producto está archivado. Revísalo en Inventario."}</p></div>}
    {(!known || (needsImei && mode === "UNIT")) && <>
      <fieldset className="space-y-2"><legend className="text-sm font-medium">¿Cómo entra?</legend><div className="grid grid-cols-2 gap-2">{([["UNIT", "Equipo usado, con IMEI"], ["QUANTITY", "Por cantidad o para piezas"]] as const).map(([value, text]) => <button key={value} type="button" data-stock-mode={value} aria-pressed={mode === value} onClick={() => change(() => { setMode(value); setItem(null); setForParts(false); })} className={`${choice(mode === value)} py-2`}>{text}</button>)}</div></fieldset>
      {mode === "UNIT" && (needsImei ? <label htmlFor="stock-imei" className={label}>IMEI<input id="stock-imei" inputMode="numeric" maxLength={24} value={imei} autoComplete="off" placeholder="Márcalo con *#06#" aria-invalid={errors.imei ? true : undefined} aria-describedby={errors.imei ? "stock-imei-error" : undefined} onChange={event => change(() => setImei(event.target.value))} className={`${field} font-mono`} /><Problem id="stock-imei-error" text={errors.imei} /></label> : <p className={hint}>Con el IMEI de la orden: <span className="font-mono">{order.device.imei}</span>.</p>)}</>}
    {!known && <>
      <div className="grid grid-cols-2 gap-2">{([[true, "Producto nuevo"], [false, "Uno que ya tengo"]] as const).map(([value, text]) => <button key={text} type="button" data-stock-new={value} aria-pressed={fresh === value} onClick={() => change(() => setFresh(value))} className={choice(fresh === value)}>{text}</button>)}</div>
      {fresh ? <div className="space-y-3"><label htmlFor="stock-name" className={label}>Nombre<input id="stock-name" maxLength={160} value={name} autoComplete="off" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "stock-name-error" : undefined} onChange={event => change(() => setName(event.target.value))} className={field} /><Problem id="stock-name-error" text={errors.name} /></label>
        {mode === "QUANTITY" && <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" data-stock-parts checked={forParts} onChange={event => change(() => setForParts(event.target.checked))} className="size-5" />Es para piezas: va a Repuestos, no a la tienda</label>}
        {!forParts && <div className={label}><label htmlFor="stock-price">Precio de venta (opcional)</label><AmountInput id="stock-price" value={price} onChange={value => change(() => setPrice(value))} placeholder="250.000" /><Problem id="stock-price-error" text={errors.price} /><span className={hint}>Sin precio no se puede vender todavía; se lo pones en Inventario.</span></div>}</div>
        : <div className="space-y-2"><SearchBox id="stock-q" value={query} text={mode === "UNIT" ? "Buscar un producto con IMEI" : "Buscar un producto o repuesto"} onChange={value => change(() => { setQuery(value); setItem(null); })} />
          {reply?.value && q && !items.length && <p className={hint}>Ningún producto coincide.</p>}
          {items.length > 0 && <ul aria-label="Productos" className="max-h-56 space-y-2 overflow-y-auto p-1">{items.map(row => <li key={row.itemId}><button type="button" data-stock-option={row.itemId} aria-pressed={item?.itemId === row.itemId} onClick={() => change(() => setItem(row))} className={optionClass(item?.itemId === row.itemId)}><Package aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-blue-600)]" /><span className="min-w-0 flex-1"><span className="block break-words font-semibold">{row.name}</span><span className="block text-xs text-[var(--vy-text-muted)]">{row.internalUse ? "Repuesto · " : ""}Quedan {row.stock}</span></span></button></li>)}</ul>}
          {item?.unitCost && item.unitCost !== "0" && <p className="rounded-2xl bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">Ese producto tiene un costo de {formatPesos(item.unitCost)}: al vender este equipo, la ganancia se calcula con ese costo. Si lo quieres con costo 0, créalo como producto nuevo.</p>}<Problem id="stock-item-error" text={errors.name} /></div>}</>}</FormSheet>;
}

/** The reminder of a ready device: it opens WhatsApp with the text, and then it is written in the history and the days count again. */
export function ReminderSheet({ order, signer, onClose, onReload, onSaved }: FormProps & { signer: Signer }) {
  const command = useServiceCommand(onReload);
  const told = () => void command.send({ action: "service:reminders", resourceId: order.id, path: `/service-orders/${order.id}/reminders`, body: { expectedVersion: order.version }, label: "Anotando el recordatorio…" }, reply => onSaved(reply, "Recordatorio anotado en el historial."));
  return <Sheet open onOpenChange={open => { if (!open && !command.busy) onClose(); }} title="Recordarle que lo recoja" description="Se abre WhatsApp con este texto y el recordatorio queda en el historial. Tú lo envías.">
    <div className="space-y-4"><MessageBox kind="reminder" order={order} signer={signer} action="Abrir WhatsApp" onSent={told} />{command.busy && <p role="status" className={hint}>{command.busy}</p>}{command.failureView}</div></Sheet>;
}

/** Servicio técnico: the ready devices whose reminder is due, each one with its button. The order is read complete before the message opens. */
export function RemindersCard({ count, revision, signer, onOpen, onChanged }: { count: number; revision: number; signer: Signer; onOpen: (id: string) => void; onChanged: () => void }) {
  const [found, setRows] = useState<ServiceRow[]>([]), rows = count ? found : [], [order, setOrder] = useState<ServiceOrder | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  useEffect(() => { if (!count) return; let live = true; apiRequest<unknown>("/service-orders?group=toRemind").then(parseOrders).then(page => { if (live) setRows(page.orders); }, () => undefined); return () => { live = false; }; }, [count, revision]);
  const remind = (id: string) => { setError(""); void apiRequest<unknown>(`/service-orders/${id}`).then(parseOrder).then(setOrder, cause => { const failure = serviceFailure(cause); setError(`${failure.title}. ${failure.detail}`); }); };
  if (!rows.length && !notice) return null;
  return <section aria-labelledby="service-reminders" data-service-reminders={rows.length} className="space-y-2 rounded-3xl border border-[#F9DBAF] bg-[#FFF9F2] p-4"><h2 id="service-reminders" className="font-bold text-[#7A2E0E]">Listos sin recoger: toca recordarles</h2>
    {notice && <p role="status" className="text-sm font-semibold text-[#067647]">{notice}</p>}{error && <p role="alert" className="text-sm font-medium text-[#B42318]">{error}</p>}
    <ul className="divide-y divide-[#F9DBAF]">{rows.slice(0, 5).map(row => <li key={row.id} data-reminder={row.code} className="flex items-center gap-3 py-2"><button type="button" onClick={() => onOpen(row.id)} className={`min-h-11 min-w-0 flex-1 rounded-xl text-left ${focus}`}><strong className="block break-words">{deviceName(row.device) || row.product || "Equipo"} · {row.customer?.name}</strong>
      <span className="block text-sm text-[#7A2E0E]">{row.code} · listo hace {days(row.waiting?.daysReady ?? 0)}{row.waiting ? ` · ${row.waiting.daysLeft === 1 ? "queda" : "quedan"} ${days(row.waiting.daysLeft)}` : ""}</span></button>
      <button type="button" data-remind={row.code} aria-label={`Recordarle a ${row.customer?.name ?? "el cliente"} que recoja el equipo`} onClick={() => remind(row.id)} className={`${secondary} shrink-0`}><MessageCircle aria-hidden="true" className="size-5 text-[#067647]" />Recordar</button></li>)}</ul>
    {rows.length > 5 && <p className="text-sm text-[#7A2E0E]">Y {rows.length - 5} más en «Para recordar».</p>}
    {order && <ReminderSheet order={order} signer={signer} onClose={() => setOrder(null)} onReload={() => remind(order.id)} onSaved={(_, text) => { setOrder(null); setNotice(text); onChanged(); }} />}</section>;
}
