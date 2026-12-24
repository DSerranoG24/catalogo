"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, Plus, Sparkles, Trash2 } from "lucide-react";
import { Notice, field, focus, ghost, label, primary, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { apiRequest } from "@/lib/api";
import { BUSINESS_PATH } from "@/lib/business-profile-ui.mjs";
import { parseStoreCategories, storeFailure, type OwnerStore, type StoreCategory } from "@/lib/owner-store-ui.mjs";
import { BENEFIT_ICONS, BRAND_TEMPLATE, BUTTON_TARGETS, buttonOf, colorProblems, hexColor, type ButtonTarget, type DesignData, type SavedBrand, type StoreBrand } from "@/lib/store-brand.mjs";
import { BRAND_SHORTCUTS, brandProblems, exampleTexts, parseBrand, parseDesignData } from "@/lib/store-brand-editor.mjs";
import type { Design } from "./StorePreview";
import { Switch, heading, panel } from "./ui";

const hint = "text-sm font-normal text-[var(--vy-text-muted)]", problem = "text-sm font-medium text-[#B42318]";
type Problems = Record<string, string>;
type Loaded = { saved: SavedBrand; categories: StoreCategory[]; data: DesignData };

/** The editor of «Tecnología Pro» (M-1, docs/catalog-contract.md, 13.4). Nothing is public until «Guardar»; the preview shows each change while it is written. */
export default function BrandEditor({ store, hidden, onDesign, onSaved }: { store: OwnerStore; hidden: boolean; onDesign: (design: Design | null) => void; onSaved: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null), [failure, setFailure] = useState<ReturnType<typeof storeFailure> | null>(null), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([apiRequest<unknown>("/store/brand"), apiRequest<unknown>("/store/categories"), apiRequest<{ result?: { designData?: unknown } }>("/store/preview")])
      .then(([brand, categories, preview]) => { if (active) { setLoaded({ saved: parseBrand(brand), categories: parseStoreCategories(categories).categories.filter(row => !row.hidden), data: parseDesignData(preview.result?.designData) }); setFailure(null); } }, error => { if (active) setFailure(error?.status === 404 && (!error.code || error.code === "ROUTE_NOT_FOUND") ? { title: "«Tu marca» se está publicando", detail: "Tu tienda sigue igual. Inténtalo de nuevo en unos minutos.", action: "reload" } : storeFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  if (failure) return <div hidden={hidden}><Notice title={failure.title} detail={failure.detail || "Comprueba tu conexión e inténtalo de nuevo."}>{failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={() => { setFailure(null); setAttempt(value => value + 1); }} className={secondary}>Reintentar</button>}</Notice></div>;
  if (!loaded) return <p hidden={hidden} role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando tu marca…</p>;
  return <BrandForm key={`${attempt}`} store={store} hidden={hidden} loaded={loaded} onDesign={onDesign} onSaved={onSaved} onReload={() => { setLoaded(null); setAttempt(value => value + 1); }} />;
}

function Section({ id, title, detail, enabled, onEnabled, warning, open, onOpen, bad, children }: { id: string; title: string; detail: string; enabled?: boolean; onEnabled?: (on: boolean) => void; warning?: string; open: boolean; onOpen: () => void; bad: boolean; children?: ReactNode }) {
  const body = `marca-${id}`;
  return <section data-brand-section={id} className="border-t border-[var(--vy-border)] first:border-t-0">
    <div className="flex items-center gap-2 py-1.5"><h3 className="min-w-0 flex-1"><button type="button" data-brand-open={id} aria-expanded={open} aria-controls={body} onClick={onOpen} className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-1 text-left ${focus}`}>
      <ChevronDown aria-hidden="true" className={`size-5 shrink-0 text-[var(--vy-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      <span className="min-w-0"><span className="block font-semibold text-[var(--vy-text)]">{title}{bad && <span className="ml-2 text-sm font-medium text-[#B42318]">Revisa esta parte</span>}</span><span className="block text-sm font-normal text-[var(--vy-text-muted)]">{enabled === false ? "Apagada: tu tienda no la muestra." : detail}</span></span></button></h3>
      {onEnabled && <Switch checked={enabled ?? false} label={`Mostrar ${title}`} onToggle={() => onEnabled(!enabled)} />}</div>
    <div id={body} hidden={!open} className="space-y-4 pb-5 pt-1 sm:pl-9">{warning && <p data-brand-warning={id} className="rounded-xl border border-[#F9DBAF] bg-[#FFF8F0] px-3 py-2 text-sm text-[#8A3B0C]">{warning}</p>}{children}</div>
  </section>;
}

function TextField({ name, title, value, max, long = false, note, optional = false, problems, onChange }: { name: string; title: string; value: string | null; max: number; long?: boolean; note?: string; optional?: boolean; problems: Problems; onChange: (value: string) => void }) {
  const id = useId(), error = problems[name], text = value ?? "", described = [error && `${id}-error`, `${id}-hint`].filter(Boolean).join(" ");
  const shared = { id, value: text, maxLength: max, "data-brand-field": name, "aria-invalid": Boolean(error), "aria-describedby": described };
  return <label htmlFor={id} className={label}>{title}
    {long ? <textarea {...shared} rows={3} className={`${field} py-2`} onChange={event => onChange(event.target.value.replace(/\s*\n\s*/g, " "))} /> : <input {...shared} className={field} onChange={event => onChange(event.target.value)} />}
    {error && <span id={`${id}-error`} role="alert" className={problem}>{error}</span>}
    <span id={`${id}-hint`} className={`${hint} flex justify-between gap-3`}><span>{note ?? (optional ? "Opcional" : "")}</span><span className="shrink-0 tabular-nums">{text.length} de {max}</span></span></label>;
}

/** The colour with the system's picker and as text; under it, how a button of it looks, or why it cannot be used and the closest one that can. */
function ColorField({ name, title, note, value, brand, problems, onChange }: { name: "brand" | "accent"; title: string; note: string; value: string; brand: StoreBrand; problems: Problems; onChange: (value: string) => void }) {
  const id = useId(), color = hexColor(value), error = problems[`colors.${name}`], button = color ? buttonOf(color) : null;
  const suggestion = color ? colorProblems({ brand: hexColor(brand.colors.brand) ?? color, accent: hexColor(brand.colors.accent) ?? color, background: brand.colors.background }).find(row => row.field === name)?.suggestion : undefined;
  return <div className={label}><label htmlFor={id}>{title}</label>
    <div className="flex items-center gap-2"><input type="color" aria-label={`Elegir ${title.toLowerCase()}`} value={color ?? "#000000"} onChange={event => onChange(event.target.value.toUpperCase())} className={`h-11 w-14 shrink-0 cursor-pointer rounded-xl border border-[var(--vy-field-border)] bg-white p-1 ${focus}`} />
      <input id={id} data-brand-field={`colors.${name}`} value={value} maxLength={7} autoComplete="off" spellCheck={false} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`} onChange={event => onChange(event.target.value)} onBlur={() => { if (color) onChange(color); }} className={`${field} font-mono uppercase`} />
      {button && !error && <span aria-hidden="true" data-color-sample={name} className="inline-flex min-h-11 shrink-0 items-center rounded-xl px-3 text-sm font-bold" style={{ background: button.fill, color: button.text }}>Botón</span>}</div>
    {error && <span id={`${id}-error`} role="alert" className={problem}>{error}</span>}
    {error && suggestion && <button type="button" data-use-suggestion={name} onClick={() => onChange(suggestion)} className={`${secondary} justify-self-start`}><span aria-hidden="true" className="size-5 rounded-md border border-black/10" style={{ background: suggestion }} />Usar {suggestion}, el más parecido que se ve bien</button>}
    <span id={`${id}-hint`} className={hint}>{note}</span></div>;
}

function BrandForm({ store, hidden, loaded, onDesign, onSaved, onReload }: { store: OwnerStore; hidden: boolean; loaded: Loaded; onDesign: (design: Design | null) => void; onSaved: () => void; onReload: () => void }) {
  const [saved, setSaved] = useState(loaded.saved), [brand, setBrand] = useState(loaded.saved.brand), [open, setOpen] = useState<string[]>(["colors"]), [tried, setTried] = useState(false), [refused, setRefused] = useState<Problems>({}), [message, setMessage] = useState("");
  const command = useSafeCommand(storeFailure), { data, categories } = loaded;
  const changed = JSON.stringify(brand) !== JSON.stringify(saved.brand), pending = changed || !saved.active, found = brandProblems(brand);
  // A colour is explained at once; what is only empty, after trying to save.
  const problems: Problems = { ...refused, ...Object.fromEntries(Object.entries(found).filter(([path]) => tried || (path.startsWith("colors.") && hexColor(brand.colors[path === "colors.brand" ? "brand" : "accent"])))) };
  useEffect(() => { if (!hidden) onDesign(pending ? { template: BRAND_TEMPLATE, themePreset: null, layoutPreset: null, brand } : null); }, [brand, pending, hidden, onDesign]);

  const edit = <K extends keyof StoreBrand>(section: K, change: Partial<StoreBrand[K]>) => { setMessage(""); setRefused({}); setBrand(current => ({ ...current, [section]: { ...current[section], ...change } })); };
  const toggle = (id: string) => setOpen(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const at = (id: string) => ({ id, open: open.includes(id), onOpen: () => toggle(id), bad: Object.keys(problems).some(path => path.startsWith(`${id}.`)) });
  /** On or off; what is switched on is opened, to be written. */
  const on = (id: "notice" | "cover" | "benefits" | "phones" | "bestSellers" | "service" | "footer") => ({ enabled: brand[id].enabled, onEnabled: (enabled: boolean) => { edit(id, { enabled }); if (enabled) setOpen(current => [...new Set([...current, id])]); } });
  const show = (all: Problems) => { setOpen(current => [...new Set([...current, ...Object.keys(all).map(path => path.split(".")[0]!)])]); requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-brand-field][aria-invalid=true]")?.focus())); };

  async function save() {
    setTried(true); setRefused({}); setMessage("");
    if (Object.keys(found).length) return show(found);
    const colors = { ...brand.colors, brand: hexColor(brand.colors.brand)!, accent: hexColor(brand.colors.accent)! };
    await command.run({ action: "storeBrand", resourceId: store.id, path: "/store/brand", method: "PUT", withRequestId: true, label: "Guardando…", body: { expectedVersion: saved.version, brand: { ...brand, colors } } }, reply => {
      const next = parseBrand(reply); setSaved(next); setBrand(next.brand); setTried(false); setMessage(store.published ? "Cambios guardados. Tus clientes ya los ven." : "Cambios guardados."); onSaved();
    });
  }
  // The server has the last word: what it refuses is shown in its field.
  const [seen, setSeen] = useState(command.failure);
  if (command.failure !== seen) {
    setSeen(command.failure);
    const details = command.failure?.details as { fields?: unknown } | undefined, fields = details?.fields;
    if (fields && typeof fields === "object") { const all = Object.fromEntries(Object.entries(fields).filter((row): row is [string, string] => typeof row[1] === "string")); setRefused(all); setOpen(current => [...new Set([...current, ...Object.keys(all).map(path => path.split(".")[0]!)])]); }
  }
  const discard = () => { setBrand(saved.brand); setTried(false); setRefused({}); command.clearFailure(); setMessage("Descartaste los cambios."); };
  const c = brand.cover, s = brand.service, b = brand.benefits;
  const setButton = (index: number, change: Partial<(typeof c.buttons)[number]>) => edit("cover", { buttons: c.buttons.map((button, position) => position === index ? { ...button, ...change } : button) });
  const setBenefit = (index: number, change: Partial<(typeof b.items)[number]>) => edit("benefits", { items: b.items.map((item, position) => position === index ? { ...item, ...change } : item) });
  const setService = (index: number, change: Partial<(typeof s.items)[number]>) => edit("service", { items: s.items.map((item, position) => position === index ? { ...item, ...change } : item) });

  return <form hidden={hidden} data-brand-editor noValidate aria-label="Marca de la tienda" onSubmit={event => { event.preventDefault(); void save(); }} className={panel}>
    <div className="flex flex-wrap items-start justify-between gap-3 pb-3"><div className="min-w-0 flex-1 basis-64"><h2 className={heading}>Tu marca</h2><p className="mt-1 text-sm text-[var(--vy-text-muted)]">Mira cada cambio en la vista previa. Tus clientes no lo ven hasta que guardes.</p></div>
      <button type="button" data-brand-examples onClick={() => { setMessage(""); setRefused({}); setBrand(exampleTexts); }} className={`${secondary} w-full sm:w-auto`}><Sparkles aria-hidden="true" className="size-5" />Usar textos de ejemplo</button></div>

    <Section {...at("colors")} title="Colores" detail="Marca, resalte y fondo">
      <div className="space-y-2"><p className="text-sm font-medium text-[var(--vy-text)]" id="marca-atajos">Atajos</p><ul aria-labelledby="marca-atajos" className="flex flex-wrap gap-2">{BRAND_SHORTCUTS.map(({ id, name, ...colors }) => { const active = colors.brand === hexColor(brand.colors.brand) && colors.accent === hexColor(brand.colors.accent) && colors.background === brand.colors.background;
        return <li key={id}><button type="button" data-brand-shortcut={id} aria-pressed={active} onClick={() => edit("colors", colors)} className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-semibold text-[var(--vy-text)] ${active ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] hover:border-[var(--vy-blue-600)]"} ${focus}`}>
          <span aria-hidden="true" className="flex overflow-hidden rounded-md border border-black/10">{[colors.background === "DARK" ? "#070B18" : "#F5F7FC", colors.brand, colors.accent].map(color => <span key={color} className="h-5 w-3.5" style={{ background: color }} />)}</span>{name}</button></li>; })}</ul></div>
      <div className="grid gap-4 sm:grid-cols-2"><ColorField name="brand" title="Color de marca" note="Botones, enlaces y lo que está activo." value={brand.colors.brand} brand={brand} problems={problems} onChange={value => edit("colors", { brand: value })} />
        <ColorField name="accent" title="Color de resalte" note="Ofertas y llamados a la acción." value={brand.colors.accent} brand={brand} problems={problems} onChange={value => edit("colors", { accent: value })} /></div>
      <fieldset><legend className="text-sm font-medium text-[var(--vy-text)]">Fondo</legend><div className="mt-1 flex gap-2">{([["DARK", "Oscuro"], ["LIGHT", "Claro"]] as const).map(([id, text]) => <label key={id} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-4 text-sm font-semibold text-[var(--vy-text)] ${brand.colors.background === id ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)]"}`}><input type="radio" name="marca-fondo" value={id} checked={brand.colors.background === id} onChange={() => edit("colors", { background: id })} className="size-4 accent-[var(--vy-blue-600)]" />{text}</label>)}</div>
        <p className={`${hint} mt-1`}>El color de las letras se calcula solo, para que siempre se lea.</p></fieldset>
    </Section>

    <Section {...at("identity")} title="Nombre y logo" detail={brand.identity.name ?? store.name}>
      <div className="flex flex-wrap items-center gap-3">{store.logoUrl ? <Image src={store.logoUrl} alt="Tu logo" width={56} height={56} unoptimized className="size-14 rounded-xl border border-[var(--vy-border)] bg-white object-contain" /> : <p className="text-sm text-[var(--vy-text-muted)]">Todavía no tienes logo: la tienda muestra la inicial de tu nombre.</p>}
        <Link href={BUSINESS_PATH} className={secondary}>{store.logoUrl ? "Cambiar en Mi negocio" : "Subir el logo en Mi negocio"}</Link></div>
      <p className={hint}>El ícono de la pestaña del navegador sale de tu logo.</p>
      <TextField name="identity.name" title="Nombre visible" value={brand.identity.name} max={40} note={`Si lo dejas vacío: ${store.name}`} problems={problems} onChange={name => edit("identity", { name })} />
      <TextField name="identity.highlight" title="Parte del nombre en color" value={brand.identity.highlight} max={40} note="Opcional. Por ejemplo, la última letra." problems={problems} onChange={highlight => edit("identity", { highlight })} />
      <TextField name="identity.slogan" title="Lema corto" value={brand.identity.slogan} max={60} note="Opcional. Sale al pie y al compartir la tienda." problems={problems} onChange={slogan => edit("identity", { slogan })} />
    </Section>

    <Section {...at("notice")} {...on("notice")} title="Barra de aviso" detail="Un texto corto arriba de todo"><TextField name="notice.text" title="Aviso" value={brand.notice.text} max={120} note="Escribe solo lo que cumples." problems={problems} onChange={text => edit("notice", { text })} /></Section>

    <Section {...at("cover")} {...on("cover")} title="Portada" detail="Título, botones e imagen">
      <TextField name="cover.title" title="Título" value={c.title} max={60} problems={problems} onChange={title => edit("cover", { title })} />
      <TextField name="cover.highlight" title="Final del título, en color" value={c.highlight} max={40} optional problems={problems} onChange={highlight => edit("cover", { highlight })} />
      <TextField name="cover.subtitle" title="Subtítulo" value={c.subtitle} max={200} long optional problems={problems} onChange={subtitle => edit("cover", { subtitle })} />
      {c.buttons.map((button, index) => <fieldset key={index} data-brand-button={index} className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3"><legend className="px-1 text-sm font-semibold text-[var(--vy-text)]">Botón {index + 1}</legend>
        <TextField name={`cover.buttons.${index}.text`} title="Texto" value={button.text} max={30} problems={problems} onChange={text => setButton(index, { text })} />
        <div className="grid gap-3 sm:grid-cols-2"><label className={label}>Lleva a<select value={button.target} data-brand-target={index} onChange={event => { const target = event.target.value as ButtonTarget; setButton(index, { target, categoryId: target === "CATEGORY" ? categories[0]?.id ?? null : null }); }} className={field}>{BUTTON_TARGETS.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}</select></label>
          {button.target === "CATEGORY" && <label className={label}>Categoría<select value={button.categoryId ?? ""} data-brand-field={`cover.buttons.${index}.categoryId`} aria-invalid={Boolean(problems[`cover.buttons.${index}.categoryId`])} onChange={event => setButton(index, { categoryId: event.target.value || null })} className={field}>
            <option value="">Elige una</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}{button.categoryId && !categories.some(category => category.id === button.categoryId) && <option value={button.categoryId}>Una que ya no se muestra</option>}</select>{problems[`cover.buttons.${index}.categoryId`] && <span role="alert" className={problem}>{problems[`cover.buttons.${index}.categoryId`]}</span>}</label>}</div>
        {button.target === "OFFERS" && <p className={hint}>Sale solo cuando hay productos en oferta.</p>}{button.target === "WHATSAPP" && !store.whatsappPhone && <p className={hint}>Sale cuando agregues tu WhatsApp en Mi negocio.</p>}
        <button type="button" aria-label={`Quitar el botón ${index + 1}`} onClick={() => edit("cover", { buttons: c.buttons.filter((_, position) => position !== index) })} className={ghost}><Trash2 aria-hidden="true" className="size-4" />Quitar</button></fieldset>)}
      {c.buttons.length < 2 && <button type="button" data-add-cover-button onClick={() => edit("cover", { buttons: [...c.buttons, { text: "", target: "PRODUCTS", categoryId: null }] })} className={secondary}><Plus aria-hidden="true" className="size-5" />Agregar un botón</button>}
      <fieldset><legend className="text-sm font-medium text-[var(--vy-text)]">Imagen</legend>{data.images.length ? <div className="mt-1 flex flex-wrap gap-2">{[{ id: "", title: "Dibujo de un celular", imageUrl: "" }, ...data.images].map(image => <label key={image.id} className={`relative block w-36 cursor-pointer overflow-hidden rounded-xl border-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--vy-blue-600)] ${(c.bannerId ?? "") === image.id ? "border-[var(--vy-blue-600)]" : "border-[var(--vy-border)]"}`}>
        <input type="radio" name="marca-imagen" data-cover-image={image.id} checked={(c.bannerId ?? "") === image.id} onChange={() => edit("cover", { bannerId: image.id || null })} className="sr-only" /><span className="relative block h-20 bg-[#0E1630]">{image.imageUrl && <Image src={image.imageUrl} alt="" fill unoptimized sizes="144px" className="object-cover" />}</span><span className="block truncate px-2 py-1.5 text-sm text-[var(--vy-text)]">{image.title}</span></label>)}</div> : null}
        <p className={`${hint} mt-1`}>{data.images.length ? "Son tus banners activos. El que elijas no se repite abajo." : "Sin imagen sale el dibujo de un celular. Para usar una foto, súbela en «Banners y destacados»."}</p></fieldset>
    </Section>

    <Section {...at("benefits")} {...on("benefits")} title="Beneficios" detail="Hasta cuatro razones para comprarte">
      {b.items.map((item, index) => <fieldset key={index} data-brand-benefit={index} className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3"><legend className="px-1 text-sm font-semibold text-[var(--vy-text)]">Beneficio {index + 1}</legend>
        <label className={label}>Ícono<select value={item.icon} onChange={event => setBenefit(index, { icon: event.target.value })} className={field}>{BENEFIT_ICONS.map(icon => <option key={icon.id} value={icon.id}>{icon.emoji} {icon.name}</option>)}</select></label>
        <TextField name={`benefits.items.${index}.title`} title="Título" value={item.title} max={40} problems={problems} onChange={title => setBenefit(index, { title })} /><TextField name={`benefits.items.${index}.text`} title="Detalle" value={item.text} max={60} optional problems={problems} onChange={text => setBenefit(index, { text })} />
        <button type="button" aria-label={`Quitar el beneficio ${index + 1}`} onClick={() => edit("benefits", { items: b.items.filter((_, position) => position !== index) })} className={ghost}><Trash2 aria-hidden="true" className="size-4" />Quitar</button></fieldset>)}
      {b.items.length < 4 && <button type="button" onClick={() => edit("benefits", { items: [...b.items, { icon: "ESTRELLA", title: "", text: null }] })} className={secondary}><Plus aria-hidden="true" className="size-5" />Agregar un beneficio</button>}
    </Section>

    <Section {...at("phones")} {...on("phones")} title="¿Para qué celular buscas?" detail="Los modelos más vendidos y un buscador" warning={data.models.length ? undefined : "Por ahora no sale: ningún producto de tu tienda tiene compatibilidades. Agrégalas en Inventario, en «También sirve para»."}><TextField name="phones.title" title="Título" value={brand.phones.title} max={60} problems={problems} onChange={title => edit("phones", { title })} /></Section>
    <Section {...at("bestSellers")} {...on("bestSellers")} title="Lo más vendido" detail="De los últimos 30 días, sin decir cuánto vendiste" warning={data.bestSellerIds.length ? undefined : "Por ahora no sale: no hay ventas de productos de tu tienda en los últimos 30 días."}><TextField name="bestSellers.title" title="Título" value={brand.bestSellers.title} max={60} problems={problems} onChange={title => edit("bestSellers", { title })} /></Section>

    <Section {...at("service")} {...on("service")} title="Servicio técnico" detail="Lo que reparas y el botón para cotizar" warning={data.hasService ? undefined : "Por ahora no sale: crea un servicio en Inventario o recibe tu primer equipo en Servicio técnico."}>
      <TextField name="service.title" title="Título" value={s.title} max={60} problems={problems} onChange={title => edit("service", { title })} /><TextField name="service.text" title="Texto junto a la portada" value={s.text} max={200} long optional problems={problems} onChange={text => edit("service", { text })} /><TextField name="service.detail" title="Texto del bloque grande" value={s.detail} max={240} long optional problems={problems} onChange={detail => edit("service", { detail })} />
      {s.items.map((item, index) => <fieldset key={index} data-brand-service={index} className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3"><legend className="px-1 text-sm font-semibold text-[var(--vy-text)]">Servicio {index + 1}</legend><TextField name={`service.items.${index}.name`} title="Nombre" value={item.name} max={40} problems={problems} onChange={name => setService(index, { name })} /><TextField name={`service.items.${index}.detail`} title="Detalle" value={item.detail} max={60} optional problems={problems} onChange={detail => setService(index, { detail })} />
        <button type="button" aria-label={`Quitar el servicio ${index + 1}`} onClick={() => edit("service", { items: s.items.filter((_, position) => position !== index) })} className={ghost}><Trash2 aria-hidden="true" className="size-4" />Quitar</button></fieldset>)}
      {s.items.length < 4 && <button type="button" onClick={() => edit("service", { items: [...s.items, { name: "", detail: null }] })} className={secondary}><Plus aria-hidden="true" className="size-5" />Agregar un servicio</button>}
      <TextField name="service.message" title="Mensaje de WhatsApp" value={s.message} max={300} long note="Con esto te escriben al pulsar «Cotizar». Si eligen un servicio, se agrega su nombre." problems={problems} onChange={message => edit("service", { message })} />
    </Section>
    <Section {...at("footer")} {...on("footer")} title="Pie de la tienda" detail="Dirección, horario, redes y WhatsApp"><p className={hint}>Salen los datos de Mi negocio. <Link href={BUSINESS_PATH} className="font-semibold text-[var(--vy-blue-600)] underline underline-offset-4">Editarlos</Link></p></Section>

    {command.failure && <div className="mt-4"><Notice title={command.failure.title} detail={command.failure.detail}>{command.failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={secondary}>Reintentar</button>}{command.failure.action === "reload" && <button type="button" data-brand-reload onClick={onReload} className={secondary}>Recargar</button>}{command.failure.action === "login" && <Link href="/login" className={secondary}>Iniciar sesión</Link>}</Notice></div>}
    <div className="sticky bottom-20 z-10 -mx-4 mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--vy-border)] bg-white/95 px-4 py-3 sm:-mx-6 sm:px-6 lg:bottom-0"><p role="status" data-brand-status className="min-w-0 flex-1 basis-40 text-sm font-medium text-[var(--vy-text-muted)]">{message || (changed ? "Tienes cambios sin guardar." : pending ? "Guarda para usar esta plantilla." : "Todo está guardado.")}</p>
      <button type="button" data-brand-discard disabled={!changed || Boolean(command.busy)} onClick={discard} className={secondary}>Descartar</button><button type="submit" data-brand-save disabled={!pending || Boolean(command.busy)} className={primary}>{command.busy ?? "Guardar"}</button></div>
  </form>;
}
