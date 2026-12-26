import { Router, type Response } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { makeInventoryPublicationService } from "../services/inventory-publication.service";
import { uploadPhoto, validateImageContent, type PhotoRequest } from "../middlewares/upload.middleware";
import { businessUnavailable, inBusiness } from "../config/business-context";

/** The photos of the variants (Inventario). C-8 retired «Publicar en catálogo»: /publications answers 404. */
export function makeInventoryPublicationRouter() {
  const router = Router(); const service = makeInventoryPublicationService();
  const wrap = (fn: (userId: string, request: AuthenticatedRequest) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response) => {
    if (!req.user) return res.sendStatus(401);
    try { return res.json({ result: await inBusiness(req, business => fn(business, req)) }); }
    catch (error) {
      if (businessUnavailable(error, res)) return res;
      // I-8a: a Spanish message with its code; never the raw code as the message.
      const code = error instanceof Error ? error.message : "UNKNOWN";
      const known: Record<string, [number, string]> = { NOT_FOUND: [404, "No encontramos esa variante o esa foto."], IMAGE_REQUIRED: [400, "Elige una foto."], VERSION_CONFLICT: [409, "Los datos cambiaron. Recarga antes de continuar."],
        // I-8c: up to 8 photos of its own per variant.
        IMAGE_LIMIT: [409, "Esta variante ya tiene 8 fotos propias. Quita una antes de agregar otra."] };
      const [status, message] = known[code] ?? [400, "No se pudo guardar la foto. Intenta de nuevo."];
      return res.status(status).json({ error: known[code] ? code : "IMAGE_FAILED", message });
    }
  };
  router.get("/items/:id/images", authenticate, wrap((userId, req) => service.images(userId, String(req.params.id))));
  router.post("/items/:id/images", authenticate, uploadPhoto, validateImageContent, wrap((userId, req) => { if (!req.file) throw new Error("IMAGE_REQUIRED"); return service.uploadImage(userId, String(req.params.id), { buffer: req.file.buffer, mimetype: req.file.mimetype, thumbnail: (req as PhotoRequest).thumbnail }, { alt: typeof req.body?.alt === "string" ? req.body.alt : null, position: Number.isInteger(Number(req.body?.position)) ? Number(req.body.position) : 0, isPrimary: req.body?.isPrimary === "true" }); }));
  router.patch("/images/:id/primary", authenticate, wrap((userId, req) => service.setPrimaryImage(userId, String(req.params.id))));
  router.delete("/images/:id", authenticate, wrap((userId, req) => service.deleteImage(userId, String(req.params.id))));
  return router;
}
