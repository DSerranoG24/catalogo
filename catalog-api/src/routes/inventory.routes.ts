import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { inventoryItemSchema, inventoryMovementSchema, inventoryPageSchema } from "../schemas/inventory.schema";
import * as inventory from "../repositories/inventory.repository";
import { withImageUrls } from "./inventory-v2.routes";
import { createThumbnailSignedUrls } from "../services/storage.service";
import { businessUnavailable, inBusiness } from "../config/business-context";

export function makeInventoryRouter(repository = inventory, authentication = authenticate, sign = createThumbnailSignedUrls) {
const router = Router();
router.use(authentication);
for (const operation of ["list", "create", "history", "move"] as const) {
  const path = operation === "history" || operation === "move" ? "/items/:id/movements" : "/items";
  const method = operation === "create" || operation === "move" ? "post" : "get";
  router[method](path, async (req: AuthenticatedRequest, res) => {
    if (!req.user) return res.status(401).json({ success: false, message: "Sesión requerida" });
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const result = await inBusiness(req, async userId => {
      if (operation === "list") {
        const { page, q } = inventoryPageSchema.parse(req.query);
        // I-2: each item may carry imageUrl (new, optional; null without a photo or if signing fails).
        return withImageUrls(await repository.listInventory(userId, page, q), sign);
      }
      if (operation === "create") return repository.createInventory(userId, inventoryItemSchema.parse(req.body));
        const id = z.uuid().parse(req.params.id);
        return operation === "move"
          ? repository.moveInventory(userId, id, inventoryMovementSchema.parse(req.body))
          : repository.inventoryHistory(userId, id, inventoryPageSchema.parse(req.query).page);
      });
      return res.json({ success: true, result });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return res.status(400).json({ message: "Revisa los campos y las cantidades ingresadas." });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ message: "Tu sesión ya no está disponible. Inicia sesión para continuar." });
      if (error instanceof Error && error.message === "NOT_FOUND") return res.status(404).json({ message: "Producto no encontrado." });
      if (error instanceof Error && error.message === "UNIT_TRACKED") return res.status(409).json({ code: "UNIT_TRACKED", message: "Este producto se maneja por unidad (IMEI): sus existencias cambian al registrar, vender o marcar equipos, no con entradas o salidas." });
      if (error instanceof Error && error.message === "SERVICE_NO_STOCK") return res.status(409).json({ code: "SERVICE_NO_STOCK", message: "Un servicio no tiene existencias: no lleva entradas, salidas ni ajustes." });
      if (error instanceof Error && error.message === "VARIANT_ARCHIVED") return res.status(409).json({ code: "VARIANT_ARCHIVED", message: "Esta variante se quitó del inventario (está archivada). Reactívala en su ficha para moverla." });
      // F2c-2b: an entry with its cost.
      if (error instanceof Error && error.message === "ENTRY_PRICE_REQUIRED") return res.status(409).json({ code: "ENTRY_PRICE_REQUIRED", message: "Este producto no tiene precio de venta. Escríbelo en la entrada para guardar su costo." });
      if (error instanceof Error && error.message === "ENTRY_PRICE_ALREADY_SET") return res.status(409).json({ code: "ENTRY_PRICE_ALREADY_SET", message: "Este producto ya tiene precio de venta. Para cambiarlo, edítalo en la ficha; la entrada solo registra el costo." });
      if (error instanceof Error && error.message === "ENTRY_AMOUNT_TOO_LARGE") return res.status(409).json({ code: "ENTRY_AMOUNT_TOO_LARGE", message: "El valor de la entrada supera el límite permitido. Divídela en varias." });
      if (error instanceof Error && error.message === "INVALID_STOCK") return res.status(409).json({ message: "El movimiento excede las existencias o el límite permitido." });
      if ((error instanceof Error && error.message === "KEY_CONFLICT") || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) return res.status(409).json({ message: "El SKU o identificador ya está en uso. Revisa el inventario antes de reintentar." });
      return res.status(500).json({ message: "No se pudo completar la operación de inventario. Puedes reintentar." });
    }
  });
}
return router;
}
export default makeInventoryRouter();
