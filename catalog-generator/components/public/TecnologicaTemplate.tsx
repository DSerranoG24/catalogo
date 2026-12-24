"use client";

import Image from "next/image";
import Link from "next/link";
import { use, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { reserveLines } from "@/lib/text-lines.mjs";
import LegalLinks from "@/components/legal/LegalLinks";
import type { PublicCatalog, PublicProduct } from "@/lib/api";
import { publicCategoryHref } from "@/lib/public-category";
import { cartAvailabilityText } from "@/lib/public-cart-quote.mjs";
import { publicWhatsAppHref } from "@/lib/public-whatsapp";
import { benefitEmoji, brandPalette, coverButtons, findModels, nameParts, serviceMessage, type BrandColors, type CoverButton, type PhoneModel, type PublicDesign } from "@/lib/store-brand.mjs";
import PublicCatalogHighlights from "./PublicCatalogHighlights";
import type { ProductSortOrder } from "./PublicProductToolbar";
import type { PublicCatalogTemplateProps } from "./PublicCatalogTemplateProps";
import { StorePreviewContext } from "./store-preview";
import styles from "./TecnologicaTemplate.module.css";

/** What only this template uses: the filters by phone and by offer, and the cart, which is in its header. */
export type BrandStoreProps = PublicCatalogTemplateProps & {
  design: PublicDesign; model: string; onSelectModel: (name: string) => void; onlyOffers: boolean; onSelectOffers: (on: boolean) => void; hasOffers: boolean; cartCount: number;
};
const CHIPS = 6;
const goTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "auto" });

/** The colours as variables. The theme of the page (lib/catalog-theme.ts) has the ones of the shared parts. */
function shades(colors: BrandColors) {
  const p = brandPalette(colors);
  return {
    "--b-page": p.page, "--b-panel": p.panel, "--b-raised": p.raised, "--b-text": p.text, "--b-muted": p.muted, "--b-chip": p.chip, "--b-faint": p.faint, "--b-line": p.line, "--b-brand": p.brand, "--b-on-brand": p.onBrand,
    "--b-accent": p.accent, "--b-on-accent": p.onAccent, "--b-link": p.link, "--b-glow": p.glow, "--b-accent-text": p.accentText, "--b-cover-top": p.coverTop, "--b-cover-mid": p.coverMid, "--b-focus": p.link,
    "--b-highlight": p.dark ? p.accentText : p.link, "--b-tint": p.dark ? "rgba(255,255,255,.06)" : "rgba(11,18,34,.05)", "--b-find": p.dark ? "linear-gradient(90deg,#0E1630,#111E44)" : "#FFFFFF", "--b-card-shadow": p.dark ? "none" : "0 0 0 1px rgba(11,18,34,.08), 0 14px 30px -22px rgba(11,18,34,.45)",
  } as CSSProperties;
}

function Brand({ catalog, design, children }: { catalog: PublicCatalog; design: PublicDesign; children?: ReactNode }) {
  const name = design.identity.name ?? catalog.name, [start, middle, end] = nameParts(name, design.identity.highlight);
  return <>{catalog.logoUrl ? <span className={styles.mark} data-image data-catalog-logo><Image src={catalog.logoUrl} alt="" fill unoptimized sizes="38px" /></span> : <span className={styles.mark} aria-hidden="true">{[...name.trim()][0]?.toUpperCase()}</span>}
    <span>{start}{middle && <span className={styles.highlight}>{middle}</span>}{end}{children}</span></>;
}

function Card({ catalog, product, quantity, onAdd, eager }: { catalog: PublicCatalog; product: PublicProduct; quantity: number; onAdd: (product: PublicProduct) => void; eager: boolean }) {
  // The default of Next.js outside the preview.
  const prefetch = use(StorePreviewContext) ? false : undefined;
  const href = `/c/${encodeURIComponent(catalog.publicId)}/producto/${encodeURIComponent(product.slug)}`, image = product.images[0], options = product.variantLabels?.length ?? 0;
  const sale = product.regularPrice !== null && product.discountPercent !== null, out = product.availability === "OUT";
  const detail = [options === 1 ? product.variantLabels![0] : product.category?.name ?? product.brand, options > 1 && `${options} opciones`].filter(Boolean).join(" · ");
  const plus = <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>;
  return <article className={styles.card} data-product-card data-layout="tecnologica">
    <div className={styles.image} data-product-image>{image ? <Image src={image.url} alt={image.alt || product.name} fill unoptimized sizes="(max-width: 600px) 46vw, 290px" loading={eager ? "eager" : "lazy"} /> : <span className={styles.noImage}>Fotografía por añadir</span>}
      {sale ? <span className={styles.tag}>-{product.discountPercent}%</span> : product.hasOffer && <span className={styles.tag}>Oferta</span>}</div>
    <div className={styles.body}>
      <h3 className={styles.name}><Link href={href} prefetch={prefetch}>{product.name}</Link></h3>
      {detail && <p className={styles.detail} data-product-meta>{detail}</p>}
      {product.availability && <p className={styles.stock} data-state={product.availability} data-product-availability={product.availability}>{cartAvailabilityText(product)}{out && " · se puede pedir"}</p>}
      <div className={styles.buy}>
        <p className={styles.price} data-product-price data-on-sale={sale || undefined}>{product.priceFrom && <small>Desde</small>}<b>${product.price.toLocaleString("es-CO")}</b>{sale && <s><span className={styles.hidden}>Antes </span>${product.regularPrice!.toLocaleString("es-CO")}</s>}</p>
        {product.variantId === null ? <Link href={href} prefetch={prefetch} aria-label={`Ver opciones de ${product.name}`} title="Ver opciones" className={styles.add} data-out={out || undefined}>{plus}</Link>
          : <button type="button" onClick={() => onAdd(product)} aria-label={`Añadir ${product.name} a la orden${quantity ? `, ya tienes ${quantity}` : ""}`} title="Agregar al carrito" className={styles.add} data-out={out || undefined}>{plus}{quantity > 0 && <b aria-hidden="true">{quantity}</b>}</button>}
      </div>
    </div>
  </article>;
}

/** «¿Para qué celular buscas?»: the most sold ones and, on asking, all of them with a box to write yours. */
function Phones({ title, models, onSelect }: { title: string; models: PhoneModel[]; onSelect: (name: string) => void }) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), box = useRef<HTMLInputElement>(null), id = useId();
  const found = findModels(models, query);
  const chip = (model: PhoneModel) => <li key={model.name}><button type="button" data-phone-model={model.name} onClick={() => onSelect(model.name)} className={styles.model}>{model.name}</button></li>;
  return <section aria-labelledby={`${id}-title`} data-store-section="phones"><div className={styles.section}><h2 id={`${id}-title`}>{title}</h2></div>
    <div className={styles.find}><div><h3>Encuentra lo que le sirve a tu equipo</h3><p>Te mostramos solo lo compatible con tu modelo.</p></div>
      {!open ? <ul className={styles.models}>{models.slice(0, CHIPS).map(chip)}<li><button type="button" data-all-phones onClick={() => { setOpen(true); requestAnimationFrame(() => box.current?.focus({ preventScroll: true })); }} className={styles.model}>{models.length > CHIPS ? "Ver todos →" : "Buscar mi modelo →"}</button></li></ul>
        : <div className={styles.allModels}><label className={styles.search}><span className={styles.hidden}>Escribe el modelo de tu celular</span><input ref={box} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Escribe tu modelo, por ejemplo A15" /></label>
          <ul className={styles.models}>{found.map(chip)}</ul>{!found.length && <p role="status">No tenemos ese modelo en la lista. Escríbenos y te confirmamos.</p>}</div>}
    </div></section>;
}

/** The room of the texts above the fold, from their first drawing. The sizes are the ones of the CSS module; a phone loses 84 px (86 with its border) in margins. */
const fit = {
  notice: (text: string) => reserveLines(text, { weight: 700, phone: { size: 13, margins: 32 }, computer: { size: 13, width: 1208 } }) as CSSProperties,
  title: (text: string) => reserveLines(text, { weight: 900, phone: { size: 34, spacing: -1.6, margins: 84 }, computer: { size: 48, spacing: -1.6, width: 440 } }) as CSSProperties,
  subtitle: (text: string) => reserveLines(text, { weight: 400, phone: { size: 14.5, margins: 84 }, computer: { size: 16.5, width: 420 } }) as CSSProperties,
  repair: (text: string) => reserveLines(text, { weight: 700, phone: { size: 28, spacing: -0.8, margins: 86 }, computer: { size: 28, spacing: -0.8, width: 373 } }) as CSSProperties,
  repairText: (text: string) => reserveLines(text, { weight: 400, phone: { size: 14.5, margins: 86 }, computer: { size: 14.5, width: 373 } }) as CSSProperties,
};

/** M-1 (docs/catalog-contract.md, 13): «Tecnología Pro», the store with the brand of its business. Order and sizes of docs/diseno/voltinix-tienda.html. */
export default function TecnologicaTemplate({ catalog, design, products, totalProducts, searchQuery, sortOrder, onSearchChange, onSortChange, page, pageCount, onPageChange, quantities, categories, selectedCategory, onSelectCategory, onAdd, model, onSelectModel, onlyOffers, onSelectOffers, hasOffers, cartCount }: BrandStoreProps) {
  const preview = use(StorePreviewContext), search = useRef<HTMLInputElement>(null), { cover, benefits, phones, service } = design;
  const filtering = Boolean(selectedCategory || searchQuery.trim() || model || onlyOffers), byId = new Map(catalog.products.map(product => [product.id, product]));
  const bestSellers = design.bestSellers?.productIds.flatMap(id => byId.get(id) ?? []) ?? [];
  const buttons = coverButtons(cover?.buttons ?? [], { categoryIds: categories.map(category => category.id), hasOffers, whatsapp: Boolean(catalog.whatsappPhone) });
  const contact = publicWhatsAppHref(catalog.whatsappPhone, catalog.whatsappMessage?.trim() || `Hola, quisiera más información sobre ${catalog.name}.`);
  const quote = (name?: string) => service ? publicWhatsAppHref(catalog.whatsappPhone, serviceMessage(service.message, name)) ?? undefined : undefined;
  // The banner used in the cover is not repeated below it.
  const others = { ...catalog, featuredProducts: [], banners: catalog.banners.filter(banner => banner.imageUrl !== cover?.imageUrl) };

  useEffect(() => {
    if (preview) return;
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]"))) return;
      event.preventDefault(); search.current?.focus();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [preview]);

  // The sections give way to the list: it is shown from its start.
  useEffect(() => { if (filtering && !preview) goTo("productos"); }, [filtering, preview]);

  function press(button: CoverButton) {
    if (button.target === "CATEGORY") onSelectCategory(button.categoryId!); else if (button.target === "OFFERS") onSelectOffers(true); else goTo("productos");
  }
  const card = (product: PublicProduct, eager = false) => <Card key={product.id} catalog={catalog} product={product} quantity={quantities[product.id] ?? 0} onAdd={onAdd} eager={eager} />;
  const examples = phones?.models.slice(0, 2).map(item => `«${item.name}»`).join(", ");
  const heading = onlyOffers ? "Ofertas" : model ? `Para ${model}` : searchQuery.trim() ? "Resultados" : categories.find(category => category.id === selectedCategory)?.name ?? "Todos los productos";
  const clear = () => { onSearchChange(""); onSelectModel(""); onSelectOffers(false); if (selectedCategory) onSelectCategory(""); requestAnimationFrame(() => window.scrollTo(0, 0)); };

  const listing = <section id="productos" aria-labelledby="productos-titulo" className={styles.products} data-store-section="products">
    <div className={styles.section}><h2 id="productos-titulo">{heading}</h2>
      <div className={styles.tools}><p aria-live="polite">{totalProducts} {totalProducts === 1 ? "producto" : "productos"}</p>
        <label className={styles.sort}><span className={styles.hidden}>Ordenar productos</span><select aria-label="Ordenar productos" value={sortOrder} onChange={event => onSortChange(event.target.value as ProductSortOrder)}>
          <option value="store">Orden de la tienda</option><option value="price-asc">Menor precio</option><option value="price-desc">Mayor precio</option><option value="name-asc">Nombre A–Z</option></select></label></div></div>
    {(model || onlyOffers) && <ul className={styles.filters}>{model && <li><button type="button" data-clear-model onClick={() => onSelectModel("")} className={styles.filter}>Para: {model}<span aria-hidden="true">✕</span><span className={styles.hidden}>, quitar</span></button></li>}
      {onlyOffers && <li><button type="button" data-clear-offers onClick={() => onSelectOffers(false)} className={styles.filter}>Solo ofertas<span aria-hidden="true">✕</span><span className={styles.hidden}>, quitar</span></button></li>}</ul>}
    {products.length ? <div className={styles.grid}>{products.map((product, index) => card(product, filtering && index < 2))}</div>
      : <div className={styles.empty}><p>{filtering ? "No encontramos productos con esa búsqueda." : "Pronto habrá novedades en esta tienda."}</p>{filtering && <button type="button" onClick={clear} className={styles.more} style={{ margin: "8px 0 0" }}>Ver todos los productos</button>}</div>}
    {pageCount > 1 && <nav aria-label="Paginación del catálogo" className={styles.pages}><p>{(page - 1) * 20 + 1}–{Math.min(page * 20, totalProducts)} de {totalProducts} productos</p>
      <div><button type="button" aria-label="Página anterior" disabled={page <= 1} onClick={() => { onPageChange(page - 1); goTo("productos"); }}>←</button><span aria-live="polite">Página {page} de {pageCount}</span><button type="button" aria-label="Página siguiente" disabled={page >= pageCount} onClick={() => { onPageChange(page + 1); goTo("productos"); }}>→</button></div></nav>}
  </section>;

  const serviceBlock = service && <section id="servicio" aria-labelledby="servicio-titulo" className={styles.service} data-single={!service.items.length || undefined} data-store-section="service">
    <div className={styles.serviceText}><h2 id="servicio-titulo">Servicio técnico <span>{catalog.name}</span></h2>{service.detail && <p>{service.detail}</p>}
      {quote() && <a href={quote()} target="_blank" rel="noopener noreferrer" data-quote-service className={styles.button} style={service.detail ? undefined : { marginTop: 24 }}>Cotizar mi reparación</a>}</div>
    {service.items.length > 0 && <ul className={styles.jobs}>{service.items.map((item, index) => <li key={index}><b>{item.name}</b>{item.detail && <small>{item.detail}</small>}{quote() && <a href={quote(item.name)} target="_blank" rel="noopener noreferrer" data-quote-service={item.name} aria-label={`Cotizar ${item.name} por WhatsApp`}>Cotiza →</a>}</li>)}</ul>}
  </section>;

  const networks = [["Instagram", catalog.instagramUrl], ["Facebook", catalog.facebookUrl], ["TikTok", catalog.tiktokUrl]].filter((row): row is [string, string] => Boolean(row[1]));
  return <div className={styles.root} style={shades(design.colors)} data-store-design="TECNOLOGICA" data-background={design.colors.background}>
    {design.notice && <p className={`${styles.top} ${styles.fit}`} style={fit.notice(design.notice.text)} data-store-section="notice">{design.notice.text}</p>}
    <header className={styles.header}>
      <div className={styles.sticky}><div className={`${styles.wrap} ${styles.bar}`}>
        <a href={`/c/${encodeURIComponent(catalog.publicId)}`} className={styles.logo} data-catalog-identity><Brand catalog={catalog} design={design} /></a>
        <label className={styles.search}><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="2" fill="none" /><path d="M12.5 12.5L16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          <span className={styles.hidden}>Buscar productos</span><input ref={search} type="search" value={searchQuery} onChange={event => onSearchChange(event.target.value)} placeholder={examples ? `Busca tu modelo: ${examples}…` : "Busca por producto, marca o modelo…"} />
          {searchQuery ? <button type="button" aria-label="Limpiar búsqueda" onClick={() => onSearchChange("")} className={styles.clear}>✕</button> : <kbd aria-hidden="true">/</kbd>}</label>
        {service && <a href="#servicio" onClick={event => { if (filtering) { event.preventDefault(); clear(); requestAnimationFrame(() => requestAnimationFrame(() => goTo("servicio"))); } }} className={styles.serviceLink}><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M13.5 3a3 3 0 00-4 4L4 12.5 5.5 14 11 8.5a3 3 0 004-4L13 6.5 11.5 5z" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinejoin="round" /></svg>Servicio técnico</a>}
        <Link href={`/c/${encodeURIComponent(catalog.publicId)}/carrito`} prefetch={false} data-catalog-cart-link aria-label={`Abrir carrito, ${cartCount} ${cartCount === 1 ? "unidad" : "unidades"}`} className={styles.cart}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h2l2 9h8l2-6H6.3" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinejoin="round" /><circle cx="8" cy="16.5" r="1.3" fill="currentColor" /><circle cx="14.5" cy="16.5" r="1.3" fill="currentColor" /></svg>{cartCount > 0 && <b data-catalog-cart-count aria-hidden="true">{cartCount > 99 ? "99+" : cartCount}</b>}</Link>
        <span className={styles.hidden} aria-live="polite" aria-atomic="true" data-catalog-cart-announcement>Carrito: {cartCount} {cartCount === 1 ? "unidad" : "unidades"}</span>
      </div></div>
      {categories.length > 0 && <nav aria-label="Categorías" className={styles.catsLine}><ul className={`${styles.wrap} ${styles.cats}`}>
        {[{ id: "", name: "Todo" }, ...categories].map(category => { const active = category.id ? selectedCategory === category.id : !filtering; return <li key={category.id}><a href={publicCategoryHref(catalog.publicId, category.id)} aria-current={active ? "true" : undefined} data-category={category.id} className={styles.cat}
          onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); if (category.id) onSelectCategory(category.id); else clear(); }}><span>{!category.id && <span aria-hidden="true" style={{ display: "contents" }}>⚡</span>}{category.name}</span></a></li>; })}</ul></nav>}
    </header>

    <div className={styles.wrap}>
      {!cover && <h1 className={styles.hidden}>{design.identity.name ?? catalog.name}</h1>}
      {filtering ? <>{cover && <h1 className={styles.hidden}>{design.identity.name ?? catalog.name}</h1>}{listing}</> : <>
        {(cover || service) && <div className={styles.hero} data-single={!(cover && service) || undefined}>
          {cover && <section className={`${styles.banner} ${styles.cover}`} aria-labelledby="portada-titulo" data-store-section="cover">
            {cover.imageUrl ? <><Image src={cover.imageUrl} alt="" fill unoptimized preload sizes="(max-width: 1000px) 100vw, 740px" className={styles.photo} /><div className={styles.shade} /></> : <><div className={styles.ring} aria-hidden="true" /><div className={styles.phone} aria-hidden="true" /></>}
            <h1 id="portada-titulo" className={styles.fit} style={fit.title([cover.title, cover.highlight].filter(Boolean).join(" "))}>{cover.title}{cover.highlight && <> <span>{cover.highlight}</span></>}</h1>{cover.subtitle && <p className={styles.fit} style={fit.subtitle(cover.subtitle)}>{cover.subtitle}</p>}
            {buttons.length > 0 && <div className={styles.buttons} style={cover.subtitle ? undefined : { marginTop: 26 }}>{buttons.map((button, index) => { const look = { className: styles.button, "data-outline": index > 0 || undefined, "data-cover-button": button.target };
              return button.target === "WHATSAPP" ? <a key={index} {...look} href={contact ?? undefined} target="_blank" rel="noopener noreferrer">{button.text}</a> : <button key={index} type="button" {...look} onClick={() => press(button)}><span>{button.text}{index === 0 && <span aria-hidden="true"> →</span>}</span></button>; })}</div>}
          </section>}
          {service && <section className={`${styles.banner} ${styles.repair}`} aria-label="Servicio técnico" data-store-section="repair"><span className={styles.badge}><span aria-hidden="true">🔧 </span>Servicio técnico</span>
            <h2 className={styles.fit} style={fit.repair(service.title)}>{service.title}</h2>{service.text && <p className={styles.fit} style={fit.repairText(service.text)}>{service.text}</p>}<ol className={styles.steps}><li>1. Escríbenos</li><li>2. Cotizamos</li><li>3. Reparamos</li></ol>
            {quote() && <a href={quote()} target="_blank" rel="noopener noreferrer" data-quote-service className={styles.button}>Cotizar por WhatsApp</a>}</section>}
        </div>}
        {benefits && benefits.items.length > 0 && <ul className={styles.perks} style={{ "--count": benefits.items.length } as CSSProperties} data-store-section="benefits" aria-label="Por qué comprar aquí">{benefits.items.map((item, index) => <li key={index} className={styles.perk}><span aria-hidden="true">{benefitEmoji(item.icon)}</span><div><b>{item.title}</b>{item.text && <small>{item.text}</small>}</div></li>)}</ul>}
        {others.banners.length > 0 && <div className={styles.banners}><PublicCatalogHighlights catalog={others} quantities={quantities} onAdd={onAdd} onSelectCategory={onSelectCategory} /></div>}
        {phones && <Phones title={phones.title} models={phones.models} onSelect={onSelectModel} />}
        {bestSellers.length > 0 && <section aria-labelledby="mas-vendido-titulo" data-store-section="bestSellers"><div className={styles.section}><h2 id="mas-vendido-titulo">{design.bestSellers!.title}</h2><a href="#productos" className={styles.more}>Ver todo →</a></div><div className={styles.grid}>{bestSellers.map(product => card(product))}</div></section>}
        {catalog.featuredProducts.length > 0 && <section aria-labelledby="destacados-titulo" data-store-section="featured"><div className={styles.section}><h2 id="destacados-titulo">Destacados</h2></div><ul className={styles.row} tabIndex={0} aria-label="Productos destacados">{catalog.featuredProducts.map(product => <li key={product.id}>{card(product)}</li>)}</ul></section>}
        {bestSellers.length ? <>{serviceBlock}{listing}</> : <>{listing}{serviceBlock}</>}
      </>}

      <footer className={styles.footer} data-store-section="footer">
        {design.footer && <div className={styles.columns} style={{ "--count": service && quote() ? 3 : 2 } as CSSProperties}>
          <div><div className={styles.logo}><Brand catalog={catalog} design={design} /></div>{design.identity.slogan ?? catalog.description}</div>
          <div><h2>Tienda</h2><ul>{categories.slice(0, 3).map(category => <li key={category.id}><button type="button" onClick={() => onSelectCategory(category.id)}>{category.name}</button></li>)}{hasOffers && <li><button type="button" onClick={() => onSelectOffers(true)}>Ofertas</button></li>}
            <li><Link href={`/c/${encodeURIComponent(catalog.publicId)}/carrito`} prefetch={false}>Mi carrito</Link></li></ul></div>
          {service && quote() && <div><h2>Servicio técnico</h2><ul><li><a href={quote()} target="_blank" rel="noopener noreferrer">Cotizar</a></li>{service.items.slice(0, 3).map((item, index) => <li key={index}><a href={quote(item.name)} target="_blank" rel="noopener noreferrer">{item.name}</a></li>)}</ul></div>}
          <div id="contacto"><h2>Visítanos</h2><ul>{catalog.address && <li className={styles.pre}>{catalog.mapUrl ? <a href={catalog.mapUrl} target="_blank" rel="noreferrer">{catalog.address}</a> : catalog.address}</li>}{!catalog.address && catalog.mapUrl && <li><a href={catalog.mapUrl} target="_blank" rel="noreferrer">Ver ubicación</a></li>}
            {catalog.businessHours && <li className={styles.pre}>{catalog.businessHours}</li>}{contact && <li><a href={contact} target="_blank" rel="noopener noreferrer">WhatsApp</a></li>}{catalog.phone && <li><a href={`tel:${catalog.phone.replace(/[^+\d]/g, "")}`}>{catalog.phone}</a></li>}{catalog.email && <li><a href={`mailto:${catalog.email}`}>{catalog.email}</a></li>}
            {networks.map(([name, url]) => <li key={name}><a href={url} target="_blank" rel="noreferrer">{name}</a></li>)}</ul></div>
        </div>}
        <LegalLinks /><p className={styles.made}>Tienda creada con Vitrinaya</p>
      </footer>
    </div>
    {contact && <a href={contact} target="_blank" rel="noopener noreferrer" aria-label="Pedir más información por WhatsApp" className={styles.whatsapp}><svg width="30" height="30" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 2a7 7 0 00-6 10.6L2 16l3.5-1A7 7 0 109 2z" fill="#fff" /><path d="M6.5 6.5c.4 1.6 1.6 3.2 3.4 4l.9-.9 1.5.6c-.3 1-1.2 1.4-2 1.2-2-.5-3.9-2.4-4.4-4.4-.2-.8.2-1.7 1.2-2l.6 1.5z" fill="#12813F" /></svg></a>}
  </div>;
}
