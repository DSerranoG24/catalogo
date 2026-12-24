import { Router } from "express";
import { authenticatePerson } from "../middlewares/auth.middleware";
import { AuthenticatedRequest } from "../types/auth.types";

const router = Router();

router.get(
  "/",
  authenticatePerson,
  (req: AuthenticatedRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      user: req.user,
    });
  }
);

export default router;
