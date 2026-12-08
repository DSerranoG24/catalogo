"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import PublicCatalogPage from "@/components/public/PublicCatalogPage";
import { StorePreviewContext } from "@/components/public/store-preview";
import { apiRequest, type PublicCatalog } from "@/lib/api";
import { normalizeCatalogLayout } from "@/lib/catalog-layout";
import { isCatalogThemeCompatible } from "@/lib/catalog-theme-choice";
import type { CatalogThemeStyle } from "@/lib/catalog-theme";
import { normalizePublicCatalog } from "@/lib/public-catalog-data";
import { storeFailure } from "@/lib/owner-store-ui.mjs";

/** The same page as the public store, with the data of the same API, read by its owner. It is only to look at: `inert` leaves the scroll. */
export default function StorePreviewFrame() {
  const params = useSearchParams(), template = params.get("plantilla"), theme = params.get("tema"), layout = params.get("distribucion");
  const [view, setView] = useState<{ catalog: PublicCatalog; themeStyle?: CatalogThemeStyle } | { error: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const reply = await apiRequest<{ result?: { catalog?: object } }>("/store/preview", { signal: controller.signal });
        const trial = template === null ? {} : { template, themePreset: theme || null, layoutPreset: normalizeCatalogLayout(layout) };
        const catalog = normalizePublicCatalog({ ...reply.result?.catalog, ...trial });
        if (!catalog) throw new Error("INVALID_PREVIEW");
        const themed = catalog.themePreset && isCatalogThemeCompatible(catalog.template, catalog.themePreset) ? (await import("@/lib/catalog-theme")).resolveCatalogTheme(catalog.template, catalog.themePreset) : undefined;
        if (!controller.signal.aborted) setView({ catalog, themeStyle: themed });
      } catch (error) { if (!controller.signal.aborted) setView({ error: storeFailure(error).title }); }
    }
    void load();
    return () => controller.abort();
  }, [template, theme, layout]);
  if (!view) return <p role="status" className="p-6 text-center text-sm text-[#5B6B8C]">Cargando la vista previa…</p>;
  if ("error" in view) return <p role="alert" className="p-6 text-center text-sm text-[#B42318]">No se pudo cargar la vista previa. {view.error}.</p>;
  return <StorePreviewContext value={true}><style>{"html{scrollbar-width:none}"}</style><div inert data-store-frame={view.catalog.template}><PublicCatalogPage publicId={view.catalog.publicId} initialCatalog={view.catalog} themeStyle={view.themeStyle} /></div></StorePreviewContext>;
}
