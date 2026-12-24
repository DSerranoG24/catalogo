import express, { Router, type NextFunction, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import type { AuthenticatedRequest } from "../types/auth.types";
import { emptySchema, IMPORT_BODY_LIMIT, IMPORT_ROWS_MAX, importApplySchema, importExportSchema, importPreviewSchema } from "../schemas/inventory-import.schema";
import { bogotaToday } from "../services/expense-dates";
import { templateXlsx } from "../services/inventory-import-sheet";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import { makeInventoryImportRepository, type InventoryImportRepository } from "../repositories/inventory-import.repository";
import { businessUnavailable, inBusiness } from "../config/business-context";

/** I-11 (docs/inventory-v2-contract.md, 9.19): «Importar / Exportar Excel». The codes are for the panel; a person reads only the message. */
export const IMPORT_ERRORS: Record<string, [number, string]> = {
  INVALID_IMPORT: [400, `No pudimos leer el archivo: hasta ${IMPORT_ROWS_MAX} filas, con las columnas de la plantilla.`],
  IMPORT_TOO_LARGE: [413, "El archivo tiene demasiado texto. Divídelo en dos y súbelos por separado."],
  IMPORT_IN_PROGRESS: [409, "Tienes una importación a medias. Continúala o descarta lo que falta antes de subir otro archivo."],
  IMPORT_DONE: [409, "Ese archivo ya se importó. Vuelve a subirlo si quieres importarlo otra vez."],
  IMPORT_NOT_FOUND: [404, "No encontramos esa importación. Sube el archivo de nuevo."],
  IMPORT_DISCARDED: [409, "Descartaste lo que faltaba de esta importación. Sube el archivo de nuevo."],
  IMPORT_PART_ORDER: [409, "Falta aplicar una parte anterior del archivo. Continúa la importación."],
  IMPORT_STALE: [409, "Tu inventario cambió después de la vista previa. Esta parte no se aplicó: revisa de nuevo lo que falta."],
  IMPORT_REPEATED: [409, "Parte de esta mercancía ya entró por Excel. Confirma que es mercancía nueva para continuar."],
  IMPORT_FILE_NOT_FOUND: [404, "Ese archivo ya no existe. Recarga la página."],
  PREVIOUS_SHEET_NOT_FOUND: [404, "No tienes una hoja anterior guardada."],
};
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function makeInventoryImportRouter(repository: InventoryImportRepository = makeInventoryImportRepository(), authentication = authenticate, limits = { writes: 120, files: 30 }) {
  const router = Router();
  const limiter = (limit: number, message: string) => rateLimit({ windowMs: 15 * 60_000, limit, legacyHeaders: false, standardHeaders: "draft-8", keyGenerator: (req: AuthenticatedRequest) => req.user?.id ?? "unauthenticated", message: { error: "RATE_LIMITED", message } });
  // A file of 2,000 rows is 1 preview and 10 parts.
  const writes = limiter(limits.writes, "Demasiadas importaciones seguidas. Espera unos minutos y continúa: lo aplicado queda guardado."), files = limiter(limits.files, "Espera unos minutos antes de descargar otro archivo.");
  const failure = (error: unknown, res: Response) => {
    const answer = (code: string, details: Record<string, unknown> = {}) => { const [status, message] = IMPORT_ERRORS[code]!; return res.status(status).json({ error: code, message, ...details }); };
    if (businessUnavailable(error, res)) return res;
    if (error instanceof z.ZodError) return answer("INVALID_IMPORT");
    if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
    if (error instanceof InventoryV2Error && IMPORT_ERRORS[error.code]) return answer(error.code, error.details);
    console.error("INVENTORY_IMPORT_FAILED");
    return res.status(503).json({ error: "INVENTORY_UNAVAILABLE", message: "No se pudo completar la importación. Reintenta: lo que ya se aplicó no se repite." });
  };
  const handle = (work: (userId: string, req: AuthenticatedRequest) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store"); if (!req.user) return res.sendStatus(401);
    try { return res.json({ result: await inBusiness(req, business => work(business, req)) }); } catch (error) { return failure(error, res); }
  };
  const download = (name: (req: AuthenticatedRequest) => string, work: (userId: string, req: AuthenticatedRequest) => Promise<Buffer>) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store"); if (!req.user) return res.sendStatus(401);
    try { const bytes = await inBusiness(req, business => work(business, req)); res.set({ "Content-Type": XLSX, "Content-Disposition": `attachment; filename="${name(req)}.xlsx"` }); return res.send(bytes); } catch (error) { return failure(error, res); }
  };
  const id = (req: AuthenticatedRequest) => z.uuid().parse(req.params.id), part = (req: AuthenticatedRequest) => z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).parse(req.params.part);
  const small = express.json({ limit: "8kb" }), large = express.json({ limit: IMPORT_BODY_LIMIT });
  const bodyError = (error: unknown, _req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.too.large") return failure(new InventoryV2Error("IMPORT_TOO_LARGE"), res);
    return type?.startsWith("entity.") || type === "encoding.unsupported" ? failure(new z.ZodError([]), res) : next(error);
  };

  router.get("/imports", authentication, handle(user => repository.overview(user)));
  router.get("/imports/template", authentication, files, download(() => "plantilla-inventario", async () => templateXlsx()));
  router.get("/imports/export", authentication, files, download(req => `mi-inventario-${bogotaToday()}${req.query.file && req.query.file !== "1" ? `-${importExportSchema.parse(req.query).file}` : ""}`, async (user, req) => (await repository.exportFile(user, importExportSchema.parse(req.query).file)).bytes));
  router.get("/imports/previous-sheet", authentication, files, download(() => "hoja-anterior", user => repository.previousSheet(user)));
  router.get("/imports/:id/pending", authentication, files, download(() => "filas-por-importar", (user, req) => repository.pendingFile(user, id(req))));
  router.post("/imports/preview", authentication, writes, large, handle((user, req) => { const { importId, rows, updateDetails, moveSections } = importPreviewSchema.parse(req.body); return repository.preview(user, importId, rows, updateDetails, moveSections); }));
  router.post("/imports/:id/review", authentication, writes, small, handle((user, req) => { emptySchema.parse(req.body); return repository.review(user, id(req)); }));
  router.post("/imports/:id/parts/:part/apply", authentication, writes, small, handle((user, req) => repository.apply(user, id(req), part(req), importApplySchema.parse(req.body))));
  router.post("/imports/:id/discard", authentication, writes, small, handle((user, req) => { emptySchema.parse(req.body); return repository.discard(user, id(req)); }));
  router.use("/imports", bodyError);
  return router;
}
