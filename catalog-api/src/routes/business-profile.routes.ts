import { createHash } from "node:crypto";
import { Router, type Response } from "express";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import { uploadPhoto, validateImageContent, type PhotoRequest } from "../middlewares/upload.middleware";
import { makeBusinessProfileRepository, type BusinessData, type BusinessProfileRepository } from "../repositories/business-profile.repository";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import { businessLogoSchema, saveBusinessProfileSchema } from "../schemas/business-profile.schema";
import { createThumbnailSignedUrls, deleteProductImageFile, newFileId, uploadInventoryImage } from "../services/storage.service";
import type { AuthenticatedRequest } from "../types/auth.types";
import { businessUnavailable, inBusiness } from "../config/business-context";

const ERRORS: Record<string, [number, string]> = {
  INVALID_BUSINESS_INPUT: [400, "Revisa los datos marcados."],
  LOGO_REQUIRED: [400, "Elige una imagen para el logo."],
  VERSION_CONFLICT: [409, "Los datos del negocio cambiaron en otra parte. Recarga para ver los actuales."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se usó con otros datos. Recarga e inténtalo de nuevo."],
  BUSINESS_NOT_SAVED: [409, "Guarda primero los datos de tu negocio."],
  BUSINESS_NEEDED_BY_STORE: [409, "Tu tienda está publicada y necesita el WhatsApp para recibir pedidos. Pásala a borrador para quitarlo."],
};
/** What each field accepts, for the person who writes it. */
const FIELDS: Record<string, string> = {
  businessName: "Escribe el nombre comercial, de hasta 100 caracteres.", description: "La descripción admite hasta 500 caracteres.", country: "Elige un país de la lista.",
  whatsappPhone: "Escribe un celular colombiano, o el número con + y el código del país.", whatsappMessage: "El mensaje admite hasta 500 caracteres.",
  phone: "Escribe un teléfono de al menos 7 dígitos, sin letras.", email: "Escribe un correo válido, como hola@mitienda.com.", address: "La dirección admite hasta 250 caracteres.",
  businessHours: "El horario admite hasta 500 caracteres.", mapUrl: "Pega el enlace completo, con https://", instagramUrl: "Pega el enlace completo, con https://",
  facebookUrl: "Pega el enlace completo, con https://", tiktokUrl: "Pega el enlace completo, con https://", nit: "El NIT empieza por un número y solo lleva números, puntos, espacios y guiones.",
  quotationTerms: "Las condiciones admiten hasta 4.000 caracteres.",
};

type Deps = { sign: (paths: string[]) => Promise<Map<string, string>>; upload: (bytes: Buffer, path: string, type: string, thumbnail?: Buffer) => Promise<unknown>; remove: (path: string) => Promise<unknown> };
const storage: Deps = { sign: paths => createThumbnailSignedUrls(paths), upload: uploadInventoryImage, remove: deleteProductImageFile };

/** «Mi negocio» (C-7): always the ficha of the session's account. No route receives the id of an account. */
export function makeBusinessProfileRouter(repository: BusinessProfileRepository = makeBusinessProfileRepository(), authentication = authenticate, deps = storage) {
  const router = Router();
  const view = async ({ name, saved, version, logoUrl, ...data }: BusinessData) => {
    let url: string | null = null;
    if (logoUrl) { try { url = (await deps.sign([logoUrl])).get(logoUrl) ?? null; } catch { console.error("BUSINESS_LOGO_SIGN_FAILED"); } }
    return { saved, version, profile: { businessName: name, ...data, logoUrl: url } };
  };
  const answer = async ({ result, idempotent }: { result: BusinessData; idempotent: boolean }) => ({ result: await view(result), idempotent });
  const send = (res: Response, code: string, details: Record<string, unknown> = {}) => res.status(ERRORS[code]![0]).json({ error: code, message: ERRORS[code]![1], ...details });
  const route = (work: (owner: string, req: AuthenticatedRequest) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try { return res.json({ result: await inBusiness(req, business => work(business, req)) }); }
    catch (error) {
      if (businessUnavailable(error, res)) return res;
      if (error instanceof z.ZodError) return send(res, "INVALID_BUSINESS_INPUT", { fields: Object.fromEntries(error.issues.flatMap(issue => { const field = String(issue.path[0]); return FIELDS[field] ? [[field, FIELDS[field]]] : []; })) });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (error instanceof InventoryV2Error && ERRORS[error.code]) return send(res, error.code, error.details);
      console.error("BUSINESS_UNAVAILABLE", error instanceof Error ? error.name : "UNKNOWN");
      return res.status(500).json({ error: "BUSINESS_UNAVAILABLE", message: "No se pudo completar la operación. Puedes reintentar." });
    }
  };
  router.use(authentication);
  router.get("/", route(async owner => view(await repository.get(owner))));
  router.put("/", route(async (owner, req) => answer(await repository.save(owner, saveBusinessProfileSchema.parse(req.body)))));
  router.post("/logo", uploadPhoto, validateImageContent, route(async (owner, req) => {
    const input = businessLogoSchema.parse(req.body);
    if (!req.file) throw new InventoryV2Error("LOGO_REQUIRED");
    const { buffer, mimetype } = req.file, path = `${owner}/business/${newFileId()}.${mimetype === "image/jpeg" ? "jpg" : mimetype.split("/")[1]}`;
    await deps.upload(buffer, path, mimetype, (req as PhotoRequest).thumbnail);
    // Not used by the ficha (a retry of a saved one, or a refusal): the file just uploaded is not left behind.
    const discard = async () => { try { await deps.remove(path); } catch { /* the review of orphans finds it */ } };
    try {
      const saved = await repository.setLogo(owner, input, path, createHash("sha256").update(buffer).digest("hex"));
      if (saved.idempotent) await discard();
      return await answer(saved);
    } catch (error) { if (error instanceof InventoryV2Error || (error instanceof Error && ["ACCOUNT_CLOSED", "BUSINESS_UNAVAILABLE"].includes(error.message))) await discard(); throw error; }
  }));
  router.delete("/logo", route(async (owner, req) => answer(await repository.setLogo(owner, businessLogoSchema.parse(req.body), null, null))));
  return router;
}
