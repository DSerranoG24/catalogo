"use client";

import Link from "next/link";
import Image from "next/image";
import { PhotoError, preparePhoto } from "@/lib/photo-compress.mjs";
import { appendPhoto, sendPhotoForm } from "@/lib/photo-upload";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type HTMLInputTypeAttribute, type ReactNode } from "react";
import { FileText, HandCoins, ImagePlus, ShoppingBag, Tag } from "lucide-react";
import { field, label, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { heading, panel } from "@/components/store/ui";
import { apiRequest } from "@/lib/api";
import { businessBody, businessErrors, businessFailure, businessForm, countryOptions, fieldErrors, parseBusiness, parseSavedBusiness, sameForm, type Business, type BusinessErrors, type BusinessField, type BusinessForm } from "@/lib/business-profile-ui.mjs";
import SettingsHeader, { settingsShell } from "./SettingsHeader";

const muted = "text-sm font-normal text-[var(--vy-text-muted)]", problem = "text-sm font-medium text-[#B42318]";
const USES = [
  { icon: Tag, title: "Tu tienda", text: "Nombre, logo, contacto, horario y redes." },
  { icon: FileText, title: "Cotizaciones", text: "NIT, contacto y condiciones de las nuevas. Las ya emitidas no cambian; solo muestran el logo actual." },
  { icon: ShoppingBag, title: "Pedidos", text: "Llegan a tu WhatsApp, y el comprobante lleva tu nombre." },
  { icon: HandCoins, title: "Cartera", text: "Los recordatorios y los recibos de abono dicen quién escribe." },
];
/** What the owner chose for the logo and is not saved yet. The operation stays the same when the send is repeated. */
type LogoChange = { file: File | null; url: string | null; operationId: string };

function Card({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className={`${panel} min-w-0`}><h2 id={id} className={heading}>{title}</h2>{text && <p className={`mt-1 ${muted}`}>{text}</p>}<div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div></section>;
}

/** Ajustes → Mi negocio (C-7, docs/catalog-contract.md, 4.7): the only place where the data of the business are changed. */
export default function BusinessProfilePage() {
  const [data, setData] = useState<Business | null>(null), [form, setForm] = useState<BusinessForm | null>(null), [failure, setFailure] = useState<ReturnType<typeof businessFailure> | null>(null), [attempt, setAttempt] = useState(0);
  const [errors, setErrors] = useState<BusinessErrors>({}), [notice, setNotice] = useState("");
  const [logo, setLogo] = useState<LogoChange | null>(null), [logoBusy, setLogoBusy] = useState(false), [logoFailure, setLogoFailure] = useState<{ text: string; reload?: boolean } | null>(null);
  const command = useSafeCommand(businessFailure), picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/business-profile").then(parseBusiness).then(value => { if (active) { setData(value); setForm(businessForm(value.profile)); setFailure(null); } }, error => { if (active) setFailure(businessFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  const logoPreview = logo?.url;
  useEffect(() => () => { if (logoPreview) URL.revokeObjectURL(logoPreview); }, [logoPreview]);
  // The server names the wrong fields; each one shows its message.
  const failed = command.failure, rejected: BusinessErrors = failed?.code === "INVALID_BUSINESS_INPUT" ? fieldErrors(failed.details) : {};
  useEffect(() => { if (failed?.code === "INVALID_BUSINESS_INPUT") document.querySelector<HTMLElement>("[data-business-form] [aria-invalid=true]")?.focus(); }, [failed]);
  const countries = useMemo(() => countryOptions(data?.profile.country), [data?.profile.country]);

  const reload = () => { command.clearFailure(); setFailure(null); setErrors({}); setLogo(null); setLogoFailure(null); setNotice(""); setData(null); setForm(null); setAttempt(value => value + 1); };
  if (!data || !form) return <main className={settingsShell}><SettingsHeader current="Mi negocio" />
    {failure ? <Notice title={failure.title} detail={failure.action === "retry" ? "No se pudieron cargar los datos de tu negocio. Comprueba tu conexión e inténtalo de nuevo." : failure.detail}>
      {failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={reload} className={secondary}>Reintentar</button>}</Notice>
      : <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando los datos de tu negocio…</p>}
  </main>;

  const changed = !data.saved || !sameForm(form, businessForm(data.profile)), busy = command.busy ?? (logoBusy ? "Guardando el logo…" : null);
  const messages: BusinessErrors = { ...rejected, ...errors };
  const shownLogo = logo ? logo.url : data.profile.logoUrl;
  const change = (name: BusinessField, value: string) => { setForm(current => current && { ...current, [name]: value }); setErrors({ ...messages, [name]: undefined, ...(name === "country" ? { whatsappPhone: undefined } : {}) }); if (failed?.code === "INVALID_BUSINESS_INPUT") command.clearFailure(); setNotice(""); };
  const show = (found: BusinessErrors) => { setErrors(found); const first = Object.keys(form).find(name => found[name as BusinessField]); if (first) requestAnimationFrame(() => document.getElementById(`business-${first}`)?.focus()); };
  function pick(file?: File) {
    if (picker.current) picker.current.value = "";
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { setLogoFailure({ text: "Elige una imagen PNG, JPG o WebP." }); return; }
    setLogoFailure(null); setNotice(""); setLogo({ file, url: URL.createObjectURL(file), operationId: crypto.randomUUID() });
  }
  async function saveLogo(version: number, change: LogoChange) {
    setLogoBusy(true); setLogoFailure(null);
    try {
      let body: FormData | string = JSON.stringify({ operationId: change.operationId, expectedVersion: version });
      if (change.file) { body = new FormData(); body.set("operationId", change.operationId); body.set("expectedVersion", String(version)); appendPhoto(body, await preparePhoto(change.file, "logo")); }
      setData(parseSavedBusiness(body instanceof FormData ? await sendPhotoForm<unknown>("/business-profile/logo", body) : await apiRequest<unknown>("/business-profile/logo", { method: "DELETE", body })));
      setLogo(null); setNotice("Datos guardados. Ya se usan en todo el panel y en tu tienda.");
    } catch (error) { const { title, detail, action } = error instanceof PhotoError ? { title: "No se pudo preparar la imagen", detail: error.message, action: null } : businessFailure(error); setLogoFailure({ text: `Los demás datos están guardados, pero el logo no. ${title}. ${action === "retry" ? "Pulsa «Guardar» para intentarlo otra vez." : action === "reload" ? "Recarga la página." : detail}`, reload: action === "reload" }); }
    finally { setLogoBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!data || !form || busy) return;
    const found = businessErrors(form);
    if (Object.keys(found).length) { show(found); return; }
    setErrors({}); setNotice("");
    const stored = { current: data };
    if (changed) {
      const done = await command.run({ action: "businessProfile", resourceId: "own", path: "/business-profile", method: "PUT", withRequestId: true, label: "Guardando…", body: { expectedVersion: data.version, ...businessBody(form) } }, reply => {
        stored.current = parseSavedBusiness(reply); setData(stored.current); setForm(businessForm(stored.current.profile));
      });
      if (!done) return;
    }
    if (logo) await saveLogo(stored.current.version, logo); else setNotice("Datos guardados. Ya se usan en todo el panel y en tu tienda.");
  }

  const input = (name: BusinessField, text: string, options: { max: number; type?: HTMLInputTypeAttribute; rows?: number; placeholder?: string; hint?: string; wide?: boolean; autoComplete?: string; required?: boolean }) => {
    const id = `business-${name}`, message = messages[name], described = [message && `${id}-error`, options.hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
    const shared = { id, value: form[name], maxLength: options.max, placeholder: options.placeholder, autoComplete: options.autoComplete ?? "off", disabled: Boolean(busy), "aria-invalid": Boolean(message), "aria-describedby": described, "aria-required": options.required };
    return <div className={`${label} content-start ${options.wide ? "sm:col-span-2" : ""}`}><label htmlFor={id}>{text}{!options.required && <span className="font-normal text-[var(--vy-text-muted)]"> (opcional)</span>}</label>
      {options.rows ? <textarea {...shared} rows={options.rows} onChange={event => change(name, event.target.value)} className={`${field} py-2.5`} /> : <input {...shared} type={options.type ?? "text"} inputMode={options.type === "tel" ? "tel" : options.type === "url" ? "url" : undefined} onChange={event => change(name, event.target.value)} className={field} />}
      {message && <span id={`${id}-error`} role="alert" className={problem}>{message}</span>}
      {options.hint && <span id={`${id}-hint`} className={muted}>{options.hint}</span>}</div>;
  };
  const url = (name: BusinessField, text: string, placeholder: string, wide = false) => input(name, text, { max: 2048, type: "url", placeholder, wide });
  return <main className={settingsShell}><SettingsHeader current="Mi negocio" />
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_23.5rem] xl:items-start">
      <form noValidate data-business-form aria-label="Mi negocio" onSubmit={event => void save(event)} className="min-w-0 space-y-5">
        {!data.saved && <section data-business-proposal aria-labelledby="business-proposal-title" className="rounded-2xl border border-[#F9DBAF] bg-[#FFF8F0] px-4 py-3.5"><h2 id="business-proposal-title" className="font-bold text-[var(--vy-text)]">{data.profile.businessName ? "Revisa los datos y guárdalos" : "Completa los datos de tu negocio"}</h2>
          <p className="text-sm text-[#8A3B0C]">{data.profile.businessName ? "Son los que ya tenía tu tienda y todavía no están guardados aquí. Cuando los guardes, la tienda, las cotizaciones y los mensajes usarán solo estos." : "Los escribes una sola vez y los usan la tienda, las cotizaciones y los mensajes. Puedes empezar por el nombre y el WhatsApp."}</p></section>}
        <Card title="Identidad" text="Cómo te reconocen tus clientes.">
          <div className="flex min-w-0 flex-wrap items-center gap-4 sm:col-span-2"><div data-business-logo className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[#F8FAFF]">
            {shownLogo ? <Image src={shownLogo} alt="Logo del negocio" width={80} height={80} unoptimized className="size-full object-contain" /> : <ImagePlus aria-hidden="true" className="size-7 text-[#7A879F]" />}</div>
            <div className="min-w-0 flex-1 basis-52"><p className="font-semibold text-[var(--vy-text)]">Logo</p><p className={muted}>{logo ? "Se cambia cuando guardes." : "PNG, JPG o WebP. Se reduce sola antes de subir."}</p></div>
            <div className="flex flex-wrap gap-2"><input ref={picker} id="business-logo-file" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Archivo del logo" tabIndex={-1} className="sr-only" onChange={event => pick(event.target.files?.[0])} />
              <button type="button" disabled={Boolean(busy)} onClick={() => picker.current?.click()} className={secondary}>{shownLogo ? "Cambiar logo" : "Elegir logo"}</button>
              {logo ? <button type="button" disabled={Boolean(busy)} onClick={() => { setLogo(null); setLogoFailure(null); }} className={secondary}>Deshacer</button>
                : data.profile.logoUrl && <button type="button" disabled={Boolean(busy)} onClick={() => { setNotice(""); setLogo({ file: null, url: null, operationId: crypto.randomUUID() }); }} className={secondary}>Quitar</button>}</div></div>
          {input("businessName", "Nombre comercial", { max: 100, required: true, autoComplete: "organization", placeholder: "Celulares DSerrano" })}
          {input("nit", "NIT", { max: 30, placeholder: "900.123.456-7", hint: "Sale en las cotizaciones." })}
          {input("description", "Descripción", { max: 500, rows: 3, wide: true, hint: "Una o dos frases para la cabecera de tu tienda." })}
        </Card>
        <Card title="Contacto" text="El WhatsApp recibe los pedidos: sin él no se puede publicar la tienda.">
          <div className={`${label} content-start`}><label htmlFor="business-country">País</label>
            <select id="business-country" value={form.country} disabled={Boolean(busy)} aria-invalid={Boolean(messages.country)} aria-describedby="business-country-hint" onChange={event => change("country", event.target.value)} className={field}>{countries.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}</select>
            {messages.country && <span role="alert" className={problem}>{messages.country}</span>}
            <span id="business-country-hint" className={muted}>Sirve para entender los números de WhatsApp.</span></div>
          {input("whatsappPhone", "WhatsApp", { max: 25, type: "tel", autoComplete: "tel", placeholder: form.country === "CO" ? "300 123 4567" : "+52 55 1234 5678", hint: form.country === "CO" ? "Un celular colombiano, o un número con + y el código del país." : "Con + y el código del país." })}
          {input("phone", "Teléfono", { max: 30, type: "tel", placeholder: "601 234 5678" })}
          {input("email", "Correo", { max: 254, type: "email", autoComplete: "email", placeholder: "hola@mitienda.com" })}
          {input("whatsappMessage", "Mensaje sugerido de WhatsApp", { max: 500, rows: 2, wide: true, placeholder: "Hola, quisiera más información sobre sus productos.", hint: "Aparece escrito cuando un cliente te escribe desde la tienda. Lo puede cambiar antes de enviarlo." })}
        </Card>
        <Card title="Ubicación y horario">
          {input("address", "Dirección", { max: 250, autoComplete: "street-address", wide: true })}
          {url("mapUrl", "Enlace del mapa", "https://maps.google.com/…", true)}
          {input("businessHours", "Horario de atención", { max: 500, rows: 2, wide: true, placeholder: "Lunes a sábado, 9:00 a. m. a 7:00 p. m." })}
        </Card>
        <Card title="Redes sociales" text="Los enlaces completos. Los vacíos no salen en la tienda.">
          {url("instagramUrl", "Instagram", "https://instagram.com/mitienda")}{url("facebookUrl", "Facebook", "https://facebook.com/mitienda")}{url("tiktokUrl", "TikTok", "https://tiktok.com/@mitienda")}
        </Card>
        <Card title="Cotizaciones">
          {input("quotationTerms", "Condiciones", { max: 4000, rows: 5, wide: true, placeholder: "Formas de pago, entrega, garantía…", hint: "Salen en cada cotización nueva. Las ya emitidas conservan las suyas." })}
        </Card>
        {failed && <Notice title={failed.title} detail={failed.detail}>
          {failed.action === "retry" && <button type="button" onClick={() => document.querySelector<HTMLFormElement>("[data-business-form]")?.requestSubmit()} className={secondary}>Reintentar</button>}
          {failed.action === "reload" && <button type="button" data-business-reload onClick={reload} className={secondary}>Recargar</button>}
          {failed.action === "login" && <Link href="/login" className={secondary}>Iniciar sesión</Link>}</Notice>}
        {logoFailure && <p role="alert" data-logo-failure className="rounded-2xl border border-[#F4C7C2] bg-[#FEF3F2] p-4 text-sm text-[#7A271A]">{logoFailure.text}{logoFailure.reload && <button type="button" onClick={reload} className={`${secondary} ml-3`}>Recargar</button>}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3"><p role="status" data-business-notice className={`min-w-0 flex-1 basis-60 text-sm font-medium ${notice ? "text-[#067647]" : "text-[var(--vy-text-muted)]"}`}>{notice || (data.saved && (changed || logo) ? "Tienes cambios sin guardar." : "")}</p>
          <button type="submit" data-business-save disabled={Boolean(busy) || (!changed && !logo)} className={`${primary} w-full sm:w-auto sm:min-w-44`}>{busy ?? "Guardar"}</button></div>
      </form>
      <aside aria-labelledby="business-uses" className={`${panel} xl:sticky xl:top-4`}><h2 id="business-uses" className={heading}>Dónde se usa</h2><p className={`mt-1 ${muted}`}>Lo cambias aquí una vez y cambia en todas partes.</p>
        <ul className="mt-4 space-y-4">{USES.map(item => <li key={item.title} className="flex gap-3"><span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#E8EFFE] text-[var(--vy-blue-600)]"><item.icon className="size-5" /></span><div className="min-w-0"><h3 className="font-semibold text-[var(--vy-text)]">{item.title}</h3><p className={muted}>{item.text}</p></div></li>)}</ul></aside>
    </div></main>;
}
