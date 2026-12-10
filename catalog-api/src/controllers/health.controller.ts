import { Request, Response } from "express";
import { getHealthStatus } from "../services/health.service";
import { logServerError } from "../utils/safe-log";

export async function healthController(
  _req: Request,
  res: Response
) {
  try {
    const status = await getHealthStatus();

    res.json({
      success: true,
      ...status,
    });
  } catch (error) {
    logServerError("health_database_failed", error);

    res.status(500).json({
      success: false,
      api: "ok",
      database: "error",
    });
  }
}