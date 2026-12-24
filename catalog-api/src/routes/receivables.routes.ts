import express, { Router, type Response } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { applyCreditSchema, dueDateChangeSchema, openingDebtSchema, openingDebtVoidSchema, paymentTermsSchema, receiptSchema, receiptVoidSchema, receivablesListSchema,
  receivableSettingsSchema } from "../schemas/receivables.schema";
import { makeReceivablesService } from "../services/receivables.service";
import { PaymentError } from "../services/sale-payment";
import { businessUnavailable, inBusiness } from "../config/business-context";

/**
 * Stable error codes of Cartera (docs/sales-payments-cartera-contract.md, sections 8 and 20) with a Spanish message
 * for whoever calls the API. The interface shows its own text per code; a raw database error never reaches it.
 */
export const RECEIVABLES_ERRORS: Record<string, [number, string]> = {
  RECEIPT_DATE_IN_FUTURE: [400, "La fecha del abono no puede ser futura."],
  NOT_FOUND: [404, "No encontramos esa venta."],
  CUSTOMER_NOT_FOUND: [404, "Cliente no encontrado."],
  RECEIPT_NOT_FOUND: [404, "No encontramos ese abono."],
  OPENING_DEBT_NOT_FOUND: [404, "No encontramos esa deuda inicial."],
  RECEIPT_EXCEEDS_DEBT: [409, "El abono supera lo que debe el cliente. Puedes abonar el total."],
  NO_OPEN_DEBT: [409, "El cliente no tiene deuda pendiente en ese documento."],
  BALANCE_CHANGED: [409, "El saldo cambió mientras registrabas la operación. Revisa las cifras y vuelve a intentarlo."],
  CREDIT_INSUFFICIENT: [409, "El saldo a favor del cliente no alcanza."],
  PAYMENT_EXCEEDS_BALANCE: [409, "El monto supera lo que debe el cliente."],
  PAYMENT_ALREADY_VOIDED: [409, "Ese movimiento ya estaba anulado."],
  CREDIT_ALREADY_USED: [409, "El saldo a favor que generó este movimiento ya se usó o se devolvió. Anula primero ese uso o esa devolución."],
  OPENING_DEBT_ALREADY_VOIDED: [409, "Esa deuda inicial ya está anulada."],
  DUE_DATE_UNCHANGED: [409, "Esa ya es la fecha de vencimiento."],
  VERSION_CONFLICT: [409, "Los datos cambiaron. Recarga antes de continuar."],
  INVALID_PAYMENT_STATE: [409, "La venta no admite esta operación en su estado actual."],
  LEGACY_SALE_PAYMENTS_UNSUPPORTED: [409, "Es una venta anterior al registro de pagos: no entra en Cartera."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos."],
  CUSTOMER_ARCHIVED: [409, "El cliente está archivado."],
  CREDIT_LIMIT_EXCEEDED: [409, "La venta supera el cupo de fiado del cliente. Confirma para continuar."],
  CREDIT_AMOUNT_MISMATCH: [409, "El fiado no coincide con el saldo pendiente. Recarga antes de continuar."],
  CREDIT_NOT_ENABLED: [409, "El fiado no está disponible."],
};

/** Sends a known error with its figures (e.g. the debt a receipt exceeded), or null for unknown ones. */
export function sendReceivablesError(res: Response, error: unknown) {
  const code = error instanceof Error ? error.message : "";
  const known = RECEIVABLES_ERRORS[code];
  if (!known) return null;
  const details = error instanceof PaymentError && error.details ? error.details : {};
  return res.status(known[0]).json({ error: code, message: known[1], ...details });
}

export function makeReceivablesRouter(service = makeReceivablesService(), authentication = authenticate) {
  const router = Router();
  const body = express.json({ limit: "32kb" });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>, options: { query?: boolean; settings?: boolean } = {}) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try {
      for (const key of ["id", "receiptId", "debtId"]) if (req.params[key] !== undefined) z.uuid().parse(req.params[key]);
      const result = await inBusiness(req, business => work(business, req));
      return res.type("json").send(JSON.stringify({ result }, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value));
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError || (error instanceof Error && error.message === "INVALID_CURSOR")) return options.query
        ? res.status(400).json({ error: "INVALID_RECEIVABLES_QUERY", message: "Revisa los filtros de Cartera." })
        : res.status(400).json({ error: "INVALID_PAYMENT_INPUT", message: "Revisa los datos ingresados." });
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return options.settings
        ? res.status(409).json({ error: "VERSION_CONFLICT", message: RECEIVABLES_ERRORS.VERSION_CONFLICT[1] })
        : res.status(409).json({ error: "IDEMPOTENCY_CONFLICT", message: RECEIVABLES_ERRORS.IDEMPOTENCY_CONFLICT[1] });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (error instanceof Error && error.message === "RECEIPT_DATE_IN_FUTURE") return res.status(400).json({ error: "INVALID_PAYMENT_INPUT", message: RECEIVABLES_ERRORS.RECEIPT_DATE_IN_FUTURE[1] });
      if (sendReceivablesError(res, error)) return;
      // Only the code goes to the log; no amounts or customer data (contract 9).
      console.error("RECEIVABLES_UNAVAILABLE", error instanceof Prisma.PrismaClientKnownRequestError ? error.code : "UNKNOWN");
      return res.status(500).json({ error: "RECEIVABLES_UNAVAILABLE", message: "No se pudo completar la operación de Cartera. Puedes reintentar." });
    }
  };
  const id = (req: AuthenticatedRequest, key = "id") => String(req.params[key]);
  router.get("/receivables", authentication, route((u, r) => service.list(u, receivablesListSchema.parse(r.query)), { query: true }));
  router.get("/receivables/summary", authentication, route(u => service.summary(u)));
  router.get("/receivables/settings", authentication, route(u => service.settings(u)));
  router.put("/receivables/settings", authentication, body, route((u, r) => service.updateSettings(u, receivableSettingsSchema.parse(r.body)), { settings: true }));
  router.get("/customers/:id/receivables", authentication, route((u, r) => service.statement(u, id(r))));
  router.post("/customers/:id/receipts", authentication, body, route((u, r) => service.receipt(u, id(r), receiptSchema.parse(r.body))));
  router.post("/customers/:id/receipts/:receiptId/void", authentication, body, route((u, r) => service.voidReceipt(u, id(r), id(r, "receiptId"), receiptVoidSchema.parse(r.body))));
  router.post("/customers/:id/credit/apply", authentication, body, route((u, r) => service.applyCredit(u, id(r), applyCreditSchema.parse(r.body))));
  router.post("/customers/:id/opening-debts", authentication, body, route((u, r) => service.createOpeningDebt(u, id(r), openingDebtSchema.parse(r.body))));
  router.post("/customers/:id/opening-debts/:debtId/void", authentication, body, route((u, r) => service.voidOpeningDebt(u, id(r), id(r, "debtId"), openingDebtVoidSchema.parse(r.body))));
  router.post("/customers/:id/opening-debts/:debtId/due-date", authentication, body,
    route((u, r) => service.changeOpeningDebtDueDate(u, id(r), id(r, "debtId"), dueDateChangeSchema.parse(r.body))));
  router.post("/sales/:id/due-date", authentication, body, route((u, r) => service.changeSaleDueDate(u, id(r), dueDateChangeSchema.parse(r.body))));
  router.patch("/sales/:id/payment-terms", authentication, body, route((u, r) => service.changePaymentTerms(u, id(r), paymentTermsSchema.parse(r.body))));
  return router;
}
