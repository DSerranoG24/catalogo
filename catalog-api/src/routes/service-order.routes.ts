import { createHash, randomUUID } from "node:crypto";
import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import { PHOTO_TOO_LARGE_MESSAGE, uploadPhoto, type PhotoRequest } from "../middlewares/upload.middleware";
import { abandonSchema, addProductSchema, colleagueCostSchema, passToStockSchema, reminderSchema, returnColleagueSchema, sendColleagueSchema, stockOptionsSchema, advanceServiceOrderSchema, approveServiceOrderSchema, deliverServiceOrderSchema, estimateServiceOrderSchema, quickSaleSchema, deviceServiceOrderSchema, voidAdvanceSchema, cancelServiceOrderSchema, deleteUnlockSchema, intakeServiceOrderSchema, parseCreateServiceOrder, partOptionsSchema, priceServiceOrderSchema, rejectServiceOrderSchema, returnPartSchema, usePartSchema, quoteServiceOrderSchema, serviceNoteSchema, serviceOrderListSchema, servicePhotoSchema,
  serviceSettingsSchema, stepServiceOrderSchema, unlockServiceOrderSchema } from "../schemas/service-order.schema";
import { makeServiceOrderService, type ServiceOrderService } from "../services/service-order.service";
import { orderCode, ServiceOrderError } from "../services/service-orders";
import { WARRANTY_ERRORS } from "../services/warranties";
import { WarrantyError } from "../services/warranty.service";
import { PaymentError } from "../services/sale-payment";
import { generateServiceReportPdf } from "../services/service-receipt-pdf";
import { loadCurrentQuotationLogo } from "../services/quotation-logo";
import { ServiceSecretError } from "../services/service-secret";
import { r2FileId } from "../services/storage-path";
import { createPrivatePhotoUrls, deleteProductImageFile, uploadInventoryImage } from "../services/storage.service";
import type { AuthenticatedRequest } from "../types/auth.types";
import { detectImageMimeType } from "../utils/image-validation";
import { logServerError } from "../utils/safe-log";
import { businessUnavailable, inBusiness } from "../config/business-context";

/** Stable codes of Servicio técnico, each with its Spanish message. A more precise message of the rules (service-orders.ts) takes its place. */
export const SERVICE_ORDER_ERRORS: Record<string, [number, string]> = {
  INVALID_SERVICE_INPUT: [400, "Revisa los datos marcados."],
  INVALID_SERVICE_QUERY: [400, "Revisa los filtros de la búsqueda."],
  SERVICE_ORDER_NOT_FOUND: [404, "No encontramos esa orden de servicio."],
  CUSTOMER_NOT_FOUND: [404, "Cliente no encontrado."],
  CUSTOMER_ARCHIVED: [409, "El cliente está archivado. Elige otro o reactívalo."],
  CUSTOMER_ANONYMIZED: [409, "Este cliente fue anonimizado: ya no se puede usar en una orden."],
  MODEL_NOT_FOUND: [404, "No encontramos ese modelo. Búscalo de nuevo."],
  DEVICE_RETIRED: [409, "Ese modelo o su marca ya no están en uso. Elige otro."],
  SERVICE_VERSION_CONFLICT: [409, "La orden cambió en otra parte. Recárgala para ver cómo está antes de continuar."],
  SERVICE_TRANSITION_INVALID: [409, "La orden no puede pasar a ese estado."],
  SERVICE_ORDER_FINAL: [409, "La orden ya terminó y no cambia."],
  SERVICE_APPROVAL_DATE_INVALID: [400, "La fecha de la aprobación no puede ser futura ni anterior al día en que se recibió el equipo."],
  SERVICE_QUOTE_FIRST: [409, "El precio de la reparación se escribe al presupuestar. Antes solo se puede cambiar el diagnóstico."],
  SERVICE_PRICE_UNCHANGED: [409, "Ese ya es el precio de la orden."],
  SERVICE_PRICE_READY: [409, "La orden está lista: el precio ya no puede subir, solo bajar."],
  SERVICE_PRICE_LOCKED: [409, "La reparación no se va a cobrar: aquí solo se puede bajar el diagnóstico."],
  SERVICE_INTAKE_UNCHANGED: [409, "No hay nada que corregir: los datos son los que ya tiene la orden."],
  SERVICE_INTAKE_FIELD: [409, "Ese dato no se puede corregir en esta orden."],
  // F4-8: the estimated value.
  SERVICE_ESTIMATE_TYPE: [409, "Solo una reparación lleva valor estimado."],
  SERVICE_ESTIMATE_UNCHANGED: [409, "Ese ya es el valor estimado de la orden."],
  SERVICE_ESTIMATE_REASON: [400, "Escribe por qué cambia el valor estimado."],
  SERVICE_ESTIMATE_APPROVAL: [409, "El valor final es mayor que el estimado. Confirma que el cliente aprobó el nuevo valor antes de entregar."],
  // F4-5: the delivery and the advances. The codes without SERVICE_ are the ones of Ventas and Cartera, said for an order.
  SALE_BALANCE_DUE: [409, "Los pagos no completan lo que paga el cliente. Registra lo que falta antes de entregar."],
  PAYMENT_EXCEEDS_BALANCE: [409, "Los pagos superan lo que falta por pagar. Revisa los valores."],
  CREDIT_INSUFFICIENT: [409, "El saldo a favor disponible del cliente no alcanza."],
  CREDIT_AMOUNT_MISMATCH: [409, "El fiado no coincide con lo que falta por pagar. Revisa las cifras y vuelve a confirmar."],
  CREDIT_LIMIT_EXCEEDED: [409, "La entrega supera el cupo de fiado del cliente. Confirma para continuar."],
  CUSTOMER_REQUIRED_FOR_CREDIT: [409, "Para fiar o usar saldo a favor, la orden necesita un cliente."],
  CREDIT_NOT_ENABLED: [409, "El fiado no está disponible."],
  CREDIT_ALREADY_USED: [409, "El saldo a favor del cliente ya se usó o se devolvió."],
  SERVICE_CREDIT_DISABLED: [409, "El fiado en reparaciones está desactivado. Actívalo en Ajustes → Servicio técnico o cobra el total."],
  SERVICE_NOTHING_TO_CHARGE: [409, "Esta orden no tiene nada que cobrar: entrégala sin pagos."],
  SERVICE_WARRANTY_NOT_REPAIRED: [409, "Solo una reparación terminada lleva garantía."],
  SERVICE_ADVANCE_CUSTOMER: [409, "Un anticipo necesita un cliente. Esta orden no tiene."],
  SERVICE_ADVANCE_NOT_FOUND: [404, "No encontramos ese anticipo en la orden."],
  SERVICE_ADVANCE_VOIDED: [409, "Ese anticipo ya está anulado."],
  SERVICE_RECEIPT_BUSY: [503, "Se están preparando otros informes. Intenta de nuevo en unos segundos."],
  SERVICE_PART_NOT_FOUND: [404, "No encontramos ese repuesto."],
  SERVICE_PART_REQUIRED: [409, "Ese producto no es un repuesto. Pásalo a Repuestos para usarlo en una orden."],
  SERVICE_PART_ARCHIVED: [409, "Ese repuesto está archivado."],
  // F4-7: «Servicio rápido» in Vender, with the ticket.
  SERVICE_QUICK_DRAFT_CHANGED: [409, "El ticket cambió mientras se cobraba. Revisa el total y vuelve a cobrar."],
  SERVICE_QUICK_DRAFT_ORDER: [409, "Este ticket viene de un pedido del catálogo: cóbralo en Vender y el servicio rápido aparte."],
  SERVICE_QUICK_DRAFT_SERVICE: [409, "Este ticket tiene una línea que no es un producto del inventario. Quítala o cobra el servicio rápido aparte."],
  SALE_NOT_FOUND: [404, "No encontramos el ticket. Vuelve a armarlo."],
  SERVICE_PART_STOCK: [409, "No hay suficientes existencias de ese repuesto."],
  SERVICE_PART_LIMIT: [409, "La cantidad o el costo superan el límite permitido."],
  SERVICE_PART_READY: [409, "La orden ya está lista: no se le agregan repuestos."],
  SERVICE_PART_RETURNED: [409, "Ese repuesto ya volvió a las existencias."],
  SERVICE_PARTS_PENDING: [409, "Se usaron repuestos en esta orden. Di de cada uno si vuelve a las existencias o si quedó instalado."],
  SERVICE_PARTS_CHANGED: [409, "Los repuestos de la orden cambiaron. Recárgala y vuelve a elegir."],
  // F4-6: products of the inventory, colleague, warranties, reminders and abandoned devices.
  SERVICE_PRODUCT_NOT_FOUND: [404, "No encontramos ese producto."],
  SERVICE_PRODUCT_UNIT: [409, "Un equipo con IMEI no se agrega a una orden: véndelo en Vender, para que quede con su IMEI y su garantía."],
  SERVICE_PRODUCT_SERVICE: [409, "Un servicio no se agrega como producto: su precio va en el de la reparación."],
  SERVICE_PRODUCT_PART: [409, "Ese es un repuesto: agrégalo con «Agregar repuesto»."],
  SERVICE_PRODUCT_ARCHIVED: [409, "Ese producto está archivado."],
  SERVICE_PRODUCT_PRICE: [409, "Ese producto no tiene precio de venta. Ponle uno en Inventario, o agrégalo como incluido."],
  SERVICE_PRODUCT_PRICE_CHANGED: [409, "El precio de ese producto cambió. Revisa el nuevo y vuelve a agregarlo."],
  SERVICE_PRODUCT_REPEATED: [409, "Ese producto ya está en la orden para cobrar. Quítalo y agrégalo con la cantidad completa."],
  SERVICE_PRODUCT_RETURNED: [409, "Ese producto ya volvió a las existencias."],
  SERVICE_PRODUCT_WARRANTY: [409, "Una garantía no cobra nada: el producto solo puede ir incluido."],
  PRICE_ABOVE_LIST: [409, "El precio final no puede superar el precio del producto."],
  DISCOUNT_REASON_REQUIRED: [400, "Escribe o elige el motivo de la rebaja."],
  SERVICE_COLLEAGUE_FIRST: [409, "El equipo está donde un colega. Registra su regreso antes de continuar."],
  SERVICE_COLLEAGUE_NOT_FOUND: [409, "El equipo no está donde un colega. Recarga la orden."],
  SERVICE_COLLEAGUE_DATE: [400, "Revisa la fecha: no puede ser futura ni anterior al paso previo de la orden."],
  SERVICE_COLLEAGUE_COST_SAME: [409, "Ese ya es el valor que cobró el colega."],
  SERVICE_COLLEAGUE_REASON: [400, "Escribe por qué cambias lo que cobró el colega."],
  SERVICE_WARRANTY_ORIGIN: [409, "Solo una reparación entregada y terminada tiene garantía."],
  SERVICE_WARRANTY_OPEN: [409, "Esa reparación ya tiene una garantía abierta."],
  SERVICE_WARRANTY_CUSTOMER: [409, "La garantía es del mismo cliente de la reparación o de la venta: no se elige otro."],
  SERVICE_OUT_OF_WARRANTY: [409, "La garantía de esa reparación ya venció o no tenía. Confirma que la recibes igual y escribe el motivo."],
  SERVICE_CLAIM_DECISION: [409, "El equipo no se pudo reparar. Di qué pasa con el reclamo de garantía: cambio, rechazo o decidir después."],
  SERVICE_CLAIM_REPAIRED: [409, "El equipo quedó reparado: el reclamo se cierra solo al entregarlo."],
  SERVICE_CLAIM_NONE: [409, "Esta orden no viene de un reclamo de garantía."],
  SERVICE_REMINDER_UNAVAILABLE: [409, "Solo se recuerda un equipo que está listo y cuyo cliente tiene teléfono."],
  SERVICE_ABANDON_EARLY: [409, "Todavía no se cumplen los días para dejar el equipo como abandonado."],
  SERVICE_STOCK_STATUS: [409, "Solo un equipo abandonado pasa a inventario."],
  SERVICE_STOCK_DONE: [409, "Ese equipo ya pasó a inventario."],
  SERVICE_STOCK_UNKNOWN: [409, "Ese equipo no está entre los que vendiste. Ingrésalo como equipo usado."],
  SERVICE_STOCK_KNOWN: [409, "Ese equipo ya está en tu inventario. Elige «Volver a ingresarlo»."],
  SERVICE_STOCK_UNIT_STATUS: [409, "Ese equipo no figura como vendido en tu inventario. Revísalo en Inventario antes de pasarlo."],
  SERVICE_STOCK_IMEI: [400, "Escribe el IMEI del equipo, o pásalo por cantidad."],
  SERVICE_STOCK_KIND: [409, "Ese producto se maneja de otra forma. Elige otro o crea uno nuevo."],
  UNIT_IDENTIFIER_TAKEN: [409, "Ese IMEI o serial ya está en otro equipo de tu inventario."],
  SERVICE_NOTE_NOT_FOUND: [404, "No encontramos esa nota en la orden."],
  SERVICE_NOTE_ANNULLED: [409, "Esa nota ya está anulada. Recarga la orden para ver la que la reemplaza."],
  SERVICE_PHOTO_NOT_FOUND: [404, "No encontramos esa foto en la orden."],
  SERVICE_PHOTO_LIMIT: [409, "La orden ya tiene 8 fotos. Quita una antes de agregar otra."],
  IMAGE_REQUIRED: [400, "Elige una foto."],
  IMAGE_INVALID: [400, "La foto debe ser JPG, PNG o WebP."],
  IMAGE_TOO_LARGE: [413, PHOTO_TOO_LARGE_MESSAGE],
  IMAGE_UPLOAD_FAILED: [503, "No se pudo subir la foto. Intenta de nuevo."],
  SERVICE_SECRET_NOT_SAVED: [404, "Esta orden no tiene una contraseña guardada."],
  SERVICE_SECRET_UNAVAILABLE: [503, "Las contraseñas de los equipos no están disponibles: falta configurar su clave en el servidor, o no es la correcta. Puedes continuar sin ella."],
  SERVICE_SECRET_INVALID: [500, "No se pudo leer la contraseña guardada. Pídesela otra vez al cliente."],
  SERVICE_SETTINGS_CHANGED: [409, "Los ajustes del taller cambiaron en otra parte. Recarga para ver los actuales."],
  IDEMPOTENCY_CONFLICT: [409, "Esta operación ya se registró con otros datos. Recarga e inténtalo de nuevo."],
  SERVICE_ORDER_REFUSED: [409, "La orden no admite ese cambio. Recárgala y vuelve a intentarlo."],
};

/** Photos of customers: always in the private bucket of R2, also if STORAGE_PROVIDER says another one for the products. Tests replace them. */
export type ServicePhotoFiles = {
  upload: (buffer: Buffer, path: string, contentType: string, thumbnail?: Buffer) => Promise<unknown>; remove: (path: string) => Promise<unknown>;
  sign: (paths: string[], options?: { small?: boolean }) => Promise<Map<string, string>>;
};
const privateFiles: ServicePhotoFiles = { upload: uploadInventoryImage, remove: deleteProductImageFile, sign: createPrivatePhotoUrls };

type Detail = Awaited<ReturnType<ServiceOrderService["detail"]>>;

/** /api/service-orders and /api/service-settings (docs/service-contract.md, 17): always the orders of the session's account. */
export function makeServiceOrderRouter(service: ServiceOrderService = makeServiceOrderService(), authentication = authenticate, files: ServicePhotoFiles = privateFiles, loadLogo = loadCurrentQuotationLogo) {
  const router = Router();
  let receipts = 0;
  /** The detail for the panel: each photo with two URLs of ten minutes instead of its path. If they cannot be signed, the rest of the order is still there. */
  async function view({ photos, ...order }: Detail) {
    let large = new Map<string, string>(), small = large;
    const paths = photos.map(photo => photo.storagePath);
    if (paths.length) { try { [large, small] = await Promise.all([files.sign(paths), files.sign(paths, { small: true })]); } catch { console.error("SERVICE_PHOTO_SIGN_FAILED"); } }
    return { ...order, photos: photos.map(({ storagePath, ...photo }) => ({ ...photo, imageUrl: large.get(storagePath) ?? null, thumbnailUrl: small.get(storagePath) ?? null })) };
  }
  const answer = async <T extends { order: Detail }>({ order, ...rest }: T) => ({ ...rest, order: await view(order) });
  const send = (res: Response, code: string, details: Record<string, unknown> = {}, text?: string) => res.status(SERVICE_ORDER_ERRORS[code]![0]).json({ error: code, message: text ?? SERVICE_ORDER_ERRORS[code]![1], ...details });

  const route = (work: (owner: string, req: AuthenticatedRequest, res: Response) => Promise<unknown>, query = false) => async (req: AuthenticatedRequest, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.user) return res.sendStatus(401);
    try {
      // An id that is not one is an order that does not exist.
      if (req.params.id !== undefined && !z.uuid().safeParse(req.params.id).success) return send(res, "SERVICE_ORDER_NOT_FOUND");
      if (req.params.photoId !== undefined && !z.uuid().safeParse(req.params.photoId).success) return send(res, "SERVICE_PHOTO_NOT_FOUND");
      if (req.params.entryId !== undefined && !z.uuid().safeParse(req.params.entryId).success) return send(res, "SERVICE_ADVANCE_NOT_FOUND");
      if (req.params.costId !== undefined && !z.uuid().safeParse(req.params.costId).success) return send(res, "SERVICE_PART_NOT_FOUND");
      const result = await inBusiness(req, business => work(business, req, res));
      // A file (the receipt) has its own answer.
      return res.headersSent ? undefined : res.json({ result });
    } catch (error) {
      if (businessUnavailable(error, res)) return res;
      // Only the names of the fields, never what was written in them.
      if (error instanceof z.ZodError) return query ? send(res, "INVALID_SERVICE_QUERY") : send(res, "INVALID_SERVICE_INPUT", { fields: [...new Set(error.issues.map(issue => issue.path.filter(key => typeof key === "string").join(".")).filter(Boolean))] });
      if (error instanceof Error && error.message === "ACCOUNT_CLOSED") return res.status(401).json({ error: "AUTH_REQUIRED", message: "Tu sesión ya no está disponible." });
      if (error instanceof ServiceSecretError) return send(res, error.code);
      // F4-6: the claim of a product sold, with the messages of Ventas.
      if (error instanceof WarrantyError && WARRANTY_ERRORS[error.code]) return res.status(WARRANTY_ERRORS[error.code]![0]).json({ error: error.code, message: WARRANTY_ERRORS[error.code]![1], ...error.details });
      if (error instanceof ServiceOrderError && SERVICE_ORDER_ERRORS[error.code]) return send(res, error.code, error.details, error.text);
      // F4-5: the rules of the money (sale-payment.ts) are plain errors with their code; some carry figures.
      if (error instanceof Error && !error.message.startsWith("SERVICE_") && Object.hasOwn(SERVICE_ORDER_ERRORS, error.message)) return send(res, error.message, error instanceof PaymentError && error.details ? error.details : {});
      // A rule of the database that the ones above did not foresee: the owner reads a clear answer, and the log keeps the class and the code.
      const errorId = logServerError("service_order_error", error, req);
      if (error instanceof Error && /\bSERVICE_(ORDER|SETTINGS|ADVANCE|COST|ESTIMATE)_[A-Z]|\bCUSTOMER_CREDIT_[A-Z]|\bservice_\w+_check\b/.test(error.message)) return send(res, "SERVICE_ORDER_REFUSED", { errorId });
      return res.status(500).json({ error: "SERVICE_UNAVAILABLE", message: "No se pudo completar la operación. Puedes reintentar.", errorId });
    }
  };
  const id = (req: AuthenticatedRequest) => String(req.params.id);

  router.get("/service-settings", authentication, route(owner => service.getSettings(owner)));
  router.put("/service-settings", authentication, route((owner, req) => service.saveSettings(owner, serviceSettingsSchema.parse(req.body))));

  router.get("/service-orders", authentication, route((owner, req) => service.list(owner, serviceOrderListSchema.parse(req.query)), true));
  router.get("/service-orders/summary", authentication, route(owner => service.summary(owner)));
  router.post("/service-orders", authentication, route(async (owner, req) => answer(await service.create(owner, parseCreateServiceOrder(req.body)))));
  router.get("/service-orders/:id", authentication, route(async (owner, req) => ({ order: await view(await service.detail(owner, id(req))) })));

  /** F4-8: «Orden de servicio», the only document of an order, as it is now. Only with the session of the account: there is no public link, it has data of the customer. */
  const report = route(async (owner, req, res) => {
    if (receipts >= 2) { res.set("Retry-After", "5"); throw new ServiceOrderError("SERVICE_RECEIPT_BUSY"); }
    receipts++;
    try {
      const { report: data, logo } = await service.reportData(owner, id(req)), bytes = await generateServiceReportPdf(data, await loadLogo(logo));
      res.set({ "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="orden-${orderCode(data.number)}.pdf"` }).type("application/pdf").send(bytes);
    } finally { receipts--; }
  });
  router.get("/service-orders/:id/report", authentication, report);
  // The receipts of F4-4 and F4-5, for a panel that was open before F4-8: they are the same document.
  router.get("/service-orders/:id/receipt", authentication, report);
  router.get("/service-orders/:id/delivery-receipt", authentication, report);

  const steps = { diagnose: service.diagnose, start: service.start, "not-repairable": service.notRepairable, ready: service.ready };
  for (const [path, work] of Object.entries(steps)) router.post(`/service-orders/:id/${path}`, authentication, route(async (owner, req) => answer(await work(owner, id(req), stepServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/quote", authentication, route(async (owner, req) => answer(await service.quote(owner, id(req), quoteServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/approve", authentication, route(async (owner, req) => answer(await service.approve(owner, id(req), approveServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/reject", authentication, route(async (owner, req) => answer(await service.reject(owner, id(req), rejectServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/cancel", authentication, route(async (owner, req) => answer(await service.cancel(owner, id(req), cancelServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/price", authentication, route(async (owner, req) => answer(await service.changePrice(owner, id(req), priceServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/estimate", authentication, route(async (owner, req) => answer(await service.setEstimate(owner, id(req), estimateServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/intake", authentication, route(async (owner, req) => answer(await service.editIntake(owner, id(req), intakeServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/quick-sale", authentication, route(async (owner, req) => answer(await service.quickSale(owner, quickSaleSchema.parse(req.body)))));
  router.post("/service-orders/:id/deliver", authentication, route(async (owner, req) => answer(await service.deliver(owner, id(req), deliverServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/device", authentication, route(async (owner, req) => answer(await service.correctDevice(owner, id(req), deviceServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/advances", authentication, route(async (owner, req) => answer(await service.addAdvance(owner, id(req), advanceServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/advances/:entryId/void", authentication, route(async (owner, req) => answer(await service.voidAdvance(owner, id(req), String(req.params.entryId), voidAdvanceSchema.parse(req.body)))));
  router.post("/service-orders/:id/notes", authentication, route(async (owner, req) => answer(await service.addNote(owner, id(req), serviceNoteSchema.parse(req.body)))));

  // F4-3: spare parts.
  router.get("/service-orders/:id/part-options", authentication, route((owner, req) => service.partOptions(owner, id(req), partOptionsSchema.parse(req.query).q), true));
  router.post("/service-orders/:id/parts", authentication, route(async (owner, req) => answer(await service.usePart(owner, id(req), usePartSchema.parse(req.body)))));
  router.post("/service-orders/:id/parts/:costId/return", authentication, route(async (owner, req) => answer(await service.returnPart(owner, id(req), String(req.params.costId), returnPartSchema.parse(req.body)))));

  // F4-6: products of the inventory, colleague, reminders and abandoned devices. A warranty is received as any other order (POST /service-orders).
  router.get("/service-orders/:id/product-options", authentication, route((owner, req) => service.productOptions(owner, id(req), partOptionsSchema.parse(req.query).q), true));
  router.post("/service-orders/:id/products", authentication, route(async (owner, req) => answer(await service.addProduct(owner, id(req), addProductSchema.parse(req.body)))));
  router.post("/service-orders/:id/products/:costId/return", authentication, route(async (owner, req) => answer(await service.returnProduct(owner, id(req), String(req.params.costId), returnPartSchema.parse(req.body)))));
  router.post("/service-orders/:id/colleague", authentication, route(async (owner, req) => answer(await service.sendColleague(owner, id(req), sendColleagueSchema.parse(req.body)))));
  router.post("/service-orders/:id/colleague/return", authentication, route(async (owner, req) => answer(await service.returnColleague(owner, id(req), returnColleagueSchema.parse(req.body)))));
  router.post("/service-orders/:id/colleague/:costId/cost", authentication, route(async (owner, req) => answer(await service.colleagueCost(owner, id(req), String(req.params.costId), colleagueCostSchema.parse(req.body)))));
  router.post("/service-orders/:id/reminders", authentication, route(async (owner, req) => answer(await service.remind(owner, id(req), reminderSchema.parse(req.body)))));
  router.post("/service-orders/:id/abandon", authentication, route(async (owner, req) => answer(await service.abandon(owner, id(req), abandonSchema.parse(req.body)))));
  router.get("/service-orders/:id/stock-options", authentication, route((owner, req) => service.stockOptions(owner, id(req), stockOptionsSchema.parse(req.query)), true));
  router.post("/service-orders/:id/stock", authentication, route(async (owner, req) => answer(await service.toStock(owner, id(req), passToStockSchema.parse(req.body)))));

  router.put("/service-orders/:id/unlock", authentication, route(async (owner, req) => answer(await service.saveUnlock(owner, id(req), unlockServiceOrderSchema.parse(req.body)))));
  router.post("/service-orders/:id/unlock/delete", authentication, route(async (owner, req) => answer(await service.deleteUnlock(owner, id(req), deleteUnlockSchema.parse(req.body)))));
  // POST: it writes who read it and when, and no cache nor history of the browser keeps it.
  router.post("/service-orders/:id/unlock/view", authentication, route(async (owner, req) => ({ unlock: await service.viewUnlock(owner, id(req)) })));

  // A multer error (type, number of files) answers in Spanish here, not in the general handler.
  const photo = (req: AuthenticatedRequest, res: Response, next: NextFunction) => uploadPhoto(req, res, error => {
    if (!error) return next();
    res.set("Cache-Control", "private, no-store");
    return send(res, "IMAGE_INVALID");
  });
  router.post("/service-orders/:id/photos", authentication, photo, route(async (owner, req) => {
    const input = servicePhotoSchema.parse(req.body ?? {}), file = req.file;
    if (!file) throw new ServiceOrderError("IMAGE_REQUIRED");
    if (detectImageMimeType(file.buffer) !== file.mimetype) throw new ServiceOrderError("IMAGE_INVALID");
    await service.photoAllowed(owner, id(req), input.operationId);
    // Only ids in the path. The name says it is in R2, so without R2 the upload fails instead of going to another bucket.
    const storagePath = `${owner}/service/${id(req)}/${r2FileId(randomUUID())}.${file.mimetype.split("/")[1]}`;
    try { await files.upload(file.buffer, storagePath, file.mimetype, (req as PhotoRequest).thumbnail); } catch { throw new ServiceOrderError("IMAGE_UPLOAD_FAILED"); }
    const discard = async () => { try { await files.remove(storagePath); } catch { /* the review of orphans finds it */ } };
    let saved: Awaited<ReturnType<ServiceOrderService["addPhoto"]>>;
    try { saved = await service.addPhoto(owner, id(req), { ...input, fileHash: createHash("sha256").update(file.buffer).digest("hex") }, storagePath); }
    catch (error) { if (error instanceof ServiceOrderError || (error instanceof Error && ["ACCOUNT_CLOSED", "BUSINESS_UNAVAILABLE"].includes(error.message))) await discard(); throw error; }
    if (saved.idempotent) await discard();
    return answer(saved);
  }));
  router.post("/service-orders/:id/photos/:photoId/delete", authentication, route(async (owner, req) => answer(await service.deletePhoto(owner, id(req), String(req.params.photoId), servicePhotoSchema.parse(req.body)))));
  return router;
}
