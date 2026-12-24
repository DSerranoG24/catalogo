import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../types/auth.types";
import { customerIdSchema } from "../schemas/customer.schema";
import { CustomerPrivacyError, makeCustomerPrivacyService } from "../services/customer-privacy.service";
import { logServerError } from "../utils/safe-log";
import { businessUnavailable, inBusiness } from "../config/business-context";

const MESSAGES: Record<string, string> = {
  ANONYMIZE_CONFIRMATION_REQUIRED: "Escribe ANONIMIZAR para confirmar.",
  CUSTOMER_NOT_FOUND: "Cliente no encontrado",
  CUSTOMER_HAS_BALANCE: "El cliente tiene saldo en Cartera. Déjalo en cero (cobrado, devuelto o anulado) antes de anonimizarlo.",
  CUSTOMER_HAS_OPEN_DOCUMENTS: "El cliente tiene pedidos o ventas sin terminar. Entrégalos, cancélalos o resuélvelos antes de anonimizarlo.",
  ACCOUNT_CLOSED: "Tu sesión ya no está disponible.",
};
const confirmationSchema = z.object({ confirmation: z.string().max(40) }).strict();

/** GET /customers/:id/anonymization (preview) and POST /customers/:id/anonymize (S-3). Only the owner's customers: another's answers 404. */
export function makeCustomerPrivacyController(service = makeCustomerPrivacyService()) {
  const handle = (work: (req: AuthenticatedRequest, ownerId: string, id: string) => Promise<Record<string, unknown>>) => async (req: AuthenticatedRequest, res: Response) => {
    if (!req.user) return res.status(401).json({ success: false, error: "AUTH_REQUIRED", message: "Sesión requerida" });
    try {
      const id = customerIdSchema.parse(req.params.id);
      return res.json({ success: true, ...await inBusiness(req, business => work(req, business, id)) });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return res.status(400).json({ success: false, error: "INVALID_CUSTOMER_INPUT", message: "Revisa los datos enviados." });
      if (error instanceof CustomerPrivacyError) {
        const code = error.code === "ACCOUNT_CLOSED" ? "AUTH_REQUIRED" : error.code;
        return res.status(error.status).json({ success: false, error: code, message: MESSAGES[error.code] ?? "No se pudo anonimizar el cliente.", ...(error.details ? { details: error.details } : {}) });
      }
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ success: false, error: "AUTH_REQUIRED", message: MESSAGES.ACCOUNT_CLOSED });
      const errorId = logServerError("customer_privacy_failed", error, req);
      return res.status(500).set("X-Error-Id", errorId).json({ success: false, error: "CUSTOMER_PRIVACY_FAILED", message: "No se pudo anonimizar el cliente. Puedes reintentar." });
    }
  };
  return {
    preview: handle((_req, ownerId, id) => service.preview(ownerId, id).then(preview => ({ preview }))),
    anonymize: handle((req, ownerId, id) => service.anonymize(ownerId, id, confirmationSchema.parse(req.body ?? {}))),
  };
}
