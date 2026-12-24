import { z } from "zod";
import { catalogTemplateSchema, whatsappPhoneSchema } from "./catalog.schema";
import { STORE_FILTERS } from "../services/owner-store";
import { DESIGN_TEMPLATE } from "../services/store-brand";

const operation = { operationId: z.uuid(), requestId: z.uuid().optional() };
/** The link of the store: /c/<link>. It is kept as its public id, which the database already makes unique. */
export const storeLinkSchema = z.string().min(3).max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const createStoreSchema = z.object({
  // C-7: the name and the WhatsApp are asked only when «Mi negocio» does not have them, and are kept there.
  ...operation, name: z.string().trim().min(1).max(100).optional(), link: storeLinkSchema, template: z.union([catalogTemplateSchema, z.literal(DESIGN_TEMPLATE)]), whatsappPhone: whatsappPhoneSchema.nullable().optional(),
}).strict();
export const storePublicationSchema = z.object({ ...operation, published: z.boolean() }).strict();
export const storeLinkQuerySchema = z.object({ link: storeLinkSchema }).strict();
export const storeProductsQuerySchema = z.object({
  filter: z.enum(STORE_FILTERS).default("all"), q: z.string().trim().max(100).optional(),
  categoryId: z.union([z.uuid(), z.literal("none")]).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1),
}).strict();
export const storeFeaturedSchema = z.object({ ...operation, productId: z.uuid(), featured: z.boolean() }).strict();
/** Every category of the inventory, in the order of the store. */
export const storeCategoriesSchema = z.object({ ...operation, categories: z.array(z.object({ id: z.uuid(), hidden: z.boolean() }).strict()).min(1).max(200) }).strict()
  .refine(value => new Set(value.categories.map(category => category.id)).size === value.categories.length, "Categorías repetidas");
