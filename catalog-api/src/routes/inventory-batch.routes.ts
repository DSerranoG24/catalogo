import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { inventoryEditSchema, inventoryTermsSchema } from "../schemas/inventory-batch.schema";
import { editInventoryItem, setInventoryTerms } from "../services/inventory-batch.service";
import { pricedInventoryItemView, lockInventoryOwner } from "../repositories/inventory.repository";
import { prisma } from "../config/prisma";
import { businessUnavailable, inBusiness } from "../config/business-context";

function failure(error: unknown, res: Response) {
  if (businessUnavailable(error, res)) return res;
  if (error instanceof z.ZodError) return res.status(400).json({ code: "INVALID_INPUT", message: "Revisa los campos, límites y formato de la solicitud." });
  const code = error instanceof Error ? error.message : "UNKNOWN";
  const known: Record<string, [number, string]> = {
    ACCOUNT_CLOSED: [401, "Tu sesión ya no está disponible. Inicia sesión para continuar."], NOT_FOUND: [404, "No se encontró el recurso en tu cuenta."],
    VERSION_CONFLICT: [409, "Los datos cambiaron. Recarga el borrador y vuelve a previsualizar."], KEY_CONFLICT: [409, "La operación ya existe con otro contenido o revisión."],
  };
  const entry = known[code]; if (entry) return res.status(entry[0]).json({ code, message: entry[1] });
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return res.status(409).json({ code: "SKU_CONFLICT", message: "El SKU o identificador ya está en uso. Revisa y previsualiza nuevamente." });
  return res.status(503).json({ code: "RETRY_SAME_BATCH", message: "No se pudo completar la operación. Consulta el mismo lote antes de reintentar." });
}
export function makeInventoryBatchRouter() {
  const router = Router();
  type Work = (req: AuthenticatedRequest, userId: string) => Promise<unknown>;
  const handle = (work: Work) => async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store"); if (!req.user) return res.status(401).json({ message: "Sesión requerida" });
    try { return res.json({ success: true, result: await inBusiness(req, business => work(req, business)) }); } catch (error) { return failure(error, res); }
  };
  const id = (req: AuthenticatedRequest) => z.uuid().parse(req.params.id);
  const small = express.json({ limit: "32kb" });
  router.patch("/items/:id", authenticate, small, handle((req, user) => editInventoryItem(user, id(req), inventoryEditSchema.parse(req.body))));
  router.put("/items/:id/commercial-terms", authenticate, small, handle((req, user) => setInventoryTerms(user, id(req), inventoryTermsSchema.parse(req.body))));
  router.get("/items/:id/commercial-terms", authenticate, handle((req, user) => prisma.$transaction(async tx => {
    await lockInventoryOwner(tx, user); const item = await tx.inventoryItem.findFirst({ where: { id: id(req), userId: user }, include: { commercialTerms: true } }); if (!item) throw new Error("NOT_FOUND"); return pricedInventoryItemView(item);
  })));
  return router;
}
