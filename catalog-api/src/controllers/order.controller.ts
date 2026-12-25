import { Response } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest } from "../types/auth.types";
import { updateOrderSchema } from "../schemas/order.schema";
import { getOrdersForCatalog, updateOrderStatus } from "../services/order.service";
import { z } from "zod";
import { datosDelNegocio } from "../repositories/business-profile.repository";
import { convertOrderToSaleSchema } from "../schemas/sales.schema";
import { makeSaleService, OrderAlreadyConvertedError, OrderPriceDifferenceError } from "../services/sale.service";
import { UnitOperationError } from "../repositories/inventory-units";
import { SALE_UNIT_ERRORS } from "../services/sale-units";
import { PART_NOT_SELLABLE, VARIANT_ARCHIVED } from "../services/spare-parts";
import { businessUnavailable, inBusiness } from "../config/business-context";

type ConversionService = Pick<ReturnType<typeof makeSaleService>, "convertOrderToSale">;

/** Built with its service so the HTTP answers can be tested without a database. */
/** The lines of an order that cannot become a sale: no variant of the inventory, or a variant without a price. */
export const CONVERSION_LINE_MESSAGES: Record<string, string> = {
  ORDER_ITEM_NOT_INVENTORY: "Uno o más productos del pedido no están vinculados al inventario. No se creó la venta.",
  PRICE_REQUIRED: "Un producto del pedido no tiene precio configurado en Inventario. No se creó la venta.",
};
export function createConvertOrderToSaleController(saleService: ConversionService) { return async function convertOrderToSaleController(req: AuthenticatedRequest, res: Response) {
  const parsed = convertOrderToSaleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, message: "Datos de conversión inválidos" });
  if (!req.user) return res.status(401).json({ success: false, message: "Sesión requerida" });
  try { const result = await inBusiness(req, business => saleService.convertOrderToSale(business, req.params.orderId as string, parsed.data)); const sale = JSON.parse(JSON.stringify(result.sale, (_key, value) => typeof value === "bigint" ? value.toString() : value)); return res.json({ success: true, sale, idempotent: result.idempotent }); }
  catch (error) {
    if (businessUnavailable(error, res)) return res;
    // A requestId reused by another operation hits UNIQUE (userId, requestId): same answer as /sales.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && String(error.meta?.target ?? "").includes("requestId")) return res.status(409).json({ success: false, error: "IDEMPOTENCY_CONFLICT", message: "IDEMPOTENCY_CONFLICT" });
    // F2a-4: optional saleId of the owner's existing sale; older panels read only error/message and ignore it.
    // I-5a: the units chosen for the UNIT lines of the order.
    if (error instanceof UnitOperationError && SALE_UNIT_ERRORS[error.code]) return res.status(SALE_UNIT_ERRORS[error.code]![0]).json({ success: false, error: error.code, message: SALE_UNIT_ERRORS[error.code]![1], ...error.details });
    if (error instanceof OrderAlreadyConvertedError) return res.status(409).json({ success: false, error: "ORDER_ALREADY_CONVERTED", message: "ORDER_ALREADY_CONVERTED", saleId: error.saleId });
    const code = error instanceof Error ? error.message : "CONVERSION_FAILED";
    if (["ORDER_NOT_FOUND", "CUSTOMER_NOT_FOUND"].includes(code)) return res.status(404).json({ success: false, error: code, message: code });
    if (["IDEMPOTENCY_CONFLICT", "STOCK_INSUFFICIENT", "ORDER_STATUS_NOT_CONVERTIBLE", "ORDER_ALREADY_CONVERTED", "CUSTOMER_ARCHIVED",
      "PAYMENT_EXCEEDS_BALANCE", "SALE_BALANCE_DUE", "CUSTOMER_REQUIRED_FOR_CREDIT"].includes(code)) return res.status(409).json({ success: false, error: code, message: code });
    if (code === "CREDIT_INSUFFICIENT") return res.status(409).json({ success: false, error: code, message: "El saldo a favor del cliente no alcanza." });
    // C-5: `lines`, optional: the order's price and today's of each product that changed.
    if (error instanceof OrderPriceDifferenceError) return res.status(409).json({ success: false, error: code, message: "El precio de un producto cambió desde que se hizo el pedido. Confirma que la venta conserva el precio del pedido.", lines: error.lines });
    if (code === "ORDER_CONVERSION_DELIVERY_REMOVED") return res.status(409).json({ success: false, error: code, message: "Un pedido ya no se convierte y entrega en un paso: conviértelo en venta confirmada y cóbrala y entrégala desde su detalle en Historial." });
    // F4-3: its product is a spare part since the order was made.
    if (code === PART_NOT_SELLABLE) return res.status(409).json({ success: false, error: code, message: "Un producto del pedido es ahora un repuesto y no se vende suelto. Pásalo de nuevo a Inventario para vender este pedido. No se creó la venta." });
    // I-12: its variant was archived with «Quitar variante» since the order was made.
    if (code === VARIANT_ARCHIVED) return res.status(409).json({ success: false, error: code, message: "Un producto del pedido se quitó del inventario (variante archivada). Reactívalo en su ficha de Inventario para vender este pedido. No se creó la venta." });
    if (code === "ORDER_BUYER_PHONE_TOO_LONG") return res.status(409).json({ success: false, error: code, message: "El teléfono del pedido supera la capacidad del snapshot de la venta. No se creó la venta ni se recortó el teléfono." });
    // C-8b (despliegue 2): a sentence in Spanish in `message`; `error` keeps the code the panel reads.
    if (code in CONVERSION_LINE_MESSAGES) return res.status(400).json({ success: false, error: code, message: CONVERSION_LINE_MESSAGES[code] });
    if (code === "ACCOUNT_CLOSED") return res.status(401).json({ success: false, message: "Sesión no disponible" });
    return res.status(500).json({ success: false, error: "CONVERSION_FAILED", message: "No se pudo convertir el pedido." });
  }
}; }

export const convertOrderToSaleController = createConvertOrderToSaleController(makeSaleService());

export async function getCatalogOrdersController(req: AuthenticatedRequest, res: Response) {
  const cursor = z.string().uuid().optional().safeParse(req.query.cursor);
  if (!cursor.success) return res.status(400).json({ success: false, message: "Página de pedidos inválida." });
  try {
    const orders = await inBusiness(req, business => getOrdersForCatalog(req.params.catalogId as string, business, cursor.data));
    const safeOrders = JSON.parse(JSON.stringify(orders, (_key, value) => typeof value === "bigint" ? value.toString() : value));
    // C-7: who signs the receipt that the owner sends by WhatsApp.
    const { name, country } = await inBusiness(req, business => datosDelNegocio(business));
    return res.json({ success: true, orders: safeOrders, business: { name, country }, nextCursor: orders.length === 100 ? orders.at(-1)?.id : null });
  } catch {
    return res.status(500).json({ success: false, message: "No se pudieron obtener las órdenes" });
  }
}

export async function updateOrderController(req: AuthenticatedRequest, res: Response) {
  const parsed = updateOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, message: "Estado de orden inválido" });

  try {
    await inBusiness(req, business => updateOrderStatus(req.params.orderId as string, business, parsed.data.status));
    return res.json({ success: true, message: "Estado actualizado" });
  } catch (error) {
    if (error instanceof Error && error.message === "ORDER_NOT_FOUND") {
      return res.status(404).json({ success: false, message: "Orden no encontrada" });
    }
    if (error instanceof Error && error.message === "INVALID_ORDER_TRANSITION") {
      return res.status(409).json({ success: false, message: "No se permite ese cambio de estado" });
    }
    return res.status(409).json({ success: false, message: "La orden cambió; vuelve a cargarla" });
  }
}
