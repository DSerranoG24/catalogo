import type { Response } from "express";
import { deleteCatalogPermanently, readCatalogDeletionPreview } from "../repositories/catalog-deletion.repository";
import { catalogIdSchema, deleteCatalogPermanentlySchema } from "../schemas/catalog-deletion.schema";
import type { AuthenticatedRequest } from "../types/auth.types";
import { businessUnavailable, inBusiness } from "../config/business-context";

const answers: Record<string, [number, string]> = {
  CATALOG_NOT_FOUND: [404, "Catálogo no encontrado."],
  ACCOUNT_CLOSED: [409, "Esta cuenta está cerrada."],
  CATALOG_NAME_MISMATCH: [409, "El nombre no coincide. Escribe el nombre del catálogo tal como aparece."],
  CATALOG_HAS_SALES: [409, "Este catálogo tiene pedidos convertidos en ventas y no se puede eliminar. Puedes archivarlo: deja de ser público y conserva su historial."],
  IDEMPOTENCY_CONFLICT: [409, "Esta solicitud ya se usó para otra acción. Cierra la ventana y vuelve a intentarlo."],
};

export function makeCatalogDeletionController(deps = { preview: readCatalogDeletionPreview, remove: deleteCatalogPermanently }) {
  const handle = (work: (req: AuthenticatedRequest, res: Response, catalogId: string, ownerId: string) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.user) return res.status(401).json({ success: false, message: "Inicia sesión." });
    const id = catalogIdSchema.safeParse(req.params.id);
    if (!id.success) return res.status(404).json({ success: false, error: "CATALOG_NOT_FOUND", message: answers.CATALOG_NOT_FOUND![1] });
    try { return await inBusiness(req, business => work(req, res, id.data, business)); }
    catch (error) {
      if (businessUnavailable(error, res)) return res;
      const code = error instanceof Error ? error.message : "", answer = answers[code];
      if (answer) return res.status(answer[0]).json({ success: false, error: code, message: answer[1] });
      // Neither the provider error nor any name reaches the log.
      console.error(JSON.stringify({ event: "catalog_deletion_failed" }));
      return res.status(500).json({ success: false, error: "CATALOG_DELETION_FAILED", message: "No se pudo completar la operación. Inténtalo de nuevo." });
    }
  };
  return {
    preview: handle(async (_req, res, catalogId, ownerId) => res.json({ success: true, preview: await deps.preview(ownerId, catalogId) })),
    remove: handle(async (req, res, catalogId, ownerId) => {
      const input = deleteCatalogPermanentlySchema.safeParse(req.body);
      if (!input.success) return res.status(400).json({ success: false, error: "INVALID_REQUEST", message: "Escribe el nombre del catálogo para confirmar." });
      return res.json({ success: true, ...await deps.remove(ownerId, catalogId, input.data) });
    }),
  };
}
