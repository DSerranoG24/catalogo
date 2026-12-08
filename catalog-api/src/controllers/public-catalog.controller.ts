import { Request, Response } from "express";
import { findPublicCatalog } from "../repositories/catalog.repository";
import { getCartQuote, QuoteChangedError } from "../services/cart-quote";
import { createPublicOrderSchema, publicQuoteSchema, storeQuoteSchema } from "../schemas/order.schema";
import { createPublicOrder } from "../services/order.service";
import { StoreCartError, storeUpdated } from "../services/public-store";
import { sendStoreCartError } from "./public-store.controller";
import { createProductImageSignedUrls } from "../services/storage.service";
import { getPublicProductPricing } from "../services/product-pricing";
import { quotationBaseUrl, quotationLabel, quotationUrl } from "../services/quotation-data";
import { issueQuotation } from "../repositories/quotation-issue.repository";
import { logQuotationFailure, quotationErrorCode, quotationRequestId } from "../services/quotation-errors";

export function makePublicCatalogController(deps = { find: findPublicCatalog, signAll: createProductImageSignedUrls }) {
  return async (req: Request, res: Response) => {
  try {
    const catalog = await deps.find(req.params.publicId as string);
    if (!catalog) {
      return res.status(404).json({ success: false, message: "Catálogo no encontrado" });
    }

    const now = new Date();
    // One batch for the whole page. An image missing in Storage is left out; it does not close the store.
    const urls = await deps.signAll([
      ...catalog.categories.flatMap(category => category.imageUrl ?? []),
      ...catalog.products.flatMap(product => product.images.map(image => image.url)),
      ...catalog.banners.map(banner => banner.imagePath),
      ...(catalog.logoUrl ? [catalog.logoUrl] : []),
    ]);
    const signed = (path: string | null) => path ? urls.get(path) ?? null : null;
    const categories = catalog.categories.map(category => ({ ...category, imageUrl: signed(category.imageUrl) }));
    const products = catalog.products.map(product => {
      const { salePrice, saleStartsAt, saleEndsAt, ...publicProduct } = product;
      return {
        ...publicProduct,
        ...getPublicProductPricing({ price: product.price, salePrice, saleStartsAt, saleEndsAt }, now),
        images: product.images.flatMap(image => { const url = signed(image.url); return url ? [{ ...image, url }] : []; }),
      };
    });

    const featuredIds = new Set(catalog.featuredProducts.map(product => product.id));
    const banners = catalog.banners.flatMap(banner => { const imageUrl = signed(banner.imagePath); return imageUrl ? [{ ...banner, imageUrl }] : []; });
    return res.json({ success: true, catalog: { ...catalog, logoUrl: signed(catalog.logoUrl), categories, products, featuredProducts: products.filter(product => featuredIds.has(product.id)), banners } });
  } catch {
    return res.status(500).json({ success: false, message: "No se pudo cargar el catálogo" });
  }
  };
}
export const getPublicCatalogController = makePublicCatalogController();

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
      if (error instanceof QuoteChangedError) {
        return res.status(409).set("Cache-Control", "no-store").json({ success: false, code: error.code,
          message: "La cotización cambió. Revisa el carrito y confirma nuevamente antes de enviar el pedido.", quote: error.quote });
      }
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

export async function createCartQuoteController(req: Request, res: Response) {
  const parsed = publicQuoteSchema.safeParse(req.body);
  // Variants: a page opened before the store went back to the products of the catalog.
  if (!parsed.success && storeQuoteSchema.safeParse(req.body).success) return sendStoreCartError(res, storeUpdated());
  if (!parsed.success) return res.status(400).json({ success: false, message: "Revisa los productos y cantidades" });
  try {
    const quote = await getCartQuote(req.params.publicId as string, parsed.data.items);
    return res.set("Cache-Control", "no-store").json({ success: true, quote });
  } catch (error) {
    if (error instanceof Error && error.message === "CATALOG_NOT_FOUND") return res.status(404).json({ success: false, message: "Catálogo no encontrado" });
    return res.status(500).json({ success: false, message: "No se pudo cotizar el carrito" });
  }
}
