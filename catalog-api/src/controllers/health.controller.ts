import { Request, Response } from "express";
import { getHealthStatus } from "../services/health.service";
import { logServerError } from "../utils/safe-log";

/** T-4: 503 while the database does not answer, so that Render and the ping see it. Never the error itself. */
export function makeHealthController(status: () => Promise<{ api: string; database: string }> = getHealthStatus) {
  return async function healthController(_req: Request, res: Response) {
    res.set("Cache-Control", "no-store");
    try {
      res.json({ success: true, ...(await status()) });
    } catch (error) {
      logServerError("health_database_failed", error);
      res.status(503).json({ success: false, api: "ok", database: "error" });
    }
  };
}

export const healthController = makeHealthController();
