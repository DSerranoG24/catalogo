import { BusinessElsewhereError } from "../repositories/catalog.repository";
import { Response } from "express";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { CatalogThemeError } from "../schemas/catalog-theme";
import { incompleteMessage, StoreIncompleteError } from "../services/owner-store";
import { signCatalogLogo } from "../services/catalog.service";
import { AuthenticatedRequest } from "../types/auth.types";
import { updateCatalogSchema } from "../schemas/catalog.schema";
import { logServerError } from "../utils/safe-log";
import { getCatalogsService, updateCatalogService } from "../services/catalog.service";
import { inBusiness } from "../config/business-context";

export async function getCatalogsController(
  req: AuthenticatedRequest,
  res: Response
) {
  try {
    const catalogs = await inBusiness(req, business => getCatalogsService(business));

    return res.json({
      success: true,
      catalogs: await Promise.all(catalogs.map(signCatalogLogo)),
    });
  } catch (error) {
    logServerError("catalogs_list_failed", error, req);

    return res.status(500).json({
      success: false,
      message: "No se pudieron obtener los catálogos",
    });
  }
}

const businessElsewhere = { success: false, error: "BUSINESS_ELSEWHERE", message: "Los datos del negocio ahora se cambian en Ajustes, en «Mi negocio». Recarga la página." };

export function makeUpdateCatalogController(update = updateCatalogService) {
return async function updateCatalogController(
  req: AuthenticatedRequest,
  res: Response
) {
  try {
    const data = updateCatalogSchema.parse(req.body);

    const result = await inBusiness(req, business => update(req.params.id as string, business, data));

    if (result.count === 0) {
      return res.status(404).json({
        success: false,
        message: "Catálogo no encontrado",
      });
    }

    return res.json({
      success: true,
      message: "Catálogo actualizado",
    });
  } catch (error) {
    if (error instanceof ZodError) {
      return res.status(400).json({
        success: false,
        message: "Revisa los datos del catálogo.",
        issues: error.issues.map(({ path, message }) => ({ field: path.join("."), message })),
      });
    }
    if (error instanceof CatalogThemeError) return res.status(400).json({ success: false, message: error.message });
    if (error instanceof BusinessElsewhereError) return res.status(409).json(businessElsewhere);
    if (error instanceof StoreIncompleteError) return res.status(409).json({ success: false, error: "STORE_INCOMPLETE", message: incompleteMessage(error.missing), missing: error.missing });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ success: false, message: "Ya existe un catálogo con ese nombre o dirección." });
    }
    logServerError("catalog_update_failed", error, req);

    return res.status(500).json({
      success: false,
      message: "No se pudo actualizar el catálogo. Inténtalo de nuevo.",
    });
  }
}
}

export const updateCatalogController = makeUpdateCatalogController();

