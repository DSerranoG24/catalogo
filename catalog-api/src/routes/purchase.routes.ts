import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { databaseCode } from "../config/database-recovery";
import { authenticate } from "../middlewares/auth.middleware";
import { routeOf } from "../utils/safe-log";
import type { AuthenticatedRequest } from "../types/auth.types";
import { makePurchaseRepository, PurchaseError, type PurchaseRepository } from "../repositories/purchase.repository";
import { makePayablesRepository, type PayablesRepository } from "../repositories/payables.repository";
import { makeSupplierReturnRepository, type SupplierReturnRepository } from "../repositories/supplier-returns.repository";
import { UnitOperationError } from "../repositories/inventory-units";
import { businessUnavailable, inBusiness } from "../config/business-context";

/**
 * Compras F2c-2 and F2c-4 (docs/purchases-contract.md): suppliers, purchases, «a quién le compro esto» and «Lo que debo». Every error answers its stable code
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
  // F2c-4: credit, abonos and «Lo que debo».
  INVALID_DEBT_INPUT: [400, "Revisa los datos: el monto va en pesos, mayor que 0 y sin decimales, y «Otro» necesita decir cuál medio."],
  INVALID_REVERSAL_INPUT: [400, "Escribe el motivo del reverso (3 a 300 caracteres)."],
  INVALID_DUE_DATE: [400, "El vencimiento no puede ser anterior a la fecha de la compra."],
  INVALID_PAYMENT_DATE: [400, "La fecha del abono no puede ser futura."],
  PAYMENT_NOT_FOUND: [404, "No encontramos ese abono en tu cuenta."],
  OPENING_DEBT_NOT_FOUND: [404, "No encontramos esa deuda inicial en tu cuenta."],
  PAYMENT_EXCEEDS_TOTAL: [409, "Lo que pagaste supera el total de la compra. Revisa el monto pagado."],
  CREDIT_AMOUNT_MISMATCH: [409, "Lo pagado más lo fiado debe sumar el total de la compra. Revisa los montos."],
  PAYMENT_EXCEEDS_DEBT: [409, "El abono supera lo que le debes. Puedes abonar el total."],
  NO_OPEN_DEBT: [409, "No le debes nada en ese documento: no hay abono que registrar."],
  BALANCE_CHANGED: [409, "La deuda cambió mientras registrabas el abono. Revisa las cifras y vuelve a intentarlo."],
  ALREADY_REVERSED: [409, "Ese abono ya se había revertido. Recarga para verlo."],
  PAYMENT_NOT_REVERSIBLE: [409, "Un reverso no se revierte. Si hace falta, registra el abono de nuevo."],
  // F2c-5: voiding.
  INVALID_VOID_INPUT: [400, "Escribe el motivo de la anulación (3 a 300 caracteres)."],
  PURCHASE_ALREADY_VOIDED: [409, "Esa compra ya estaba anulada. Recarga para verla."],
  PURCHASE_HAS_PAYMENTS: [409, "Esta compra tiene abonos. Para anularla, primero revierte esos abonos en la cuenta del proveedor."],
  PURCHASE_STOCK_GONE: [409, "No se puede anular: ya no tienes todo lo que entró con esta compra. Ajusta el stock o edita el costo en la ficha del producto."],
  VOID_PREVIEW_CHANGED: [409, "Las existencias o el costo cambiaron desde que revisaste la anulación. Revísala otra vez."],
  OPENING_DEBT_ALREADY_VOIDED: [409, "Esa deuda inicial ya estaba anulada. Recarga para verla."],
  OPENING_DEBT_HAS_PAYMENTS: [409, "Esta deuda inicial tiene abonos. Para anularla, primero revierte esos abonos."],
  // F2c-7: returns to the supplier and the credit in favour.
  INVALID_RETURN_INPUT: [400, "Revisa la devolución: elige qué devuelves, escribe el motivo (3 a 300 caracteres) y di si te queda saldo a favor o te devolvieron el dinero."],
  INVALID_RETURN_DATE: [400, "La fecha de la devolución va desde el día de la compra hasta hoy."],
  INVALID_RETURN_REVERSAL_INPUT: [400, "Escribe el motivo de la reversión (3 a 300 caracteres)."],
  RETURN_NOT_FOUND: [404, "No encontramos esa devolución en tu cuenta."],
  RETURN_LINE_NOT_FOUND: [404, "Ese producto no está en la compra."],
  RETURN_UNIT_NOT_FOUND: [404, "Ese equipo no entró con esta compra. Recarga y vuelve a elegirlo."],
  RETURN_UNITS_REQUIRED: [409, "Este producto va por unidad: elige qué equipos devuelves por su IMEI."],
  RETURN_STOCK_GONE: [409, "Ya no tienes esas unidades: solo se devuelve lo que está disponible o donde el proveedor. Lo averiado se envía primero al proveedor."],
  RETURN_NOT_AT_SUPPLIER: [409, "Sin una compra, solo se devuelve lo que ya está donde el proveedor. Usa «Enviar al proveedor» primero."],
  RETURN_HAS_PURCHASE: [409, "Ese equipo entró con una compra registrada. Devuélvelo desde esa compra."],
  RETURN_EXCEEDS_PURCHASE: [409, "Devuelves más de lo que queda por devolver de esa compra."],
  RETURN_COST_REQUIRED: [409, "Ese producto no tiene costo. Escríbelo en su ficha para saber cuánto vale la devolución."],
  RETURN_VARIANT_CHANGED: [409, "El producto cambió su forma de llevar existencias (por cantidad o por unidad) después de esa compra. Corrige el stock desde su ficha."],
  RETURN_AMOUNT_EXCEEDS: [409, "Lo que reconoce el proveedor no puede superar el valor de lo que devuelves."],
  RETURN_PREVIEW_CHANGED: [409, "Las existencias, el costo o la deuda cambiaron desde que revisaste la devolución. Revísala otra vez."],
  RETURN_ALREADY_REVERSED: [409, "Esa devolución ya se había revertido. Recarga para verla."],
  RETURN_IMEI_REUSED: [409, "Ese equipo se volvió a registrar después de devolverlo: ya está otra vez en tu inventario. Esta devolución no se puede revertir."],
  RETURN_CREDIT_USED: [409, "Ya usaste el saldo a favor de esta devolución. Revierte primero el abono que lo usó, en la cuenta del proveedor."],
  CREDIT_EXCEEDED: [409, "No tienes tanto saldo a favor con ese proveedor. Revisa el monto."],
  PURCHASE_HAS_RETURNS: [409, "Esta compra tiene devoluciones al proveedor. Para anularla, primero revierte esas devoluciones."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos. Recarga antes de repetirla."],
};
/** The rules that the database also checks: if one ever answers first, its code (never its text) maps to the same message. */
const DATABASE_RULES = ["SUPPLIER_INACTIVE", "INVALID_PURCHASE_DATE", "VARIANT_ARCHIVED", "INVALID_PAYMENT_DATE", "PURCHASE_HAS_PAYMENTS", "PURCHASE_HAS_RETURNS", "INVALID_RETURN_DATE"];

const id = (req: AuthenticatedRequest) => String(req.params.id);

export function makePurchaseRouter(repository: PurchaseRepository = makePurchaseRepository(), authentication = authenticate, payables: PayablesRepository = makePayablesRepository(), returns: SupplierReturnRepository = makeSupplierReturnRepository()) {
  const router = Router();
  // A purchase of 200 lines with up to 500 phones: its own limit, before the global 32 KiB parser.
  const body = express.json({ limit: "256kb" });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>, invalid = "INVALID_PURCHASE_INPUT") => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.status(401).json({ error: "AUTH_REQUIRED", message: "Sesión requerida." });
    const started = Date.now();
    const answer = (status: number, code: string, details?: Record<string, unknown>) => res.status(status).json({ error: code, message: PURCHASE_ERRORS[code]![1], ...(details ? { details } : {}) });
    try {
      for (const key of ["id", "paymentId", "debtId"]) if (req.params[key] !== undefined) z.uuid().parse(req.params[key]);
      const result = await inBusiness(req, business => work(business, req));
      const created = typeof result === "object" && result !== null && (result as { idempotent?: unknown }).idempotent === false;
      return res.status(created && req.method === "POST" ? 201 : 200).json({ result });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return answer(400, invalid);
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      const code = error instanceof PurchaseError || error instanceof UnitOperationError ? (error as PurchaseError).code : undefined;
      if (code && PURCHASE_ERRORS[code]) return answer(PURCHASE_ERRORS[code]![0], code, error instanceof PurchaseError ? error.details : (error as UnitOperationError).details);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = JSON.stringify(error.meta ?? {});
        const known = target.includes("normalizedKey") ? "SUPPLIER_DUPLICATE" : target.includes("imei") ? "IMEI_TAKEN" : target.includes("serial") ? "SERIAL_TAKEN" : target.includes("reversesPaymentId") ? "ALREADY_REVERSED" : "IDEMPOTENCY_CONFLICT";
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
  // F2c-4, the mirror of Cartera: /receivables -> /payables, /customers/:id/receivables -> /suppliers/:id/payables, receipts -> payments.
  router.get("/payables", authentication, route((owner, req) => payables.list(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.get("/suppliers/:id/payables", authentication, route((owner, req) => payables.statement(owner, id(req))));
  router.post("/suppliers/:id/opening-debts", authentication, body, route((owner, req) => payables.createOpeningDebt(owner, id(req), req.body), "INVALID_DEBT_INPUT"));
  router.post("/suppliers/:id/payments", authentication, body, route((owner, req) => payables.pay(owner, id(req), req.body), "INVALID_DEBT_INPUT"));
  router.post("/suppliers/:id/payments/:paymentId/reverse", authentication, body, route((owner, req) => payables.reverse(owner, id(req), String(req.params.paymentId), req.body), "INVALID_REVERSAL_INPUT"));
  router.post("/suppliers/:id/opening-debts/:debtId/void", authentication, body, route((owner, req) => payables.voidOpeningDebt(owner, id(req), String(req.params.debtId), req.body), "INVALID_VOID_INPUT"));
  router.get("/purchases", authentication, route((owner, req) => repository.listPurchases(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.post("/purchases", authentication, body, route((owner, req) => repository.registerPurchase(owner, req.body)));
  router.get("/purchases/:id", authentication, route((owner, req) => repository.getPurchase(owner, id(req))));
  router.get("/purchases/:id/void-preview", authentication, route((owner, req) => repository.voidPreview(owner, id(req))));
  router.post("/purchases/:id/void", authentication, body, route((owner, req) => repository.voidPurchase(owner, id(req), req.body), "INVALID_VOID_INPUT"));
  // F2c-7: goods given back to a supplier. The fixed paths go before the one with an id.
  router.get("/supplier-returns", authentication, route((owner, req) => returns.list(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.get("/supplier-returns/options", authentication, route((owner, req) => returns.options(owner, req.query), "INVALID_PURCHASE_QUERY"));
  router.post("/supplier-returns/preview", authentication, body, route((owner, req) => returns.preview(owner, req.body), "INVALID_RETURN_INPUT"));
  router.post("/supplier-returns", authentication, body, route((owner, req) => returns.register(owner, req.body), "INVALID_RETURN_INPUT"));
  router.get("/supplier-returns/:id", authentication, route((owner, req) => returns.get(owner, id(req))));
  router.post("/supplier-returns/:id/reverse", authentication, body, route((owner, req) => returns.reverse(owner, id(req), req.body), "INVALID_RETURN_REVERSAL_INPUT"));
  router.get("/inventory/variants/:id/suppliers", authentication, route((owner, req) => repository.variantSuppliers(owner, id(req))));
  return router;
}
