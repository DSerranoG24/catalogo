import { Router, type RequestHandler, type Response } from "express";
import { authenticatePerson } from "../middlewares/auth.middleware";
import { requireAdmin } from "../middlewares/admin.middleware";
import { readAdminMetrics } from "../repositories/admin-metrics.repository";
import { deleteOrphansSchema } from "../schemas/catalog-deletion.schema";
import { makeStorageOrphansService, type StorageOrphansService } from "../services/storage-orphans.service";

const orphanAnswers: Record<string, [number, string]> = {
  ORPHAN_LIST_EXPIRED: [409, "La lista caducó y no se borró nada. Vuelve a revisar el almacenamiento."],
  ORPHAN_LIST_CHANGED: [409, "El almacenamiento cambió desde esta lista y no se borró nada. Vuelve a revisarlo."],
  STORAGE_TOO_LARGE: [503, "La revisión tardó demasiado o hay demasiados archivos. No se borró nada."],
};

export function makeAdminRouter(auth: RequestHandler = authenticatePerson, authorize: RequestHandler = requireAdmin, metrics = readAdminMetrics, orphans: StorageOrphansService = makeStorageOrphansService()) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  router.use(auth, authorize);
  router.get("/access", (_req, res) => res.json({ success: true }));
  router.get("/metrics", async (req, res) => {
    if (Object.keys(req.query).length) return res.status(400).json({ success: false, error: "INVALID_METRICS_QUERY" });
    try { return res.json({ success: true, metrics: await metrics() }); }
    catch { return res.status(503).json({ success: false, error: "METRICS_UNAVAILABLE", message: "No se pudieron actualizar las métricas. Intenta de nuevo." }); }
  });
  // Orphan files (C-1b): listing only reads; deleting needs the list just seen and the word «ELIMINAR».
  const failed = (res: Response, error: unknown) => {
    const code = error instanceof Error ? error.message : "", answer = orphanAnswers[code];
    if (answer) return res.status(answer[0]).json({ success: false, error: code, message: answer[1] });
    console.error(JSON.stringify({ event: "storage_orphans_failed" }));
    return res.status(503).json({ success: false, error: "STORAGE_REVIEW_FAILED", message: "No se pudo revisar el almacenamiento. No se borró nada." });
  };
  router.get("/storage/orphans", async (_req, res) => {
    try { return res.json({ success: true, review: await orphans.list() }); } catch (error) { return failed(res, error); }
  });
  router.post("/storage/orphans/delete", async (req, res) => {
    const input = deleteOrphansSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ success: false, error: "CONFIRMATION_REQUIRED", message: "Revisa la lista y escribe ELIMINAR para confirmar." });
    try { return res.json({ success: true, ...await orphans.remove(input.data) }); } catch (error) { return failed(res, error); }
  });
  router.use((_req, res) => res.status(404).json({ success: false, error: "ROUTE_NOT_FOUND" }));
  return router;
}
export default makeAdminRouter();
