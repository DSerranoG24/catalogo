import { Router, type RequestHandler } from "express";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { readDashboardSummary } from "../repositories/dashboard-summary.repository";
import { DashboardQueryError, parseDashboardQuery, type DashboardDays, type DashboardSummary } from "../services/dashboard-summary";
import type { PeriodQuery } from "../services/dashboard-period";
import { inBusiness } from "../config/business-context";

type Reader = (ownerId: string, days: DashboardDays, period: PeriodQuery) => Promise<DashboardSummary>;

/** Private, read-only Inicio figures. The owner always comes from the session. */
export function makeDashboardRouter(authentication: RequestHandler = authenticate, read: Reader = (ownerId, days, period) => readDashboardSummary(ownerId, days, { period })) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  router.use(authentication);
  router.get("/summary", async (req: AuthenticatedRequest, res) => {
    if (!req.user) return res.status(401).json({ success: false, error: "AUTH_REQUIRED", message: "Sesión requerida." });
    try { const { days, period } = parseDashboardQuery(req.query); return res.json(await inBusiness(req, business => read(business, days, period))); }
    catch (error) {
      // Also from the read: a range that ends after today, with the clock of the database.
      if (error instanceof DashboardQueryError) return res.status(400).json({ success: false, error: "INVALID_DASHBOARD_QUERY",
        message: "Elige hoy, ayer, 7d, mes o mes_anterior, o un rango de máximo 366 días que no pase de hoy. La gráfica acepta 7, 30 o 90 días." });
      // No details: they could include query text or identifiers.
      console.error("DASHBOARD_SUMMARY_FAILED");
      return res.status(500).json({ success: false, error: "DASHBOARD_UNAVAILABLE", message: "No se pudo cargar el resumen. Intenta de nuevo." });
    }
  });
  return router;
}
