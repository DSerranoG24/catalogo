import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import {
  archiveProductSchema, bucketActionSchema, bulkPriceSchema, createCategorySchema, createProductSchema, createVariantSchema, deleteCategorySchema, groupVariantsSchema,
  productListSchema, reorderCategoriesSchema, searchSchema, updateCategorySchema, updateProductSchema, updateVariantSchema,
} from "../schemas/inventory-v2.schema";
import { InventoryV2Error, makeInventoryV2Repository, type InventoryV2Repository } from "../repositories/inventory-v2.repository";
import { createProductImageSignedUrls } from "../services/storage.service";

/**
 * Stable error codes of Inventario v2 (docs/inventory-v2-contract.md, section 9.2), each with a Spanish message. The
 * interface shows its own text per code; a raw database error never reaches it.
 */
export const INVENTORY_V2_ERRORS: Record<string, [number, string]> = {
  INVALID_INVENTORY_INPUT: [400, "Revisa los datos ingresados."],
  VARIANT_NAME_TOO_LONG: [400, "El nombre de la variante (referencia y atributos) supera 160 caracteres."],
  CATEGORY_NOT_FOUND: [404, "No encontramos esa categoría."],
  PRODUCT_NOT_FOUND: [404, "No encontramos ese producto."],
  VARIANT_NOT_FOUND: [404, "No encontramos una de las variantes."],
  IMAGE_NOT_FOUND: [404, "La foto no es de una variante de este producto."],
  CATEGORY_NAME_TAKEN: [409, "Ya tienes una categoría con ese nombre."],
  CATEGORY_IN_USE: [409, "La categoría tiene productos. Cámbialos de categoría antes de eliminarla."],
  CATEGORY_LIST_CHANGED: [409, "Las categorías cambiaron. Recarga la lista antes de ordenarla."],
  SKU_TAKEN: [409, "Ese SKU ya está en uso en tu inventario."],
  BARCODE_TAKEN: [409, "Ese código de barras ya está en uso en tu inventario."],
  VERSION_CONFLICT: [409, "Los datos cambiaron. Recarga antes de continuar."],
  TERMS_VERSION_CONFLICT: [409, "El precio cambió. Recarga antes de guardar."],
  PRICE_VERSION_CONFLICT: [409, "El precio de algunas variantes cambió. No se aplicó ningún cambio; recarga y vuelve a intentarlo."],
  PRICE_REQUIRED: [409, "Algunas variantes no tienen precio: un ajuste en pesos o en porcentaje necesita un precio. No se aplicó ningún cambio."],
  PRICE_OUT_OF_RANGE: [409, "El ajuste deja algún precio por debajo de cero o fuera del límite. No se aplicó ningún cambio."],
  PRODUCT_ARCHIVED: [409, "El producto está archivado."],
  PRODUCT_HAS_STOCK: [409, "El producto tiene existencias (disponibles, averiadas o en el proveedor). Déjalas en cero antes de archivarlo."],
  INSUFFICIENT_BUCKET_STOCK: [409, "No hay suficientes unidades en ese estado para mover esa cantidad."],
  BUCKET_LIMIT: [409, "La cantidad supera el límite permitido."],
  KIND_NOT_SUPPORTED: [409, "Ese tipo de producto todavía no admite variantes nuevas."],
  KIND_MISMATCH: [409, "Solo se agrupan variantes del mismo tipo."],
  VARIANT_ALREADY_IN_PRODUCT: [409, "Alguna variante ya pertenece a este producto."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos."],
};

type Signer = (paths: string[]) => Promise<Map<string, string>>;
/** Replaces every imagePath (private storage path) with imageUrl, signed in one call. A failed signature leaves null. */
export async function withImageUrls(value: unknown, sign: Signer): Promise<unknown> {
  const paths: string[] = [];
  const collect = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === "object") for (const [key, entry] of Object.entries(node)) { if (key === "imagePath" && typeof entry === "string") paths.push(entry); else collect(entry); }
  };
  collect(value);
  let urls = new Map<string, string>();
  if (paths.length) { try { urls = await sign(paths); } catch { console.error("INVENTORY_IMAGE_SIGN_FAILED"); } }
  const map = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(map);
    if (!node || typeof node !== "object") return node;
    return Object.fromEntries(Object.entries(node).map(([key, entry]) => key === "imagePath" ? ["imageUrl", typeof entry === "string" ? urls.get(entry) ?? null : null] : [key, map(entry)]));
  };
  return map(value);
}

export function makeInventoryV2Router(repository: InventoryV2Repository = makeInventoryV2Repository(), authentication = authenticate, sign: Signer = createProductImageSignedUrls) {
  const router = Router();
  const body = express.json({ limit: "64kb" });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>, query = false) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try {
      for (const key of ["id"]) if (req.params[key] !== undefined) z.uuid().parse(req.params[key]);
      const result = await withImageUrls(await work(req.user.id, req), sign);
      return res.json({ result });
    } catch (error) {
      if (error instanceof z.ZodError) return query
        ? res.status(400).json({ error: "INVALID_INVENTORY_QUERY", message: "Revisa los filtros de la búsqueda." })
        : res.status(400).json({ error: "INVALID_INVENTORY_INPUT", message: INVENTORY_V2_ERRORS.INVALID_INVENTORY_INPUT[1] });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (error instanceof InventoryV2Error && INVENTORY_V2_ERRORS[error.code]) {
        const [status, message] = INVENTORY_V2_ERRORS[error.code]!;
        return res.status(status).json({ error: error.code, message, ...error.details });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        // A race the pre-checks did not see: never a raw database error.
        const target = JSON.stringify(error.meta ?? {});
        const code = target.includes("barcode") ? "BARCODE_TAKEN" : target.includes("sku") ? "SKU_TAKEN" : "IDEMPOTENCY_CONFLICT";
        return res.status(409).json({ error: code, message: INVENTORY_V2_ERRORS[code]![1] });
      }
      // Only the code goes to the log.
      console.error("INVENTORY_UNAVAILABLE", error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "UNKNOWN");
      return res.status(500).json({ error: "INVENTORY_UNAVAILABLE", message: "No se pudo completar la operación de inventario. Puedes reintentar." });
    }
  };
  const id = (req: AuthenticatedRequest) => String(req.params.id);
  router.get("/categories", authentication, route(owner => repository.listCategories(owner)));
  router.post("/categories", authentication, body, route((owner, req) => repository.createCategory(owner, createCategorySchema.parse(req.body))));
  router.put("/categories/order", authentication, body, route((owner, req) => repository.reorderCategories(owner, reorderCategoriesSchema.parse(req.body))));
  router.patch("/categories/:id", authentication, body, route((owner, req) => repository.updateCategory(owner, id(req), updateCategorySchema.parse(req.body))));
  router.post("/categories/:id/delete", authentication, body, route((owner, req) => repository.deleteCategory(owner, id(req), deleteCategorySchema.parse(req.body))));
  router.get("/products", authentication, route((owner, req) => repository.listProducts(owner, productListSchema.parse(req.query)), true));
  router.post("/products", authentication, body, route((owner, req) => repository.createProduct(owner, createProductSchema.parse(req.body))));
  router.get("/products/:id", authentication, route((owner, req) => repository.getProduct(owner, id(req))));
  router.patch("/products/:id", authentication, body, route((owner, req) => repository.updateProduct(owner, id(req), updateProductSchema.parse(req.body))));
  router.post("/products/:id/archive", authentication, body, route((owner, req) => repository.archiveProduct(owner, id(req), archiveProductSchema.parse(req.body))));
  router.post("/products/:id/variants", authentication, body, route((owner, req) => repository.createVariant(owner, id(req), createVariantSchema.parse(req.body))));
  router.post("/products/:id/group", authentication, body, route((owner, req) => repository.groupVariants(owner, id(req), groupVariantsSchema.parse(req.body))));
  router.post("/variants/:id/buckets", authentication, body, route((owner, req) => repository.bucketAction(owner, id(req), bucketActionSchema.parse(req.body))));
  router.patch("/variants/:id", authentication, body, route((owner, req) => repository.updateVariant(owner, id(req), updateVariantSchema.parse(req.body))));
  router.get("/summary", authentication, route((owner, req) => { if (Object.keys(req.query).length) throw new z.ZodError([]); return repository.summary(owner); }, true));
  router.get("/search", authentication, route((owner, req) => { const query = searchSchema.parse(req.query); return repository.search(owner, query.q, query.limit); }, true));
  router.post("/prices", authentication, body, route((owner, req) => repository.bulkPrice(owner, bulkPriceSchema.parse(req.body))));
  return router;
}
