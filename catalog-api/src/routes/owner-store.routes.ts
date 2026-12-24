import { Router, type Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import { makeOwnerStoreRepository, MAX_FEATURED, type OwnerStoreRepository } from "../repositories/owner-store.repository";
import { createStoreSchema, storeCategoriesSchema, storeFeaturedSchema, storeLinkQuerySchema, storeProductsQuerySchema, storePublicationSchema } from "../schemas/owner-store.schema";
import { saveBrandSchema } from "../schemas/store-brand.schema";
import { coverImages } from "../services/store-brand";
import { incompleteMessage, type StoreMissing } from "../services/owner-store";
import { storePage, storePaths, type SignedUrl } from "../services/public-store";
import { createThumbnailSignedUrls } from "../services/storage.service";
import type { AuthenticatedRequest } from "../types/auth.types";
import { INVENTORY_V2_ERRORS, withImageUrls } from "./inventory-v2.routes";
import { businessUnavailable, inBusiness } from "../config/business-context";

/** The messages are for the owner: no code nor database error reaches the screen. */
export const OWNER_STORE_ERRORS: Record<string, [number, string]> = {
  INVALID_STORE_INPUT: [400, "Revisa los datos de la tienda."],
  STORE_NOT_FOUND: [404, "Todavía no tienes una tienda."],
  STORE_EXISTS: [409, "Ya tienes una tienda. Cada cuenta tiene una sola."],
  STORE_LINK_TAKEN: [409, "Ese enlace ya está en uso. Elige otro."],
  STORE_INCOMPLETE: [409, "A la tienda le faltan datos para publicarla."],
  FEATURED_LIMIT: [409, `Puedes destacar hasta ${MAX_FEATURED} productos. Quita uno para destacar otro.`],
  FEATURED_NOT_ALLOWED: [409, "Los servicios y los productos archivados no salen en la tienda, así que no se pueden destacar."],
  INVALID_BRAND: [400, "Revisa los campos marcados."],
  BRAND_COLOR_CONTRAST: [400, "Uno de los colores no se leería bien. Usa el que te sugerimos o elige otro."],
  BRAND_TARGET_INVALID: [400, "Revisa los campos marcados."],
  BRAND_VERSION_CONFLICT: [409, "La apariencia cambió en otra parte. Recarga para ver la actual."],
  PRODUCT_NOT_FOUND: INVENTORY_V2_ERRORS.PRODUCT_NOT_FOUND!,
  CATEGORY_LIST_CHANGED: INVENTORY_V2_ERRORS.CATEGORY_LIST_CHANGED!,
  IDEMPOTENCY_CONFLICT: INVENTORY_V2_ERRORS.IDEMPOTENCY_CONFLICT!,
};

/** What a field of the brand accepts, for the person who writes it. */
const brandFieldMessage = (path: string) => /^colors\.(brand|accent)$/.test(path) ? "Escribe el color como #2F6BFF." : /categoryId$/.test(path) ? "Elige la categoría a la que lleva el botón."
  : /(title|name|text|message|slogan|highlight|subtitle|detail)$/.test(path) ? "Escribe un texto más corto y sin saltos de línea; no lo dejes vacío si es obligatorio." : "Este valor no es válido.";

type Signer = (paths: string[]) => Promise<Map<string, string>>;

/** The store of the owner (C-6). Every route is private and works on the session's account; none receives the id of a store. */
export function makeOwnerStoreRouter(repository: OwnerStoreRepository = makeOwnerStoreRepository(), authentication = authenticate, sign: Signer = createThumbnailSignedUrls) {
  const router = Router();
  const send = (res: Response, code: string, details: Record<string, unknown> = {}) => {
    const [status, message] = OWNER_STORE_ERRORS[code]!;
    return res.status(status).json({ error: code, message: code === "STORE_INCOMPLETE" ? incompleteMessage(details.missing as StoreMissing[]) : message, ...details });
  };
  const signed = async (paths: string[]): Promise<SignedUrl> => {
    let urls = new Map<string, string>();
    if (paths.length) { try { urls = await sign(paths); } catch { console.error("STORE_IMAGE_SIGN_FAILED"); } }
    return path => urls.get(path) ?? null;
  };
  const withLogo = async <T extends { logoUrl: string | null }>(store: T) => ({ ...store, logoUrl: store.logoUrl ? (await signed([store.logoUrl]))(store.logoUrl) : null });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try { return res.json({ result: await inBusiness(req, business => work(business, req)) }); }
    catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return send(res, "INVALID_STORE_INPUT");
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (error instanceof InventoryV2Error && OWNER_STORE_ERRORS[error.code]) return send(res, error.code, error.details);
      // Two accounts that ask for the same link at once: the index of the database decides.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return send(res, JSON.stringify(error.meta ?? {}).includes("publicId") ? "STORE_LINK_TAKEN" : "STORE_EXISTS");
      console.error("STORE_UNAVAILABLE", error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "UNKNOWN");
      return res.status(500).json({ error: "STORE_UNAVAILABLE", message: "No se pudo completar la operación de la tienda. Puedes reintentar." });
    }
  };
  router.use(authentication);
  router.get("/", route(async owner => { const { store } = await repository.store(owner); return { store: store && await withLogo(store) }; }));
  router.post("/", route((owner, req) => repository.create(owner, createStoreSchema.parse(req.body))));
  router.get("/link", route((_owner, req) => repository.linkAvailable(storeLinkQuerySchema.parse(req.query).link)));
  router.put("/publication", route(async (owner, req) => {
    const { result, idempotent } = await repository.publish(owner, storePublicationSchema.parse(req.body));
    return { result: { store: await withLogo(result.store) }, idempotent };
  }));
  router.get("/products", route(async (owner, req) => withImageUrls(await repository.products(owner, storeProductsQuerySchema.parse(req.query)), sign)));
  router.get("/featured", route(async owner => withImageUrls(await repository.featured(owner), sign)));
  router.put("/featured", route((owner, req) => repository.setFeatured(owner, storeFeaturedSchema.parse(req.body))));
  router.get("/categories", route(owner => repository.categories(owner)));
  router.put("/categories", route((owner, req) => repository.setCategories(owner, storeCategoriesSchema.parse(req.body))));
  router.get("/preview", route(async owner => {
    const { catalog, references, day, data } = await repository.preview(owner), url = await signed(storePaths(catalog, references));
    // M-1: what the editor of Apariencia needs to show the brand while it is written, also the sections that are off.
    return { catalog: storePage(catalog, references, day, url, data), designData: { ...data, images: coverImages(catalog, url) } };
  }));
  router.get("/brand", route(owner => repository.brand(owner)));
  router.put("/brand", route((owner, req) => {
    const parsed = saveBrandSchema.safeParse(req.body);
    if (parsed.success) return repository.setBrand(owner, parsed.data);
    const fields = Object.fromEntries(parsed.error.issues.filter(issue => issue.path[0] === "brand").map(issue => { const path = issue.path.slice(1).join("."); return [path, brandFieldMessage(path)]; }));
    throw new InventoryV2Error("INVALID_BRAND", { fields });
  }));
  return router;
}
