import { Router } from "express";
import { makeBannerRouter } from "./catalog-banner.routes";
import { makeBannerService } from "../services/catalog-banner.service";
import { authenticate } from "../middlewares/auth.middleware";
import { upload, validateImageContent } from "../middlewares/upload.middleware";
import {
  createCatalogController,
  getCatalogsController,
  getCatalogController,
  updateCatalogController,
  archiveCatalogController,
  deleteCatalogController,
  uploadCatalogLogoController,
  deleteCatalogLogoController,
  reactivateCatalogController,
  getCatalogOrderCountController,
} from "../controllers/catalog.controller";
import { makeCatalogDeletionController } from "../controllers/catalog-deletion.controller";

const router = Router();

router.use(authenticate);
const banners = makeBannerService();
router.use("/:id/banners", makeBannerRouter(banners));

router.post("/", createCatalogController);
router.get("/", getCatalogsController);
router.get("/:id", getCatalogController);
router.post("/:id/logo", upload.single("image"), validateImageContent, uploadCatalogLogoController);
router.delete("/:id/logo", deleteCatalogLogoController);
router.put("/:id", updateCatalogController);
router.post("/:id/archive", archiveCatalogController);
router.post("/:id/reactivate", reactivateCatalogController);
router.get("/:id/order-count", getCatalogOrderCountController);
// C-1b: the preview and the permanent deletion, with the name as confirmation. DELETE /:id stays for pages opened before it.
const deletion = makeCatalogDeletionController();
router.get("/:id/deletion-preview", deletion.preview);
router.post("/:id/delete-permanently", deletion.remove);
router.delete("/:id", deleteCatalogController);

export default router;
