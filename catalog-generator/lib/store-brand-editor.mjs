import { BRAND_TEMPLATE, colorProblems, hexColor } from "./store-brand.mjs";

// M-1 (docs/catalog-contract.md, 13.4): only what Catálogo → Apariencia needs. Apart from lib/store-brand.mjs, that every store downloads.
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const list = value => Array.isArray(value) ? value : [];

/** The eight palettes of the other templates, as shortcuts of colours. */
export const BRAND_SHORTCUTS = [
  { id: "design", name: "Eléctrica", brand: "#2F6BFF", accent: "#C8FF2E", background: "DARK" },
  { id: "forest", name: "Bosque", brand: "#166534", accent: "#86EFAC", background: "LIGHT" },
  { id: "ocean", name: "Océano", brand: "#1D4ED8", accent: "#7DD3FC", background: "LIGHT" },
  { id: "terracotta", name: "Terracota", brand: "#9A3412", accent: "#FDBA74", background: "LIGHT" },
  { id: "rose", name: "Rosa", brand: "#9D174D", accent: "#F9A8D4", background: "LIGHT" },
  { id: "violet", name: "Violeta", brand: "#6D28D9", accent: "#C4B5FD", background: "LIGHT" },
  { id: "graphite", name: "Grafito", brand: "#334155", accent: "#93C5FD", background: "LIGHT" },
  { id: "night-mint", name: "Menta noche", brand: "#5EEAD4", accent: "#A5F3FC", background: "DARK" },
  { id: "night-amber", name: "Ámbar noche", brand: "#FCD34D", accent: "#FDBA74", background: "DARK" },
];

/** What the public API answers for a brand that is still being written: the same rules of visibility, for the preview of its owner. */
export function previewDesign(brand, data) {
  const { bannerId, enabled: coverOn, ...cover } = brand.cover, on = (section, value) => section.enabled ? value : null;
  return {
    template: BRAND_TEMPLATE, version: 0, colors: brand.colors, identity: brand.identity, notice: on(brand.notice, { text: brand.notice.text }),
    cover: coverOn ? { ...cover, imageUrl: data.images.find(image => image.id === bannerId)?.imageUrl ?? null } : null,
    benefits: on(brand.benefits, { items: brand.benefits.items }), phones: on(brand.phones, { title: brand.phones.title, models: data.models }), bestSellers: on(brand.bestSellers, { title: brand.bestSellers.title, productIds: data.bestSellerIds }),
    service: data.hasService ? on(brand.service, { ...brand.service }) : null, footer: brand.footer.enabled,
  };
}

const invalid = () => { throw new Error("No se pudo validar la apariencia de la tienda."); };
/** GET /store/brand, and what is inside the answer of its PUT. */
export function parseBrand(value) {
  const result = object(value?.result?.result) ? value.result.result : value?.result;
  if (!object(result) || typeof result.active !== "boolean" || typeof result.saved !== "boolean" || !Number.isSafeInteger(result.version) || !object(result.brand)
    || !["colors", "identity", "notice", "cover", "benefits", "phones", "bestSellers", "service", "footer"].every(key => object(result.brand[key]))) invalid();
  return { active: result.active, saved: result.saved, version: result.version, brand: result.brand };
}
export function parseDesignData(value) {
  const data = object(value) ? value : {};
  return { models: list(data.models), bestSellerIds: list(data.bestSellerIds), hasService: data.hasService === true, images: list(data.images).filter(image => object(image) && text(image.id) && text(image.imageUrl)) };
}
/** What stops the owner from saving, by field, before asking the server. */
export function brandProblems(brand) {
  const problems = {}, need = (path, value, message) => { if (!value?.trim()) problems[path] = message; };
  const valid = ["brand", "accent"].filter(field => { const ok = hexColor(brand.colors[field]); if (!ok) problems[`colors.${field}`] = "Escribe el color como #2F6BFF."; return ok; });
  if (valid.length === 2) for (const problem of colorProblems({ ...brand.colors, brand: hexColor(brand.colors.brand), accent: hexColor(brand.colors.accent) })) problems[`colors.${problem.field}`] = problem.message;
  need("cover.title", brand.cover.title, "Escribe el título de la portada.");
  brand.cover.buttons.forEach((button, index) => { need(`cover.buttons.${index}.text`, button.text, "Escribe el texto del botón."); if (button.target === "CATEGORY" && !button.categoryId) problems[`cover.buttons.${index}.categoryId`] = "Elige la categoría a la que lleva el botón."; });
  brand.benefits.items.forEach((item, index) => need(`benefits.items.${index}.title`, item.title, "Escribe el beneficio."));
  need("phones.title", brand.phones.title, "Escribe el título de la sección."); need("bestSellers.title", brand.bestSellers.title, "Escribe el título de la sección.");
  need("service.title", brand.service.title, "Escribe el título."); need("service.message", brand.service.message, "Escribe el mensaje con el que te van a contactar.");
  brand.service.items.forEach((item, index) => need(`service.items.${index}.name`, item.name, "Escribe el servicio."));
  if (brand.notice.enabled) need("notice.text", brand.notice.text, "Escribe el aviso o apaga la barra.");
  return problems;
}
/** Texts to start from, like the ones of the design. They promise nothing by themselves: the owner reads them before saving. */
export const exampleTexts = brand => ({
  ...brand,
  notice: { enabled: true, text: "⚡ Envíos en la ciudad el mismo día · Pide por WhatsApp" },
  cover: { ...brand.cover, enabled: true, title: "Protege tu celular", highlight: "con estilo.", subtitle: "Forros, vidrios y accesorios para tu modelo. Encuentra el tuyo en segundos." },
  benefits: { enabled: true, items: [{ icon: "RAYO", title: "Entrega el mismo día", text: "En la ciudad" }, { icon: "GARANTIA", title: "Garantía", text: "En celulares y reparaciones" }, { icon: "CHAT", title: "Pide por WhatsApp", text: "Te respondemos rápido" }, { icon: "UBICACION", title: "Visítanos", text: "Local físico" }] },
  service: { ...brand.service, enabled: true, title: "¿Se te dañó el celular? Lo reparamos.", text: "Pantallas, baterías, puertos de carga y software. Te damos el precio antes de reparar.", detail: "Diagnóstico honesto, precio antes de reparar y garantía en el trabajo. Te avisamos por WhatsApp cuando tu equipo esté listo.",
    items: [{ name: "Cambio de pantalla", detail: "Original y compatible" }, { name: "Cambio de batería", detail: "Tu equipo como nuevo" }, { name: "Puerto de carga", detail: "Si ya no carga bien" }, { name: "Software", detail: "Virus, cuentas, música a USB" }] },
});
