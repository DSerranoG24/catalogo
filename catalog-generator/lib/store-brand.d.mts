export type BrandBackground = "DARK" | "LIGHT";
export type BrandColors = { brand: string; accent: string; background: BrandBackground };
export type ButtonTarget = "PRODUCTS" | "CATEGORY" | "OFFERS" | "WHATSAPP";
export type CoverButton = { text: string; target: ButtonTarget; categoryId: string | null };
export type Benefit = { icon: string; title: string; text: string | null };
export type BrandService = { name: string; detail: string | null };
export type BrandIdentity = { name: string | null; highlight: string | null; slogan: string | null };
/** What the owner writes (GET and PUT /store/brand). */
export type StoreBrand = {
  colors: BrandColors; identity: BrandIdentity; notice: { enabled: boolean; text: string | null };
  cover: { enabled: boolean; title: string; highlight: string | null; subtitle: string | null; buttons: CoverButton[]; bannerId: string | null };
  benefits: { enabled: boolean; items: Benefit[] }; phones: { enabled: boolean; title: string }; bestSellers: { enabled: boolean; title: string };
  service: { enabled: boolean; title: string; text: string | null; detail: string | null; items: BrandService[]; message: string }; footer: { enabled: boolean };
};
export type PhoneModel = { name: string; productIds: string[] };
/** What the store shows: a section that is null is not there. */
export type PublicDesign = {
  template: "TECNOLOGICA"; version: number; colors: BrandColors; identity: BrandIdentity; notice: { text: string } | null;
  cover: { title: string; highlight: string | null; subtitle: string | null; buttons: CoverButton[]; imageUrl: string | null } | null;
  benefits: { items: Benefit[] } | null; phones: { title: string; models: PhoneModel[] } | null; bestSellers: { title: string; productIds: string[] } | null;
  service: { title: string; text: string | null; detail: string | null; items: BrandService[]; message: string } | null; footer: boolean;
};
export type DesignData = { models: { name: string; products: number[] }[]; bestSellerIds: string[]; hasService: boolean; images: { id: string; title: string; imageUrl: string }[] };
export type SavedBrand = { active: boolean; saved: boolean; version: number; brand: StoreBrand };
export type BrandPalette = { dark: boolean } & Record<"page" | "panel" | "raised" | "text" | "muted" | "chip" | "faint" | "line" | "brand" | "onBrand" | "accent" | "onAccent" | "link" | "glow" | "accentText" | "coverTop" | "coverMid", string>;
export const BRAND_TEMPLATE: "TECNOLOGICA";
export const PAGE: Record<BrandBackground, string>;
export const COVER: string;
export const BENEFIT_ICONS: { id: string; emoji: string; name: string }[];
export const BUTTON_TARGETS: { id: ButtonTarget; name: string }[];
export function contrast(left: string, right: string): number;
export function readable(color: string, behind: string, wanted?: number): string;
export function buttonOf(color: string): { fill: string; text: string };
export function colorProblems(colors: BrandColors): { field: "brand" | "accent"; message: string; suggestion: string }[];
export function hexColor(value: string): string | null;
export function brandPalette(colors: BrandColors): BrandPalette;
export function benefitEmoji(icon: string): string;
export function normalizeDesign(value: unknown, productIds?: string[]): PublicDesign | null;
export function nameParts(name: string, highlight: string | null): [string, string, string];
export function coverButtons(buttons: CoverButton[], store: { categoryIds: string[]; hasOffers: boolean; whatsapp: boolean }): CoverButton[];
export function serviceMessage(message: string, name?: string): string;
export function findModels(models: PhoneModel[], query: string): PhoneModel[];
