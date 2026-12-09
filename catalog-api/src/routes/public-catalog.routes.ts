import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { getQuotationController, quotationPrivacyHeaders } from "../controllers/quotation.controller";
import { createPublicOrderController } from "../controllers/public-catalog.controller";
import { publicStoreController } from "../controllers/public-store.controller";

/** The public store reads only the inventory (contract, D18): C-8 retired the switch, the products of the catalog and their reviews. */
const router = Router();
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
router.get("/:publicId", publicReadLimiter, publicStoreController.store);
router.get("/:publicId/products/:productId", publicReadLimiter, publicStoreController.product);
router.get("/:publicId/orders/:orderId/quotation.pdf", (_req, res, next) => {
  res.set(quotationPrivacyHeaders);
  next();
}, quotationLimiter, getQuotationController);
router.post("/:publicId/quote", publicReadLimiter, publicStoreController.quote);
router.post("/:publicId/orders", orderLimiter, createPublicOrderController);

export default router;
