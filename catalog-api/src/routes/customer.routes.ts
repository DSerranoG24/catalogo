import { Router } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import { makeCustomerController } from "../controllers/customer.controller";
import { makeCustomerSalesController } from "../controllers/customer-sales.controller";
import { makeCustomerPrivacyController } from "../controllers/customer-privacy.controller";

export function makeCustomerRouter(controller = makeCustomerController(), authentication = authenticate, sales = makeCustomerSalesController(), privacy = makeCustomerPrivacyController()) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  router.use(authentication);
  router.post("/", controller.create);
  router.get("/", controller.list);
  router.get("/:id/sales", sales);
  // S-3: «Anonimizar cliente».
  router.get("/:id/anonymization", privacy.preview);
  router.post("/:id/anonymize", privacy.anonymize);
  router.get("/:id", controller.detail);
  router.patch("/:id", controller.update);
  router.post("/:id/archive", controller.archive);
  router.post("/:id/reactivate", controller.reactivate);
  router.delete("/:id", controller.remove);
  return router;
}
