import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { databaseCode } from "../config/database-recovery";
import { authenticate } from "../middlewares/auth.middleware";
import { routeOf } from "../utils/safe-log";
import type { AuthenticatedRequest } from "../types/auth.types";
import { makePurchaseRepository, PurchaseError, type PurchaseRepository } from "../repositories/purchase.repository";
import { UnitOperationError } from "../repositories/inventory-units";

/**
 * Compras F2c-2 (docs/purchases-contract.md): suppliers, cash purchases and «a quién le compro esto». Every error answers its stable code
 * (`error`) and a sentence in Spanish (`message`); a raw database error never reaches the panel, and no log carries a name, phone or note.
 */
export const PURCHASE_ERRORS: Record<string, [number, string]> = {
  INVALID_PURCHASE_INPUT: [400, "Revisa los datos: cada línea necesita una cantidad de 1 a 100.000 y un costo en pesos, sin decimales (puede ser 0)."],
  INVALID_PURCHASE_QUERY: [400, "Revisa los filtros de la búsqueda."],
  INVALID_SUPPLIER_INPUT: [400, "Revisa los datos del proveedor: el nombre lleva de 2 a 120 caracteres y el teléfono de 7 a 15 dígitos."],
  INVALID_PURCHASE_DATE: [400, "La fecha de la compra debe ser de hoy o de los últimos cinco años."],
  DUPLICATE_ITEM: [400, "Una variante está dos veces en la compra. Súmalas en una sola línea."],
  AMOUNT_TOO_LARGE: [400, "El valor de la compra supera el límite permitido. Divídela en varias compras."],
  UNITS_COUNT_MISMATCH: [400, "Escribe un IMEI por cada equipo que compras: tantos equipos como la cantidad de la línea."],
  UNITS_NOT_ALLOWED: [400, "Solo los productos por unidad (con IMEI) llevan equipos en la compra."],
  PRICE_NOT_FOR_PART: [400, "Los repuestos no tienen precio de venta. Quita el precio de esa línea."],
  IMEI_REPEATED: [400, "Repetiste un IMEI en la compra."],
  SERIAL_REPEATED: [400, "Repetiste un serial en la compra."],
  SUPPLIER_NOT_FOUND: [404, "No encontramos ese proveedor en tu cuenta."],
  PURCHASE_NOT_FOUND: [404, "No encontramos esa compra en tu cuenta."],
  VARIANT_NOT_FOUND: [404, "No encontramos una de las variantes en tu inventario. Recarga y vuelve a elegirla."],
  SUPPLIER_DUPLICATE: [409, "Ya tienes un proveedor con ese nombre. Si está inactivo, puedes reactivarlo."],
  SUPPLIER_INACTIVE: [409, "El proveedor está inactivo: no se le registran compras nuevas. Reactívalo o elige otro."],
  INVALID_SUPPLIER_TRANSITION: [409, "El proveedor ya está en ese estado. Recarga para verlo."],
  VERSION_CONFLICT: [409, "Los datos cambiaron. Recarga antes de continuar."],
  VARIANT_ARCHIVED: [409, "Una variante de la compra se quitó del inventario (está archivada). Reactívala o quítala de la compra."],
  KIND_NOT_SUPPORTED: [409, "Los servicios no se compran: no tienen existencias."],
  PRICE_REQUIRED: [409, "Una variante que vendes no tiene precio de venta. Escríbelo en su línea para registrar la compra."],
  PRICE_ALREADY_SET: [409, "Esa variante ya tiene precio de venta. Para cambiarlo, edítalo en la ficha; la compra solo registra el costo."],
  IMEI_TAKEN: [409, "Ese IMEI ya está registrado en tu inventario."],
  SERIAL_TAKEN: [409, "Ese serial ya está registrado en tu inventario."],
  BUCKET_LIMIT: [409, "La cantidad supera el límite de existencias permitido."],
  TOTAL_CHANGED: [409, "El total cambió desde que lo revisaste. Revisa la compra antes de registrarla."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos. Recarga antes de repetirla."],
};
/** The rules that the database also checks: if one ever answers first, its code (never its text) maps to the same message. */
const DATABASE_RULES = ["SUPPLIER_INACTIVE", "INVALID_PURCHASE_DATE", "VARIANT_ARCHIVED"];

const id = (req: AuthenticatedRequest) => String(req.params.id);

export function makePurchaseRouter(repository: PurchaseRepository = makePurchaseRepository(), authentication = authenticate) {
  const router = Router();
  // A purchase of 200 lines with up to 500 phones: its own limit, before the global 32 KiB parser.
  const body = express.json({ limit: "256kb" });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>, invalid = "INVALID_PURCHASE_INPUT") => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.status(401).json({ error: "AUTH_REQUIRED", message: "Sesión requerida." });
    const started = Date.now();
    const answer = (status: number, code: string, details?: Record<string, unknown>) => res.status(status).json({ error: code, message: PURCHASE_ERRORS[code]![1], ...(details ? { details } : {}) });
    try {
      if (req.params.id !== undefined) z.uuid().parse(req.params.id);
      const result = await work(req.user.id, req);
      const created = typeof result === "object" && result !== null && (result as { idempotent?: unknown }).idempotent === false;
      return res.status(created && req.method === "POST" ? 201 : 200).json({ result });
    } catch (error) {
      if (error instanceof z.ZodError) return answer(400, invalid);
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      const code = error instanceof PurchaseError || error instanceof UnitOperationError ? (error as PurchaseError).code : undefined;
      if (code && PURCHASE_ERRORS[code]) return answer(PURCHASE_ERRORS[code]![0], code, error instanceof PurchaseError ? error.details : (error as UnitOperationError).details);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = JSON.stringify(error.meta ?? {});
        const known = target.includes("normalizedKey") ? "SUPPLIER_DUPLICATE" : target.includes("imei") ? "IMEI_TAKEN" : target.includes("serial") ? "SERIAL_TAKEN" : "IDEMPOTENCY_CONFLICT";
        return answer(409, known);
      }
      const rule = error instanceof Error ? DATABASE_RULES.find(name => error.message.includes(name)) : undefined;
      if (rule) return answer(PURCHASE_ERRORS[rule]![0], rule);
      // Only the code, the pattern of the route and the time go to the log. A write is never repeated here.
      console.error("PURCHASES_UNAVAILABLE", databaseCode(error), JSON.stringify({ operation: `${req.method} ${routeOf(req)}`, ms: Date.now() - started }));
      return res.status(500).json({ error: "PURCHASES_UNAVAILABLE", message: "No se pudo completar la operación de compras. Puedes reintentar con los mismos datos." });
    }
  };
  router.get("/suppliers", authentication, route((owner, req) => repository.listSuppliers(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.post("/suppliers", authentication, body, route((owner, req) => repository.createSupplier(owner, req.body), "INVALID_SUPPLIER_INPUT"));
  router.get("/suppliers/:id", authentication, route((owner, req) => repository.getSupplier(owner, id(req))));
  router.patch("/suppliers/:id", authentication, body, route((owner, req) => repository.updateSupplier(owner, id(req), req.body), "INVALID_SUPPLIER_INPUT"));
  router.post("/suppliers/:id/deactivate", authentication, body, route((owner, req) => repository.setSupplierActive(owner, id(req), false, req.body), "INVALID_SUPPLIER_INPUT"));
  router.post("/suppliers/:id/reactivate", authentication, body, route((owner, req) => repository.setSupplierActive(owner, id(req), true, req.body), "INVALID_SUPPLIER_INPUT"));
  router.get("/purchases", authentication, route((owner, req) => repository.listPurchases(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.post("/purchases", authentication, body, route((owner, req) => repository.registerPurchase(owner, req.body)));
  router.get("/purchases/:id", authentication, route((owner, req) => repository.getPurchase(owner, id(req))));
  router.get("/inventory/variants/:id/suppliers", authentication, route((owner, req) => repository.variantSuppliers(owner, id(req))));
  return router;
}
