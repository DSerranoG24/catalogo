import express, { Router, type NextFunction, type Response } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { databaseCode } from "../config/database-recovery";
import { authenticate } from "../middlewares/auth.middleware";
import { routeOf } from "../utils/safe-log";
import type { AuthenticatedRequest } from "../types/auth.types";
import {
  addCompatibilitySchema, candidatesSchema, compatibilityHistorySchema, COMPATIBILITY_VARIANTS_MAX, deviceSuggestSchema, ownModelCheckSchema, resolveModelsSchema, removeCompatibilitiesSchema, removeCompatibilitySchema,
  addVariantsSchema, archiveProductSchema, bucketActionSchema, reactivateVariantSchema, removeVariantSchema, QUICK_VARIANTS_MAX, quickCreateSchema, skuSuggestSchema, bulkPriceSchema, convertProductSchema, createCategorySchema, createProductSchema, createVariantSchema, deleteCategorySchema, groupVariantsSchema,
  photoOperationSchema, photoOrderSchema, photoUploadSchema, productListSchema, receiveUnitsSchema, removeOfferSchema, reorderCategoriesSchema, searchSchema, setOfferSchema, storeVisibilitySchema, unitListSchema, unitLookupSchema, updateCategorySchema, internalUseSchema, partEntrySchema, summaryQuerySchema, updateProductSchema, updateVariantSchema,
} from "../schemas/inventory-v2.schema";
import { VARIANT_MODELS_MAX } from "../services/item-compatibilities";
import { InventoryV2Error, makeInventoryV2Repository, type InventoryV2Repository } from "../repositories/inventory-v2.repository";
import { createThumbnailSignedUrls, deleteProductImageFile, newFileId, uploadInventoryImage } from "../services/storage.service";
import { PHOTO_TOO_LARGE_MESSAGE, uploadPhoto, type PhotoRequest } from "../middlewares/upload.middleware";
import { detectImageMimeType } from "../utils/image-validation";
import { businessUnavailable, inBusiness } from "../config/business-context";

/**
 * Stable error codes of Inventario v2 (docs/inventory-v2-contract.md, section 9.2), each with a Spanish message. The
 * interface shows its own text per code; a raw database error never reaches it.
 */
export const INVENTORY_V2_ERRORS: Record<string, [number, string]> = {
  INVALID_INVENTORY_INPUT: [400, "Revisa los datos ingresados."],
  VARIANT_NAME_TOO_LONG: [400, "El nombre de la variante (referencia y atributos) supera 160 caracteres."],
  SERVICE_KIND_RETIRED: [409, "Los servicios se registran en Servicio técnico."],
  CATEGORY_NOT_FOUND: [404, "No encontramos esa categoría."],
  PRODUCT_NOT_FOUND: [404, "No encontramos ese producto."],
  VARIANT_NOT_FOUND: [404, "No encontramos una de las variantes."],
  SUPPLIER_NOT_FOUND: [404, "No encontramos ese proveedor. Recarga la lista y elígelo otra vez."],
  IMAGE_NOT_FOUND: [404, "No encontramos esa foto en este producto. Recarga la ficha."],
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
  // C-3: the offer of a variant.
  OFFER_LIST_PRICE_REQUIRED: [409, "La variante no tiene precio. Ponle un precio de lista antes de crear la oferta."],
  OFFER_NOT_BELOW_LIST_PRICE: [409, "La oferta debe ser menor que el precio de lista."],
  OFFER_DATES_INVALID: [400, "La fecha final no puede ser anterior a la inicial."],
  PRODUCT_ARCHIVED: [409, "El producto está archivado."],
  PRODUCT_HAS_STOCK: [409, "El producto tiene existencias (disponibles, averiadas o en el proveedor). Déjalas en cero antes de archivarlo."],
  // I-12: «Quitar variante» and «Reactivar» (contract 9.21).
  VARIANT_ARCHIVED: [409, "Esta variante se quitó del inventario (está archivada). Reactívala en la ficha del producto para cambiarla."],
  VARIANT_NOT_ARCHIVED: [409, "Esta variante ya está activa."],
  LAST_VARIANT: [409, "Es la única variante activa del producto: no se puede quitar. Si ya no lo vendes, archiva el producto completo."],
  VARIANT_HAS_STOCK: [409, "La variante tiene existencias (disponibles, averiadas o en el proveedor). Déjalas en cero antes de quitarla."],
  REMOVAL_CHANGED: [409, "La variante cambió desde que la revisaste. Revisa de nuevo qué se hará antes de quitarla."],
  CONVERSION_ARCHIVED_WITH_STOCK: [409, "Una variante quitada (archivada) de este producto tiene existencias. Reactívala y déjala en cero antes de convertirlo."],
  INSUFFICIENT_BUCKET_STOCK: [409, "No hay suficientes unidades en ese estado para mover esa cantidad."],
  BUCKET_LIMIT: [409, "La cantidad supera el límite permitido."],
  KIND_NOT_SUPPORTED: [409, "Esa acción no aplica a este tipo de producto."],
  KIND_MISMATCH: [409, "Solo se agrupan variantes del mismo tipo."],
  VARIANT_ALREADY_IN_PRODUCT: [409, "Alguna variante ya pertenece a este producto."],
  // F4-3: Repuestos.
  SECTION_MISMATCH: [409, "No se puede agrupar un repuesto con un producto de Inventario. Pasa primero uno de los dos a la otra sección."],
  SECTION_SAME: [409, "El producto ya está en esa sección. Recarga la lista."],
  PART_KIND: [409, "Un repuesto se maneja por cantidad: un celular con IMEI o un servicio no pueden ser repuestos."],
  PART_REQUIRED: [409, "Este producto no es un repuesto. Registra la entrada desde Inventario."],
  PRODUCT_MOVE_CONFIRM: [409, "El producto tiene historial. Revisa qué cambia y confirma para pasarlo de sección."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos."],
  // I-5a: units with IMEI (contract 9.5).
  UNIT_KIND_REQUIRED: [409, "Este producto no se maneja por unidad (IMEI)."],
  UNITS_REQUIRED: [409, "Elige los equipos (IMEI): uno por cada unidad."],
  UNITS_NOT_ALLOWED: [400, "Solo los productos por unidad llevan equipos con IMEI."],
  UNIT_NOT_FOUND: [404, "No encontramos ese equipo."],
  UNIT_WRONG_STATE: [409, "Algún equipo no está en el estado que necesita esa acción. Recarga y elige otro."],
  IMEI_REPEATED: [400, "Repetiste un IMEI en la lista."],
  SERIAL_REPEATED: [400, "Repetiste un serial en la lista."],
  IMEI_TAKEN: [409, "Ese IMEI ya está registrado en tu inventario."],
  SERIAL_TAKEN: [409, "Ese serial ya está registrado en tu inventario."],
  PRODUCT_ALREADY_UNIT: [409, "El producto ya se maneja por unidad."],
  CONVERSION_VARIANTS_MISMATCH: [409, "La conversión debe incluir todas las variantes del producto. Recarga y vuelve a intentarlo."],
  UNITS_COUNT_MISMATCH: [409, "Registra un IMEI por cada unidad disponible de cada variante."],
  CONVERSION_HAS_DAMAGED: [409, "Deja en cero los averiados y los que están en el proveedor antes de pasar a unidades."],
  VARIANT_HAS_OPEN_SALES: [409, "Hay ventas confirmadas sin entregar con este producto. Entrégalas o cancélalas antes de pasar a unidades."],
  // I-8b: quick creation and bulk edit (contract 9.11).
  VARIANT_LIMIT: [400, `Puedes crear hasta ${QUICK_VARIANTS_MAX} variantes a la vez.`],
  VARIANT_REPEATED: [400, "Dos variantes quedan con el mismo nombre. Cambia sus atributos o quita una."],
  SKU_REPEATED: [400, "Repetiste un SKU en la lista. Cada variante necesita uno distinto."],
  BARCODE_REPEATED: [400, "Repetiste un código de barras en la lista."],
  STOCK_NOT_ALLOWED: [400, "Este tipo de producto no lleva stock aquí: los celulares se registran por IMEI y los servicios no tienen existencias."],
  COST_NEEDS_PRICE: [409, "Algunas variantes no tienen precio: el costo necesita un precio de venta. No se aplicó ningún cambio."],
  // I-8c: initial stock needs its cost.
  COST_REQUIRED: [400, "Las variantes con stock inicial necesitan su costo. Escríbelo (puede ser 0) o deja el stock inicial en 0."],
  // F2c-2b: an entry with its cost.
  ENTRY_AMOUNT_TOO_LARGE: [409, "El valor de una entrada supera el límite permitido. Revisa el costo y la cantidad."],
  // I-8a: photos (contract 9.12).
  IMAGE_LIMIT: [409, "El producto ya tiene 8 fotos para todas las variantes. Quita una antes de agregar otra."],
  IMAGE_LIST_CHANGED: [409, "Las fotos cambiaron. Recarga la ficha antes de ordenarlas."],
  IMAGE_REQUIRED: [400, "Elige una foto."],
  IMAGE_INVALID: [400, "La foto debe ser JPG, PNG o WebP."],
  IMAGE_TOO_LARGE: [413, PHOTO_TOO_LARGE_MESSAGE],
  IMAGE_UPLOAD_FAILED: [503, "No se pudo subir la foto. Intenta de nuevo."],
  // I-10: «También sirve para» (contract 9.15).
  COMPATIBILITY_LIMIT: [400, `Puedes agregar o quitar un modelo en hasta ${COMPATIBILITY_VARIANTS_MAX} variantes a la vez.`],
  MODEL_NOT_FOUND: [404, "No encontramos ese modelo. Búscalo de nuevo."],
  DEVICE_RETIRED: [409, "Ese modelo o su marca ya no están en uso. Elige otro."],
  MODEL_LIMIT: [400, `Máximo ${VARIANT_MODELS_MAX} modelos por variante en «También sirve para», contando los que van para todas. No se creó nada: quita algunos.`],
  // I-14: from the ficha, a variant that already has the maximum (`itemIds`: the full ones).
  VARIANT_MODELS_FULL: [409, `Máximo ${VARIANT_MODELS_MAX} modelos por variante. Esta variante ya tiene ${VARIANT_MODELS_MAX} en «También sirve para»: quita uno antes de agregar otro.`],
  COMPATIBILITY_NOT_FOUND: [404, "Esta variante no tiene ese modelo. Recarga la ficha."],
  // I-12 (contract 9.21).
  COMPATIBILITY_OWN_MODEL: [409, "Esta variante ya es de ese modelo; no hace falta agregarlo."],
};

type Signer = (paths: string[]) => Promise<Map<string, string>>;
/**
 * Replaces every imagePath (private storage path) with imageUrl, signed in one call. A failed signature leaves null. P-1: the panel only
 * shows small photos (lists, chips and the grids of the ficha, of up to 200 px), so imageUrl is the one of the thumbnail.
 */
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

/** I-8a: where the route keeps a file before the receipt is written. Tests replace it. */
export type PhotoFiles = { upload: (buffer: Buffer, path: string, contentType: string, thumbnail?: Buffer) => Promise<unknown>; remove: (path: string) => Promise<unknown> };
const storageFiles: PhotoFiles = { upload: uploadInventoryImage, remove: deleteProductImageFile };

export function makeInventoryV2Router(repository: InventoryV2Repository = makeInventoryV2Repository(), authentication = authenticate, sign: Signer = createThumbnailSignedUrls, files: PhotoFiles = storageFiles) {
  const router = Router();
  const body = express.json({ limit: "64kb" });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>, query = false) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    const started = Date.now();
    try {
      for (const key of ["id", "imageId"]) if (req.params[key] !== undefined) z.uuid().parse(req.params[key]);
      const result = await withImageUrls(await inBusiness(req, business => work(business, req)), sign);
      return res.json({ result });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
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
        const code = target.includes("barcode") ? "BARCODE_TAKEN" : target.includes("sku") ? "SKU_TAKEN" : target.includes("imei") ? "IMEI_TAKEN" : target.includes("serial") ? "SERIAL_TAKEN" : "IDEMPOTENCY_CONFLICT";
        return res.status(409).json({ error: code, message: INVENTORY_V2_ERRORS[code]![1] });
      }
      // The database's own offer rule (trigger item_commercial_terms_offer_guard), if a write ever reaches it.
      if (error instanceof Error && error.message.includes("ITEM_OFFER_NOT_BELOW_LIST_PRICE")) return res.status(409).json({ error: "OFFER_NOT_BELOW_LIST_PRICE", message: INVENTORY_V2_ERRORS.OFFER_NOT_BELOW_LIST_PRICE![1] });
      // Only the code, the pattern of the route and the time go to the log. A write is never repeated here.
      console.error("INVENTORY_UNAVAILABLE", databaseCode(error), JSON.stringify({ operation: `${req.method} ${routeOf(req)}`, ms: Date.now() - started }));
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
  // F4-7 (D12): a new service is a quick service of Servicio técnico, not a reference of Inventario. The ones that exist are still read and archived.
  const noService = (kind: unknown) => { if (kind === "SERVICE") throw new InventoryV2Error("SERVICE_KIND_RETIRED"); };
  router.post("/products", authentication, body, route((owner, req) => { noService(req.body?.kind); return repository.createProduct(owner, createProductSchema.parse(req.body)); }));
  // I-8b: more than QUICK_VARIANTS_MAX rows (100 since I-9) get their own message, before the body is read in detail.
  // I-10b: more than VARIANT_MODELS_MAX models in a row, or for all of them, too.
  const limit = (req: AuthenticatedRequest) => {
    const variants: unknown = req.body?.variants;
    if (!Array.isArray(variants)) return;
    if (variants.length > QUICK_VARIANTS_MAX) throw new InventoryV2Error("VARIANT_LIMIT", { max: QUICK_VARIANTS_MAX });
    if ([req.body.compatibleModelsForAll, ...variants.map(row => row?.compatibleModels)].some(list => Array.isArray(list) && list.length > VARIANT_MODELS_MAX)) throw new InventoryV2Error("MODEL_LIMIT", { max: VARIANT_MODELS_MAX });
  };
  // 100 rows with VARIANT_MODELS_MAX (30) models each, with long names, fit in 1.5 MB (512 KB with 10 models, 256 KB before I-10b). The panel's
  // proxy still takes 64 KB: there, a model already known goes as its id.
  const quickBody = express.json({ limit: "1536kb" });
  router.post("/products/quick", authentication, quickBody, route((owner, req) => { limit(req); noService(req.body?.product?.kind); return repository.quickCreateProduct(owner, quickCreateSchema.parse(req.body)); }));
  router.post("/skus/suggest", authentication, body, route((owner, req) => repository.suggestSkus(owner, skuSuggestSchema.parse(req.body))));
  router.post("/products/store-visibility", authentication, body, route((owner, req) => repository.setStoreVisibility(owner, storeVisibilitySchema.parse(req.body))));
  router.get("/products/:id", authentication, route((owner, req) => repository.getProduct(owner, id(req))));
  router.patch("/products/:id", authentication, body, route((owner, req) => repository.updateProduct(owner, id(req), updateProductSchema.parse(req.body))));
  router.post("/products/:id/archive", authentication, body, route((owner, req) => repository.archiveProduct(owner, id(req), archiveProductSchema.parse(req.body))));
  // F4-3: «Pasar a Repuestos», its way back and the entries with their cost.
  router.post("/products/:id/internal-use", authentication, body, route((owner, req) => repository.setInternalUse(owner, id(req), internalUseSchema.parse(req.body))));
  router.post("/variants/:id/part-entries", authentication, body, route((owner, req) => repository.partEntry(owner, id(req), partEntrySchema.parse(req.body))));
  router.post("/products/:id/variants", authentication, body, route((owner, req) => repository.createVariant(owner, id(req), createVariantSchema.parse(req.body))));
  router.post("/products/:id/variants/bulk", authentication, quickBody, route((owner, req) => { limit(req); return repository.addVariants(owner, id(req), addVariantsSchema.parse(req.body)); }));
  router.post("/products/:id/group", authentication, body, route((owner, req) => repository.groupVariants(owner, id(req), groupVariantsSchema.parse(req.body))));
  router.post("/variants/:id/buckets", authentication, body, route((owner, req) => repository.bucketAction(owner, id(req), bucketActionSchema.parse(req.body))));
  // I-12: «Quitar variante»: first what it would do (never writes), then the action the owner confirmed; and «Reactivar».
  router.get("/variants/:id/removal", authentication, route((owner, req) => repository.variantRemoval(owner, id(req))));
  router.post("/variants/:id/remove", authentication, body, route((owner, req) => repository.removeVariant(owner, id(req), removeVariantSchema.parse(req.body))));
  router.post("/variants/:id/reactivate", authentication, body, route((owner, req) => repository.reactivateVariant(owner, id(req), reactivateVariantSchema.parse(req.body))));
  router.patch("/variants/:id", authentication, body, route((owner, req) => repository.updateVariant(owner, id(req), updateVariantSchema.parse(req.body))));
  router.put("/variants/:id/offer", authentication, body, route((owner, req) => repository.setOffer(owner, id(req), setOfferSchema.parse(req.body))));
  router.post("/variants/:id/offer/remove", authentication, body, route((owner, req) => repository.removeOffer(owner, id(req), removeOfferSchema.parse(req.body))));
  router.get("/summary", authentication, route((owner, req) => repository.summary(owner, summaryQuerySchema.parse(req.query).section === "parts"), true));
  // I-10: «También sirve para» (contract 9.15).
  router.get("/device-models/suggest", authentication, route((owner, req) => repository.suggestDeviceModels(owner, deviceSuggestSchema.parse(req.query).q), true));
  router.post("/device-models/resolve", authentication, body, route((owner, req) => repository.resolveDeviceModels(owner, resolveModelsSchema.parse(req.body).names)));
  // I-10c: the variants of a model in every product, to choose from (contract 9.17). It writes nothing.
  router.get("/compatibilities/candidates", authentication, route((owner, req) => repository.compatibilityCandidates(owner, candidatesSchema.parse(req.query)), true));
  // I-12 (contract 9.21): the variants that are already of a model (a read), and the compatibilities with the own model of today.
  router.post("/compatibilities/own-model-check", authentication, body, route((owner, req) => repository.ownModelCheck(owner, ownModelCheckSchema.parse(req.body)), true));
  router.get("/compatibilities/own-model", authentication, route(owner => repository.ownModelCompatibilities(owner), true));
  router.post("/compatibilities", authentication, body, route((owner, req) => {
    if (Array.isArray(req.body?.itemIds) && req.body.itemIds.length > COMPATIBILITY_VARIANTS_MAX) throw new InventoryV2Error("COMPATIBILITY_LIMIT", { max: COMPATIBILITY_VARIANTS_MAX });
    return repository.addCompatibility(owner, addCompatibilitySchema.parse(req.body));
  }));
  // I-10d: the model out of many variants (contract 9.18).
  router.post("/compatibilities/remove", authentication, body, route((owner, req) => {
    if (Array.isArray(req.body?.itemIds) && req.body.itemIds.length > COMPATIBILITY_VARIANTS_MAX) throw new InventoryV2Error("COMPATIBILITY_LIMIT", { max: COMPATIBILITY_VARIANTS_MAX });
    return repository.removeCompatibilities(owner, removeCompatibilitiesSchema.parse(req.body));
  }));
  router.post("/variants/:id/compatibilities/remove", authentication, body, route((owner, req) => repository.removeCompatibility(owner, id(req), removeCompatibilitySchema.parse(req.body))));
  router.get("/variants/:id/compatibilities/history", authentication, route((owner, req) => repository.compatibilityHistory(owner, id(req), compatibilityHistorySchema.parse(req.query).page), true));
  router.get("/search", authentication, route((owner, req) => { const query = searchSchema.parse(req.query); return repository.search(owner, query.q, query.limit, query.section === "parts"); }, true));
  router.post("/prices", authentication, body, route((owner, req) => repository.bulkPrice(owner, bulkPriceSchema.parse(req.body))));
  // I-5a: units with IMEI.
  // Up to 500 phones with their IMEIs: a larger body than the other writes.
  router.post("/products/:id/convert", authentication, express.json({ limit: "256kb" }), route((owner, req) => repository.convertProduct(owner, id(req), convertProductSchema.parse(req.body))));
  router.post("/variants/:id/units", authentication, body, route((owner, req) => repository.receiveUnits(owner, id(req), receiveUnitsSchema.parse(req.body))));
  router.get("/variants/:id/units", authentication, route((owner, req) => repository.listUnits(owner, id(req), unitListSchema.parse(req.query)), true));
  router.get("/units/lookup", authentication, route((owner, req) => repository.lookupUnit(owner, unitLookupSchema.parse(req.query).q), true));
  router.get("/units/:id", authentication, route((owner, req) => repository.getUnit(owner, id(req))));

  // I-8a: photos (contract 9.12). A multer error (type, size) answers in Spanish here, not in the general handler.
  const photo = (req: AuthenticatedRequest, res: Response, next: NextFunction) => uploadPhoto(req, res, error => {
    if (!error) return next();
    res.set("Cache-Control", "private, no-store");
    return res.status(400).json({ error: "IMAGE_INVALID", message: INVENTORY_V2_ERRORS.IMAGE_INVALID![1] });
  });
  const imageId = (req: AuthenticatedRequest) => String(req.params.imageId);
  router.post("/products/:id/images", authentication, photo, route(async (owner, req) => {
    const input = photoUploadSchema.parse(req.body ?? {});
    const file = req.file;
    if (!file) throw new InventoryV2Error("IMAGE_REQUIRED");
    if (detectImageMimeType(file.buffer) !== file.mimetype) throw new InventoryV2Error("IMAGE_INVALID");
    // The file goes to Storage first, under the account and the reference; the receipt names it. A replay keeps the first file.
    const storagePath = `${owner}/inventory/products/${id(req)}/${newFileId()}.${file.mimetype.split("/")[1]}`;
    try { await files.upload(file.buffer, storagePath, file.mimetype, (req as PhotoRequest).thumbnail); } catch { throw new InventoryV2Error("IMAGE_UPLOAD_FAILED"); }
    let reply: Awaited<ReturnType<InventoryV2Repository["addGeneralPhoto"]>>;
    try {
      reply = await repository.addGeneralPhoto(owner, id(req), { operationId: input.operationId, alt: input.alt, fileHash: createHash("sha256").update(file.buffer).digest("hex") }, storagePath);
    } catch (error) { await files.remove(storagePath).catch(() => undefined); throw error; }
    if (reply.idempotent) await files.remove(storagePath).catch(() => undefined);
    return reply;
  }));
  router.put("/products/:id/images/order", authentication, body, route((owner, req) => repository.orderGeneralPhotos(owner, id(req), photoOrderSchema.parse(req.body))));
  router.post("/products/:id/images/:imageId/primary", authentication, body, route((owner, req) => repository.setGeneralPrimary(owner, id(req), imageId(req), photoOperationSchema.parse(req.body))));
  router.get("/products/:id/images/:imageId/impact", authentication, route((owner, req) => repository.photoImpact(owner, { productId: id(req), imageId: imageId(req) })));
  router.post("/products/:id/images/:imageId/delete", authentication, body, route((owner, req) => repository.deleteGeneralPhoto(owner, id(req), imageId(req), photoOperationSchema.parse(req.body))));
  router.get("/variants/:id/images", authentication, route((owner, req) => repository.variantPhotos(owner, id(req))));
  router.get("/variants/:id/images/:imageId/impact", authentication, route((owner, req) => repository.photoImpact(owner, { variantId: id(req), imageId: imageId(req) })));
  router.post("/variants/:id/images/:imageId/delete", authentication, body, route((owner, req) => repository.deleteVariantPhoto(owner, id(req), imageId(req), photoOperationSchema.parse(req.body))));
  router.post("/variants/:id/images/:imageId/promote", authentication, body, route((owner, req) => repository.promoteVariantPhoto(owner, id(req), imageId(req), photoOperationSchema.parse(req.body))));
  return router;
}
