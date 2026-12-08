import type { CatalogTemplateId } from "@/lib/catalogTemplates";

/** A small drawing of a template, with its own colours. */
export function TemplatePreview({ template, colors }: { template: CatalogTemplateId; colors: readonly string[] }) {
  const tech = template === "TECH", glamour = template === "GLAMOUR", soft = template === "BEAUTY" || glamour;
  return <span className="block overflow-hidden rounded-xl border border-black/10 p-3" aria-hidden="true" style={{ backgroundColor: colors[0] }}>
    <span className={`block h-3 rounded-sm ${tech ? "w-3/4" : "mx-auto w-2/3"}`} style={{ backgroundColor: colors[2], opacity: 0.88 }} /><span className={`mt-1.5 block h-1.5 rounded-sm ${tech ? "w-1/2" : "mx-auto w-1/3"}`} style={{ backgroundColor: colors[1] }} />
    <span className={`mt-3 grid gap-1.5 ${tech ? "grid-cols-4" : "grid-cols-3"}`}>{Array.from({ length: tech ? 4 : 3 }, (_, index) => <span key={index} className={`block aspect-[1.15] ${glamour ? "rounded-xl" : soft ? "rounded-full" : "rounded-sm"}`} style={{ backgroundColor: index % 2 ? colors[1] : colors[2], opacity: index % 2 ? 0.72 : 0.16 }} />)}</span>
  </span>;
}
