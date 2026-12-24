// M-1 (docs/catalog-contract.md, 13): the store with its own brand. The colour rules are the ones of the server (services/brand-colors.ts), which has
// the last word; both are tested with docs/store-brand-color-cases.json. Here they answer while the owner chooses, and give the shades of the store.
export const BRAND_TEMPLATE = "TECNOLOGICA";
const HEX = /^#[0-9A-F]{6}$/;
export const PAGE = { DARK: "#070B18", LIGHT: "#F5F7FC" };
export const COVER = "#0E1630";
const TEXTS = ["#FFFFFF", "#070B18", "#000000"], TEXT_CONTRAST = 4.5, ALMOST = 4.3, SHAPE_CONTRAST = 3;

const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const toHex = color => `#${color.map(value => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
const luminance = hex => {
  const [r, g, b] = rgb(hex).map(value => { const part = value / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(left, right) {
  const [light, dark] = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}
const mix = (from, to, share) => { const target = rgb(to); return toHex(rgb(from).map((value, index) => value + (target[index] - value) * share)); };
/** The closest colour, towards white or black, that reaches the contrast. */
export function readable(color, behind, wanted = TEXT_CONTRAST) {
  if (contrast(color, behind) >= wanted) return color;
  const end = luminance(behind) < 0.18 ? "#FFFFFF" : "#000000";
  for (let share = 1; share < 100; share++) { const next = mix(color, end, share / 100); if (contrast(next, behind) >= wanted) return next; }
  return end;
}
/** How a button of this colour is filled and its text, always at least 4.5:1. */
export function buttonOf(color) {
  const [white, night] = TEXTS.map(text => contrast(text, color));
  if (white >= ALMOST) return { fill: readable(color, TEXTS[0]), text: TEXTS[0] };
  return { fill: color, text: night >= TEXT_CONTRAST ? TEXTS[1] : TEXTS[2] };
}
export function colorProblems({ brand, accent, background }) {
  const problems = [];
  if (contrast(brand, PAGE[background]) < SHAPE_CONTRAST) problems.push({ field: "brand", suggestion: readable(brand, PAGE[background], SHAPE_CONTRAST),
    message: background === "DARK" ? "Este color de marca es muy oscuro para el fondo oscuro: los botones no se verían." : "Este color de marca es muy claro para el fondo claro: los botones no se verían." });
  if (contrast(accent, COVER) < SHAPE_CONTRAST) problems.push({ field: "accent", suggestion: readable(accent, COVER, SHAPE_CONTRAST), message: "Este color de resalte es muy oscuro: sobre la portada no se vería. Usa uno más claro." });
  return problems;
}
/** What is typed («2f6bff», «#2F6BFF ») as a colour, or null. */
export function hexColor(value) { const color = `#${String(value).trim().replace(/^#/, "")}`.toUpperCase(); return HEX.test(color) ? color : null; }

function hsl(hex) {
  const [r, g, b] = rgb(hex).map(value => value / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}
function fromHsl(h, s, l) {
  const at = n => { const k = (n + ((h % 360) + 360) % 360 / 30) % 12, a = s * Math.min(l, 1 - l); return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255; };
  return toHex([at(0), at(8), at(4)]);
}
/** The shades of the store. With the colours of the design (#2F6BFF, #C8FF2E, dark) they are the ones of docs/diseno/voltinix-tienda.html. */
export function brandPalette({ brand, accent, background }) {
  const dark = background === "DARK", page = PAGE[background], [h, s, l] = hsl(brand), sister = fromHsl(h - 31, s, l * 0.957);
  const button = buttonOf(brand), offer = buttonOf(accent);
  return {
    dark, page, panel: dark ? "#111A36" : "#FFFFFF", raised: dark ? COVER : "#FFFFFF", text: dark ? "#E8ECF7" : "#0B1222", muted: dark ? "#8A97B8" : "#55607A", chip: dark ? "#C6CEE4" : "#3B4663", faint: dark ? "#7482A5" : "#5F6A84",
    line: dark ? "rgba(255,255,255,.08)" : "rgba(11,18,34,.12)", brand: button.fill, onBrand: button.text, accent: offer.fill, onAccent: offer.text,
    /** Links, on the page and on the blocks that are always dark. */ link: readable(sister, page), glow: readable(sister, "#12204A"),
    /** The offer colour as text on those dark blocks. */ accentText: readable(accent, "#161D36"),
    /** The gradient of the cover: white is read on all of it. */ coverTop: darkened(brand, TEXT_CONTRAST), coverMid: darkened(fromHsl(h + 6, s * 0.78, l * 0.63), 7),
  };
}
const darkened = (color, wanted) => { for (let share = 0; share < 100; share++) { const next = mix(color, "#000000", share / 100); if (contrast(next, "#FFFFFF") >= wanted) return next; } return "#000000"; };

// ---- What the store receives ----
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const optional = value => value === null || text(value);
const list = value => Array.isArray(value) ? value : [];
const color = value => text(value) && HEX.test(value);
export const BENEFIT_ICONS = [{ id: "RAYO", emoji: "⚡", name: "Rayo" }, { id: "GARANTIA", emoji: "🛡️", name: "Escudo" }, { id: "CHAT", emoji: "💬", name: "Mensaje" }, { id: "UBICACION", emoji: "📍", name: "Ubicación" },
  { id: "ENVIO", emoji: "🚚", name: "Envío" }, { id: "PAGO", emoji: "💳", name: "Pago" }, { id: "REGALO", emoji: "🎁", name: "Regalo" }, { id: "ESTRELLA", emoji: "⭐", name: "Estrella" }];
export const benefitEmoji = icon => BENEFIT_ICONS.find(item => item.id === icon)?.emoji ?? "⭐";
export const BUTTON_TARGETS = [{ id: "PRODUCTS", name: "Todos los productos" }, { id: "CATEGORY", name: "Una categoría" }, { id: "OFFERS", name: "Las ofertas" }, { id: "WHATSAPP", name: "WhatsApp" }];

/**
 * `design` of the public API. Null without a valid one: the store is shown with its template, as before M-1. A section that does not come, or
 * comes in a way this page does not know, is not shown. `productIds`: the products of the same answer, in its order.
 */
export function normalizeDesign(value, productIds = []) {
  if (!object(value) || value.template !== BRAND_TEMPLATE || !object(value.colors) || !color(value.colors.brand) || !color(value.colors.accent) || !["DARK", "LIGHT"].includes(value.colors.background)) return null;
  const identity = object(value.identity) ? value.identity : {}, known = new Set(productIds), string = item => text(item) && item ? item : null;
  const { notice, cover, benefits, phones, bestSellers, service } = value;
  const models = object(phones) ? list(phones.models).flatMap(model => {
    const ids = object(model) && text(model.name) ? [...new Set(list(model.products).flatMap(at => productIds[at] ?? []))] : [];
    return ids.length ? [{ name: model.name, productIds: ids }] : [];
  }) : [];
  const sold = object(bestSellers) ? [...new Set(list(bestSellers.productIds))].filter(id => known.has(id)) : [];
  return {
    template: BRAND_TEMPLATE, version: Number.isSafeInteger(value.version) ? value.version : 0,
    colors: { brand: value.colors.brand, accent: value.colors.accent, background: value.colors.background },
    identity: { name: string(identity.name), highlight: string(identity.highlight), slogan: string(identity.slogan) },
    notice: object(notice) && string(notice.text) ? { text: notice.text } : null,
    cover: object(cover) && string(cover.title) ? { title: cover.title, highlight: string(cover.highlight), subtitle: string(cover.subtitle), imageUrl: string(cover.imageUrl),
      buttons: list(cover.buttons).filter(button => object(button) && string(button.text) && BUTTON_TARGETS.some(target => target.id === button.target) && optional(button.categoryId)).slice(0, 2) } : null,
    benefits: object(benefits) && list(benefits.items).length ? { items: list(benefits.items).filter(item => object(item) && string(item.title)).slice(0, 4).map(item => ({ icon: String(item.icon), title: item.title, text: string(item.text) })) } : null,
    phones: models.length && string(phones.title) ? { title: phones.title, models } : null,
    bestSellers: sold.length && string(bestSellers.title) ? { title: bestSellers.title, productIds: sold } : null,
    service: object(service) && string(service.title) ? { title: service.title, text: string(service.text), detail: string(service.detail), message: string(service.message) ?? "Hola, quiero cotizar una reparación.",
      items: list(service.items).filter(item => object(item) && string(item.name)).slice(0, 4).map(item => ({ name: item.name, detail: string(item.detail) })) } : null,
    footer: value.footer !== false,
  };
}
/** The name of the store in two parts: the second one in the offer colour («VOLTINI» + «X»). */
export function nameParts(name, highlight) {
  const at = highlight ? name.toLocaleLowerCase("es").lastIndexOf(highlight.toLocaleLowerCase("es")) : -1;
  return at < 0 ? [name, "", ""] : [name.slice(0, at), name.slice(at, at + highlight.length), name.slice(at + highlight.length)];
}
/** Only the buttons that lead somewhere: a category that is shown, offers of today, a WhatsApp. */
export const coverButtons = (buttons, { categoryIds, hasOffers, whatsapp }) => buttons.filter(button => button.target === "CATEGORY" ? categoryIds.includes(button.categoryId) : button.target === "OFFERS" ? hasOffers : button.target === "WHATSAPP" ? whatsapp : true);
/** «Hola, quiero cotizar una reparación. Servicio: Cambio de pantalla.» */
export const serviceMessage = (message, name) => name ? `${message.trim()} Servicio: ${name}.` : message.trim();
const compact = value => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9+]+/g, "");
/** The phones whose name has what is typed: «a15» finds «Galaxy A15». */
export function findModels(models, query) { const words = query.split(/\s+/).map(compact).filter(Boolean); return models.filter(model => { const name = compact(model.name); return words.every(word => name.includes(word)); }); }
