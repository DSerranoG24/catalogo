"use client";

import { Button } from "@/components/ui/Button";
import uiStyles from "@/components/ui/ui.module.css";

import { FormEvent, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { apiRequest, Catalog } from "@/lib/api";
import BrandEditor from "@/components/store/BrandEditor";
import type { OwnerStore } from "@/lib/owner-store-ui.mjs";
import type { Design } from "@/components/store/StorePreview";
import { TemplatePreview } from "@/components/store/TemplatePreview";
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
export default function CatalogSettings({ catalog, shown, chosen, onDesign, onUpdated }: {
  catalog: OwnerStore;
  shown: boolean;
  chosen: { template: Template } | null;
  onDesign: (design: Design | null) => void;
  onUpdated: (patch: Partial<Catalog>) => void;
}) {
  const [template, setTemplate] = useState<Template>(() => initialTemplate(chosen?.template ?? catalog.template));
  const [applied, setApplied] = useState(chosen);
  if (chosen !== applied) { setApplied(chosen); if (chosen) setTemplate(chosen.template); }
  const [layoutPreset, setLayoutPreset] = useState(() => normalizeCatalogLayout(catalog.layoutPreset));
  const [themePreset, setThemePreset] = useState<string | null>(catalog.themePreset ?? null);
  const [persistedThemePreset, setPersistedThemePreset] = useState<string | null>(catalog.themePreset ?? null);
  const themeCompatible = isCatalogThemeCompatible(template, themePreset);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const savedTemplate = initialTemplate(catalog.template), savedLayout = normalizeCatalogLayout(catalog.layoutPreset), savedTheme = catalog.themePreset ?? null;
  // M-1: «Tecnología Pro» has its own editor, with its own «Guardar». Once opened it stays: what was written survives a look at another template.
  const branded = template === "TECNOLOGICA", [brandOpened, setBrandOpened] = useState(branded);
  if (branded && !brandOpened) setBrandOpened(true);
  useEffect(() => {
    if (!branded) onDesign(template === savedTemplate && layoutPreset === savedLayout && themePreset === savedTheme ? null : { template, themePreset, layoutPreset });
  }, [template, layoutPreset, themePreset, savedTemplate, savedLayout, savedTheme, branded, onDesign]);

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
    setSaving(true);
    setError("");
    setMessage("");
    try {
      // Only the design: the data of the business live in «Mi negocio» (C-7).
      await apiRequest(`/catalogs/${catalog.id}`, { method: "PUT", body: JSON.stringify({ template, themePreset, layoutPreset }) });
      setPersistedThemePreset(themePreset);
      onUpdated({ template, themePreset, layoutPreset });
      setMessage("Cambios guardados.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron guardar los cambios.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <form onSubmit={saveSettings} aria-label="Plantilla de la tienda" className="min-w-0 space-y-7 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6">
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

        {!branded && <><CatalogPaletteSelector template={template} value={themePreset} persistedValue={persistedThemePreset} onChange={setThemePreset} disabled={saving} />

        {catalog.logoUrl && <CatalogLogoPaletteSuggestion logoUrl={catalog.logoUrl} template={template} value={themePreset} persistedValue={persistedThemePreset} disabled={saving} onUse={preset => {
          setThemePreset(preset);
          requestAnimationFrame(() => focusPaletteSelector(preset));
        }} onChoose={() => focusPaletteSelector()} />}

        <CatalogLayoutSelector value={layoutPreset} onChange={setLayoutPreset} disabled={saving} />

        {error && <p role="alert" className="rounded-md bg-[#FEF3F2] px-3 py-2 text-sm text-[#B42318]">{error}</p>}
        {message && <p role="status" className="text-sm text-[#067647]">{message}</p>}
        <Button variant="primary" size="lg" type="submit" disabled={saving || !themeCompatible} >
          {saving ? "Guardando..." : "Guardar cambios"}
        </Button></>}
      </form>
      {(branded || brandOpened) && <BrandEditor store={catalog} hidden={!branded || !shown} onDesign={onDesign} onSaved={() => { setThemePreset(null); setPersistedThemePreset(null); onUpdated({ template: "TECNOLOGICA", themePreset: null }); }} />}
    </div>
  );
}
