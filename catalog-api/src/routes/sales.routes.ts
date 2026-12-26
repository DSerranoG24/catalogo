import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { createSaleSchema, updateDraftSaleSchema, confirmSaleSchema, deliverSaleSchema, cancelSaleSchema, returnSaleSchema, salePaymentsSchema, voidSalePaymentSchema, replaceSalePaymentSchema,
  saleCustomerLinkSchema, saleRefundSchema, creditRefundSchema, creditRefundVoidSchema, openClaimSchema, exchangeClaimSchema, rejectClaimSchema, closeClaimSchema, saleListQuerySchema } from "../schemas/sales.schema";
import { makeWarrantyService, WarrantyError } from "../services/warranty.service";
import { WARRANTY_ERRORS } from "../services/warranties";
import { makeSaleService } from "../services/sale.service";
import { makeSaleMoneyService } from "../services/sale-money.service";
import { sendReceivablesError } from "./receivables.routes";
import { UnitOperationError } from "../repositories/inventory-units";
import { SALE_UNIT_ERRORS } from "../services/sale-units";
import { businessUnavailable, inBusiness } from "../config/business-context";

// Payment fields of the existing sale bodies; a Zod error on them answers INVALID_PAYMENT_INPUT instead of INVALID_SALE_INPUT.
const PAYMENT_FIELDS = new Set(["payments", "customerCreditAmount", "refundNow", "paymentTermDays", "creditAmount", "confirmCreditLimit"]);
// Payment errors (F2a-2b, docs/sales-payments-cartera-contract.md section 8).
const PAYMENT_CONFLICTS = ["PAYMENT_EXCEEDS_BALANCE", "SALE_BALANCE_DUE", "LEGACY_SALE_PAYMENTS_UNSUPPORTED", "INVALID_PAYMENT_STATE", "CUSTOMER_REQUIRED_FOR_CREDIT",
  "CREDIT_ALREADY_USED", "PAYMENT_ALREADY_REFUNDED", "PAYMENT_ALREADY_VOIDED", "PAYMENT_NOT_VOIDABLE", "REFUND_EXCEEDS_DUE", "REFUND_REQUIRES_NO_CUSTOMER", "CUSTOMER_CHANGE_BLOCKED"];

// Rules of F2a-3c, with their message for whoever calls the API directly.
const SPANISH: Record<string, [number, string]> = {
  VOID_REQUIRES_REPLACEMENT: [409, "En una venta entregada, anula el pago y registra el pago correcto (anular y reemplazar)."],
  REPLACEMENT_AMOUNT_MISMATCH: [409, "El pago que reemplaza debe ser por el mismo monto que el pago anulado."],
  CREDIT_INSUFFICIENT: [409, "El saldo a favor del cliente no alcanza."],
  // C-3: the terms changed, or an offer started, ended or was paused, after the ticket was saved.
  PRICE_CHANGED: [409, "El precio de un producto cambió desde que armaste la venta (cambió su precio, o su oferta empezó o terminó). Actualiza los precios, revisa el total y cobra de nuevo."],
  PAYMENTS_REQUIRED: [400, "Indica cómo se pagó la venta: envía los pagos (un anticipo de 0 es payments: [])."],
  // I-7: the price is editable only on a service line, a whole number from 0 to 1.000.000.000.000.
  PRICE_NOT_EDITABLE: [400, "Solo el precio de un servicio se puede cambiar en la venta; los productos usan su precio y el descuento."],
  SERVICE_PRICE_OUT_OF_RANGE: [400, "El precio del servicio debe ser un valor entero entre $ 0 y $ 1.000.000.000.000."],
  // V-1: a price cut on a product needs its reason; the final price never exceeds the list price; a service changes its price instead.
  DISCOUNT_REASON_REQUIRED: [400, "Indica el motivo de la rebaja (de 3 a 200 caracteres). Si no ves el campo del motivo, recarga la página."],
  PRICE_ABOVE_LIST: [400, "El precio final no puede ser mayor que el precio de lista."],
  // F4-3: a spare part is used in a service order, not sold.
  PART_NOT_SELLABLE: [409, "Un producto de esta venta es ahora un repuesto y no se vende suelto. Quítalo de la venta, o pásalo de nuevo a Inventario."],
  // I-12: archived with «Quitar variante» after the ticket was saved.
  VARIANT_ARCHIVED: [409, "Un producto de esta venta se quitó del inventario (variante archivada). Quítalo de la venta, o reactívalo en su ficha de Inventario."],
  DISCOUNT_NOT_FOR_SERVICE: [400, "El precio de un servicio se cambia directamente; la rebaja con motivo es para productos."],
};

export function makeSalesRouter(service = makeSaleService(), authentication = authenticate, money = makeSaleMoneyService(), warranties = makeWarrantyService()) {
  const router = Router();
  const route = (work: (user: string, req: AuthenticatedRequest) => Promise<unknown>, moneyRoute = false) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try {
      for (const key of ["id", "entryId", "claimId"]) if (req.params[key] !== undefined) z.uuid().parse(req.params[key]);
      const result = await inBusiness(req, business => work(business, req));
      return res.type("json").send(JSON.stringify({ result }, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value));
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) {
        const payment = moneyRoute || error.issues.some(issue => PAYMENT_FIELDS.has(String(issue.path[0])));
        return payment ? res.status(400).json({ error: "INVALID_PAYMENT_INPUT", message: "Revisa los pagos." }) : res.status(400).json({ error: "INVALID_SALE_INPUT", message: "Revisa los datos de la venta." });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return res.status(409).json({ error: "IDEMPOTENCY_CONFLICT", message: "IDEMPOTENCY_CONFLICT" });
      // I-6: warranty claims, with their details and a Spanish message.
      if (error instanceof WarrantyError) {
        if (error.code === "IDEMPOTENCY_CONFLICT") return res.status(409).json({ error: error.code, message: "Esta operación ya se registró con otros datos." });
        if (error.code === "NOT_FOUND") return res.status(404).json({ error: error.code, message: "No encontramos esa venta." });
        const known = WARRANTY_ERRORS[error.code];
        if (known) return res.status(known[0]).json({ error: error.code, message: known[1], ...error.details });
      }
      // I-5a: units of UNIT lines, with their details (unitIds, lines) and a Spanish message.
      if (error instanceof UnitOperationError && SALE_UNIT_ERRORS[error.code]) return res.status(SALE_UNIT_ERRORS[error.code]![0]).json({ error: error.code, message: SALE_UNIT_ERRORS[error.code]![1], ...error.details });
      const code = error instanceof Error ? error.message : "UNKNOWN";
      if (code === "CUSTOMER_NOT_FOUND") return res.status(404).json({ error: code, message: "Cliente no encontrado." });
      if (code === "CUSTOMER_ARCHIVED") return res.status(409).json({ error: code, message: "El cliente está archivado. Selecciona otro cliente o crea la venta sin cliente." });
      if (code === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (["VERSION_CONFLICT", "INVALID_TRANSITION", "STOCK_INSUFFICIENT", "IDEMPOTENCY_CONFLICT", "RETURN_EXCEEDS_SOLD"].includes(code)) return res.status(409).json({ error: code, message: code });
      if (SPANISH[code]) return res.status(SPANISH[code][0]).json({ error: code, message: SPANISH[code][1] });
      // Fiado (F2-2): CREDIT_LIMIT_EXCEEDED carries creditLimit, currentBalance and resultingBalance.
      if (["CREDIT_LIMIT_EXCEEDED", "CREDIT_AMOUNT_MISMATCH", "CREDIT_NOT_ENABLED"].includes(code) && sendReceivablesError(res, error)) return;
      if (PAYMENT_CONFLICTS.includes(code)) return res.status(409).json({ error: code, message: code });
      if (code === "REFUND_NOW_REQUIRES_NO_CUSTOMER") return res.status(400).json({ error: "INVALID_PAYMENT_INPUT", message: "«Devolver ahora» solo aplica a ventas sin cliente; con cliente el dinero queda como saldo a favor." });
      if (["NOT_FOUND", "PAYMENT_NOT_FOUND", "CREDIT_ENTRY_NOT_FOUND"].includes(code)) return res.status(404).json({ error: code, message: code });
      if (["ITEM_NOT_FOUND", "PRICE_REQUIRED", "INVALID_DISCOUNT", "RETURN_LINE_DUPLICATE", "RETURN_LINE_NOT_FOUND"].includes(code)) return res.status(400).json({ error: code, message: code });
      return res.status(500).json({ error: "SALE_OPERATION_FAILED", message: "No se pudo completar la operación de venta." });
    }
  };
  router.get("/sales", authentication, route((u, r) => service.list(u, saleListQuerySchema.parse(r.query))));
  router.get("/sales/:id", authentication, route((u, r) => service.get(u, String(r.params.id))));
  router.post("/sales", authentication, express.json({ limit: "32kb" }), route((u, r) => service.create(u, createSaleSchema.parse(r.body))));
  router.patch("/sales/:id", authentication, express.json({ limit: "32kb" }), route((u, r) => service.updateDraft(u, String(r.params.id), updateDraftSaleSchema.parse(r.body))));
  router.post("/sales/:id/confirm", authentication, express.json({ limit: "32kb" }), route((u, r) => service.confirm(u, String(r.params.id), confirmSaleSchema.parse(r.body))));
  router.post("/sales/:id/deliver", authentication, express.json({ limit: "32kb" }), route((u, r) => service.transition(u, String(r.params.id), deliverSaleSchema.parse(r.body))));
  router.post("/sales/:id/cancel", authentication, express.json({ limit: "32kb" }), route((u, r) => service.cancel(u, String(r.params.id), cancelSaleSchema.parse(r.body))));
  router.post("/sales/:id/returns", authentication, express.json({ limit: "32kb" }), route((u, r) => service.returnSale(u, String(r.params.id), returnSaleSchema.parse(r.body))));
  // Money operations (F2a-2b): { result: { result, idempotent } }.
  const body = express.json({ limit: "32kb" });
  router.post("/sales/:id/payments", authentication, body, route((u, r) => money.advance(u, String(r.params.id), salePaymentsSchema.parse(r.body)), true));
  router.post("/sales/:id/payments/:entryId/void", authentication, body, route((u, r) => money.voidPayment(u, String(r.params.id), String(r.params.entryId), voidSalePaymentSchema.parse(r.body)), true));
  router.post("/sales/:id/payments/:entryId/replace", authentication, body, route((u, r) => money.replacePayment(u, String(r.params.id), String(r.params.entryId), replaceSalePaymentSchema.parse(r.body)), true));
  router.post("/sales/:id/customer", authentication, body, route((u, r) => money.linkCustomer(u, String(r.params.id), saleCustomerLinkSchema.parse(r.body)), true));
  router.post("/sales/:id/refunds", authentication, body, route((u, r) => money.refundSale(u, String(r.params.id), saleRefundSchema.parse(r.body)), true));
  // I-6: warranty claims ({ result: { result: { claim }, idempotent } }).
  router.post("/sales/:id/claims", authentication, body, route((u, r) => warranties.open(u, String(r.params.id), openClaimSchema.parse(r.body))));
  router.post("/sales/:id/claims/:claimId/exchange", authentication, body, route((u, r) => warranties.exchange(u, String(r.params.id), String(r.params.claimId), exchangeClaimSchema.parse(r.body))));
  router.post("/sales/:id/claims/:claimId/reject", authentication, body, route((u, r) => warranties.reject(u, String(r.params.id), String(r.params.claimId), rejectClaimSchema.parse(r.body))));
  router.post("/sales/:id/claims/:claimId/close", authentication, body, route((u, r) => warranties.close(u, String(r.params.id), String(r.params.claimId), closeClaimSchema.parse(r.body))));
  router.get("/customers/:id/credit", authentication, route((u, r) => money.customerCredit(u, String(r.params.id)), true));
  router.post("/customers/:id/credit/refunds", authentication, body, route((u, r) => money.refundCredit(u, String(r.params.id), creditRefundSchema.parse(r.body)), true));
  router.post("/customers/:id/credit/refunds/:entryId/void", authentication, body, route((u, r) => money.voidCreditRefund(u, String(r.params.id), String(r.params.entryId), creditRefundVoidSchema.parse(r.body)), true));
  return router;
}
