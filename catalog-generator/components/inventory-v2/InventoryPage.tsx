"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, Box, Download, EyeOff, Layers, Link2, Minus, Plus, ScanLine, Search, Settings2, Store, TrendingUp, Wrench, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { Sheet } from "@/components/expenses/Sheet";
import FitAmount from "@/components/common/FitAmount";
import { useMediaQuery } from "@/components/history/useMediaQuery";
import { CONDITIONS, KINDS, inventoryFailure, marginRange, parseCategories, parseInventorySummary, parseProductPage, parseSearch, parseStoreVisibility, priceRange, productStatus, shortPesos, stockBar, stockTone, variantLabel, visibilityMessage,
  cardPhoto, type Category, type InventorySummary, type Product, type Variant } from "@/lib/inventory-v2-ui.mjs";
import { inBusiness, parseLookup, returnedText, UNIT_STATUS, voidedText } from "@/lib/inventory-units-ui.mjs";
import { formatDay } from "@/lib/fiado-ui.mjs";
import ProductPanel from "./ProductPanel";
import { CategoriesDialog, GroupDialog, QuickAdjustDialog } from "./dialogs";
import { QuickProductSheet } from "./quick";
import { BulkCompatibilityDialog } from "./compatibility";
import { servesForText } from "@/lib/item-compatibilities-ui.mjs";
import { Notice, Pill, Thumb, focus, primary, secondary, useInventoryCommand } from "./shared";
import { costRange, sectionUnavailable } from "@/lib/spare-parts-ui.mjs";
import { STORE_VISIBILITY_PATH, StoreTag } from "./store";

type Chip = "all" | "phones" | "accessories" | "services" | "lowStock" | "outOfStock" | "damaged" | "noPrice" | "used" | "inStore" | "storeHidden" | "storeMissing";
// Celulares (UNIT) and Accesorios (QUANTITY) since I-5b; Servicios (SERVICE) since I-7. Averiados since I-4.
const CHIPS: { id: Chip; text: string; tone: string }[] = [
  { id: "all", text: "Todos", tone: "text-[var(--vy-text)]" }, { id: "phones", text: "Celulares", tone: "text-[var(--vy-text)]" }, { id: "accessories", text: "Accesorios", tone: "text-[var(--vy-text)]" },
  { id: "services", text: "Servicios", tone: "text-[var(--vy-text)]" },
  { id: "lowStock", text: "Stock bajo", tone: "text-[#B93815]" }, { id: "outOfStock", text: "Agotados", tone: "text-[#B42318]" },
  { id: "damaged", text: "Averiados", tone: "text-[#B42318]" }, { id: "noPrice", text: "Sin precio", tone: "text-[var(--vy-text)]" }, { id: "used", text: "Usados", tone: "text-[#5925DC]" },
  // C-5: only with an API that knows the store (see storeReady).
  { id: "inStore", text: "En tienda", tone: "text-[var(--vy-blue-700)]" }, { id: "storeHidden", text: "Ocultos", tone: "text-[var(--vy-text)]" }, { id: "storeMissing", text: "No salen en tienda", tone: "text-[#B93815]" },
];
// F4-3: the filters of Repuestos: nothing of prices, kinds nor the store.
const PART_CHIPS: Chip[] = ["all", "lowStock", "outOfStock", "damaged", "used"];
const STORE_CHIPS: Chip[] = ["inStore", "storeHidden", "storeMissing"];
const MAX_VISIBILITY = 100;
const CHIP_QUERY: Record<Chip, Record<string, string>> = { all: {}, phones: { kind: "UNIT" }, accessories: { kind: "QUANTITY" }, services: { kind: "SERVICE" }, lowStock: { lowStock: "true" }, outOfStock: { outOfStock: "true" }, damaged: { damaged: "true" }, noPrice: { noPrice: "true" }, used: { condition: "USED" },
  inStore: { store: "visible" }, storeHidden: { store: "hidden" }, storeMissing: { store: "missing" } };
const CHIP_TONES = { ok: "border-[var(--vy-border)] bg-white", low: "border-[#F9DBAF] bg-[#FFF6ED] text-[#B93815]", out: "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]" } as const;
const BAR = { ok: "bg-[var(--vy-blue-600)]", low: "bg-[#F79009]", out: "bg-[#B42318]" } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Figure({ tint, icon, title, children, sub }: { tint: string; icon: ReactNode; title: string; children: ReactNode; sub: ReactNode }) {
  return <article data-inventory-figure={title} className={`flex min-w-0 flex-col gap-3 rounded-2xl border p-5 shadow-[0_10px_30px_-24px_rgba(1,28,79,0.5)] ${tint}`}>
    <div className="flex items-center gap-3"><span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-white shadow-sm">{icon}</span><h3 className="font-medium text-[var(--vy-text)]">{title}</h3></div>
    {children}<p className="text-sm font-semibold">{sub}</p>
  </article>;
}

/** Variant chip of a row: label · price · stock, orange when low, red when out. */
function VariantChip({ variant, product }: { variant: Variant; product: Product }) {
  const tone = stockTone(variant);
  return <span data-variant-chip={tone} className={`inline-flex max-w-full items-center gap-1 rounded-xl border px-2.5 py-1 text-sm ${CHIP_TONES[tone]}`}>
    <span className="truncate">{variantLabel(variant, product)}</span><span aria-hidden="true">·</span>
    {/* I-5b: a phone's variant shows its condition, as in the design («Negro · Nuevo · $ 1.450.000 · 4»). */}
    {product.kind === "UNIT" && <><span className={`rounded-md px-1.5 text-xs font-semibold ${variant.condition === "NEW" ? "bg-[var(--vy-surface-soft)]" : "bg-[#FFF6ED] text-[#B93815]"}`}>{CONDITIONS[variant.condition]}</span><span aria-hidden="true">·</span></>}
    <strong className="whitespace-nowrap">{product.internalUse ? (variant.cost ? shortPesos(variant.cost) : "Sin costo") : variant.currentPrice ? shortPesos(variant.currentPrice) : "Sin precio"}</strong>{!product.internalUse && variant.offerApplied && <span data-chip-offer className="rounded-md bg-[#E8EFFE] px-1.5 text-xs font-semibold text-[var(--vy-blue-700)]">Oferta</span>}<span aria-hidden="true">·</span>
    <span className="whitespace-nowrap">{variant.stock}<span className="sr-only"> en stock</span></span>
  </span>;
}

/**
 * Inventario v2 (I-3, design docs/diseno/inventario.png): figures (GET /inventory/summary), one search box (GET
 * /inventory/search for the barcode reader and exact codes; the list filters /inventory/products with the same key),
 * category and chips, the list grouped by reference and the ficha on the right (a bottom sheet on mobile). The link keeps
 * the open product: ?producto=<id>&variante=<id>.
 *
 * F4-3 (docs/service-contract.md, 19): the same page is Repuestos with `section="parts"`: the references of internal use, with their cost
 * instead of a price and without anything of the store. The API separates both sections; an API before F4-3 has no Repuestos.
 */
export default function InventoryPage({ section = "inventory" }: { section?: "inventory" | "parts" }) {
  const parts = section === "parts";
  const params = useSearchParams(), router = useRouter(), pathname = usePathname();
  const openId = params.get("producto"), openVariant = params.get("variante"), openUnit = params.get("equipo");
  const desktop = useMediaQuery("(min-width: 1024px)"), phone = !useMediaQuery("(min-width: 640px)");
  const [revision, setRevision] = useState(0);
  const [summary, setSummary] = useState<InventorySummary | null | "unavailable">(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [query, setQuery] = useState(""), [q, setQ] = useState(""), [chip, setChip] = useState<Chip>("all"), [categoryId, setCategoryId] = useState(""), [page, setPage] = useState(1);
  const [list, setList] = useState<{ key: string; products: Product[]; hasMore: boolean; error: ReturnType<typeof inventoryFailure> | null } | null>(null);
  const [selected, setSelected] = useState<Map<string, Product>>(new Map());
  const [notice, setNotice] = useState("");
  // I-6: a sold phone found by IMEI: its sale and its warranty, with a link to the sale's detail.
  const [sold, setSold] = useState<{ imei: string; status: string; saleId: string | null; warranty: { endsOn: string; inWarranty: boolean } | null } | null>(null);
  const [dialog, setDialog] = useState<null | "new" | "categories" | { group: number } | { fits: number }>(null);
  const [quick, setQuick] = useState<{ variant: Variant; direction: "IN" | "OUT"; nonce: number } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  // C-5: an API before it sends no store state (and rejects the filter): without it there are no labels, filters nor actions.
  const [storeReady, setStoreReady] = useState(false), [storeResult, setStoreResult] = useState(""), [panelRefresh, setPanelRefresh] = useState(0);
  const visibility = useInventoryCommand(refresh);

  // The search waits until the owner stops typing; only a new text goes back to page 1.
  useEffect(() => { const timer = setTimeout(() => { const next = query.trim(); if (next !== q) { setQ(next); setPage(1); } }, 300); return () => clearTimeout(timer); }, [query, q]);
  useEffect(() => {
    let active = true;
    // An API without the route (or a failure) hides the figures instead of leaving them loading.
    apiRequest<unknown>(parts ? "/inventory/summary?section=parts" : "/inventory/summary").then(parseInventorySummary).then(value => { if (active) setSummary(value); }, () => { if (active) setSummary(current => current && current !== "unavailable" ? current : "unavailable"); });
    apiRequest<unknown>("/inventory/categories").then(parseCategories).then(value => { if (active) setCategories(value); }, () => undefined);
    return () => { active = false; };
  }, [revision, parts]);
  const listKey = `${q}|${chip}|${categoryId}|${page}|${revision}`;
  useEffect(() => {
    let active = true;
    const search = new URLSearchParams({ ...(parts ? { section } : {}), page: String(page), ...(q ? { q } : {}), ...(categoryId ? { categoryId } : {}), ...CHIP_QUERY[chip] });
    apiRequest<unknown>(`/inventory/products?${search}`).then(parseProductPage).then(
      value => { if (active && value.products.some(product => product.store)) setStoreReady(true); if (active) setList({ key: listKey, products: value.products, hasMore: value.hasMore, error: null }); },
      cause => { if (active && parts && sectionUnavailable(cause)) setUnavailable(true); if (active) setList(current => ({ key: listKey, products: current?.products ?? [], hasMore: false, error: inventoryFailure(cause) })); });
    return () => { active = false; };
  }, [q, chip, categoryId, page, listKey, parts, section]);

  const navigate = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) { if (value === null) next.delete(key); else next.set(key, value); }
    const text = next.toString();
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
  }, [params, pathname, router]);
  const open = (productId: string | null, variantId: string | null = null, unitId: string | null = null) => navigate({ producto: productId, variante: variantId, equipo: unitId });

  // F2c-8: or that was given back to a supplier.
  const [returned, setReturned] = useState<{ unitId: string; text: string } | null>(null);
  // F2c-5b: a phone found by IMEI that was also in a voided purchase.
  const [voided, setVoided] = useState<{ unitId: string; text: { before: string; after: string }; purchases: { id: string; label: string }[] } | null>(null);

  /** Enter (also what a barcode reader sends): an exact SKU or barcode opens that variant; otherwise the list filters now. */
  async function submitSearch() {
    const text = query.trim();
    setQ(text); setPage(1);
    if (!text) return;
    try {
      const found = parseSearch(await apiRequest<unknown>(`/inventory/search?${new URLSearchParams({ q: text, limit: "5", ...(parts ? { section } : {}) })}`));
      // I-5b: an exact IMEI or serial opens the ficha on that phone («Equipos», with its history).
      setSold(null); setVoided(null); setReturned(null);
      if (found.exact) { open(found.exact.productId, found.exact.variantId, found.exact.unitId); setNotice({ BARCODE: "Código de barras encontrado.", SKU: "SKU encontrado.", IMEI: "IMEI encontrado.", SERIAL: "Serial encontrado." }[found.exact.matchedBy]);
        if (found.exact.unitId) { const unit = await apiRequest<unknown>(`/inventory/units/lookup?q=${encodeURIComponent(text)}`).then(parseLookup).catch(() => null);
          if (unit && (unit.saleId || unit.warranty)) setSold({ imei: unit.imei1, status: unit.status, saleId: unit.saleId, warranty: unit.warranty });
          const note = unit && voidedText(unit); if (unit && note) setVoided({ unitId: unit.id, text: note, purchases: unit.voidedPurchases });
          const back = unit && returnedText(unit); if (unit && back) setReturned({ unitId: unit.id, text: back }); } }
      else setNotice(found.count ? "" : parts ? "Ningún repuesto coincide con esa búsqueda." : "Ningún producto coincide con esa búsqueda.");
    } catch (cause) { const failure = inventoryFailure(cause); setNotice(`${failure.title}. ${failure.detail}`); }
  }
  const changed = (message?: string) => { if (message) setNotice(message); refresh(); };
  /** C-5: shows or hides every selected reference in one call. Services never go to the store, so they are not sent. */
  const storable = [...selected.values()].filter(product => product.kind !== "SERVICE");
  function setVisibility(hidden: boolean) {
    const ids = storable.map(product => product.id), services = selected.size - ids.length;
    if (!ids.length || ids.length > MAX_VISIBILITY) return;
    void visibility.send({ action: "storeVisibility", resourceId: "bulk", path: STORE_VISIBILITY_PATH, label: hidden ? "Ocultando de la tienda…" : "Mostrando en la tienda…", body: { productIds: ids, storeHidden: hidden } }, reply => {
      setStoreResult([visibilityMessage(parseStoreVisibility(reply), hidden), services ? `${plural(services, "servicio no cambió", "servicios no cambiaron")}: los servicios no salen en la tienda.` : ""].filter(Boolean).join(" "));
      setSelected(new Map()); refresh();
      if (openId && ids.includes(openId)) setPanelRefresh(value => value + 1);
    });
  }
  const select = (change: (next: Map<string, Product>) => void) => { setStoreResult(""); visibility.clearFailure(); setSelected(current => { const next = new Map(current); change(next); return next; }); };
  const toggle = (product: Product) => select(next => { if (next.has(product.id)) next.delete(product.id); else next.set(product.id, product); });

  const current = list && list.key === listKey ? list : null;
  const products = current?.products ?? list?.products ?? [];
  const loading = !current;
  const filtered = Boolean(q || categoryId || chip !== "all");
  // On the phone the ficha covers the page: there it goes inside.
  const returnedNotice = returned && returned.unitId === openUnit ? <p data-returned-unit className="mb-4 rounded-2xl border border-[var(--vy-border)] bg-white px-4 py-3 text-sm">{returned.text}</p> : null;
  const voidedNotice = voided && voided.unitId === openUnit ? <p data-voided-unit className="mb-4 rounded-2xl border border-[var(--vy-border)] bg-white px-4 py-3 text-sm">{voided.text.before}{" "}
    {voided.purchases.map((purchase, index) => <span key={purchase.id}>{index ? ", " : ""}<Link href={`/dashboard/compras?compra=${purchase.id}`} className={`whitespace-nowrap font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>{purchase.label}</Link></span>)}. {voided.text.after}</p> : null;
  const panel = openId ? <ProductPanel key={`${openId}:${openVariant ?? ""}:${openUnit ?? ""}`} productId={openId} variantId={openVariant} unitId={openUnit} categories={categories} onClose={() => open(null)} onChanged={changed} onMoved={message => { open(null); changed(message); }} inSheet={!desktop} refreshKey={panelRefresh} /> : null;

  const header = <div className="flex min-w-0 items-center gap-4">
    <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)] shadow-[0_12px_24px_-16px_rgba(4,80,229,0.7)]">{parts ? <Wrench className="size-7" /> : <Box className="size-7" />}</span>
    <div className="min-w-0"><h1 className="text-3xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">{parts ? "Repuestos" : "Inventario"}</h1>
      <p className="text-base text-[var(--vy-text-muted)]">{parts ? "Lo que usas en el taller. No se vende suelto ni sale en tu tienda." : "Tus productos, precios y existencias"}</p></div>
  </div>;
  if (unavailable) return <main className="vy-theme mx-auto w-full max-w-7xl space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pt-4">{header}
    <div data-parts-unavailable role="status" className="space-y-3 rounded-3xl bg-white p-6 text-sm"><p className="font-semibold">Repuestos estará disponible en unos minutos.</p>
      <p className="text-[var(--vy-text-muted)]">Estamos terminando de actualizar Vitrinaya. Tus productos no cambiaron.</p>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={() => { setUnavailable(false); refresh(); }} className={primary}>Reintentar</button><Link href="/dashboard/inventario" className={secondary}>Ir a Inventario</Link></div></div></main>;

  return <main className={`vy-theme mx-auto w-full max-w-7xl space-y-5 px-4 pt-5 sm:px-8 lg:pt-4 ${selected.size || storeResult ? "pb-80 lg:pb-48" : "pb-28 lg:pb-8"}`}>
    <div className="flex flex-wrap items-center justify-between gap-4">
      {header}
      <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
        {parts ? <Link href="/dashboard/inventario" data-open-inventory className={`${secondary} min-h-12 flex-1 rounded-2xl sm:flex-none`}><ArrowLeft aria-hidden="true" className="size-5" />Inventario</Link>
          : <Link href="/dashboard/inventario/repuestos" data-open-parts className={`inline-flex min-h-11 items-center rounded-xl px-2 text-sm font-semibold text-[var(--vy-blue-600)] underline-offset-4 hover:underline ${focus}`}>Ver repuestos</Link>}
        <Link href="/dashboard/inventario/importar" data-import-export className={`${secondary} min-h-12 flex-1 rounded-2xl sm:flex-none`}><Download aria-hidden="true" className="size-5" />Importar / Exportar</Link>
        <button type="button" data-new-product-open onClick={() => setDialog("new")} className={`${primary} flex-1 sm:flex-none`}><Plus aria-hidden="true" className="size-5" />{parts ? "Agregar repuesto" : "Agregar producto"}</button>
      </div>
    </div>
    <p role="status" data-inventory-notice className="text-sm font-medium text-[var(--vy-blue-700)] empty:hidden">{notice}</p>
    {desktop && voidedNotice}{desktop && returnedNotice}
    {sold && <div data-sold-unit className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--vy-border)] bg-white px-4 py-3 text-sm">
      <span><strong className="font-mono">{sold.imei}</strong> · {UNIT_STATUS[sold.status as keyof typeof UNIT_STATUS]?.label ?? sold.status}
        {sold.warranty ? <span className={sold.warranty.inWarranty ? "font-semibold text-[#067647]" : "font-semibold text-[#B42318]"}> · {sold.warranty.inWarranty ? `En garantía hasta ${formatDay(sold.warranty.endsOn)}` : `Garantía vencida (${formatDay(sold.warranty.endsOn)})`}</span> : <span className="text-[var(--vy-text-muted)]"> · Sin garantía registrada</span>}</span>
      {sold.saleId && <Link href={`/dashboard/ventas/historial?venta=${sold.saleId}`} className={`font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Ver la venta</Link>}
    </div>}

    {summary !== "unavailable" && <section aria-labelledby="inventory-figures" className={`grid grid-cols-1 gap-4 ${summary?.buckets ? "sm:grid-cols-2 xl:grid-cols-4" : "sm:grid-cols-3"}`}>
      <h2 id="inventory-figures" className="sr-only">{parts ? "Cifras de los repuestos" : "Cifras del inventario"}</h2>
      {summary ? <>
        <Figure tint="border-[#D6E2FF] bg-[linear-gradient(135deg,#F3F7FF,#E6EEFF)]" icon={<Box className="size-5 text-[var(--vy-blue-600)]" />} title={parts ? "Repuestos" : "Productos"}
          sub={<span className="text-[var(--vy-blue-700)]">{plural(summary.variants, "variante", "variantes")}</span>}><p data-figure-value className="text-3xl font-bold tracking-tight">{summary.products}</p></Figure>
        <Figure tint="border-[#CDEBD8] bg-[linear-gradient(135deg,#F2FBF5,#E2F4E9)]" icon={<TrendingUp className="size-5 text-[#15803D]" />} title="Valor a costo"
          sub={<span className="text-[#067647]">{[parts ? (summary.withoutCost ? "" : "Lo que tienes en repuestos") : `Precio de venta: ${shortPesos(summary.valueAtPrice)}`, summary.withoutCost ? plural(summary.withoutCost, "sin costo", "sin costo") : ""].filter(Boolean).join(" · ")}</span>}>
          <FitAmount value={summary.valueAtCost} figure="Valor a costo" className="text-[#067647]" /></Figure>
        <Figure tint="border-[#F9DBAF] bg-[linear-gradient(135deg,#FFF8F0,#FFEBD5)]" icon={<AlertTriangle className="size-5 text-[#B93815]" />} title="Stock bajo"
          sub={<span className="text-[#B93815]">{plural(summary.outOfStock, "agotado", "agotados")}</span>}><p data-figure-value className="text-3xl font-bold tracking-tight text-[#B93815]">{summary.lowStock}</p></Figure>
        {/* I-4: hidden with an API before the buckets. */}
        {summary.buckets && <Figure tint="border-[#FECDCA] bg-[linear-gradient(135deg,#FFF5F4,#FEE4E2)]" icon={<Wrench className="size-5 text-[#B42318]" />} title="Averiados"
          sub={<span className="text-[#B42318]">{shortPesos(summary.buckets.damagedValueAtCost)} a costo{summary.buckets.atSupplierUnits ? ` · ${summary.buckets.atSupplierUnits} en proveedor` : ""}
            <span data-losses className="block font-medium text-[#7A271A]">Pérdidas del mes: {shortPesos(summary.buckets.lossesThisMonth)}{summary.buckets.writeOffsWithoutCostThisMonth ? ` · ${plural(summary.buckets.writeOffsWithoutCostThisMonth, "baja sin costo", "bajas sin costo")}` : ""}</span></span>}>
          <p data-figure-value className="text-3xl font-bold tracking-tight text-[#B42318]">{summary.buckets.damagedUnits}</p></Figure>}
      </> : [0, 1, 2, 3].map(i => <div key={i} aria-hidden="true" className="h-40 animate-pulse rounded-2xl bg-[#E6EEFF]" />)}
    </section>}

    <div className="flex flex-wrap items-center gap-3">
      <form role="search" onSubmit={event => { event.preventDefault(); void submitSearch(); }} className="flex min-h-12 min-w-0 flex-1 basis-80 items-center gap-2 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25">
        <Search aria-hidden="true" className="size-5 shrink-0 text-[var(--vy-text-muted)]" />
        <label htmlFor="inventory-search" className="sr-only">Buscar {parts ? "repuestos" : "productos"} o escanear un código</label>
        <input id="inventory-search" ref={search} maxLength={160} value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" enterKeyHint="search"
          placeholder={parts ? "Busca por modelo («A37»), nombre o código" : "Busca por modelo («13 pro»), nombre, diseño, código o IMEI"} className="min-h-11 w-full min-w-0 bg-transparent text-[var(--vy-text)] outline-none placeholder:text-[var(--vy-text-subtle)]" />
        <button type="button" onClick={() => { search.current?.focus(); search.current?.select(); setNotice("Escanea el código: el lector lo escribe y pulsa Enter."); }} className={`hidden min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#E8EFFE] px-3 text-sm font-semibold text-[var(--vy-blue-700)] sm:inline-flex ${focus}`}><ScanLine aria-hidden="true" className="size-5" />Escanear</button>
      </form>
      <label htmlFor="inventory-category" className="sr-only">Categoría</label>
      <select id="inventory-category" value={categoryId} onChange={event => { setCategoryId(event.target.value); setPage(1); }} className={`min-h-12 rounded-2xl border border-[var(--vy-field-border)] bg-white px-3 font-semibold text-[var(--vy-text)] ${focus}`}>
        <option value="">Categoría: Todas</option><option value="none">Sin categoría</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select>
      <button type="button" data-open-categories onClick={() => setDialog("categories")} className={`${secondary} min-h-12 rounded-2xl`}><Settings2 aria-hidden="true" className="size-5" />Categorías</button>
      {/* I-10c: one compatible model to every variant of another, in every product. */}
      <Link href="/dashboard/inventario/compatibilidades" data-open-model-compatibility className={`${secondary} min-h-12 rounded-2xl`}><Link2 aria-hidden="true" className="size-5" />Compatibilidades por modelo</Link>
    </div>
    <div className="flex flex-wrap gap-2" role="group" aria-label={parts ? "Filtrar repuestos" : "Filtrar productos"}>
      {CHIPS.filter(item => !parts || PART_CHIPS.includes(item.id)).map(item => { const figures = summary && summary !== "unavailable" ? summary : null;
        const active = item.id === chip, count = figures && item.id === "lowStock" ? figures.lowStock : figures && item.id === "outOfStock" ? figures.outOfStock : figures && item.id === "damaged" ? figures.buckets?.damagedUnits ?? null : null;
        if ((item.id === "damaged" && !figures?.buckets) || (STORE_CHIPS.includes(item.id) && !storeReady)) return null;
        return <button key={item.id} type="button" aria-pressed={active} data-chip={item.id} onClick={() => { setChip(item.id); setPage(1); }}
          className={`min-h-11 rounded-2xl border px-4 text-sm font-semibold ${active ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : `border-[var(--vy-border)] bg-white ${item.tone} hover:border-[var(--vy-blue-600)]`} ${focus}`}>
          {item.text}{count ? ` · ${count}` : ""}</button>; })}
    </div>

    <div className={`grid gap-5 lg:items-start ${panel && desktop ? "lg:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_30rem]" : ""}`}>
      <section aria-labelledby="inventory-list-title" className="@container min-w-0 space-y-3 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-5">
        <h2 id="inventory-list-title" className="sr-only">{parts ? "Repuestos" : "Productos"}</h2>
        <div aria-hidden="true" className="hidden grid-cols-[2.25rem_minmax(0,1fr)_9rem_9rem_7rem] gap-3 border-b border-[var(--vy-border)] px-2 pb-2 text-xs font-bold uppercase tracking-wide text-[var(--vy-text-muted)] @3xl:grid">
          <span /><span>{parts ? "Repuesto y variantes" : "Producto y variantes"}</span><span>{parts ? "Costo" : "Precio"}</span><span>Existencias</span><span>Estado</span></div>
        {current?.error && <Notice title={current.error.title} detail={current.error.detail}><button type="button" onClick={refresh} className={secondary}>Reintentar</button></Notice>}
        {loading && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando {parts ? "repuestos" : "productos"}…</p>}
        {!loading && !current?.error && products.length === 0 && <div data-inventory-empty className="space-y-3 rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-8 text-center text-sm text-[var(--vy-text-muted)]">
          <p>{parts ? (filtered ? "Ningún repuesto coincide con la búsqueda o el filtro." : "Aún no tienes repuestos. Agrega pantallas, baterías, pines o lo que uses al reparar. Si ya los tienes en Inventario, ábrelos y elige «Pasar a Repuestos» en su ficha.") : filtered ? "Ningún producto coincide con la búsqueda o el filtro." : "Aún no tienes productos. Agrega el primero o impórtalos desde Excel."}</p>
          {!filtered && <button type="button" onClick={() => setDialog("new")} className={primary}><Plus aria-hidden="true" className="size-5" />{parts ? "Agregar repuesto" : "Agregar producto"}</button>}
        </div>}
        {products.length > 0 && <label data-select-page className="inline-flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm font-semibold"><input type="checkbox" checked={products.every(product => selected.has(product.id))}
          onChange={event => { const all = event.target.checked; select(next => { for (const product of products) { if (all) next.set(product.id, product); else next.delete(product.id); } }); }} className="size-5" />Seleccionar esta página</label>}
        {products.length > 0 && <ul aria-label={parts ? "Repuestos" : "Productos"} className="space-y-2">{products.map(product => {
          const status = productStatus(product), bar = stockBar(product), margin = parts ? null : marginRange(product), active = product.id === openId, single = product.variants.length === 1 ? product.variants[0]! : null;
          // I-8a: the photo the store shows on the card.
          const photo = cardPhoto(product)?.imageUrl ?? null;
          return <li key={product.id} data-product-row={product.id} className={`grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 rounded-2xl border p-3 @3xl:grid-cols-[2.25rem_minmax(0,1fr)_9rem_9rem_7rem] @3xl:items-center ${active ? "border-2 border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] bg-white"}`}>
            <input type="checkbox" aria-label={`Seleccionar ${product.name}`} checked={selected.has(product.id)} onChange={() => toggle(product)} className="mt-4 size-5 justify-self-center @3xl:mt-0" />
            <div className="flex min-w-0 items-start gap-3">
              <Thumb url={photo} />
              <div className="min-w-0 space-y-1.5">
                <button type="button" onClick={() => open(product.id)} aria-current={active ? "true" : undefined} className={`block max-w-full text-left text-base font-bold text-[var(--vy-text)] hover:text-[var(--vy-blue-700)] ${focus}`}><span className="line-clamp-2 break-words">{product.name}</span></button>
                <p className="flex flex-wrap items-center gap-1.5 text-sm text-[var(--vy-text-muted)]">{!parts && <Pill tone="muted">{KINDS[product.kind]}</Pill>}<StoreTag product={product} />{[product.category?.name, product.brand].filter(Boolean).join(" · ")}</p>
                {product.variants.length > 1 || product.variants[0]?.attributes.length ? <p className="flex flex-wrap gap-1.5">{product.variants.slice(0, 6).map(variant => <VariantChip key={variant.id} variant={variant} product={product} />)}
                  {product.variants.length > 6 && <span className="self-center text-sm text-[var(--vy-text-muted)]">+{product.variants.length - 6}</span>}</p>
                  : <p className="text-sm text-[var(--vy-text-muted)]">SKU {product.variants[0]?.sku}</p>}
                {/* I-10: found by a model it also fits: «Sirve para A37». */}
                {servesForText(product.variants.flatMap(variant => variant.matchedModels)) && <p data-row-serves className="inline-flex items-center gap-1.5 rounded-full bg-[#F4F3FF] px-2.5 py-0.5 text-sm font-semibold text-[#5925DC]">
                  <Link2 aria-hidden="true" className="size-4 shrink-0" />{servesForText(product.variants.flatMap(variant => variant.matchedModels))}</p>}
              </div>
            </div>
            <div className="col-start-2 @3xl:col-start-auto"><p className={`font-bold ${parts ? "" : "whitespace-nowrap"}`}>{parts ? costRange(product) : priceRange(product)}</p>{!parts && single?.offerApplied && single.currentPrice && <p data-row-offer className="text-sm font-semibold text-[var(--vy-blue-700)]">Oferta {shortPesos(single.currentPrice)}</p>}{margin && <p className="text-sm font-semibold text-[#067647]">{margin}</p>}</div>
            {product.kind === "SERVICE" ? <div data-row-service className="col-start-2 text-sm text-[var(--vy-text-muted)] @3xl:col-start-auto">Sin existencias</div> : <div className="col-start-2 @3xl:col-start-auto">
              <p><strong className="text-lg">{bar.stock}</strong> <span className="text-sm text-[var(--vy-text-muted)]">{product.kind === "UNIT" ? (bar.stock === 1 ? "equipo" : "equipos") : "disp."}</span></p>
              <div aria-hidden="true" className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-[#E6EEFF]"><div className={`h-full rounded-full ${BAR[bar.tone]}`} style={{ width: `${bar.width}%` }} /></div>
              {product.kind === "UNIT" ? <p data-row-imeis className="text-xs text-[var(--vy-text-muted)]">{plural(product.variants.reduce((total, variant) => total + inBusiness(variant.units), 0), "IMEI registrado", "IMEI registrados")}{product.summary.reservedUnits ? ` · ${plural(product.summary.reservedUnits, "apartado", "apartados")}` : ""}</p>
                : bar.minimum > 0 && <p className="text-xs text-[var(--vy-text-muted)]">Mínimo {bar.minimum}</p>}
              {(product.summary.damagedStock > 0 || product.summary.atSupplierStock > 0) && <p data-row-damaged className="text-xs font-semibold text-[#B42318]">{[product.summary.damagedStock ? plural(product.summary.damagedStock, "averiado", "averiados") : "", product.summary.atSupplierStock ? `${product.summary.atSupplierStock} en proveedor` : ""].filter(Boolean).join(" · ")}</p>}
            </div>}
            <div className="col-start-2 flex flex-wrap items-center gap-2 @3xl:col-start-auto"><Pill tone={status.tone}>{status.label}</Pill>
              <span className="text-xs text-[var(--vy-text-muted)]">{plural(product.variants.length, "variante", "variantes")}</span>
              {phone && single && product.status === "ACTIVE" && product.kind === "QUANTITY" && <span className="ml-auto flex gap-2" data-quick-row>
                <button type="button" aria-label={`Restar una unidad de ${product.name}`} disabled={single.stock <= 0} onClick={() => setQuick({ variant: single, direction: "OUT", nonce: Date.now() })} className={`${secondary} size-11 p-0`}><Minus aria-hidden="true" className="size-5" /></button>
                <button type="button" aria-label={`Sumar una unidad a ${product.name}`} onClick={() => setQuick({ variant: single, direction: "IN", nonce: Date.now() })} className={`${secondary} size-11 p-0`}><Plus aria-hidden="true" className="size-5" /></button>
              </span>}
            </div>
          </li>; })}</ul>}
        {(page > 1 || current?.hasMore) && <div className="flex items-center justify-between gap-2">
          <button type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)} className={secondary}>Anterior</button>
          <span className="text-sm">Página {page}</span>
          <button type="button" data-next-page disabled={!current?.hasMore} onClick={() => setPage(value => value + 1)} className={secondary}>Siguiente</button>
        </div>}
      </section>
      {panel && desktop && <aside aria-label={parts ? "Ficha del repuesto" : "Ficha del producto"} data-inventory-panel className="rounded-3xl bg-white p-5 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">{panel}</aside>}
    </div>

    {selected.size > 0 && <div data-group-bar className="fixed inset-x-4 bottom-24 z-40 mx-auto max-w-3xl space-y-2 rounded-2xl bg-[var(--vy-text)] p-3 text-white shadow-2xl lg:bottom-6">
      <div className="flex items-center justify-between gap-2"><span className="font-semibold">{parts ? plural(selected.size, "repuesto seleccionado", "repuestos seleccionados") : plural(selected.size, "producto seleccionado", "productos seleccionados")}</span>
        <button type="button" onClick={() => { setSelected(new Map()); visibility.clearFailure(); }} className={`min-h-11 rounded-xl px-3 font-semibold ${focus}`}>Quitar</button></div>
      {visibility.failureView}
      {visibility.busy && <p role="status" className="text-sm font-semibold">{visibility.busy}</p>}
      {!parts && storeReady && storable.length > MAX_VISIBILITY && <p className="text-sm">Elige hasta {MAX_VISIBILITY} productos para mostrarlos u ocultarlos.</p>}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {!parts && storeReady && ([[false, "Mostrar en tienda", Store], [true, "Ocultar de la tienda", EyeOff]] as const).map(([hidden, text, Icon]) => <button key={text} type="button" data-store-action={hidden ? "hide" : "show"}
          disabled={Boolean(visibility.busy) || !storable.length || storable.length > MAX_VISIBILITY} onClick={() => setVisibility(hidden)}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold disabled:opacity-60 sm:flex-1 sm:whitespace-nowrap ${hidden ? "bg-white text-[var(--vy-text)]" : "bg-[var(--vy-blue-600)] text-white"} ${focus}`}><Icon aria-hidden="true" className="size-5 shrink-0" />{text}</button>)}
        <button type="button" data-open-group disabled={selected.size < 2} onClick={() => setDialog({ group: Date.now() })} className={`col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/60 px-3 text-sm font-semibold text-white disabled:opacity-60 sm:flex-1 sm:whitespace-nowrap ${focus}`}><Layers aria-hidden="true" className="size-5 shrink-0" />Agrupar en una referencia</button>
        {/* I-10: one model to every variant of the chosen products (up to 100). */}
        <button type="button" data-open-bulk-compatibility onClick={() => setDialog({ fits: Date.now() })} className={`col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/60 px-3 text-sm font-semibold text-white sm:flex-1 sm:whitespace-nowrap ${focus}`}><Link2 aria-hidden="true" className="size-5 shrink-0" />Agregar compatibilidad</button>
      </div>
    </div>}
    {/* C-5: the result stays next to where the action was: the list may be scrolled far from the notice above. */}
    <div className={storeResult ? "fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-xl items-start justify-between gap-2 rounded-2xl border border-[#C7D7FE] bg-white p-3 pl-4 shadow-2xl lg:bottom-6" : "sr-only"}>
      <p role="status" data-store-result className="self-center text-sm font-semibold text-[var(--vy-text)]">{storeResult}</p>
      {storeResult && <button type="button" aria-label="Cerrar el aviso" onClick={() => setStoreResult("")} className={`grid size-11 shrink-0 place-items-center rounded-xl hover:bg-[var(--vy-surface-soft)] ${focus}`}><X aria-hidden="true" className="size-5" /></button>}
    </div>

    <Sheet open={Boolean(panel) && !desktop} onOpenChange={value => { if (!value) open(null); }} title={parts ? "Ficha del repuesto" : "Ficha del producto"}>{!desktop && <>{voidedNotice}{returnedNotice}{panel}</>}</Sheet>
    {/* I-8b: «Nuevo producto» with quick variants. A UNIT product opens on its first variant, where «Registrar IMEI» loads the phones. */}
    {dialog === "new" && <QuickProductSheet part={parts} open onOpenChange={value => setDialog(value ? "new" : null)} categories={categories}
      onDone={(id, kind, message, firstVariantId) => { setDialog(null); changed(message); open(id, kind === "UNIT" ? firstVariantId : null); }} />}
    <CategoriesDialog open={dialog === "categories"} onOpenChange={value => setDialog(value ? "categories" : null)} onChanged={refresh} />
    {dialog && typeof dialog === "object" && "fits" in dialog && <BulkCompatibilityDialog key={dialog.fits} open onOpenChange={value => { if (!value) setDialog(null); }}
      variants={[...selected.values()].flatMap(product => (products.find(row => row.id === product.id) ?? product).variants)}
      onDone={message => { setDialog(null); setSelected(new Map()); changed(message); }} />}
    {dialog && typeof dialog === "object" && "group" in dialog && <GroupDialog key={dialog.group} open onOpenChange={value => { if (!value) setDialog(null); }} products={[...selected.values()].map(product => products.find(row => row.id === product.id) ?? product)}
      onDone={(id, message) => { setDialog(null); setSelected(new Map()); changed(message); open(id); }} />}
    {quick && <QuickAdjustDialog key={`${quick.variant.id}:${quick.direction}:${quick.nonce}`} variant={quick.variant} direction={quick.direction} onClose={() => setQuick(null)} onDone={text => { setQuick(null); changed(text); }} />}
  </main>;
}
