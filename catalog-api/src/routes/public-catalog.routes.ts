import { RequestHandler, Router } from "express";
import { rateLimit } from "express-rate-limit";
import { getQuotationController, quotationPrivacyHeaders } from "../controllers/quotation.controller";
import {
  createPublicOrderController,
  createCartQuoteController,
  getPublicCatalogController,
} from "../controllers/public-catalog.controller";
import {
  createPublicProductReviewController,
  getPublicProductReviewsController,
} from "../controllers/product-review.controller";

import { publicStoreController } from "../controllers/public-store.controller";
import { storeReadsInventory } from "../config/store-source";

const router = Router();
const productNotFound: RequestHandler = (_req, res) => { res.status(404).json({ success: false, message: "Producto no encontrado" }); };
/** C-4: the store reads the inventory; STORE_SOURCE=legacy goes back to the products of the catalog (contract, D18). */
const bySource = (inventory: RequestHandler, legacy: RequestHandler): RequestHandler => (req, res, next) => (storeReadsInventory() ? inventory : legacy)(req, res, next);
const quotationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30,
  standardHeaders: "draft-8", legacyHeaders: false,
  message: { success: false, message: "Demasiadas descargas. Intenta más tarde." },
});
const publicReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Demasiadas solicitudes. Intenta más tarde." },
});
const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Demasiadas órdenes. Intenta más tarde." },
});
const reviewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Demasiados intentos. Intenta más tarde." },
});

router.get("/:publicId", publicReadLimiter, bySource(publicStoreController.store, getPublicCatalogController));
router.get("/:publicId/products/:productId", publicReadLimiter, bySource(publicStoreController.product, productNotFound));
router.get("/:publicId/orders/:orderId/quotation.pdf", (_req, res, next) => {
  res.set(quotationPrivacyHeaders);
  next();
}, quotationLimiter, getQuotationController);
// Reviews belong to the products of the catalog: the store from the inventory has none (contract, D15).
router.get("/:publicId/products/:productSlug/reviews", publicReadLimiter, bySource(productNotFound, getPublicProductReviewsController));
router.post("/:publicId/products/:productSlug/reviews", reviewLimiter, bySource(productNotFound, createPublicProductReviewController));
router.post("/:publicId/quote", publicReadLimiter, bySource(publicStoreController.quote, createCartQuoteController));
router.post("/:publicId/orders", orderLimiter, createPublicOrderController);

export default router;
