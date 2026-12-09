import { Router } from "express";
import { makeBannerRouter } from "./catalog-banner.routes";
import { makeBannerService } from "../services/catalog-banner.service";
import { authenticate } from "../middlewares/auth.middleware";
import { getCatalogsController, updateCatalogController } from "../controllers/catalog.controller";
import { makeCatalogDeletionController } from "../controllers/catalog-deletion.controller";

const router = Router();

router.use(authenticate);
const banners = makeBannerService();
router.use("/:id/banners", makeBannerRouter(banners));

// C-8b: creating a catalog, reading one, its logo, archiving, reactivating, counting its orders and DELETE /:id were retired: the panel
// creates the store in Catálogo (/store), the logo is of «Mi negocio» and deleting is the permanent deletion of C-1b. They answer the generic 404.
router.get("/", getCatalogsController);
router.put("/:id", updateCatalogController);
// C-1b: the preview and the permanent deletion, with the name as confirmation.
const deletion = makeCatalogDeletionController();
router.get("/:id/deletion-preview", deletion.preview);
router.post("/:id/delete-permanently", deletion.remove);

export default router;
