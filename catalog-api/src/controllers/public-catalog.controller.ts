import type { Request, Response } from "express";
import { createPublicOrderSchema } from "../schemas/order.schema";
import { createPublicOrder } from "../services/order.service";
import { StoreCartError } from "../services/public-store";
import { sendStoreCartError } from "./public-store.controller";
import { quotationBaseUrl, quotationLabel, quotationUrl } from "../services/quotation-data";
import { issueQuotation } from "../repositories/quotation-issue.repository";
import { logQuotationFailure, quotationErrorCode, quotationRequestId } from "../services/quotation-errors";

export function makePublicOrderController(deps = {
  create: createPublicOrder, issue: issueQuotation, base: quotationBaseUrl, log: logQuotationFailure,
}) {
  return async (req: Request, res: Response) => {
    const parsed = createPublicOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, message: "Revisa los datos de la orden" });
    }

    let order: Awaited<ReturnType<typeof createPublicOrder>>;
    try {
      order = await deps.create(req.params.publicId as string, parsed.data);
    } catch (error) {
      if (error instanceof StoreCartError) return sendStoreCartError(res, error);
        if (error instanceof Error && error.message === "ORDER_DELETED") {
          return res.status(409).json({ success: false, message: "Este pedido fue eliminado. Inicia un pedido nuevo para continuar." });
        }
      if (error instanceof Error && error.message === "CATALOG_NOT_FOUND") {
        return res.status(404).json({ success: false, message: "Catálogo no encontrado" });
      }
      if (error instanceof Error && error.message === "PRODUCTS_UNAVAILABLE") {
        return res.status(409).json({ success: false, message: "Uno o más productos ya no están disponibles" });
      }
      if (error instanceof Error && error.message === "ORDER_TOTAL_INVALID") {
        return res.status(400).json({ success: false, message: "El importe de la orden supera el límite permitido" });
      }
      return res.status(500).json({ success: false, message: "No se pudo guardar la orden" });
    }
    // The commit is complete. Quotation/configuration/formatting/log failures cannot undo the order.
    const requestId = quotationRequestId();
    let quotation: { quotationNumber: string | null; quotationUrl: string | null; quotationIssuedAt: Date | null } = {
      quotationNumber: null, quotationUrl: null, quotationIssuedAt: null,
    };
    try {
      const base = deps.base();
      const issued = await deps.issue(req.params.publicId as string, order.id);
      if (issued) quotation = {
        quotationNumber: quotationLabel(issued.quotationNumber),
        quotationUrl: quotationUrl(base, req.params.publicId as string, order.id, issued.quotationToken),
        quotationIssuedAt: issued.quotationIssuedAt,
      };
    } catch (error) {
      try { deps.log({ event: "quotation_issue_failed", requestId, errorCode: quotationErrorCode(error) }); }
      catch { /* A logging transport failure must not turn a committed purchase into an HTTP error. */ }
    }
    return res.set({ "Cache-Control": "private, no-store", "X-Request-ID": requestId }).status(201)
      .json({ success: true, requestId, order: { ...publicOrderView(order), ...quotation } });
  };
}

/** The amounts are BIGINT since C-2: they travel as text, like the rest of the money. */
function publicOrderView(order: Awaited<ReturnType<typeof createPublicOrder>>) {
  return { ...order, total: order.total.toString(),
    items: order.items.map(item => ({ ...item, unitPrice: item.unitPrice.toString(), subtotal: item.subtotal.toString() })) };
}

export const createPublicOrderController = makePublicOrderController();

