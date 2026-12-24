"use client";

import { useEffect, useRef, useState } from "react";
import { catalogTemplateOptions, normalizeCatalogTemplate, type CatalogTemplateId } from "@/lib/catalogTemplates";
import { focus } from "@/components/inventory-v2/shared";
import type { StoreBrand } from "@/lib/store-brand.mjs";
import type { OwnerStore } from "@/lib/owner-store-ui.mjs";
import { useWidth } from "./ui";

/** `brand`: the one that is being written in Apariencia (M-1). */
export type Design = { template: string; themePreset: string | null; layoutPreset: string | null; brand?: StoreBrand };
const DEVICES = { phone: { text: "Celular", width: 390, height: 800 }, computer: { text: "Computador", width: 1280, height: 1500 } } as const;
type Device = keyof typeof DEVICES;

/**
 * The store as its clients see it (/vista-previa, with the owner's session): also a draft, without publishing it. `design` is the one
 * chosen in Diseño and not saved yet. The frame has the real width of each device, so the store adapts as it does there.
 */
export default function StorePreview({ store, design, revision, onTemplate, onAll }: { store: OwnerStore; design: Design | null; revision: number; onTemplate: (id: CatalogTemplateId) => void; onAll: () => void }) {
  const [device, setDevice] = useState<Device>("phone"), [box, width] = useWidth<HTMLDivElement>();
  const size = DEVICES[device], phone = device === "phone", inner = (phone ? Math.min(width, 280) - 16 : width - 2), scale = inner / size.width;
  const shown = design ?? store, current = normalizeCatalogTemplate(shown.template as OwnerStore["template"]);
  const query = new URLSearchParams({ v: String(revision), ...(design?.brand ? { marca: "1" } : design ? { plantilla: design.template, tema: design.themePreset ?? "", distribucion: design.layoutPreset ?? "" } : {}) });
  // The brand travels as a message, so each letter is seen without loading the frame again.
  const frame = useRef<HTMLIFrameElement>(null), brand = design?.brand;
  useEffect(() => {
    if (!brand) return;
    const send = () => frame.current?.contentWindow?.postMessage({ type: "store-brand", brand }, window.location.origin);
    const ready = (event: MessageEvent) => { if (event.origin === window.location.origin && event.source === frame.current?.contentWindow && (event.data as { type?: unknown } | null)?.type === "store-preview-ready") send(); };
    send(); window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, [brand, device, revision, width]);
  // The current one always among the three.
  const templates = [...catalogTemplateOptions].sort((left, right) => Number(right.id === current) - Number(left.id === current)).slice(0, 3);
  return <div data-store-preview className="space-y-5">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Vista previa</h2>
      <div role="group" aria-label="Ver la tienda en" className="flex gap-1">{(Object.keys(DEVICES) as Device[]).map(id => <button key={id} type="button" aria-pressed={device === id} data-device={id} onClick={() => setDevice(id)}
        className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${device === id ? "bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "text-[var(--vy-text-muted)] hover:bg-[var(--vy-surface-soft)]"} ${focus}`}>{DEVICES[id].text}</button>)}</div>
    </div>
    <div className={`rounded-3xl bg-[#EEF3FB] ${phone ? "px-4 py-4" : "p-3"}`}><div ref={box}>
      {width > 0 && <div className={`mx-auto overflow-hidden bg-white shadow-[0_24px_40px_-24px_rgba(1,28,79,0.6)] ${phone ? "box-content rounded-[2.25rem] border-8 border-[#0B1737]" : "rounded-xl border border-[var(--vy-border)]"}`} style={{ width: inner, height: size.height * scale }}>
        <iframe ref={frame} key={query.toString()} title={`Vista previa de ${store.name} en ${size.text.toLowerCase()}`} src={`/vista-previa?${query}`} loading="lazy" className="origin-top-left border-0" style={{ width: size.width, height: size.height, transform: `scale(${scale})` }} />
      </div>}
    </div></div>
    {design && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Es una prueba: tus clientes la verán cuando guardes los cambios.</p>}
    <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Plantilla</h3>
      <button type="button" data-all-templates onClick={onAll} className={`min-h-11 rounded-xl px-2 text-sm font-semibold text-[var(--vy-blue-600)] hover:bg-[#E8EFFE] ${focus}`}>Ver todas</button></div>
    <ul className="grid grid-cols-3 gap-2">{templates.map(template => <li key={template.id}><button type="button" data-template={template.id} aria-pressed={template.id === current} onClick={() => onTemplate(template.id)}
      className={`min-h-11 w-full space-y-2 rounded-2xl border p-2 text-center text-sm font-semibold ${template.id === current ? "border-2 border-[var(--vy-blue-600)] text-[var(--vy-blue-700)]" : "border-[var(--vy-border)] text-[var(--vy-text)] hover:border-[var(--vy-blue-600)]"} ${focus}`}>
      <span aria-hidden="true" className="block h-9 rounded-lg" style={{ background: `linear-gradient(135deg, ${template.colors[0]} 40%, ${template.colors[1]})` }} /><span className="block leading-tight">{template.name}</span></button></li>)}</ul>
  </div>;
}
