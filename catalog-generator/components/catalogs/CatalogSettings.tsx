"use client";

import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";
import uiStyles from "@/components/ui/ui.module.css";

import { FormEvent, useEffect, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { apiRequest, Catalog } from "@/lib/api";
import type { Design } from "@/components/store/StorePreview";
import { TemplatePreview } from "@/components/store/TemplatePreview";
import { whatsappInput } from "@/lib/owner-store-ui.mjs";
import { catalogTemplateOptions } from "@/lib/catalogTemplates";
import CatalogLayoutSelector from "./CatalogLayoutSelector";
import { normalizeCatalogLayout } from "@/lib/catalog-layout";
import CatalogPaletteSelector from "./CatalogPaletteSelector";
import { isCatalogThemeCompatible } from "@/lib/catalog-theme-choice";

type Template = Catalog["template"];

const CatalogLogoPaletteSuggestion = dynamic(() => import("./CatalogLogoPaletteSuggestion"), { ssr: false });

function initialTemplate(value: Template): Template {
  if (value === "GRID") return "TECH";
  if (value === "BOUTIQUE") return "BEAUTY";
  if (value === "EDITORIAL") return "FASHION";
  return value;
}

/** Design of the store, with «Guardar cambios». `chosen`: a template picked in the preview; `onDesign`: what is chosen here and not saved yet. */
export default function CatalogSettings({ catalog, chosen, onDesign, onUpdated }: {
  catalog: Catalog;
  chosen: { template: Template } | null;
  onDesign: (design: Design | null) => void;
  onUpdated: (patch: Partial<Catalog>) => void;
}) {
  const [profile, setProfile] = useState({
    name: catalog.name,
    nit: catalog.nit ?? "",
    quotationTerms: catalog.quotationTerms ?? "",
    description: catalog.description ?? "",
    whatsappPhone: catalog.whatsappPhone ?? "",
    whatsappMessage: catalog.whatsappMessage ?? "",
    phone: catalog.phone ?? "",
    address: catalog.address ?? "",
    businessHours: catalog.businessHours ?? "",
    instagramUrl: catalog.instagramUrl ?? "",
    facebookUrl: catalog.facebookUrl ?? "",
    tiktokUrl: catalog.tiktokUrl ?? "",
    email: catalog.email ?? "",
    mapUrl: catalog.mapUrl ?? "",
  });
  const [template, setTemplate] = useState<Template>(() => initialTemplate(chosen?.template ?? catalog.template));
  const [applied, setApplied] = useState(chosen);
  if (chosen !== applied) { setApplied(chosen); if (chosen) setTemplate(chosen.template); }
  const [layoutPreset, setLayoutPreset] = useState(() => normalizeCatalogLayout(catalog.layoutPreset));
  const [themePreset, setThemePreset] = useState<string | null>(catalog.themePreset ?? null);
  const [persistedThemePreset, setPersistedThemePreset] = useState<string | null>(catalog.themePreset ?? null);
  const themeCompatible = isCatalogThemeCompatible(template, themePreset);
  const [logoUrl, setLogoUrl] = useState(catalog.logoUrl);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const savedTemplate = initialTemplate(catalog.template), savedLayout = normalizeCatalogLayout(catalog.layoutPreset), savedTheme = catalog.themePreset ?? null;
  useEffect(() => {
    onDesign(template === savedTemplate && layoutPreset === savedLayout && themePreset === savedTheme ? null : { template, themePreset, layoutPreset });
  }, [template, layoutPreset, themePreset, savedTemplate, savedLayout, savedTheme, onDesign]);

  function updateProfileField(field: keyof typeof profile, value: string) {
    setProfile((current) => ({ ...current, [field]: value }));
  }

  function focusPaletteSelector(preset?: string) {
    const fieldset = document.getElementById("catalog-palette-title")?.closest("fieldset");
    const inputs = Array.from(fieldset?.querySelectorAll<HTMLInputElement>('input[type="radio"]:not(:disabled)') ?? []);
    const radio = inputs.find(input => preset === undefined ? input.checked : input.value === preset) ?? inputs[0];
    radio?.scrollIntoView({ block: "center" });
    radio?.focus({ preventScroll: true });
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!themeCompatible) {
      setError("Elige una paleta compatible o Predeterminado antes de guardar.");
      return;
    }
    const whatsapp = whatsappInput(profile.whatsappPhone);
    if (whatsapp.error) {
      setError(whatsapp.error);
      document.getElementById("store-whatsapp")?.focus();
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const updatedProfile = {
        name: profile.name.trim(),
        nit: profile.nit.trim() || null,
        quotationTerms: profile.quotationTerms.trim() || null,
        description: profile.description.trim() || null,
        whatsappPhone: whatsapp.phone,
        whatsappMessage: profile.whatsappMessage.trim() || null,
        phone: profile.phone.trim() || null,
        address: profile.address.trim() || null,
        businessHours: profile.businessHours.trim() || null,
        instagramUrl: profile.instagramUrl.trim() || null,
        facebookUrl: profile.facebookUrl.trim() || null,
        tiktokUrl: profile.tiktokUrl.trim() || null,
        email: profile.email.trim() || null,
        mapUrl: profile.mapUrl.trim() || null,
      };
      await apiRequest(`/catalogs/${catalog.id}`, {
        method: "PUT",
        body: JSON.stringify({ ...updatedProfile, template, themePreset, layoutPreset }),
      });
      setPersistedThemePreset(themePreset);
      onUpdated({ ...updatedProfile, template, themePreset, layoutPreset });
      setMessage("Cambios guardados.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron guardar los cambios.");
    } finally {
      setSaving(false);
    }
  }

  async function uploadLogo(file?: File) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError("El logo supera el límite de 5 MB.");
      return;
    }
    setLogoBusy(true);
    setError("");
    setMessage("");
    try {
      const body = new FormData();
      body.append("image", file);
      const result = await apiRequest<{ logoUrl: string }>(`/catalogs/${catalog.id}/logo`, { method: "POST", body });
      setLogoUrl(result.logoUrl);
      setLogoFile(file);
      onUpdated({ logoUrl: result.logoUrl });
      setMessage("Logo actualizado.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo subir el logo.");
    } finally {
      setLogoBusy(false);
      if (logoInput.current) logoInput.current.value = "";
    }
  }

  async function removeLogo() {
    setLogoBusy(true);
    setError("");
    try {
      await apiRequest(`/catalogs/${catalog.id}/logo`, { method: "DELETE" });
      setLogoUrl(null);
      setLogoFile(null);
      onUpdated({ logoUrl: null });
      setMessage("Logo eliminado.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo eliminar el logo.");
    } finally {
      setLogoBusy(false);
    }
  }

  return (
      <form onSubmit={saveSettings} aria-label="Diseño de la tienda" className="min-w-0 space-y-7 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6">
        <div>
          <h2 className="text-lg font-bold text-[var(--vy-text)]">Elige cómo se ve tu tienda</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--vy-text-muted)]">La vista previa muestra los cambios antes de guardarlos.</p>
        </div>

        <div role="radiogroup" aria-label="Plantilla de la tienda" className="grid gap-3 sm:grid-cols-2">
          {catalogTemplateOptions.map((item) => (
            <Button variant="secondary" selected={template === item.id}
              key={item.id}
              type="button"
              role="radio"
              disabled={saving}
              aria-checked={template === item.id}
              onClick={() => setTemplate(item.id)}
              className={uiStyles.templateChoice}
            >
              <TemplatePreview template={item.id} colors={item.colors} />
              <span className="flex items-start justify-between gap-2 px-1 pb-1 pt-3">
                <span className="min-w-0">
                <span className="block text-sm font-semibold text-[var(--vy-text)]">{item.name}</span>
                <span className="mt-0.5 block text-xs leading-5 text-[var(--vy-text-muted)]">{item.description}</span>
                <span className="mt-2 inline-flex rounded-full bg-[#E8EFFE] px-2 py-1 text-[0.6875rem] font-bold tracking-wide text-[var(--vy-blue-700)]">{item.category}</span>
                </span>
              <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border ${template === item.id ? "border-[var(--vy-blue-600)] bg-[var(--vy-blue-600)] text-white" : "border-[#A9B5CC] text-transparent"}`}>
                <svg viewBox="0 0 16 16" fill="none" className="size-3" aria-hidden="true"><path d="m3 8 3 3 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </span>
              </span>
            </Button>
          ))}
        </div>

        <CatalogPaletteSelector template={template} value={themePreset} persistedValue={persistedThemePreset} onChange={setThemePreset} disabled={saving} />

        <CatalogLayoutSelector value={layoutPreset} onChange={setLayoutPreset} disabled={saving} />

        <section className="space-y-4 border-t border-[var(--vy-border)] pt-6">
          <div>
            <h3 className="text-sm font-semibold text-[var(--vy-text)]">Información del negocio</h3>
            <p className="mt-1 text-xs text-[var(--vy-text-muted)]">Los campos vacíos no aparecen en la tienda.</p>
          </div>
          <div className="rounded-2xl border border-[var(--vy-border)] bg-[#F8FAFF] p-4">
            <div className="flex flex-wrap items-center gap-4">
              <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg border border-[var(--vy-border)] bg-white">
                {logoUrl ? <Image src={logoUrl} alt="Logo del negocio" width={64} height={64} unoptimized className="size-full object-contain" /> : <span className="text-xs font-semibold text-[var(--vy-text-muted)]">Logo</span>}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[var(--vy-text)]">Logo de la empresa</p>
                <p className="mt-1 text-xs leading-5 text-[var(--vy-text-muted)]">Se muestra en la cabecera de la tienda. PNG, JPG o WebP, máximo 5 MB.</p>
              </div>
              <div className="flex gap-2">
                <input ref={logoInput} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(event) => void uploadLogo(event.target.files?.[0])} />
                <Button variant="outline" type="button" disabled={logoBusy} onClick={() => logoInput.current?.click()} >{logoBusy ? "Subiendo..." : logoUrl ? "Cambiar logo" : "Subir logo"}</Button>
                {logoUrl && <Button variant="destructive-ghost" type="button" disabled={logoBusy} onClick={() => void removeLogo()} >Quitar</Button>}
              </div>
            </div>
            <CatalogLogoPaletteSuggestion logoUrl={logoUrl} logoFile={logoFile} template={template} value={themePreset} persistedValue={persistedThemePreset} disabled={saving || logoBusy} onUse={preset => {
              setThemePreset(preset);
              requestAnimationFrame(() => focusPaletteSelector(preset));
            }} onChoose={() => focusPaletteSelector()} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Nombre comercial
              <Input required maxLength={100} value={profile.name} onChange={(event) => updateProfileField("name", event.target.value)} className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              NIT <span className="font-normal text-[var(--vy-text-muted)]">(opcional)</span>
              <Input maxLength={30} pattern="[0-9][0-9. -]*" value={profile.nit} onChange={(event) => updateProfileField("nit", event.target.value)} className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)] sm:col-span-2">
              Condiciones de cotización <span className="font-normal text-[var(--vy-text-muted)]">(opcional)</span>
              <Textarea rows={5} maxLength={4000} value={profile.quotationTerms} onChange={(event) => updateProfileField("quotationTerms", event.target.value)} placeholder="Condiciones de entrega, formas de pago, garantía..." className="mt-2" />
              <span className="mt-1.5 block text-xs font-normal text-[var(--vy-text-muted)]">Se guardan en cada nueva cotización. Los cambios no modifican las condiciones ya emitidas.</span>
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)] sm:col-span-2">
              Asunto o mensaje personalizado de WhatsApp <span className="font-normal text-[var(--vy-text-muted)]">(opcional)</span>
              <Textarea rows={2} maxLength={500} value={profile.whatsappMessage} onChange={(event) => updateProfileField("whatsappMessage", event.target.value)} placeholder="Hola, quisiera más información sobre sus productos." className="mt-2" />
              <span className="mt-1.5 block text-xs font-normal text-[var(--vy-text-muted)]">Se abrirá como mensaje sugerido; el cliente podrá editarlo antes de enviarlo.</span>
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Teléfono
              <Input type="tel" autoComplete="tel" inputMode="tel" maxLength={30} value={profile.phone} onChange={(event) => updateProfileField("phone", event.target.value)} placeholder="+57 300 123 4567" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)] sm:col-span-2">
              Descripción del negocio
              <Textarea rows={3} maxLength={500} value={profile.description} onChange={(event) => updateProfileField("description", event.target.value)} className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              WhatsApp
              <Input id="store-whatsapp" type="tel" autoComplete="tel" inputMode="tel" maxLength={25} value={profile.whatsappPhone} onChange={(event) => updateProfileField("whatsappPhone", event.target.value)} placeholder="+573001234567" className="mt-2" />
              <span className="mt-1.5 block text-xs font-normal text-[var(--vy-text-muted)]">Aquí te llegan los pedidos. Con + y el código del país; hace falta para publicar.</span>
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Correo de contacto
              <Input type="email" autoComplete="email" maxLength={254} value={profile.email} onChange={(event) => updateProfileField("email", event.target.value)} placeholder="hola@mitienda.com" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)] sm:col-span-2">
              Dirección
              <Input maxLength={250} value={profile.address} onChange={(event) => updateProfileField("address", event.target.value)} className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)] sm:col-span-2">
              Horario de atención
              <Textarea rows={2} maxLength={500} value={profile.businessHours} onChange={(event) => updateProfileField("businessHours", event.target.value)} placeholder="Lunes a viernes, 9:00 a 18:00" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Instagram
              <Input type="url" maxLength={2048} value={profile.instagramUrl} onChange={(event) => updateProfileField("instagramUrl", event.target.value)} placeholder="https://instagram.com/mitienda" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Facebook
              <Input type="url" maxLength={2048} value={profile.facebookUrl} onChange={(event) => updateProfileField("facebookUrl", event.target.value)} placeholder="https://facebook.com/mitienda" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              TikTok
              <Input type="url" maxLength={2048} value={profile.tiktokUrl} onChange={(event) => updateProfileField("tiktokUrl", event.target.value)} placeholder="https://tiktok.com/@mitienda" className="mt-2" />
            </label>
            <label className="block text-sm font-medium text-[var(--vy-text)]">
              Enlace de ubicación
              <Input type="url" maxLength={2048} value={profile.mapUrl} onChange={(event) => updateProfileField("mapUrl", event.target.value)} placeholder="https://maps.google.com/..." className="mt-2" />
            </label>
          </div>
        </section>

        {error && <p role="alert" className="rounded-md bg-[#FEF3F2] px-3 py-2 text-sm text-[#B42318]">{error}</p>}
        {message && <p role="status" className="text-sm text-[#067647]">{message}</p>}
        <Button variant="primary" size="lg" type="submit" disabled={saving || !themeCompatible} >
          {saving ? "Guardando..." : "Guardar cambios"}
        </Button>
      </form>
  );
}
