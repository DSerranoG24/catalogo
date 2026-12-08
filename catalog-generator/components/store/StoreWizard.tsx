"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Store } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { BUSINESS_PATH, parseBusiness } from "@/lib/business-profile-ui.mjs";
import { whatsappInput, whatsappText } from "@/lib/whatsapp-phone.mjs";
import { catalogTemplateOptions, type CatalogTemplateId } from "@/lib/catalogTemplates";
import { linkError, LINK_MAX, linkText, parseSavedStore, storeFailure, type OwnerStore } from "@/lib/owner-store-ui.mjs";
import { field, focus, label, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { useSafeCommand } from "@/components/common/useSafeCommand";
import { TemplatePreview } from "./TemplatePreview";
import { panel } from "./ui";

const hint = "text-sm font-normal text-[var(--vy-text-muted)]", problem = "text-sm font-medium text-[#B42318]";

type Known = { name: string; phone: string | null; country: string };
type Props = { onCreated: (store: OwnerStore) => void; onReload: () => void };

/** What «Mi negocio» already knows is not asked again (C-7). With an API before it, everything is asked. */
export default function StoreWizard(props: Props) {
  const [known, setKnown] = useState<Known | null>(null), [failure, setFailure] = useState<ReturnType<typeof storeFailure> | null>(null), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/business-profile").then(parseBusiness).then(({ profile }) => ({ name: profile.businessName.trim(), phone: profile.whatsappPhone, country: profile.country }), error => {
      if (error instanceof ApiError && error.status === 404) return { name: "", phone: null, country: "CO" };
      throw error;
    }).then(value => { if (active) { setKnown(value); setFailure(null); } }, error => { if (active) setFailure(storeFailure(error)); });
    return () => { active = false; };
  }, [attempt]);
  if (known) return <WizardForm known={known} {...props} />;
  return failure ? <Notice title={failure.title} detail={failure.action === "retry" ? "No se pudieron cargar los datos de tu negocio. Comprueba tu conexión e inténtalo de nuevo." : failure.detail}>
    {failure.action === "login" ? <Link href="/login" className={secondary}>Iniciar sesión</Link> : <button type="button" onClick={() => setAttempt(value => value + 1)} className={secondary}>Reintentar</button>}</Notice>
    : <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando tu tienda…</p>;
}

/** C-6, contract 4.7b: name, link and WhatsApp, then the template. It creates a draft: nothing is public until «Publicar tienda». */
function WizardForm({ known, onCreated, onReload }: Props & { known: Known }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState(known.name), [link, setLink] = useState(linkText(known.name)), [edited, setEdited] = useState(false), [phone, setPhone] = useState(known.country === "CO" ? "+57 " : "+"), [template, setTemplate] = useState<CatalogTemplateId>("TECH");
  const [errors, setErrors] = useState<{ name?: string; link?: string; phone?: string }>({}), [checking, setChecking] = useState(false), [offline, setOffline] = useState("");
  const command = useSafeCommand(storeFailure), title = useRef<HTMLHeadingElement>(null), linkField = useRef<HTMLInputElement>(null);
  const host = typeof window === "undefined" ? "" : window.location.host, finalLink = linkText(link);
  const go = (next: 1 | 2) => { setStep(next); requestAnimationFrame(() => title.current?.focus()); };

  async function next(event: FormEvent) {
    event.preventDefault();
    if (checking) return;
    const whatsapp = whatsappInput(phone, known.country), found = { name: name.trim() ? "" : "Escribe el nombre comercial.", link: linkError(finalLink), phone: known.phone ? "" : whatsapp.error };
    setErrors(found); setOffline("");
    if (found.name || found.link || found.phone) return;
    setChecking(true);
    try {
      const reply = await apiRequest<{ result?: { available?: boolean } }>(`/store/link?${new URLSearchParams({ link: finalLink })}`);
      if (reply.result?.available === false) { setErrors({ link: "Ese enlace ya está en uso. Elige otro." }); linkField.current?.focus(); } else go(2);
    } catch (error) { const failure = storeFailure(error); setOffline(`${failure.title}. ${failure.action === "retry" ? "Comprueba tu conexión e inténtalo de nuevo." : failure.detail}`); }
    finally { setChecking(false); }
  }
  async function create() {
    const created = await command.run({ action: "storeCreate", resourceId: "new", path: "/store", method: "POST", withRequestId: true, label: "Creando la tienda…", body: { ...(known.name ? {} : { name: name.trim() }), link: finalLink, template, ...(known.phone ? {} : { whatsappPhone: whatsappInput(phone, known.country).phone }) } }, reply => onCreated(parseSavedStore(reply)));
    if (!created) requestAnimationFrame(() => document.getElementById("store-wizard-failure")?.scrollIntoView({ block: "nearest" }));
  }
  const failure = command.failure;
  return <section data-store-wizard aria-labelledby="store-wizard-title" className={`${panel} mx-auto max-w-3xl`}>
    <div className="flex items-center gap-3"><span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#E8EFFE] text-[var(--vy-blue-600)]"><Store className="size-6" /></span>
      <div><p className="text-sm font-semibold text-[var(--vy-blue-700)]">Paso {step} de 2</p><h2 id="store-wizard-title" ref={title} tabIndex={-1} className="text-xl font-bold text-[var(--vy-text)] outline-none sm:text-2xl">{step === 1 ? "Crea tu tienda" : "Elige cómo se ve"}</h2></div></div>
    <div aria-hidden="true" className="mt-4 grid grid-cols-2 gap-2"><span className="h-1.5 rounded-full bg-[var(--vy-blue-600)]" /><span className={`h-1.5 rounded-full ${step === 2 ? "bg-[var(--vy-blue-600)]" : "bg-[#D6E2FF]"}`} /></div>
    <p className="mt-4 text-[var(--vy-text-muted)]">{step === 1 ? "Muestra los productos de tu inventario y recibe pedidos por WhatsApp. Nace en borrador: nadie la ve hasta que la publiques." : "Puedes cambiar la plantilla y los colores cuando quieras."}</p>

    {step === 1 ? <form noValidate onSubmit={next} className="mt-5 grid gap-5">
      {(known.name || known.phone) && <div data-wizard-business className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C7D7FE] bg-[#F5F8FF] px-4 py-3"><div className="min-w-0"><p className="text-sm text-[var(--vy-text-muted)]">Con los datos de Mi negocio</p>
        <p className="break-words font-semibold text-[var(--vy-text)]">{known.name}{known.name && known.phone && " · "}{known.phone && <span className="whitespace-nowrap">{whatsappText(known.phone)}</span>}</p></div><Link href={BUSINESS_PATH} className={secondary}>Editar</Link></div>}
      {!known.name && <label className={label} htmlFor="store-name">Nombre comercial
        <input id="store-name" maxLength={100} autoComplete="organization" value={name} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "store-name-error" : undefined} placeholder="Celulares DSerrano" className={field}
          onChange={event => { setName(event.target.value); setErrors(current => ({ ...current, name: "" })); if (!edited) setLink(linkText(event.target.value)); }} />
        {errors.name && <span id="store-name-error" role="alert" className={problem}>{errors.name}</span>}
        <span className={hint}>Queda guardado en Ajustes, en Mi negocio.</span></label>}
      <div className={label}><label htmlFor="store-link">Enlace</label>
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--vy-field-border)] bg-white focus-within:border-[var(--vy-blue-600)] focus-within:ring-4 focus-within:ring-[#0450E5]/25 sm:flex-row"><span className="flex items-center bg-[var(--vy-surface-soft)] px-3 py-2 text-sm text-[var(--vy-text-muted)]">{host}/c/</span>
          <input id="store-link" ref={linkField} maxLength={LINK_MAX} autoCapitalize="none" autoComplete="off" spellCheck={false} value={link} aria-invalid={Boolean(errors.link)} aria-describedby={errors.link ? "store-link-error store-link-hint" : "store-link-hint"} placeholder="celulares-dserrano" className="min-h-11 w-full min-w-0 bg-transparent px-3 text-[var(--vy-text)] outline-none"
            onChange={event => { setLink(linkText(event.target.value, true)); setEdited(true); setErrors(current => ({ ...current, link: "" })); }} /></div>
        {errors.link && <span id="store-link-error" role="alert" className={problem}>{errors.link}</span>}
        <span id="store-link-hint" className={hint}>Es la dirección que vas a compartir. No se puede cambiar después.</span></div>
      {!known.phone && <label className={label} htmlFor="store-phone">WhatsApp
        <input id="store-phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={25} value={phone} aria-invalid={Boolean(errors.phone)} aria-describedby={errors.phone ? "store-phone-error store-phone-hint" : "store-phone-hint"} className={field} onChange={event => { setPhone(event.target.value); setErrors(current => ({ ...current, phone: "" })); }} />
        {errors.phone && <span id="store-phone-error" role="alert" className={problem}>{errors.phone}</span>}
        <span id="store-phone-hint" className={hint}>Aquí te llegan los pedidos. Puedes dejarlo para después, pero lo necesitas para publicar.</span></label>}
      {offline && <p role="alert" className={problem}>{offline}</p>}
      <div className="flex justify-end"><button type="submit" data-wizard-next disabled={checking} className={`${primary} w-full sm:w-auto`}>{checking ? "Revisando el enlace…" : "Siguiente"}<ArrowRight aria-hidden="true" className="size-5" /></button></div>
    </form> : <div className="mt-5 space-y-5">
      <div role="radiogroup" aria-label="Plantilla de la tienda" className="grid gap-3 sm:grid-cols-2">{catalogTemplateOptions.map(option => <label key={option.id} data-wizard-template={option.id} className={`relative block cursor-pointer rounded-2xl border-2 p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--vy-blue-600)] ${template === option.id ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[var(--vy-border)] hover:border-[var(--vy-blue-600)]"}`}>
        <input type="radio" name="store-template" value={option.id} checked={template === option.id} onChange={() => setTemplate(option.id)} className="sr-only" />
        <TemplatePreview template={option.id} colors={option.colors} />
        <span className="mt-3 flex items-start justify-between gap-2"><span><span className="block font-semibold text-[var(--vy-text)]">{option.name}</span><span className="block text-sm text-[var(--vy-text-muted)]">{option.description}</span></span>
          <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full border ${template === option.id ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : "border-[#A9B5CC] text-transparent"}`}><Check className="size-4" /></span></span></label>)}</div>
      {failure && <div id="store-wizard-failure"><Notice title={failure.title} detail={failure.detail}>
        {failure.action === "retry" && <button type="button" onClick={() => void command.retry()} className={secondary}>Reintentar</button>}
        {failure.action === "reload" && <button type="button" onClick={onReload} className={secondary}>Recargar</button>}
        {failure.code === "STORE_LINK_TAKEN" && <button type="button" onClick={() => { command.clearFailure(); setErrors({ link: "Ese enlace ya está en uso. Elige otro." }); go(1); }} className={secondary}>Cambiar el enlace</button>}
      </Notice></div>}
      <div className="flex flex-col-reverse justify-between gap-3 sm:flex-row"><button type="button" disabled={Boolean(command.busy)} onClick={() => go(1)} className={`${secondary} min-h-12 rounded-2xl ${focus}`}><ArrowLeft aria-hidden="true" className="size-5" />Atrás</button>
        <button type="button" data-wizard-create disabled={Boolean(command.busy)} onClick={() => void create()} className={primary}>{command.busy ?? "Crear tienda"}</button></div>
    </div>}
  </section>;
}
