"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import PublicCatalogPage from "@/components/public/PublicCatalogPage";
import { StorePreviewContext } from "@/components/public/store-preview";
import { apiRequest, type PublicCatalog } from "@/lib/api";
import { normalizeCatalogLayout } from "@/lib/catalog-layout";
import { isCatalogThemeCompatible } from "@/lib/catalog-theme-choice";
import type { CatalogThemeStyle } from "@/lib/catalog-theme";
import { hexColor, type StoreBrand } from "@/lib/store-brand.mjs";
import { parseDesignData, previewDesign } from "@/lib/store-brand-editor.mjs";
import { normalizePublicCatalog } from "@/lib/public-catalog-data";
import { storeFailure } from "@/lib/owner-store-ui.mjs";

type Reply = { catalog?: object; designData?: unknown };
type View = { catalog: PublicCatalog; themeStyle?: CatalogThemeStyle };

/** The same page as the public store, with the data of the same API, read by its owner. It is only to look at: `inert` leaves the scroll. */
export default function StorePreviewFrame() {
  const params = useSearchParams(), template = params.get("plantilla"), theme = params.get("tema"), layout = params.get("distribucion"), writing = params.has("marca");
  const [view, setView] = useState<View | { error: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const show = async (value: object) => {
      const catalog = normalizePublicCatalog(value);
      if (!catalog) throw new Error("INVALID_PREVIEW");
      const themed = catalog.design || (catalog.themePreset && isCatalogThemeCompatible(catalog.template, catalog.themePreset)) ? (await import("@/lib/catalog-theme")).catalogTheme(catalog) : undefined;
      if (!controller.signal.aborted) setView({ catalog, themeStyle: themed });
    };
    const failed = (error: unknown) => { if (!controller.signal.aborted) setView({ error: storeFailure(error).title }); };
    async function load() {
      const { result = {} } = await apiRequest<{ result?: Reply }>("/store/preview", { signal: controller.signal });
      if (!writing) return show({ ...result.catalog, ...(template === null ? {} : { template, themePreset: theme || null, layoutPreset: normalizeCatalogLayout(layout), design: undefined }) });
      // M-1: the panel, and only the panel, sends the brand while its owner writes it.
      const data = parseDesignData(result.designData);
      window.addEventListener("message", (event: MessageEvent) => {
        const message = event.data as { type?: unknown; brand?: StoreBrand } | null;
        if (event.origin !== window.location.origin || event.source !== window.parent || message?.type !== "store-brand" || !message.brand) return;
        // A colour half written leaves the last one.
        if (["brand", "accent"].every(key => hexColor(message.brand!.colors[key as "brand" | "accent"]))) void show({ ...result.catalog, themePreset: null, design: previewDesign({ ...message.brand, colors: { ...message.brand.colors, brand: hexColor(message.brand.colors.brand)!, accent: hexColor(message.brand.colors.accent)! } }, data) }).catch(failed);
      }, { signal: controller.signal });
      window.parent.postMessage({ type: "store-preview-ready" }, window.location.origin);
    }
    void load().catch(failed);
    return () => controller.abort();
  }, [template, theme, layout, writing]);
  if (!view) return <p role="status" className="p-6 text-center text-sm text-[#5B6B8C]">Cargando la vista previa…</p>;
  if ("error" in view) return <p role="alert" className="p-6 text-center text-sm text-[#B42318]">No se pudo cargar la vista previa. {view.error}.</p>;
  return <StorePreviewContext value={true}><style>{"html{scrollbar-width:none}"}</style><div inert data-store-frame={view.catalog.template}><PublicCatalogPage publicId={view.catalog.publicId} initialCatalog={view.catalog} themeStyle={view.themeStyle} /></div></StorePreviewContext>;
}
