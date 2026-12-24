import { z } from "zod";

/** M-1 (docs/catalog-contract.md, 13.1): what the owner writes in Catálogo → Apariencia. Texts are plain: the store never reads HTML. */
export const BENEFIT_ICONS = ["RAYO", "GARANTIA", "CHAT", "UBICACION", "ENVIO", "PAGO", "REGALO", "ESTRELLA"] as const;
export const BUTTON_TARGETS = ["PRODUCTS", "CATEGORY", "OFFERS", "WHATSAPP"] as const;

// eslint-disable-next-line no-control-regex
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]*$/);
/** An empty box is «nothing written». */
const optional = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f\u007f]*$/).nullable().transform(value => value || null);
const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).transform(value => value.toUpperCase());

export const colorsSchema = z.object({ brand: hex, accent: hex, background: z.enum(["DARK", "LIGHT"]) }).strict();
const buttonSchema = z.object({ text: line(30), target: z.enum(BUTTON_TARGETS), categoryId: z.uuid().nullable() }).strict()
  .refine(button => (button.target === "CATEGORY") === (button.categoryId !== null), { path: ["categoryId"] });

/** Each section apart: one that a later version writes differently falls back to its own default and not the whole brand. */
export const brandSections = {
  colors: colorsSchema,
  identity: z.object({ name: optional(40), highlight: optional(40), slogan: optional(60) }).strict(),
  notice: z.object({ enabled: z.boolean(), text: optional(120) }).strict(),
  cover: z.object({ enabled: z.boolean(), title: line(60), highlight: optional(40), subtitle: optional(200), buttons: z.array(buttonSchema).max(2), bannerId: z.uuid().nullable() }).strict(),
  benefits: z.object({ enabled: z.boolean(), items: z.array(z.object({ icon: z.enum(BENEFIT_ICONS), title: line(40), text: optional(60) }).strict()).max(4) }).strict(),
  phones: z.object({ enabled: z.boolean(), title: line(60) }).strict(),
  bestSellers: z.object({ enabled: z.boolean(), title: line(60) }).strict(),
  /** `title` and `text`: the card beside the cover; `detail`: the wide block below. */
  service: z.object({ enabled: z.boolean(), title: line(60), text: optional(200), detail: optional(240), items: z.array(z.object({ name: line(40), detail: optional(60) }).strict()).max(4), message: line(300) }).strict(),
  footer: z.object({ enabled: z.boolean() }).strict(),
};
export const brandSchema = z.object(brandSections).strict();
export type StoreBrand = z.infer<typeof brandSchema>;
export const saveBrandSchema = z.object({ operationId: z.uuid(), requestId: z.uuid().optional(), expectedVersion: z.number().int().min(0), brand: brandSchema }).strict();
