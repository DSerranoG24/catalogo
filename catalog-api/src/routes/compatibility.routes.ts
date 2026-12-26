import { Router, type Response } from "express";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import { prisma } from "../config/prisma";
import { businessUnavailable, inBusiness } from "../config/business-context";
import type { AuthenticatedRequest } from "../types/auth.types";

const canonical = (ownerId: string) => ({ where: { ownerId, isCanonical: true, retiredAt: null }, take: 1, select: { label: true } });

/**
 * One device model of the business, by its id. The rest of the API of compatibilities of before (brands, aliases, evidences and reviews one by
 * one) was retired in T-3: the panel uses /inventory/compatibilities and /inventory/device-models. This read stays because «Agrupar» in
 * Inventario names with it the models that were not copied.
 */
export function makeCompatibilityRouter(database: Pick<typeof prisma, "deviceModel"> = prisma, authentication = authenticate) {
  const router = Router();
  // Authenticate only the matched route: this router is mounted at /api, before the public ones.
  router.get("/device-models/:id", authentication, async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.status(401).json({ success: false, error: "AUTH_REQUIRED", message: "Sesión requerida." });
    try {
      const id = z.uuid().parse(req.params.id);
      const model = await inBusiness(req, ownerId => database.deviceModel.findFirst({ where: { id, ownerId }, include: { names: canonical(ownerId), brand: { include: { names: canonical(ownerId) } } } }));
      if (!model) return res.status(404).json({ success: false, error: "COMPATIBILITY_RESOURCE_NOT_FOUND", message: "No se encontró el recurso en tu cuenta." });
      const [name, brandName] = [model.names[0]?.label, model.brand.names[0]?.label];
      if (!name || !brandName) throw new Error("INVALID_DEVICE_DICTIONARY");
      return res.json({ success: true, result: { id: model.id, name, version: model.version, retiredAt: model.retiredAt?.toISOString() ?? null,
        brandId: model.brandId, brandName, brandRetiredAt: model.brand.retiredAt?.toISOString() ?? null, manufacturerCode: model.manufacturerCode } });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: "INVALID_COMPATIBILITY_INPUT", message: "Revisa los identificadores, nombres, versiones y campos ingresados." });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ success: false, error: error.message, message: "Tu sesión ya no está disponible. Inicia sesión de nuevo." });
      return res.status(503).json({ success: false, error: "COMPATIBILITY_RETRY_SAME_OPERATION", message: "No se pudo completar la operación. Puedes reintentar con los mismos datos." });
    }
  });
  return router;
}
