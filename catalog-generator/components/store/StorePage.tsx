"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CircleDollarSign, Copy, ExternalLink, Eye, EyeOff, ImageIcon, MonitorSmartphone, Tag } from "lucide-react";
import { useMediaQuery } from "@/components/history/useMediaQuery";
import { Sheet } from "@/components/expenses/Sheet";
import { Notice, focus, primary, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { apiRequest, type Catalog } from "@/lib/api";
import { missingText, parseOwnerStore, parseSavedStore, parseStoreProducts, storeFailure, type OwnerStore, type StoreCounts, type StoreFilter, type StoreProducts } from "@/lib/owner-store-ui.mjs";
import CategoriesTab from "./CategoriesTab";
import DesignTab from "./DesignTab";
import HighlightsTab from "./HighlightsTab";
import ProductsTab from "./ProductsTab";
import StorePreview, { type Design } from "./StorePreview";
import StoreWizard from "./StoreWizard";
import { plural } from "./ui";

const TABS = [{ id: "productos", text: "Productos" }, { id: "diseno", text: "Diseño" }, { id: "banners", text: "Banners y destacados" }, { id: "categorias", text: "Categorías" }] as const;
type TabId = (typeof TABS)[number]["id"];
export type ProductQuery = { q: string; filter: StoreFilter; categoryId: string; page: number };
export type ProductList = { key: string; data: StoreProducts | null; failure: ReturnType<typeof storeFailure> | null };

function Figure({ tint, icon, title, value, tone, sub }: { tint: string; icon: ReactNode; title: string; value: number; tone: string; sub: string }) {
  return <article data-store-figure={title} className={`min-w-0 space-y-2 rounded-2xl border p-3.5 sm:p-4 ${tint}`}>
    <div className="flex items-center gap-2"><span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-full bg-white shadow-sm ${tone}`}>{icon}</span><h3 className="font-medium text-[var(--vy-text)]">{title}</h3></div>
    <p data-figure-value className={`text-3xl font-bold tracking-tight ${tone}`}>{value}</p><p className={`text-sm font-semibold ${tone}`}>{sub}</p>
  </article>;
}

function Figures({ counts }: { counts: StoreCounts | null }) {
  return <section aria-labelledby="store-figures" className="grid grid-cols-2 gap-3 md:grid-cols-4"><h2 id="store-figures" className="sr-only">Resumen de la tienda</h2>
    {counts ? <>
      <Figure tint="border-[#CDEBD8] bg-[#EAF7EF]" tone="text-[#067647]" icon={<Eye className="size-5" />} title="En tienda" value={counts.visible} sub={`${plural(counts.featured, "destacado", "destacados")} · ${counts.offer} en oferta`} />
      <Figure tint="border-[#D6E2FF] bg-[#EEF3FF]" tone="text-[var(--vy-blue-700)]" icon={<EyeOff className="size-5" />} title="Ocultos" value={counts.hidden} sub="Los ocultaste tú" />
      <Figure tint="border-[#F9DBAF] bg-[#FFF3E6]" tone="text-[#B93815]" icon={<ImageIcon className="size-5" />} title="Sin foto" value={counts.noPhoto} sub="No salen hasta tener foto" />
      <Figure tint="border-[#FECDCA] bg-[#FEEFEE]" tone="text-[#B42318]" icon={<CircleDollarSign className="size-5" />} title="Sin precio" value={counts.noPrice} sub="No salen hasta tener precio" />
    </> : [0, 1, 2, 3].map(index => <div key={index} aria-hidden="true" className="h-32 animate-pulse rounded-2xl bg-[#E6EEFF]" />)}
  </section>;
}

/**
 * Catálogo, R6 (docs/catalog-contract.md, 5; design docs/diseno/catalogo.png): what the store shows and how it looks. It edits no data
 * of the products: a row opens its ficha in Inventario. Without a store, the wizard.
 */
export default function StorePage() {
  const params = useSearchParams(), pathname = usePathname();
  const tab: TabId = TABS.find(item => item.id === params.get("seccion"))?.id ?? "productos";
  const wide = useMediaQuery("(min-width: 1280px)");
  const [store, setStore] = useState<OwnerStore | null | undefined>(undefined), [failure, setFailure] = useState<ReturnType<typeof storeFailure> | null>(null), [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState<ProductQuery>({ q: "", filter: "all", categoryId: "", page: 1 }), [list, setList] = useState<ProductList | null>(null);
  // Every saved change refreshes the figures, the list and the preview, once the owner stops for a moment.
  const [revision, setRevision] = useState(0), pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [design, setDesign] = useState<Design | null>(null), [chosen, setChosen] = useState<{ template: Catalog["template"] } | null>(null);
  // Once opened, Diseño stays mounted: what was typed and not saved survives a look at another tab.
  const [designOpened, setDesignOpened] = useState(false);
  const [notice, setNotice] = useState(""), [previewOpen, setPreviewOpen] = useState(false), [askWhatsapp, setAskWhatsapp] = useState(0);
  const publication = useSafeCommand(storeFailure);

  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/store").then(parseOwnerStore).then(value => { if (active) { setStore(value); setFailure(null); } }, error => { if (active) setFailure(storeFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  const storeId = store?.id, listKey = `${storeId}|${query.q}|${query.filter}|${query.categoryId}|${query.page}|${revision}`;
  useEffect(() => {
    if (!storeId) return;
    let active = true;
    const search = new URLSearchParams({ filter: query.filter, page: String(query.page), ...(query.q ? { q: query.q } : {}), ...(query.categoryId ? { categoryId: query.categoryId } : {}) });
    apiRequest<unknown>(`/store/products?${search}`).then(parseStoreProducts).then(data => { if (active) setList({ key: listKey, data, failure: null }); },
      error => { if (active) setList(current => ({ key: listKey, data: current?.data ?? null, failure: storeFailure(error) })); });
    return () => { active = false; };
  }, [storeId, query, listKey]);
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); }, []);
  const changed = useCallback((message?: string) => {
    if (message !== undefined) setNotice(message);
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => setRevision(value => value + 1), 900);
  }, []);
  const open = (next: TabId) => {
    if (tab === "diseno" || next === "diseno") setDesignOpened(true);
    setNotice("");
    // Only the address changes: there is nothing to ask the server, and two quick clicks end in the second tab.
    window.history.replaceState(null, "", next === "productos" ? pathname : `${pathname}?seccion=${next}`);
  };

  const title = <div className="flex min-w-0 items-center gap-4"><span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)] shadow-[0_12px_24px_-16px_rgba(4,80,229,0.7)]"><Tag className="size-7" /></span>
    <div className="min-w-0"><h1 className="text-3xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">Catálogo</h1><p className="text-base text-[var(--vy-text-muted)]">Cómo se ve tu tienda y qué muestra</p></div></div>;
  const shell = "vy-theme mx-auto w-full max-w-[90rem] space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4";
  if (failure || !store) return <main className={shell}>{title}
    {failure ? <Notice title={failure.title} detail={failure.action === "retry" ? "No se pudo cargar tu tienda. Comprueba tu conexión e inténtalo de nuevo." : failure.detail}>
      {failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={() => { setFailure(null); setAttempt(value => value + 1); }} className={secondary}>Reintentar</button>}</Notice>
      : store === undefined ? <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando tu tienda…</p>
        : <StoreWizard onCreated={created => { setStore(created); setNotice("Tu tienda está creada, en borrador. Elige qué productos mostrar y publícala."); }} onReload={() => setAttempt(value => value + 1)} />}
  </main>;

  const address = `${window.location.origin}/c/${encodeURIComponent(store.publicId)}`;
  const publish = (published: boolean) => void publication.run({ action: "storePublication", resourceId: store.id, path: "/store/publication", method: "PUT", withRequestId: true, label: published ? "Publicando…" : "Pasando a borrador…", body: { published } },
    reply => { setStore(parseSavedStore(reply)); setNotice(published ? "Tu tienda ya es pública. Copia el enlace y compártelo." : "Tu tienda está en borrador: tus clientes ya no la ven."); });
  async function copy() {
    try { await navigator.clipboard.writeText(address); setNotice("Enlace copiado."); } catch { setNotice(`Copia el enlace: ${address}`); }
  }
  const counts = list?.data?.counts ?? null;
  const preview = <StorePreview store={store} design={tab === "diseno" ? design : null} revision={revision} onAll={() => { setPreviewOpen(false); open("diseno"); }}
    onTemplate={template => { setPreviewOpen(false); open("diseno"); setChosen({ template }); }} />;
  return <main className={shell}><div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_23.5rem] xl:items-start">
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">{title}
        <div className="flex w-full flex-wrap gap-3 sm:w-auto">
          {store.published && <><button type="button" data-copy-link onClick={() => void copy()} className={`${secondary} min-h-12 flex-1 whitespace-nowrap rounded-2xl sm:flex-none`}><Copy aria-hidden="true" className="size-5" />Copiar enlace</button>
            <a data-view-store href={address} target="_blank" rel="noreferrer" className={`${primary} flex-1 whitespace-nowrap sm:flex-none`}><ExternalLink aria-hidden="true" className="size-5" />Ver tienda<span className="sr-only"> (se abre en otra pestaña)</span></a></>}
          {!wide && <button type="button" data-open-preview onClick={() => setPreviewOpen(true)} className={`${secondary} min-h-12 w-full rounded-2xl sm:w-auto`}><MonitorSmartphone aria-hidden="true" className="size-5" />Vista previa</button>}
        </div></div>
      <p role="status" data-store-notice className={notice ? "break-words rounded-2xl border border-[#C7D7FE] bg-[#F5F8FF] px-4 py-3 text-sm font-medium text-[var(--vy-blue-700)]" : "sr-only"}>{notice}</p>
      {publication.failure && <Notice title={publication.failure.title} detail={publication.failure.detail}>{publication.failure.action === "retry" && <button type="button" onClick={() => void publication.retry()} className={secondary}>Reintentar</button>}
        {publication.failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={publication.clearFailure} className={secondary}>Entendido</button>}</Notice>}
      {!store.published && <section data-store-draft aria-labelledby="store-draft-title" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F9DBAF] bg-[#FFF8F0] px-4 py-3.5">
        <div className="min-w-0 flex-1 basis-72"><h2 id="store-draft-title" className="font-bold text-[var(--vy-text)]">Tu tienda está en borrador</h2>
          <p data-store-missing className="text-sm text-[#8A3B0C]">{store.missing.length ? `Para publicarla falta ${missingText(store.missing)}.` : counts?.visible === 0 ? "Ya la puedes publicar, pero todavía no muestra ningún producto." : "Solo tú la ves. Publícala cuando esté lista."}</p></div>
        {store.missing.length ? <button type="button" data-complete-store onClick={() => { open("diseno"); setAskWhatsapp(value => value + 1); }} className={`${secondary} min-h-12 w-full rounded-2xl sm:w-auto`}>Completar datos</button>
          : <button type="button" data-publish disabled={Boolean(publication.busy)} onClick={() => publish(true)} className={`${primary} w-full sm:w-auto`}>{publication.busy ?? "Publicar tienda"}</button>}
      </section>}
      <Figures counts={counts} />
      <nav aria-label="Secciones de Catálogo" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0"><ul className="inline-flex gap-1 rounded-2xl bg-[#E6ECF8] p-1.5">{TABS.map(item => <li key={item.id}><button type="button" data-tab={item.id} aria-current={tab === item.id ? "page" : undefined} onClick={event => { open(item.id); event.currentTarget.scrollIntoView({ block: "nearest", inline: "center" }); }}
        className={`min-h-11 whitespace-nowrap rounded-xl px-4 text-sm font-semibold sm:text-base ${tab === item.id ? "bg-white text-[var(--vy-text)] shadow-sm" : "text-[#4A5A7D] hover:text-[var(--vy-text)]"} ${focus}`}>{item.text}</button></li>)}</ul></nav>
      {tab === "productos" && <ProductsTab query={query} onQuery={setQuery} list={list} current={list?.key === listKey} onChanged={changed} onReload={() => setRevision(value => value + 1)} />}
      {(tab === "diseno" || designOpened) && <DesignTab key={store.id} shown={tab === "diseno"} store={store} chosen={chosen} askWhatsapp={askWhatsapp} publishing={publication.busy} onDesign={setDesign} onUnpublish={() => publish(false)}
        onUpdated={patch => {
          setStore(current => {
            if (!current) return current;
            const next = { ...current, ...patch };
            return { ...next, missing: [...(next.name.trim() ? [] : ["NAME" as const]), ...(next.whatsappPhone ? [] : ["WHATSAPP" as const])] };
          });
          changed();
        }}
        onDeleted={() => { open("productos"); setDesignOpened(false); setDesign(null); setChosen(null); setList(null); setStore(null); }} />}
      {tab === "banners" && <HighlightsTab store={store} onChanged={changed} />}
      {tab === "categorias" && <CategoriesTab onChanged={changed} />}
    </div>
    {wide ? <aside aria-label="Vista previa de la tienda" className="rounded-3xl bg-white p-5 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] xl:sticky xl:top-4">{preview}</aside>
      : <Sheet open={previewOpen} onOpenChange={setPreviewOpen} title="Así se ve tu tienda">{preview}</Sheet>}
  </div></main>;
}
