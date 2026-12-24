import { brandSections, type StoreBrand } from "../schemas/store-brand.schema";
import { buttonOf } from "./brand-colors";
import { eligibleVariants } from "./store-eligibility";
import type { SignedUrl, StoreCatalog, StoreReferenceWithVariants } from "./public-store";
import { modelMatcher, type MatchModel } from "./model-match";
import { attributesOf } from "./inventory-v2";

/**
 * M-1 (docs/catalog-contract.md, 13): the store with its own brand. What the owner saved, what the store may show of it, and the two lists
 * that come from the sales: «Lo más vendido» and the chips of phones. Neither ever carries how many were sold.
 */
export const DESIGN_TEMPLATE = "TECNOLOGICA";
/** What `catalogs.template` keeps with it: the closest one that the code before M-1 can show. */
export const FALLBACK_TEMPLATE = "TECH";
export const BEST_SELLERS = 4;
export const PHONE_CHIPS = 60;
export const SALES_DAYS = 30;

/** Only what is true of any store: a promise (free delivery, guarantee) is written by its owner. */
export const DEFAULT_BRAND: StoreBrand = {
  colors: { brand: "#2F6BFF", accent: "#C8FF2E", background: "DARK" },
  identity: { name: null, highlight: null, slogan: null },
  notice: { enabled: false, text: null },
  cover: { enabled: true, title: "Todo para tu celular", highlight: "en un solo lugar.", subtitle: "Encuentra lo que le sirve a tu equipo y pídelo por WhatsApp.",
    buttons: [{ text: "Ver productos", target: "PRODUCTS", categoryId: null }, { text: "Ver ofertas", target: "OFFERS", categoryId: null }], bannerId: null },
  benefits: { enabled: true, items: [{ icon: "CHAT", title: "Pide por WhatsApp", text: "Confirmamos tu pedido contigo" }, { icon: "RAYO", title: "Existencias a la vista", text: "Sabes qué hay antes de pedir" }] },
  phones: { enabled: true, title: "¿Para qué celular buscas?" },
  bestSellers: { enabled: true, title: "Lo más vendido" },
  service: { enabled: true, title: "¿Se te dañó el celular? Lo reparamos.", text: "Pantallas, baterías, puertos de carga y software. Te damos el precio antes de reparar.",
    detail: "Cuéntanos qué le pasa a tu equipo y te damos el precio antes de reparar.",
    items: [{ name: "Cambio de pantalla", detail: null }, { name: "Cambio de batería", detail: null }, { name: "Puerto de carga", detail: null }, { name: "Software", detail: null }], message: "Hola, quiero cotizar una reparación." },
  footer: { enabled: true },
};

/** What was saved, section by section; one that is missing or no longer valid is the one by default. */
export function resolveBrand(saved: unknown): StoreBrand {
  const source = saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(brandSections).map(([key, schema]) => { const parsed = schema.safeParse(source[key]); return [key, parsed.success ? parsed.data : DEFAULT_BRAND[key as keyof StoreBrand]]; })) as StoreBrand;
}
export const hasOwnBrand = (catalog: { designTemplate: string | null }) => catalog.designTemplate === DESIGN_TEMPLATE;

/** What the inventory and the sales say of the store. */
/** `products`: the positions, in the list of products of the store, of the ones that fit that phone. */
export type PhoneModel = { name: string; products: number[] };
export type DesignData = { models: PhoneModel[]; bestSellerIds: string[]; hasService: boolean };
/** The texts of a section only leave the server when the store shows it. */
export function publicDesign(catalog: Pick<StoreCatalog, "brand" | "brandVersion">, data: DesignData, images: { id: string; imageUrl: string }[]) {
  const { colors, identity, notice, cover, benefits, phones, bestSellers, service, footer } = resolveBrand(catalog.brand);
  const { bannerId, enabled: _cover, ...coverText } = cover;
  return {
    ...designIdentity({ colors, identity }, catalog.brandVersion),
    notice: notice.enabled && notice.text ? { text: notice.text } : null,
    cover: cover.enabled ? { ...coverText, imageUrl: images.find(image => image.id === bannerId)?.imageUrl ?? null } : null,
    benefits: benefits.enabled && benefits.items.length ? { items: benefits.items } : null,
    phones: phones.enabled && data.models.length ? { title: phones.title, models: data.models } : null,
    bestSellers: bestSellers.enabled && data.bestSellerIds.length ? { title: bestSellers.title, productIds: data.bestSellerIds } : null,
    service: service.enabled && data.hasService ? { title: service.title, text: service.text, detail: service.detail, items: service.items, message: service.message } : null,
    footer: footer.enabled,
  };
}
function designIdentity({ colors, identity }: Pick<StoreBrand, "colors" | "identity">, version: number) {
  const brand = buttonOf(colors.brand), accent = buttonOf(colors.accent);
  return { template: DESIGN_TEMPLATE, version, colors: { ...colors, brandFill: brand.fill, onBrand: brand.text, accentFill: accent.fill, onAccent: accent.text }, identity };
}
/** For the cart and the page of a product: only the colours and the name. */
export const designSummary = (catalog: Pick<StoreCatalog, "brand" | "brandVersion">) => designIdentity(resolveBrand(catalog.brand), catalog.brandVersion);

/** Units of each variant sold and not returned in the last days. It never leaves the server. */
export type SoldUnits = Map<string, number>;
type Reference = StoreReferenceWithVariants;
const shownOf = (references: Reference[]) => references.flatMap(reference => { const variants = eligibleVariants(reference); return variants.length ? [{ reference, variants }] : []; });

export function bestSellerIds(references: Reference[], sold: SoldUnits, limit = BEST_SELLERS) {
  return shownOf(references)
    // Every variant of the reference counts, also one that is not shown now: the reference is what was sold.
    .map(({ reference }) => ({ id: reference.id, name: reference.name, units: reference.variants.reduce((sum, variant) => sum + (sold.get(variant.id) ?? 0), 0) }))
    .filter(row => row.units > 0).sort((left, right) => right.units - left.units || left.name.localeCompare(right.name, "es") || (left.id < right.id ? -1 : 1))
    .slice(0, limit).map(row => row.id);
}

const compact = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
/**
 * The phones to choose from: the models that some variant of the store also fits, and the ones that a sold variant is of by its name.
 * The most sold first, then the ones with more products. Without compatibilities in the inventory there is no list (contract 13.3).
 * Which products fit each one is decided here, by the rule of the inventory (services/model-match.ts): «IP 15» does not bring a case of the «IP 15 Pro».
 */
export function phoneModels(references: Reference[], sold: SoldUnits, known: MatchModel[] = [], limit = PHONE_CHIPS): PhoneModel[] {
  const models = new Map<string, { name: string; units: number; products: Set<number>; listed: boolean }>();
  const add = (name: string, units: number, position: number, listed: boolean) => {
    const row = models.get(name) ?? { name, units: 0, products: new Set<number>(), listed: false }; row.units += units; row.products.add(position); row.listed ||= listed; models.set(name, row);
  };
  const shown = shownOf(references).flatMap(({ reference, variants }, position) => variants.map(variant => ({ reference, variant, position, units: sold.get(variant.id) ?? 0 })));
  for (const { variant, position, units } of shown) for (const model of variant.compatibleModels ?? []) add(model.name, units, position, true);
  if (!models.size) return [];
  const matchers = known.filter(model => model.names.length).map(model => ({ name: model.names[0]!, ...modelMatcher(model, known) }));
  for (const { reference, variant, position, units } of shown) {
    const attributes = attributesOf(variant), text = compact([reference.name, ...attributes.map(pair => pair.value)].join(" "));
    for (const model of matchers) if (model.keys.some(key => text.includes(key)) && !variant.compatibleModels?.some(row => row.name === model.name)
      && model.reason({ name: reference.name, productName: reference.name, productBrand: reference.brand, attributes }) === "NAME") add(model.name, units, position, units > 0);
  }
  return [...models.values()].filter(row => row.listed).sort((left, right) => right.units - left.units || right.products.size - left.products.size || left.name.localeCompare(right.name, "es", { numeric: true })).slice(0, limit)
    .map(row => ({ name: row.name, products: [...row.products].sort((left, right) => left - right) }));
}

/** The images for the cover: the active banners of the store, whatever their destination. */
export const coverImages = (catalog: Pick<StoreCatalog, "banners">, url: SignedUrl) => catalog.banners.flatMap(({ id, title, imagePath }) => { const imageUrl = url(imagePath); return imageUrl ? [{ id, title, imageUrl }] : []; });
