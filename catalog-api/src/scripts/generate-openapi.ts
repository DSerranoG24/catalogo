import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { registerSchema, loginSchema } from "../schemas/auth.schema";
import { updateCatalogSchema } from "../schemas/catalog.schema";
import { deleteCatalogPermanentlySchema, deleteOrphansSchema } from "../schemas/catalog-deletion.schema";
import { saveBusinessProfileSchema } from "../schemas/business-profile.schema";
import { saveBrandSchema } from "../schemas/store-brand.schema";
import { createStoreSchema, storeCategoriesSchema, storeFeaturedSchema, storePublicationSchema } from "../schemas/owner-store.schema";
import { createPublicOrderSchema, storeQuoteSchema, updateOrderSchema } from "../schemas/order.schema";
import { createCustomerSchema, updateCustomerSchema, customerListSchema } from "../schemas/customer.schema";
import { createSaleSchema, updateDraftSaleSchema, convertOrderToSaleSchema, confirmSaleSchema, deliverSaleSchema, cancelSaleSchema, returnSaleSchema, salePaymentsSchema,
  voidSalePaymentSchema, saleCustomerLinkSchema, saleRefundSchema, creditRefundSchema, creditRefundVoidSchema } from "../schemas/sales.schema";
import { accountClosureSchema } from "../schemas/account-closure.schema";
import { orderCustomerPreviewSchema, confirmOrderCustomerSchema, orderCustomerMatchesSchema } from "../schemas/order-customer.schema";
import { customerSalesQuerySchema } from "../schemas/customer-sales.schema";
import { dashboardQuerySchema } from "../services/dashboard-summary";
import { expenseOverviewSchema } from "../repositories/expense-overview.repository";
import { cancelScheduledSchema, createRecurringSchema, createScheduledSchema, payScheduledSchema, recurringListSchema, recurringStateSchema, scheduledListSchema,
  updateRecurringSchema, updateScheduledSchema } from "../schemas/scheduled-expense.schema";
import { createDeviceBrandSchema, createDeviceModelSchema, addBrandAliasSchema, addDeviceAliasSchema,
  addCompatibilitySchema, updateCompatibilitySchema, deviceListSchema, modelListSchema, compatibilityPageSchema } from "../schemas/compatibility.schema";
import { quickSaleSchema, advanceServiceOrderSchema, approveServiceOrderSchema, cancelServiceOrderSchema, createQuickOrderSchema, createRepairOrderSchema, deleteUnlockSchema, deliverServiceOrderSchema, estimateServiceOrderSchema, deviceServiceOrderSchema, voidAdvanceSchema, intakeServiceOrderSchema, priceServiceOrderSchema, quoteServiceOrderSchema, serviceNoteSchema, serviceOrderListSchema,
  partOptionsSchema, rejectServiceOrderSchema, returnPartSchema, servicePhotoSchema, serviceSettingsSchema, stepServiceOrderSchema, usePartSchema, unlockServiceOrderSchema,
  abandonSchema, addProductSchema, colleagueCostSchema, createWarrantyOrderSchema, passToStockSchema, reminderSchema, returnColleagueSchema, sendColleagueSchema, stockOptionsSchema } from "../schemas/service-order.schema";

const schemas = {
  Register: registerSchema,
  Login: loginSchema,
  GoogleLogin: z.object({ idToken: z.string().min(1).max(10_000) }),
  UpdateCatalog: updateCatalogSchema,
  DeleteCatalogPermanently: deleteCatalogPermanentlySchema,
  DeleteStorageOrphans: deleteOrphansSchema,
  SaveBusinessProfile: saveBusinessProfileSchema,
  CreateStore: createStoreSchema,
  StorePublication: storePublicationSchema,
  StoreFeatured: storeFeaturedSchema,
  StoreCategories: storeCategoriesSchema,
  StoreBrand: saveBrandSchema,
  CreatePublicOrder: createPublicOrderSchema,
  StoreQuote: storeQuoteSchema,
  UpdateOrder: updateOrderSchema,
  CreateCustomer: createCustomerSchema,
  UpdateCustomer: updateCustomerSchema,
  CustomerListQuery: customerListSchema,
  CustomerSalesQuery: customerSalesQuerySchema,
  CreateDeviceBrand: createDeviceBrandSchema,
  CreateDeviceModel: createDeviceModelSchema,
  AddBrandAlias: addBrandAliasSchema,
  AddModelAlias: addDeviceAliasSchema,
  AddItemCompatibility: addCompatibilitySchema,
  UpdateItemCompatibility: updateCompatibilitySchema,
  DeviceBrandQuery: deviceListSchema,
  DeviceModelQuery: modelListSchema,
  ItemCompatibilityQuery: compatibilityPageSchema,
  CreateSale: createSaleSchema,
  UpdateDraftSale: updateDraftSaleSchema,
  ConvertOrderToSale: convertOrderToSaleSchema,
  ConfirmSale: confirmSaleSchema,
  DeliverSale: deliverSaleSchema,
  CancelSale: cancelSaleSchema,
  ReturnSale: returnSaleSchema,
  SalePayments: salePaymentsSchema,
  VoidSalePayment: voidSalePaymentSchema,
  SaleCustomerLink: saleCustomerLinkSchema,
  SaleRefund: saleRefundSchema,
  CreditRefund: creditRefundSchema,
  CreditRefundVoid: creditRefundVoidSchema,
  AccountClosure: accountClosureSchema,
  OrderCustomerPreview: orderCustomerPreviewSchema,
  ConfirmOrderCustomer: confirmOrderCustomerSchema,
  OrderCustomerMatches: orderCustomerMatchesSchema,
  DashboardSummaryQuery: dashboardQuerySchema,
  ExpenseOverviewQuery: expenseOverviewSchema,
  ScheduledListQuery: scheduledListSchema,
  CreateScheduledPayment: createScheduledSchema,
  UpdateScheduledPayment: updateScheduledSchema,
  PayScheduledPayment: payScheduledSchema,
  CancelScheduledPayment: cancelScheduledSchema,
  RecurringListQuery: recurringListSchema,
  CreateRecurringExpense: createRecurringSchema,
  UpdateRecurringExpense: updateRecurringSchema,
  RecurringExpenseState: recurringStateSchema,
  CreateRepairOrder: createRepairOrderSchema,
  CreateQuickOrder: createQuickOrderSchema,
  ServiceOrderListQuery: serviceOrderListSchema,
  ServiceOrderStep: stepServiceOrderSchema,
  QuoteServiceOrder: quoteServiceOrderSchema,
  ApproveServiceOrder: approveServiceOrderSchema,
  CancelServiceOrder: cancelServiceOrderSchema,
  RejectServiceOrder: rejectServiceOrderSchema,
  UseServicePart: usePartSchema,
  ReturnServicePart: returnPartSchema,
  ServicePartOptionsQuery: partOptionsSchema,
  PriceServiceOrder: priceServiceOrderSchema,
  UnlockServiceOrder: unlockServiceOrderSchema,
  DeleteServiceOrderUnlock: deleteUnlockSchema,
  CorrectServiceOrderIntake: intakeServiceOrderSchema,
  ServiceNote: serviceNoteSchema,
  ServicePhotoOperation: servicePhotoSchema,
  ServiceSettings: serviceSettingsSchema,
  DeliverServiceOrder: deliverServiceOrderSchema,
  EstimateServiceOrder: estimateServiceOrderSchema,
  QuickServiceSale: quickSaleSchema,
  CreateWarrantyOrder: createWarrantyOrderSchema,
  AddServiceProduct: addProductSchema,
  SendServiceOrderToColleague: sendColleagueSchema,
  ReturnServiceOrderFromColleague: returnColleagueSchema,
  ServiceColleagueCost: colleagueCostSchema,
  ServiceOrderReminder: reminderSchema,
  AbandonServiceOrder: abandonSchema,
  PassServiceOrderToStock: passToStockSchema,
  ServiceStockOptionsQuery: stockOptionsSchema,
  CorrectServiceOrderDevice: deviceServiceOrderSchema,
  ServiceOrderAdvance: advanceServiceOrderSchema,
  VoidServiceOrderAdvance: voidAdvanceSchema,
} satisfies Record<string, z.ZodType>;

const ref = (name: keyof typeof schemas) => ({ $ref: `#/components/schemas/${name}` });
const PAYMENT_ERRORS = "Pagos: método CASH, NEQUI, DAVIPLATA, BANK_TRANSFER, CARD u OTHER (con nota); cashReceived solo en CASH, informativo (el cambio se muestra, no se guarda). Importes COP enteros como cadenas.";
const entryParameter = { name: "entryId", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const moneyResponses = { "200": { description: "{result:{result,idempotent}}; result es la venta con payments (o el saldo del cliente)" }, "400": { description: "INVALID_PAYMENT_INPUT" }, "401": { description: "Sesión requerida" },
  "404": { description: "NOT_FOUND, PAYMENT_NOT_FOUND, CREDIT_ENTRY_NOT_FOUND o CUSTOMER_NOT_FOUND" },
  "409": { description: "VERSION_CONFLICT, IDEMPOTENCY_CONFLICT, INVALID_PAYMENT_STATE, INVALID_TRANSITION, LEGACY_SALE_PAYMENTS_UNSUPPORTED, PAYMENT_EXCEEDS_BALANCE, CUSTOMER_REQUIRED_FOR_CREDIT, CREDIT_INSUFFICIENT, CREDIT_ALREADY_USED, PAYMENT_ALREADY_REFUNDED, PAYMENT_ALREADY_VOIDED, PAYMENT_NOT_VOIDABLE, REFUND_EXCEEDS_DUE, REFUND_REQUIRES_NO_CUSTOMER, CUSTOMER_CHANGE_BLOCKED" } };
const jsonBody = (name: keyof typeof schemas) => ({
  required: true,
  content: { "application/json": { schema: ref(name) } },
});
const response = { description: "Respuesta de la API" };
const secured = [{ bearerAuth: [] }];
const operation = (summary: string, options: Record<string, unknown> = {}) => ({
  summary,
  responses: { "200": response, "400": { description: "Solicitud inválida" } },
  ...options,
});

const serviceResponses = { "200": { description: "{result:{order,idempotent}}; order es la orden completa" }, "400": { description: "INVALID_SERVICE_INPUT, con fields" }, "401": { description: "Sesión requerida" },
  "404": { description: "SERVICE_ORDER_NOT_FOUND, CUSTOMER_NOT_FOUND, MODEL_NOT_FOUND, SERVICE_NOTE_NOT_FOUND o SERVICE_PHOTO_NOT_FOUND" },
  "409": { description: "SERVICE_VERSION_CONFLICT (con version y status), SERVICE_TRANSITION_INVALID, SERVICE_ORDER_FINAL, SERVICE_PRICE_*, SERVICE_PHOTO_LIMIT, SERVICE_NOTE_ANNULLED, CUSTOMER_ARCHIVED, CUSTOMER_ANONYMIZED, DEVICE_RETIRED o IDEMPOTENCY_CONFLICT" },
  "503": { description: "SERVICE_SECRET_UNAVAILABLE" } };

const servicePartResponses = { ...serviceResponses, "404": { description: "SERVICE_ORDER_NOT_FOUND o SERVICE_PART_NOT_FOUND" },
  "409": { description: "SERVICE_PART_STOCK (con available), SERVICE_PART_REQUIRED, SERVICE_PART_ARCHIVED, SERVICE_PART_READY, SERVICE_PART_LIMIT, SERVICE_PART_RETURNED, SERVICE_VERSION_CONFLICT, SERVICE_ORDER_FINAL o IDEMPOTENCY_CONFLICT" } };

const reportResponses = { "200": { description: "El PDF, como adjunto orden-OS-0001.pdf", content: { "application/pdf": { schema: { type: "string", format: "binary" } } } }, "401": { description: "Sesión requerida" }, "404": { description: "SERVICE_ORDER_NOT_FOUND" }, "503": { description: "SERVICE_RECEIPT_BUSY" } };

const serviceCostParameter = { name: "costId", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const serviceProductResponses = { ...serviceResponses, "404": { description: "SERVICE_ORDER_NOT_FOUND o SERVICE_PRODUCT_NOT_FOUND" },
  "409": { description: "SERVICE_PART_STOCK (con available), SERVICE_PRODUCT_UNIT, SERVICE_PRODUCT_SERVICE, SERVICE_PRODUCT_PART, SERVICE_PRODUCT_ARCHIVED, SERVICE_PRODUCT_PRICE, SERVICE_PRODUCT_PRICE_CHANGED (con currentPrice), SERVICE_PRODUCT_REPEATED, SERVICE_PRODUCT_WARRANTY, SERVICE_PRODUCT_RETURNED, SERVICE_VERSION_CONFLICT, SERVICE_ORDER_FINAL o IDEMPOTENCY_CONFLICT" } };

const paths = {
  "/api/service-settings": {
    get: operation("Leer los ajustes del taller", { security: secured, description: "{result:{printedTerms,reminderDays,abandonDays,version,unlockAvailable,estimates}}. Sin guardar nunca: 15 y 90 días, versión 1. unlockAvailable dice si el servidor puede cifrar contraseñas.", responses: { "200": response, "401": { description: "Sesión requerida" } } }),
    put: operation("Guardar los ajustes del taller", { security: secured, requestBody: jsonBody("ServiceSettings"), description: "Valen para las órdenes que se reciban desde entonces.", responses: { "200": response, "400": { description: "INVALID_SERVICE_INPUT, con fields" }, "409": { description: "SERVICE_SETTINGS_CHANGED o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/service-orders": {
    get: operation("Listar y buscar órdenes de servicio", { security: secured, parameters: ["q", "status", "group", "type", "page"].map(name => ({ name, in: "query", required: false, schema: { type: "string" } })),
      description: "Páginas de 25 (ServiceOrderListQuery). q busca por número, cliente, teléfono, marca, modelo, IMEI o serial; status y group no van juntos. {result:{orders,page,hasMore}}. customerPays es lo que paga el cliente según el estado actual, calculado en el servidor: null antes del presupuesto y en una cancelada. Nunca incluye la contraseña.", responses: { "200": response, "400": { description: "INVALID_SERVICE_QUERY" } } }),
    post: operation("Recibir un equipo o anotar un servicio rápido", { security: secured, requestBody: { required: true, content: { "application/json": { schema: { oneOf: [ref("CreateRepairOrder"), ref("CreateQuickOrder"), ref("CreateWarrantyOrder")] } } } },
      description: "REPAIR exige un cliente (customerId o customer, no los dos), un modelo (modelId, o brandName y modelName: se reutilizan si existen y se crean con la orden si no) y la falla. QUICK, la descripción y el precio. F4-6: WARRANTY, la falla y de dónde viene: originOrderId (una reparación entregada; fuera de plazo, confirmOutOfWarranty y outOfWarrantyReason, o 409 SERVICE_OUT_OF_WARRANTY con endsOn) o claimId (un reclamo abierto de una venta, que pasa a IN_SERVICE con su unidad); no cobra nada. El número (OS-0001) lo pone el servidor. {result:{order,idempotent,warnings}}; warnings: CUSTOMER_PHONE_MATCH, IMEI_CHECK_DIGIT.", responses: serviceResponses }),
  },
  "/api/service-orders/summary": { get: operation("Contadores de órdenes por grupo de estados", { security: secured, description: "{result:{open,inWorkshop,atColleague,toDiagnose,waitingApproval,inRepair,ready,toRemind,toAbandon,delivered,abandoned,cancelled,monthProfit}}. monthProfit (F4-5) {charged,returned,costs,unchargedCosts,profit,withoutCost}: lo cobrado desde el día 1 (Bogotá) menos lo devuelto y los costos internos, también los de órdenes sin cobro. open = inWorkshop + waitingApproval + ready. inWorkshop incluye atColleague; ready incluye las que se devuelven sin reparar y las de toAbandon (listas que cumplieron los días de abandono de su orden). toRemind (F4-6): listas a las que toca recordar.", responses: { "200": response, "401": { description: "Sesión requerida" } } }) },
  "/api/service-orders/{id}": { get: operation("Leer una orden con su historial, bitácora y fotos", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "F4-6: charges {service,products,total}, products, colleague, origin, claim, outOfWarranty, outOfWarrantyReason, followUps, waiting {daysReady,daysLeft,abandonOn,lastReminderAt,toRemind} y stock; costs suma products y colleague. F4-4: receipt {businessName,businessAddress,terms}, la copia del día en que se recibió. F4-3: parts ({id,itemId,name,sku,quantity,unitCost,amount,status USED o RETURNED,usedAt,returnedAt,returnReason}), costs {parts,total,withoutCost} y provisionalProfit (customerPays menos costs.total; null mientras customerPays lo sea). Las fotos llevan URL firmadas de 10 minutos. customerPays es lo que paga el cliente según el estado actual (null antes del presupuesto y en una cancelada). hasUnlockCode dice si hay contraseña, nunca cuál.", responses: { "200": response, "404": { description: "SERVICE_ORDER_NOT_FOUND" } } }) },
  "/api/service-orders/{id}/diagnose": { post: operation("Empezar el diagnóstico", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderStep"), description: "RECEIVED -> DIAGNOSING.", responses: serviceResponses }) },
  "/api/service-orders/{id}/quote": { post: operation("Presupuestar", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("QuoteServiceOrder"), description: "DIAGNOSING -> QUOTED, con el precio único de la reparación y, si cambia, el diagnóstico.", responses: serviceResponses }) },
  "/api/service-orders/{id}/approve": { post: operation("Registrar la aprobación del cliente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ApproveServiceOrder"), description: "QUOTED -> APPROVED. approvedAt es opcional (ahora), no puede ser futura ni anterior al día en que se recibió.", responses: serviceResponses }) },
  "/api/service-orders/{id}/reject": { post: operation("Registrar el rechazo del cliente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("RejectServiceOrder"), description: "QUOTED -> REJECTED. Solo se cobrará el diagnóstico. F4-3: con repuestos usados exige parts, uno por uno: RETURN (vuelve a las existencias) o INSTALLED (queda como costo). Sin todas las respuestas, 409 SERVICE_PARTS_PENDING con la lista en parts y sin cambiar nada.", responses: serviceResponses }) },
  "/api/service-orders/{id}/start": { post: operation("Empezar la reparación", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderStep"), description: "APPROVED -> IN_REPAIR.", responses: serviceResponses }) },
  "/api/service-orders/{id}/not-repairable": { post: operation("Marcar como no reparable", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderStep"), description: "Cualquier estado antes de READY -> NOT_REPAIRABLE. Solo se cobrará el diagnóstico.", responses: serviceResponses }) },
  "/api/service-orders/{id}/ready": { post: operation("Marcar como lista para entregar", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderStep"), description: "-> READY. El servidor calcula y guarda el total.", responses: serviceResponses }) },
  "/api/service-orders/{id}/cancel": { post: operation("Cancelar con motivo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CancelServiceOrder"), description: "Cualquier estado abierto -> CANCELLED. Borra la contraseña guardada. F4-3: con repuestos usados exige parts, como al rechazar.", responses: serviceResponses }) },
  "/api/service-orders/{id}/price": { post: operation("Cambiar el precio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("PriceServiceOrder"), description: "Después de aprobado: bajar no pide aprobación y queda en el historial; subir vuelve a QUOTED. En READY solo baja (SERVICE_PRICE_READY).", responses: serviceResponses }) },
  "/api/service-orders/quick-sale": { post: operation("Servicio rápido de Vender (F4-7)", { security: secured, requestBody: jsonBody("QuickServiceSale"),
    description: "Crea una orden QUICK y la entrega y cobra en la misma operación idempotente, con el cobro de F4-5. Con draft {saleId, expectedVersion}, el borrador del ticket de Vender se vuelve la venta de la orden: cada línea pasa a ser un producto «Cobrar» de la orden con su precio y su rebaja, y la venta queda con la línea del servicio y las de los productos. El borrador debe seguir en DRAFT, con esa versión y sin otro cliente (SERVICE_QUICK_DRAFT_CHANGED); no puede venir de un pedido (SERVICE_QUICK_DRAFT_ORDER) ni tener líneas de servicio de Inventario (SERVICE_QUICK_DRAFT_SERVICE) o celulares con IMEI (SERVICE_PRODUCT_UNIT). El fiado sigue allowCredit de los ajustes. {result:{order,saleId,warnings,idempotent}}.",
    responses: { ...serviceResponses, "404": { description: "SALE_NOT_FOUND" }, "409": { description: "SERVICE_QUICK_DRAFT_CHANGED, SERVICE_QUICK_DRAFT_ORDER, SERVICE_QUICK_DRAFT_SERVICE, SERVICE_PRODUCT_UNIT, SERVICE_PRODUCT_PRICE_CHANGED, SALE_BALANCE_DUE, PAYMENT_EXCEEDS_BALANCE, CREDIT_INSUFFICIENT, CREDIT_AMOUNT_MISMATCH, CREDIT_LIMIT_EXCEEDED, CUSTOMER_REQUIRED_FOR_CREDIT, SERVICE_CREDIT_DISABLED o IDEMPOTENCY_CONFLICT" } } }) },
  "/api/service-orders/{id}/deliver": { post: operation("Entregar y cobrar (F4-5)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("DeliverServiceOrder"),
    description: "READY -> DELIVERED, y RECEIVED -> DELIVERED en un servicio rápido. El total lo calcula el servidor; con total mayor que 0 nace una venta entregada con una línea sin artículo y, desde F4-6, una por cada producto por cobrar. claim (F4-6) dice qué pasa con el reclamo de un producto que no se pudo reparar: EXCHANGE, REJECT o LATER; sin él, 409 SERVICE_CLAIM_DECISION. Primero se aplican los anticipos de la orden, después los pagos y customerCreditAmount. creditAmount, el saldo exacto que queda fiado, exige cliente y allowCredit en los ajustes. Con total 0 no hay venta ni pagos. Borra la contraseña. F4-8: pickupName es quién recoge; si el total es mayor que el último valor estimado, 409 SERVICE_ESTIMATE_APPROVAL con {estimate,total} hasta que llegue confirmFinalValue. {result:{order,saleId,idempotent}}.",
    responses: { ...serviceResponses, "409": { description: "SERVICE_VERSION_CONFLICT, SERVICE_TRANSITION_INVALID, SALE_BALANCE_DUE, PAYMENT_EXCEEDS_BALANCE, CREDIT_INSUFFICIENT, CREDIT_AMOUNT_MISMATCH, CREDIT_LIMIT_EXCEEDED (confirmCreditLimit), CUSTOMER_REQUIRED_FOR_CREDIT, SERVICE_CREDIT_DISABLED, SERVICE_NOTHING_TO_CHARGE, SERVICE_WARRANTY_NOT_REPAIRED o SERVICE_ESTIMATE_APPROVAL" } } }) },
  "/api/service-orders/{id}/report": { get: operation("Descargar el informe de la orden (PDF, F4-8)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }],
    description: "«Orden de servicio OS-0001», el único documento de la orden: recepción, trabajo realizado y entrega, con lo que haya al pedirlo; lo que no ha ocurrido dice «Pendiente». Solo con sesión: no hay enlace público. Usa la copia de los datos del negocio y de las condiciones que guardó la orden, y el logo actual. Nunca incluye la contraseña, las notas internas, los costos, el colega ni el motivo de un cambio.", responses: reportResponses }) },
  "/api/service-orders/{id}/estimate": { post: operation("Registrar o cambiar el valor estimado (F4-8)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("EstimateServiceOrder"),
    description: "Solo una reparación abierta. amount mayor que 0 y note opcional, que sale en el informe. Cambiarlo exige reason. Cada valor queda en estimates con su autor y no se edita. No cambia el estado, el presupuesto ni lo que se cobra. {result:{order,estimateId,idempotent}}. 400 SERVICE_ESTIMATE_REASON; 409 SERVICE_ESTIMATE_TYPE, SERVICE_ESTIMATE_UNCHANGED y SERVICE_ORDER_FINAL.", responses: serviceResponses }) },
  "/api/service-orders/{id}/delivery-receipt": { get: operation("El mismo informe, para el panel anterior a F4-8", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "Igual que /report. Se retira cuando ya no quede ningún panel anterior.", responses: reportResponses }) },
  "/api/service-orders/{id}/device": { post: operation("Corregir la marca y el modelo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CorrectServiceOrderDevice"), description: "modelId, o brandName y modelName. Orden abierta con equipo. Deja el evento DEVICE_CORRECTED con los valores de antes y de después.", responses: serviceResponses }) },
  "/api/service-orders/{id}/advances": { post: operation("Recibir un anticipo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderAdvance"), description: "Saldo a favor del cliente reservado para la orden mientras esté abierta; al entregar se aplica solo y lo que sobra queda libre. {result:{order,entryId,idempotent}}. 409: SERVICE_ADVANCE_CUSTOMER.", responses: serviceResponses }) },
  "/api/service-orders/{id}/advances/{entryId}/void": { post: operation("Anular un anticipo mal escrito", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "entryId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody("VoidServiceOrderAdvance"),
    description: "Movimiento contrario con su motivo, una sola vez y con la orden abierta. 404 SERVICE_ADVANCE_NOT_FOUND, 409 SERVICE_ADVANCE_VOIDED.", responses: serviceResponses }) },
  "/api/service-orders/{id}/receipt": { get: operation("El mismo informe, para el panel anterior a F4-8", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "Igual que /report. Se retira cuando ya no quede ningún panel anterior.", responses: reportResponses }) },
  "/api/service-orders/{id}/part-options": { get: operation("Repuestos para elegir en una orden", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "q", in: "query", schema: { type: "string", maxLength: 160 } }],
    description: "Sin q, los que sirven para el equipo de la orden (por nombre o por «También sirve para»); con q, todos los que coinciden. Primero los que sirven y los que tienen existencias. Máximo 30. {result:{parts:[{itemId,productId,name,sku,stock,unitCost,fitsDevice: COMPATIBLE, NAME o null,compatibleModels}],hasMore}}.", responses: { "200": response, "400": { description: "INVALID_SERVICE_INPUT" }, "404": { description: "SERVICE_ORDER_NOT_FOUND" } } }) },
  "/api/service-orders/{id}/parts": { post: operation("Usar un repuesto en la orden", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UseServicePart"),
    description: "Descuenta existencias con un movimiento SERVICE_ORDER enlazado y copia el costo de ese día como costo interno. Orden abierta, menos en READY.", responses: servicePartResponses }) },
  "/api/service-orders/{id}/parts/{costId}/return": { post: operation("Devolver un repuesto a las existencias", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "costId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody("ReturnServicePart"),
    description: "Movimiento contrario, una sola vez y por la cantidad completa. El costo queda en el historial como devuelto y deja de sumar. Cualquier estado abierto.", responses: servicePartResponses }) },
  "/api/service-orders/{id}/product-options": { get: operation("Productos del inventario para agregar a una orden (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "q", in: "query", schema: { type: "string", maxLength: 160 } }],
    description: "Sin q, los que sirven para el equipo; con q, los que coinciden, sin repuestos ni servicios. Los UNIT salen para explicar que se venden en Vender. Máximo 30. {result:{products:[{itemId,name,sku,kind,stock,listPrice,currentPrice,offerApplied,offer,unitCost,fitsDevice}],hasMore}}.", responses: { "200": response, "400": { description: "INVALID_SERVICE_INPUT" }, "404": { description: "SERVICE_ORDER_NOT_FOUND" } } }) },
  "/api/service-orders/{id}/products": { post: operation("Agregar un producto a la orden (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("AddServiceProduct"),
    description: "Descuenta existencias con un movimiento SERVICE_ORDER enlazado. INCLUDED: un regalo, solo costo. CHARGED: al precio vigente de ese día, que el dueño solo puede bajar con su motivo (V-1), y una línea de la venta al entregar. Cualquier estado abierto.", responses: serviceProductResponses }) },
  "/api/service-orders/{id}/products/{costId}/return": { post: operation("Quitar un producto y devolverlo a las existencias (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, serviceCostParameter], requestBody: jsonBody("ReturnServicePart"), description: "Como un repuesto: una sola vez y por la cantidad completa.", responses: serviceProductResponses }) },
  "/api/service-orders/{id}/colleague": { post: operation("Enviar el equipo a un colega (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("SendServiceOrderToColleague"), description: "IN_REPAIR -> AT_COLLEAGUE. La orden no avanza hasta registrar su regreso (409 SERVICE_COLLEAGUE_FIRST).", responses: serviceResponses }) },
  "/api/service-orders/{id}/colleague/return": { post: operation("Registrar el regreso del equipo (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ReturnServiceOrderFromColleague"), description: "AT_COLLEAGUE -> READY, IN_REPAIR o NOT_REPAIRABLE. amount, lo que cobró, es un costo interno; null si todavía no se sabe.", responses: serviceResponses }) },
  "/api/service-orders/{id}/colleague/{costId}/cost": { post: operation("Anotar o corregir lo que cobró el colega (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, serviceCostParameter], requestBody: jsonBody("ServiceColleagueCost"), description: "Con el equipo de vuelta y la orden abierta. Corregir un valor exige motivo.", responses: serviceResponses }) },
  "/api/service-orders/{id}/reminders": { post: operation("Anotar que se le recordó al cliente (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceOrderReminder"), description: "La app no envía nada: el dueño lo hace por WhatsApp. Queda en el historial y los días del ajuste vuelven a contar.", responses: serviceResponses }) },
  "/api/service-orders/{id}/abandon": { post: operation("Dejar el equipo como abandonado (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("AbandonServiceOrder"), description: "READY -> ABANDONED, final, desde que se cumplen los días de la orden (409 SERVICE_ABANDON_EARLY). parts decide los productos. Borra la contraseña; los anticipos quedan como saldo a favor.", responses: serviceResponses }) },
  "/api/service-orders/{id}/stock-options": { get: operation("Dónde puede entrar un equipo abandonado (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, ...["q", "kind", "imei"].map(name => ({ name, in: "query", required: false, schema: { type: "string" } }))], description: "ServiceStockOptionsQuery. {result:{known,items}}: known, el equipo si la cuenta ya lo tenía.", responses: { "200": response, "404": { description: "SERVICE_ORDER_NOT_FOUND" } } }) },
  "/api/service-orders/{id}/stock": { post: operation("Pasar a inventario un equipo abandonado (F4-6)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("PassServiceOrderToStock"), description: "Una sola vez. REENTRY: la unidad que la cuenta vendió vuelve a AVAILABLE. UNIT: una unidad usada con costo 0. QUANTITY: una más por cantidad, o un repuesto.", responses: { ...serviceResponses, "409": { description: "SERVICE_STOCK_STATUS, SERVICE_STOCK_DONE, SERVICE_STOCK_KNOWN, SERVICE_STOCK_UNKNOWN, SERVICE_STOCK_UNIT_STATUS, SERVICE_STOCK_KIND o SERVICE_VERSION_CONFLICT" } } }) },
  "/api/service-orders/{id}/notes": { post: operation("Agregar una nota a la bitácora", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ServiceNote"), description: "INTERNAL o CUSTOMER. No se editan: annulsId dice qué nota anterior anula, una sola vez.", responses: serviceResponses }) },
  "/api/service-orders/{id}/unlock": { put: operation("Guardar o reemplazar la contraseña, el PIN o el patrón del equipo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UnlockServiceOrder"), description: "Se guarda cifrada. Sin la clave del servidor responde 503 y no guarda nada.", responses: serviceResponses }) },
  "/api/service-orders/{id}/intake": { post: operation("Corregir los datos de la recepción mientras la orden esté abierta", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CorrectServiceOrderIntake"),
    description: "Solo cambia lo que llega; null o un texto vacío lo borra (la falla es obligatoria). Deja el evento INTAKE_EDITED: changes lleva cada campo con from y to. {result:{order,warnings,idempotent}}. 409: SERVICE_INTAKE_UNCHANGED o SERVICE_INTAKE_FIELD, además de los comunes.", responses: serviceResponses }) },
  "/api/service-orders/{id}/unlock/delete": { post: operation("Borrar la contraseña del equipo sin cancelar la orden", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("DeleteServiceOrderUnlock"),
    description: "Deja el evento UNLOCK_DELETED: solo quién y cuándo. Funciona también sin la clave del servidor.", responses: { ...serviceResponses, "404": { description: "SERVICE_ORDER_NOT_FOUND o SERVICE_SECRET_NOT_SAVED" } } }) },
  "/api/service-orders/{id}/unlock/view": { post: operation("Ver la contraseña del equipo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "{result:{unlock:{kind,value}}}. Única respuesta que la incluye; deja el evento UNLOCK_VIEWED con quién y cuándo.", responses: { "200": response, "404": { description: "SERVICE_ORDER_NOT_FOUND o SERVICE_SECRET_NOT_SAVED" }, "503": { description: "SERVICE_SECRET_UNAVAILABLE" } } }) },
  "/api/service-orders/{id}/photos": { post: operation("Agregar una foto privada", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "multipart/form-data con image (JPG, PNG o WebP de hasta 1,5 MB), thumbnail opcional y operationId. Máximo 8 por orden.",
    responses: { ...serviceResponses, "413": { description: "IMAGE_TOO_LARGE" }, "503": { description: "IMAGE_UPLOAD_FAILED" } } }) },
  "/api/service-orders/{id}/photos/{photoId}/delete": { post: operation("Borrar una foto mientras la orden esté abierta", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "photoId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody("ServicePhotoOperation"), responses: serviceResponses }) },
  "/api/device-brands": {
    get: operation("Buscar marcas propias por nombre canónico o alias", { security: secured, description: "q literal (160), page 1..100000, status active/retired/all. {success,items,page,pageSize:25,hasMore}; solo lectura, private/no-store." }),
    post: operation("Crear marca propia y canónico atómicamente", { security: secured, requestBody: jsonBody("CreateDeviceBrand"), responses: { "201": response, "200": { description: "Replay idempotente" }, "400": response, "401": response, "409": { description: "NAME_CONFLICT o IDEMPOTENCY_CONFLICT" }, "503": { description: "COMPATIBILITY_RETRY_SAME_OPERATION" } } }),
  },
  "/api/device-brands/{id}": { get: operation("Consultar marca propia", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }] }) },
  "/api/device-brands/{id}/names": {
    get: operation("Listar canónico y alias propios, 25 por página", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }] }),
    post: operation("Añadir alias básico sin colisiones con canónicos", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("AddBrandAlias") }),
  },
  "/api/device-models": {
    get: operation("Buscar modelos propios en una marca explícita", { security: secured, description: "brandId UUID obligatorio; q, page, status como marcas. No infiere compatibilidades." }),
    post: operation("Crear modelo y canónico en marca propia", { security: secured, requestBody: jsonBody("CreateDeviceModel") }),
  },
  "/api/device-models/{id}": { get: operation("Consultar modelo propio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }] }) },
  "/api/device-models/{id}/names": {
    get: operation("Listar canónico y alias de un modelo propio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }] }),
    post: operation("Añadir alias de modelo dentro del namespace de su marca", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("AddModelAlias") }),
  },
  "/api/inventory/items/{id}/compatibilities": {
    get: operation("Consultar compatibilidades privadas del artículo propio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "{success,source:{kind:INVENTORY_ITEM,id},set:{id,version}|null,compatibilities,page,pageSize:25,hasMore}. GET no crea conjuntos. page y status all/PENDING/VERIFIED/REJECTED/WITHDRAWN." }),
    post: operation("Añadir una compatibilidad PENDING por acción explícita", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("AddItemCompatibility"), description: "expectedSetVersion=0 cuando no hay conjunto. Verificar requiere otro PATCH con evidencia. {success,result:{compatibility,setVersion,idempotent}}. 201 nueva / 200 replay. No modifica inventario, precios, ventas ni catálogo público." }),
  },
  "/api/inventory/items/{id}/compatibilities/{compatibilityId}": {
    patch: operation("Editar, verificar, rechazar, retirar o reabrir una compatibilidad propia", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, { name: "compatibilityId", in: "path", required: true, schema: { type: "string", format: "uuid" } }], requestBody: jsonBody("UpdateItemCompatibility"), description: "Versiones esperadas de fila y conjunto. VERIFIED exige evidencia confirmada, rechazar/retirar motivo >=3. REJECTED/WITHDRAWN solo vuelven a PENDING; evidencia modificada de VERIFIED vuelve a PENDING. Actor/fechas en servidor; recibo y auditoría transaccionales." }),
  },
  "/api/inventory/items/{id}/compatibility-events": {
    get: operation("Consultar auditoría privada del artículo propio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], description: "{success,items:[{id,actorId,eventType,entityKind,entityId,before,after,occurredAt}],page,pageSize:25,hasMore}. Todas las lecturas filtran propietario. Errores: 400 INVALID_COMPATIBILITY_INPUT, 401 sesión/cuenta, 404 COMPATIBILITY_RESOURCE_NOT_FOUND, 409 conflicto/versión/estado/idempotencia, 413 cuota y 503 COMPATIBILITY_RETRY_SAME_OPERATION. No DELETE." }),
  },
  "/api/orders/{orderId}/customer-matches": {
    get: operation("Paginar coincidencias activas exactas de teléfono tras autorizar el pedido propio", {
      security: secured, parameters: [{ $ref: "#/components/parameters/orderId" }, { name: "phone", in: "query", required: true, schema: { type: "string", maxLength: 40 } }, { name: "page", in: "query", schema: { type: "integer", minimum: 1, maximum: 10000, default: 1 } }],
      responses: { "200": { description: "{success,result:{matches,hasMore,page}}; 25 por página" }, "400": { description: "INVALID_CUSTOMER_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "ORDER_NOT_FOUND" }, "409": { description: "Pedido cancelado o anonimizado" } },
    }),
  },
  "/api/orders/{orderId}/customer-preview": {
    post: operation("Revisar los datos del comprador de un pedido propio sin crear un cliente", {
      security: secured, parameters: [{ $ref: "#/components/parameters/orderId" }], requestBody: jsonBody("OrderCustomerPreview"),
      responses: { "200": { description: "{success,result:{fields,invalidFields,matches,hasMore,customerId,existingCustomer,sale}}" }, "400": { description: "INVALID_CUSTOMER_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "ORDER_NOT_FOUND" }, "409": { description: "ORDER_CANCELLED u ORDER_ANONYMIZED" }, "500": { description: "ORDER_CUSTOMER_FAILED" } },
    }),
  },
  "/api/orders/{orderId}/customer-confirm": {
    post: operation("Confirmar explícitamente CREATE o USE_EXISTING con idempotencia y asociación opcional de venta", {
      security: secured, parameters: [{ $ref: "#/components/parameters/orderId" }], requestBody: jsonBody("ConfirmOrderCustomer"),
      description: "CREATE usa el contrato Customer. USE_EXISTING solo admite un cliente activo propio con el teléfono seleccionado. associateSale requiere una venta del pedido y conserva sus snapshots, precios, stock y estado. Un teléfono activo coincidente devuelve CUSTOMER_PHONE_MATCH sin crear ni asociar automáticamente.",
      responses: { "200": { description: "{success,result:{customer,orderId,associatedSaleId,idempotent}}" }, "400": { description: "INVALID_CUSTOMER_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "ORDER_NOT_FOUND o CUSTOMER_NOT_FOUND" }, "409": { description: "CUSTOMER_PHONE_MATCH (matches/hasMore), pedido cancelado/anonimizado, cliente archivado, vínculo incompatible o IDEMPOTENCY_CONFLICT" }, "500": { description: "ORDER_CUSTOMER_FAILED; reintentar la misma confirmación" } },
    }),
  },
  "/api/orders/{orderId}/convert-to-sale": {
    post: operation("Convertir pedido propio conservando snapshots del comprador del pedido", {
      security: secured, parameters: [{ $ref: "#/components/parameters/orderId" }], requestBody: jsonBody("ConvertOrderToSale"),
      description: "Los snapshots proceden exclusivamente del pedido. customerId opcional enlaza un cliente activo propio sin sustituir los snapshots ni crear clientes. Conserva precios, stock e idempotencia del flujo anterior. En CONFIRMED/DELIVERED acepta payments y customerCreditAmount como confirmar (TRACKED); DELIVERED exige pagar todo (SALE_BALANCE_DUE). Un borrador no admite pagos.",
      responses: { "200": { description: "{success, sale, idempotent}" }, "400": { description: "Conversión inválida o producto no vinculado" }, "401": { description: "Sesión requerida" }, "404": { description: "ORDER_NOT_FOUND o CUSTOMER_NOT_FOUND" }, "409": { description: "CUSTOMER_ARCHIVED, ORDER_BUYER_PHONE_TOO_LONG o conflictos existentes de stock, estado, precio o idempotencia, ORDER_CONVERSION_DELIVERY_REMOVED. ORDER_ALREADY_CONVERTED incluye saleId (opcional, desde F2a-4): la venta propia que ya existe para el pedido" }, "500": { description: "CONVERSION_FAILED" } },
    }),
  },
  // ---- Payments of a sale (F2a-2b, docs/sales-payments-cartera-contract.md section 8) ----
  "/api/sales/{id}/confirm": {
    post: operation("Confirmar un borrador; con payments o customerCreditAmount la venta registra sus pagos (TRACKED)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ConfirmSale"),
      description: `Sin payments ni customerCreditAmount: flujo LEGACY de siempre, mismas respuestas y errores. Con ellos (payments: [] incluido): TRACKED; los pagos nunca superan el total. Con deliverImmediately y saldo pendiente: SALE_BALANCE_DUE (fiado apagado hasta F2). ${PAYMENT_ERRORS}`,
      responses: { "200": { description: "{result: Sale}; TRACKED incluye payments" }, "400": { description: "INVALID_SALE_INPUT o INVALID_PAYMENT_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "NOT_FOUND" },
        "409": { description: "VERSION_CONFLICT, STOCK_INSUFFICIENT, PRICE_CHANGED, IDEMPOTENCY_CONFLICT, PAYMENT_EXCEEDS_BALANCE, SALE_BALANCE_DUE, CUSTOMER_REQUIRED_FOR_CREDIT, CREDIT_INSUFFICIENT" } } }),
  },
  "/api/sales/{id}/deliver": {
    post: operation("Entregar una venta confirmada, con pagos opcionales si es TRACKED", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("DeliverSale"),
      description: "Una venta TRACKED solo se entrega pagada por completo (SALE_BALANCE_DUE si queda saldo; fiado apagado, sin vencimiento). Pagos en una venta LEGACY: LEGACY_SALE_PAYMENTS_UNSUPPORTED.",
      responses: { "200": response, "400": { description: "INVALID_SALE_INPUT o INVALID_PAYMENT_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "NOT_FOUND" },
        "409": { description: "INVALID_TRANSITION, IDEMPOTENCY_CONFLICT, LEGACY_SALE_PAYMENTS_UNSUPPORTED, PAYMENT_EXCEEDS_BALANCE, SALE_BALANCE_DUE, CUSTOMER_REQUIRED_FOR_CREDIT, CREDIT_INSUFFICIENT" } } }),
  },
  "/api/sales/{id}/cancel": {
    post: operation("Cancelar una venta confirmada; en TRACKED lo recibido pasa a saldo a favor o queda por devolver", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CancelSale"),
      description: "Con cliente, lo pagado neto pasa a su saldo a favor. Sin cliente queda «por devolver», o refundNow lo devuelve en la misma operación. refundNow con cliente: 400 INVALID_PAYMENT_INPUT.",
      responses: { "200": response, "400": { description: "INVALID_SALE_INPUT o INVALID_PAYMENT_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "NOT_FOUND" }, "409": { description: "INVALID_TRANSITION, IDEMPOTENCY_CONFLICT, LEGACY_SALE_PAYMENTS_UNSUPPORTED" } } }),
  },
  "/api/sales/{id}/returns": {
    post: operation("Devolución parcial o total; en TRACKED baja el total por el valor de venta de lo devuelto", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("ReturnSale"),
      description: "Valor devuelto = (unitPrice − unitDiscount) × receivedQuantity, revendible o dañado. Lo pagado por encima del nuevo total va al saldo a favor (con cliente) o queda por devolver (sin cliente; refundNow lo devuelve). El stock sigue igual que antes.",
      responses: { "200": response, "400": { description: "INVALID_SALE_INPUT, INVALID_PAYMENT_INPUT o líneas inválidas" }, "401": { description: "Sesión requerida" }, "404": { description: "NOT_FOUND" }, "409": { description: "INVALID_TRANSITION, RETURN_EXCEEDS_SOLD, IDEMPOTENCY_CONFLICT, LEGACY_SALE_PAYMENTS_UNSUPPORTED" } } }),
  },
  "/api/sales/{id}/payments": {
    post: operation("Anticipo: pagos y/o saldo a favor en una venta CONFIRMED TRACKED", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("SalePayments"),
      description: `Idempotente por operationId (recibo en sale_money_operations, hash sin requestId). ${PAYMENT_ERRORS}`, responses: moneyResponses }),
  },
  "/api/sales/{id}/payments/{entryId}/void": {
    post: operation("Anular un pago, un uso de saldo a favor o una devolución directa con motivo (movimiento compensatorio)", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, entryParameter], requestBody: jsonBody("VoidSalePayment"),
      description: "Nunca se edita ni se borra: se añade un REVERSAL. Si el dinero ya había pasado a saldo a favor, se recupera de ahí; si el cliente ya lo usó: CREDIT_ALREADY_USED.", responses: moneyResponses }),
  },
  "/api/sales/{id}/customer": {
    post: operation("Vincular o cambiar el cliente de una venta CONFIRMED, copiando sus datos", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("SaleCustomerLink"),
      description: "Tras entregar, o si la venta usa saldo a favor del cliente anterior: CUSTOMER_CHANGE_BLOCKED. Un borrador cambia su cliente con PATCH /sales/{id} (INVALID_TRANSITION).", responses: moneyResponses }),
  },
  "/api/sales/{id}/refunds": {
    post: operation("Devolver dinero «por devolver» de una venta sin cliente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("SaleRefund"),
      description: "Con medio de pago y motivo; nunca más de lo por devolver (REFUND_EXCEEDS_DUE). Con cliente: REFUND_REQUIRES_NO_CUSTOMER (se devuelve desde su saldo a favor).", responses: moneyResponses }),
  },
  "/api/customers/{id}/credit": {
    get: operation("Saldo a favor de un cliente propio y sus movimientos", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }],
      description: "Solo lectura. {result:{customerId,balance,entries:[{id,kind,amount,saleId,method,methodNote,reference,reversesEntryId,reason,voided,createdAt}]}}. Importes como cadenas.",
      responses: { "200": response, "401": { description: "Sesión requerida" }, "404": { description: "CUSTOMER_NOT_FOUND" } } }),
  },
  "/api/customers/{id}/credit/refunds": {
    post: operation("«Devolver dinero» del saldo a favor de un cliente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CreditRefund"),
      description: "Con medio de pago y motivo. El saldo nunca queda negativo (CREDIT_INSUFFICIENT). {result:{result:{customerId,entryId,balance},idempotent}}.", responses: moneyResponses }),
  },
  "/api/customers/{id}/credit/refunds/{entryId}/void": {
    post: operation("Anular una devolución de dinero: el saldo vuelve a estar a favor del cliente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }, entryParameter], requestBody: jsonBody("CreditRefundVoid"), responses: moneyResponses }),
  },
  "/api/auth/close/preview": {
    get: operation("Vista previa del cierre de cuenta: lo que queda abierto", { security: secured,
      description: "Solo lectura. {success,preview:{unresolvedOrders,undeliveredSales,pendingOrderBalance,balanceDue,customerCredit:{total,customers},refundDue:{total,sales},requiresConfirmation}}. Sin exportación hasta F5.",
      responses: { "200": response, "401": { description: "AUTH_REQUIRED" }, "500": { description: "CLOSURE_PREVIEW_UNAVAILABLE" } } }),
  },
  "/api/auth/close": {
    post: operation("Cerrar la cuenta; con algo abierto exige confirmOpenBalances", { requestBody: jsonBody("AccountClosure"), security: secured,
      description: "Si requiresConfirmation y no llega confirmOpenBalances: true, 409 ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION con la vista previa. Los pedidos sin resolver siguen bloqueando como antes.",
      responses: { "202": { description: "{success,job}" }, "400": { description: "Confirmación o identidad inválidas" }, "403": { description: "Reautenticación fallida" }, "409": { description: "ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION (con preview) o pedidos sin resolver" } } }),
  },
  "/api/sales": {
    get: operation("Listar las últimas 50 ventas propias con snapshots y ficha actual del cliente", { security: secured,
      description: "Cada venta trae payments: {mode:LEGACY} o, en TRACKED, {mode,creditSalesEnabled,total,returnedValue,effectiveTotal,paid,balance,refundDue,stage} calculados en el servidor." }),
    post: operation("Crear borrador, opcionalmente asociado a un cliente activo propio", {
      security: secured, requestBody: jsonBody("CreateSale"),
      description: "Responde {result: Sale}; customerNameSnapshot, customerPhoneSnapshot y customerEmailSnapshot son históricos. customer contiene la ficha actual. Sin customerId los nuevos campos son null. Importe BigInt como string decimal. No se admiten snapshots desde el cliente.",
      responses: { "200": response, "400": { description: "INVALID_SALE_INPUT" }, "401": { description: "Sesión requerida" }, "404": { description: "CUSTOMER_NOT_FOUND" }, "409": { description: "CUSTOMER_ARCHIVED o IDEMPOTENCY_CONFLICT" }, "500": { description: "SALE_OPERATION_FAILED" } },
    }),
  },
  "/api/sales/{id}": {
    get: operation("Consultar venta propia con snapshots y relación actual, sin sustituir los datos históricos", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }],
      description: "payments como en el listado y, además, entries (movimientos con change = cashReceived − amount y voided) y customerCredit (saldo a favor actual del cliente vinculado, o null)." }),
    patch: operation("Editar borrador; customerId omitido conserva asociación, null desvincula y UUID asigna cliente activo propio", {
      security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UpdateDraftSale"),
      responses: { "200": response, "400": { description: "INVALID_SALE_INPUT o datos de líneas inválidos; PRICE_NOT_EDITABLE o SERVICE_PRICE_OUT_OF_RANGE (I-7)" }, "401": { description: "Sesión requerida" }, "404": { description: "NOT_FOUND o CUSTOMER_NOT_FOUND" }, "409": { description: "INVALID_TRANSITION, VERSION_CONFLICT, CUSTOMER_ARCHIVED o IDEMPOTENCY_CONFLICT" }, "500": { description: "SALE_OPERATION_FAILED" } },
    }),
  },
  "/api/customers": {
    get: operation("Listar clientes del propietario autenticado", {
      security: secured,
      parameters: [
        { name: "q", in: "query", schema: { type: "string", maxLength: 160 }, description: "Nombre o teléfono; búsqueda literal, sin distinguir mayúsculas en nombres" },
        { name: "status", in: "query", schema: { type: "string", enum: ["active", "archived", "all"], default: "active" } },
        { name: "page", in: "query", schema: { type: "integer", minimum: 1, maximum: 10000, default: 1 } },
      ],
      responses: { "200": response, "400": { description: "Consulta inválida" }, "401": { description: "Sesión requerida" }, "500": { description: "Operación no disponible" } },
    }),
    post: operation("Crear cliente; coincidencias de teléfono generan advertencia, no rechazo", {
      security: secured, requestBody: jsonBody("CreateCustomer"),
      responses: { "201": { description: "Cliente creado y warnings (CUSTOMER_PHONE_MATCH si hay coincidencia)" }, "400": { description: "Datos inválidos" }, "401": { description: "Sesión requerida" }, "500": { description: "Operación no disponible" } },
    }),
  },
  "/api/dashboard/summary": {
    get: operation("Cifras de Inicio calculadas en el servidor para el propietario autenticado", {
      security: secured,
      description: "Solo lectura; el propietario sale de la sesión. Días en America/Bogota. purchases y payables (F2c-6): invested = total de las compras REGISTERED por purchasedOn, con flete; paid = lo pagado de contado en ellas más los abonos menos los revertidos en el periodo (puede ser negativo); balance = lo que se debe hoy a los proveedores, sin periodo; returned (F2c-7) = lo devuelto a proveedores en el periodo, que no baja invested; credit = saldo a favor de hoy con ellos. No cambian la utilidad. Importes BigInt como strings decimales (pueden ser negativos). Ventas (R2b): DELIVERED o RETURNED por día de entrega (deliveredAt) con el total histórico; una venta CONFIRMED cuenta al entregarse y hasta entonces solo figura en period.undelivered; CANCELLED y DRAFT no cuentan; cada devolución resta (unitPrice − unitDiscount) × receivedQuantity el día en que se registra. costOfSales: unitCost × quantity de las líneas vendidas menos unitCost × resellableQuantity devuelto; las líneas sin costo no suman y su venta cuenta en salesWithoutCostCount. expensesTotal es null mientras el módulo de gastos no exista (modules.expenses=false). costOfSales incluye los costos de las órdenes de taller sin cobro, el día en que terminan. grossProfit = salesTotal − costOfSales; netProfit = estimatedProfit = grossProfit − (expensesTotal ?? 0). period: las cifras del periodo pedido y las del periodo anterior de la misma duración (mes: los mismos días del mes anterior; mes_anterior: el mes de calendario previo). Definiciones completas en docs/dashboard-summary.md. Cache-Control private,no-store.",
      parameters: [{ name: "days", in: "query", required: false, schema: { type: "string", enum: ["7", "30", "90"], default: "7" }, description: "Puntos de salesSeries (un día por punto, incluidos días en cero)" },
        { name: "periodo", in: "query", required: false, schema: { type: "string", enum: ["hoy", "ayer", "7d", "mes", "mes_anterior"], default: "hoy" }, description: "Periodo de period. No se combina con desde y hasta" },
        { name: "desde", in: "query", required: false, schema: { type: "string", format: "date" }, description: "Rango propio (AAAA-MM-DD, Bogotá), siempre con hasta; máximo 366 días, sin pasar de hoy" },
        { name: "hasta", in: "query", required: false, schema: { type: "string", format: "date" }, description: "Último día del rango, incluido" }],
      responses: {
        "200": { description: "{success:true,generatedAt,today:{date,salesTotal,salesCount,yesterdaySalesTotal},period:{key,from,to,salesTotal,salesCount,costOfSales,supplierReturnLoss,grossProfit,expensesTotal|null,netProfit,salesWithoutCostCount,undelivered:{count,total},previous:{from,to,salesTotal,salesCount,costOfSales,grossProfit,expensesTotal|null,netProfit}},month:{salesTotal,costOfSales,salesWithoutCostCount,expensesTotal|null,estimatedProfit,previousMonth:{salesTotal,expensesTotal|null,estimatedProfit}},attention:{lowStockCount,outOfStockCount,pendingOrdersCount,serviceRemindersCount,serviceAbandonCount,payablesOverdueCount,payablesDueSoonCount},salesSeries:[{date,total}],recent:[{kind:'SALE',id,status,total,at,customerName|null}],setup:{hasInventoryItems,hasPublishedCatalog,hasSales,hasPurchases,hasSupplierDebts},purchases:{invested,paid,purchasesCount,returned:{total,credited,refunded,returnsCount},previous:{invested,paid,purchasesCount}},payables:{balance,credit,suppliers,overdue:{count,total,suppliers,items:[{supplierId,name,count,total,dueDate}]},dueSoon:{...}},modules:{expenses,purchases}}" },
        "400": { description: "INVALID_DASHBOARD_QUERY: days distinto de 7, 30 o 90, periodo desconocido, rango incompleto, invertido, de más de 366 días o que pasa de hoy, o parámetros desconocidos o repetidos" },
        "401": { description: "Sesión requerida o expirada" },
        "500": { description: "DASHBOARD_UNAVAILABLE: error genérico reintentable" },
      },
    }),
  },
  "/api/expenses/overview": {
    get: operation("Resumen mensual de gastos calculado en el servidor (página de Gastos)", {
      security: secured,
      description: "Solo lectura; el propietario sale de la sesión. Suma solo gastos CONFIRMED por expenseDate (fecha de Bogotá); los VOIDED se cuentan aparte y no suman. El mes actual llega hasta hoy; los pasados, completos; los futuros se rechazan. percent = round(total de la categoría × 100 / total del mes), mitad hacia arriba, con BigInt. Importes como strings decimales. Definiciones en docs/expenses-overview.md. Cache-Control private,no-store.",
      parameters: [{ name: "month", in: "query", required: true, schema: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" }, description: "Mes YYYY-MM entre 2000-01 y el mes actual de Bogotá" }],
      responses: {
        "200": { description: "{success:true,result:{month,from,to,generatedAt,total,count,voidedCount,previousMonth:{month,total},days:[{date,total}],byCategory:[{categoryId,name,archived,total,count,percent}]}}" },
        "400": { description: "INVALID_EXPENSE_INPUT: month inválido, futuro o parámetros desconocidos o repetidos" },
        "401": { description: "Sesión requerida o expirada" },
        "503": { description: "EXPENSE_RETRY_SAME_OPERATION: error genérico reintentable" },
      },
    }),
  },
  "/api/expenses/scheduled/sync": {
    post: operation("Generar las ocurrencias de los gastos fijos hasta el horizonte (F1b)", { security: secured,
      description: "Acción explícita: las lecturas nunca escriben. Genera hasta máx(fin de mes, hoy + 7) en Bogotá, como máximo 24 por gasto fijo y llamada. Idempotente y segura en paralelo (índice único parcial e inserción que ignora duplicados, bloqueo por cuenta). Limitador propio por cuenta. Ver docs/expenses-f1b-contract.md.",
      responses: { "200": { description: "{success:true,result:{generated,pendingCount}}" }, "429": { description: "RATE_LIMITED" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/scheduled": {
    get: operation("Listar pagos programados propios por vencimiento", { security: secured, parameters: [
      { name: "status", in: "query", schema: { type: "string", enum: ["PENDING", "PAID", "CANCELLED", "all"], default: "PENDING" } },
      { name: "kind", in: "query", schema: { type: "string", enum: ["fixed", "single", "all"], default: "all" } },
      { name: "from", in: "query", schema: { type: "string", format: "date" } }, { name: "to", in: "query", schema: { type: "string", format: "date" } }],
      responses: { "200": { description: "{success:true,result:{items:[ScheduledPayment],truncated,today}}; importes como strings decimales; hasta 500 por consulta" }, "400": { description: "INVALID_EXPENSE_INPUT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
    post: operation("Programar un pago único (no suma en totales hasta pagarlo)", { security: secured, requestBody: jsonBody("CreateScheduledPayment"),
      responses: { "201": { description: "{success:true,result:{payment,idempotent:false}}" }, "200": { description: "Repetición idempotente" }, "400": { description: "INVALID_EXPENSE_INPUT o EXPENSE_CATEGORY_ARCHIVED" }, "409": { description: "SCHEDULED_EXPENSE_QUOTA o IDEMPOTENCY_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/scheduled/{id}": {
    patch: operation("Editar o reprogramar un pago pendiente", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UpdateScheduledPayment"),
      responses: { "200": response, "404": { description: "SCHEDULED_EXPENSE_NOT_FOUND" }, "409": { description: "INVALID_SCHEDULED_TRANSITION o VERSION_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/scheduled/{id}/pay": {
    post: operation("Marcar pagado: crea el gasto real vinculado en la misma transacción", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("PayScheduledPayment"),
      description: "amount obligatorio (puede diferir del previsto); expenseDate es la fecha del pago, nunca futura. Idempotente: la misma operationId devuelve el mismo gasto.",
      responses: { "200": { description: "{success:true,result:{payment,expense,idempotent}}" }, "400": { description: "INVALID_EXPENSE_INPUT o EXPENSE_CATEGORY_ARCHIVED" }, "404": { description: "SCHEDULED_EXPENSE_NOT_FOUND" }, "409": { description: "INVALID_SCHEDULED_TRANSITION, VERSION_CONFLICT o IDEMPOTENCY_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/scheduled/{id}/cancel": {
    post: operation("Omitir (ocurrencia) o cancelar (pago único); definitivo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("CancelScheduledPayment"),
      responses: { "200": response, "404": { description: "SCHEDULED_EXPENSE_NOT_FOUND" }, "409": { description: "INVALID_SCHEDULED_TRANSITION o VERSION_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/recurring": {
    get: operation("Listar gastos fijos con su próxima fecha", { security: secured, parameters: [{ name: "status", in: "query", schema: { type: "string", enum: ["current", "ACTIVE", "PAUSED", "ENDED", "all"], default: "current" } }],
      responses: { "200": { description: "{success:true,result:{templates:[RecurringExpense]}}" }, "400": { description: "INVALID_EXPENSE_INPUT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
    post: operation("Crear un gasto fijo (semanal, mensual o anual, cada 1 a 12) y generar sus ocurrencias", { security: secured, requestBody: jsonBody("CreateRecurringExpense"),
      responses: { "201": { description: "{success:true,result:{template,generated,idempotent:false}}" }, "400": { description: "INVALID_EXPENSE_INPUT o EXPENSE_CATEGORY_ARCHIVED" }, "409": { description: "RECURRING_EXPENSE_QUOTA o IDEMPOTENCY_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  "/api/expenses/recurring/{id}": {
    patch: operation("Editar un gasto fijo; cambia también los pagos futuros pendientes no editados a mano", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UpdateRecurringExpense"),
      responses: { "200": { description: "{success:true,result:{template,updatedPayments,cancelled,generated}}" }, "404": { description: "RECURRING_EXPENSE_NOT_FOUND" }, "409": { description: "INVALID_RECURRING_TRANSITION o VERSION_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  },
  ...Object.fromEntries((["pause", "resume", "end"] as const).map(action => [`/api/expenses/recurring/{id}/${action}`, {
    post: operation(action === "pause" ? "Pausar: cancela los pagos futuros pendientes" : action === "resume" ? "Reanudar sin generar las fechas de la pausa" : "Terminar (definitivo): cancela los pagos futuros pendientes", {
      security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("RecurringExpenseState"),
      responses: { "200": { description: "{success:true,result:{template,cancelled,generated}}" }, "404": { description: "RECURRING_EXPENSE_NOT_FOUND" }, "409": { description: "INVALID_RECURRING_TRANSITION o VERSION_CONFLICT" }, "401": { description: "Sesión requerida o expirada" }, "503": { description: "EXPENSE_RETRY_SAME_OPERATION: reintentar con la misma operationId" } } }),
  }])),
  "/api/customers/{id}/sales": {
    get: operation("Consultar ventas vinculadas explícitamente a un cliente propio", {
      security: secured,
      description: "Solo lectura. Admite clientes archivados. Orden createdAt DESC, id DESC; 25 ventas por página. No infiere vínculos ni recalcula importes históricos. El cursor debe pertenecer al mismo propietario, cliente y estado. Usa GET /api/sales/{id} para consultar líneas históricas.",
      parameters: [
        { $ref: "#/components/parameters/id" },
        { name: "cursor", in: "query", schema: { type: "string", format: "uuid" } },
        { name: "status", in: "query", schema: { type: "string", enum: ["all", "DRAFT", "CONFIRMED", "DELIVERED", "CANCELLED", "RETURNED"], default: "all" } },
      ],
      responses: {
        "200": { description: "{success:true,customer:{id,fullName,archivedAt},sales:[{id,status,version,currency,total:string,createdAt,sourceOrderId,customerNameSnapshot,customerName}],nextCursor:UUID|null}. Importes decimales enteros; Cache-Control private,no-store." },
        "400": { description: "INVALID_CUSTOMER_SALES_QUERY: ID, cursor, estado o parámetros desconocidos/repetidos inválidos" },
        "401": { description: "Sesión requerida o expirada" },
        "404": { description: "CUSTOMER_SALES_NOT_FOUND: cliente o cursor inexistente/ajeno al conjunto" },
        "500": { description: "CUSTOMER_SALES_FAILED: error genérico reintentable" },
      },
    }),
  },
  "/api/customers/{id}": {
    get: operation("Consultar cliente propio, activo o archivado", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], responses: { "200": response, "400": { description: "ID inválido" }, "401": { description: "Sesión requerida" }, "404": { description: "Cliente no encontrado" }, "500": { description: "Operación no disponible" } } }),
    patch: operation("Actualizar parcialmente cliente propio", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UpdateCustomer"), responses: { "200": { description: "Cliente actualizado y warnings" }, "400": { description: "Datos inválidos o actualización vacía" }, "401": { description: "Sesión requerida" }, "404": { description: "Cliente no encontrado" }, "500": { description: "Operación no disponible" } } }),
    delete: operation("Eliminación física no permitida; usar archivado", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], responses: { "400": { description: "ID inválido" }, "401": { description: "Sesión requerida" }, "405": { description: "CUSTOMER_DELETION_NOT_ALLOWED" } } }),
  },
  "/api/customers/{id}/archive": {
    post: operation("Archivar cliente propio sin eliminarlo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], responses: { "200": response, "400": { description: "ID inválido" }, "401": { description: "Sesión requerida" }, "404": { description: "Cliente no encontrado" }, "500": { description: "Operación no disponible" } } }),
  },
  "/api/customers/{id}/reactivate": {
    post: operation("Reactivar cliente propio archivado", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], responses: { "200": response, "400": { description: "ID inválido" }, "401": { description: "Sesión requerida" }, "404": { description: "Cliente no encontrado" }, "500": { description: "Operación no disponible" } } }),
  },
  "/api/auth/google": { post: operation("Google sign-in", { requestBody: jsonBody("GoogleLogin") }) },
  "/api/me": { get: operation("Get authenticated user", { security: secured }) },
  "/api/health": { get: operation("Check API health") },
  "/api/auth/register": { post: operation("Registrar usuario", { requestBody: jsonBody("Register"), responses: { "201": response, "400": { description: "Datos inválidos" }, "409": { description: "Correo ya registrado" } } }) },
  "/api/auth/login": { post: operation("Iniciar sesión", { requestBody: jsonBody("Login"), responses: { "200": response, "400": { description: "Datos inválidos" }, "401": { description: "Credenciales inválidas" } } }) },
  "/api/catalogs": {
    get: operation("Listar catálogos del usuario", { security: secured }),
  },
  "/api/catalogs/{id}": {
    put: operation("Actualizar catálogo", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("UpdateCatalog") }),
  },
  "/api/business-profile": {
    get: operation("Leer «Mi negocio», la ficha de la cuenta. No escribe", { security: secured, description: "C-7: {result: {saved, version, profile}}. Sin ficha, saved es false, version es 0 y profile propone los datos de la tienda; logoUrl es una dirección firmada." }),
    put: operation("Guardar la ficha completa. El primer guardado la crea; idempotente por operationId", { security: secured, requestBody: jsonBody("SaveBusinessProfile"), description: "expectedVersion es la versión leída; 0 cuando no hay ficha. whatsappPhone admite un celular colombiano si country es CO, o el número con + de cualquier país.",
      responses: { "200": response, "400": { description: "INVALID_BUSINESS_INPUT, con fields" }, "409": { description: "VERSION_CONFLICT, IDEMPOTENCY_CONFLICT o BUSINESS_NEEDED_BY_STORE" } } }),
  },
  "/api/business-profile/logo": {
    post: operation("Subir el logo de la ficha", { security: secured, description: "multipart/form-data con image (JPG, PNG o WebP), operationId y expectedVersion.",
      responses: { "200": response, "400": { description: "LOGO_REQUIRED, INVALID_BUSINESS_INPUT o imagen no válida" }, "409": { description: "VERSION_CONFLICT, BUSINESS_NOT_SAVED o IDEMPOTENCY_CONFLICT" } } }),
    delete: operation("Quitar el logo de la ficha", { security: secured, description: "Cuerpo JSON con operationId y expectedVersion.",
      responses: { "200": response, "409": { description: "VERSION_CONFLICT, BUSINESS_NOT_SAVED o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store": {
    get: operation("Leer la tienda de la cuenta, o null. No escribe", { security: secured, description: "C-6: {result: {store}}; store incluye published y missing (NAME, WHATSAPP)." }),
    post: operation("Crear la tienda en borrador. Una por cuenta; idempotente por operationId", { security: secured, requestBody: jsonBody("CreateStore"),
      responses: { "200": response, "400": { description: "INVALID_STORE_INPUT" }, "409": { description: "STORE_EXISTS, STORE_LINK_TAKEN o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store/link": { get: operation("Saber si un enlace de tienda está libre", { security: secured, parameters: [{ name: "link", in: "query", required: true, schema: { type: "string", minLength: 3, maxLength: 60 } }] }) },
  "/api/store/publication": {
    put: operation("Publicar la tienda o pasarla a borrador", { security: secured, requestBody: jsonBody("StorePublication"),
      responses: { "200": response, "400": { description: "INVALID_STORE_INPUT" }, "404": { description: "STORE_NOT_FOUND" }, "409": { description: "STORE_INCOMPLETE, con missing; IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store/products": {
    get: operation("Listar las referencias con su estado en la tienda. No escribe", { security: secured, description: "filter: all, visible, hidden, noPhoto, noPrice u offer; q; categoryId (UUID o none); page." }),
  },
  "/api/store/featured": {
    get: operation("Listar los destacados. No escribe", { security: secured }),
    put: operation("Destacar una referencia o quitarla", { security: secured, requestBody: jsonBody("StoreFeatured"),
      responses: { "200": response, "400": { description: "INVALID_STORE_INPUT" }, "404": { description: "PRODUCT_NOT_FOUND" }, "409": { description: "FEATURED_LIMIT, FEATURED_NOT_ALLOWED o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store/categories": {
    get: operation("Listar las categorías en el orden de la tienda. No escribe", { security: secured }),
    put: operation("Guardar el orden y la visibilidad de todas las categorías", { security: secured, requestBody: jsonBody("StoreCategories"),
      responses: { "200": response, "400": { description: "INVALID_STORE_INPUT" }, "409": { description: "CATEGORY_LIST_CHANGED o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store/brand": {
    get: operation("Leer la marca propia de la tienda (M-1). No escribe", { security: secured, description: "{result: {active, saved, version, brand}}; sin guardar, brand trae los valores de fábrica.", responses: { "200": response, "404": { description: "STORE_NOT_FOUND" } } }),
    put: operation("Guardar la marca y usar la plantilla «Tecnología Pro». Idempotente por operationId", { security: secured, requestBody: jsonBody("StoreBrand"),
      responses: { "200": response, "400": { description: "INVALID_BRAND, con fields; BRAND_COLOR_CONTRAST, con fields y suggestions: el color más cercano que sirve" }, "404": { description: "STORE_NOT_FOUND" }, "409": { description: "BRAND_VERSION_CONFLICT o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/store/preview": {
    get: operation("Vista previa de la tienda, también en borrador. No escribe", { security: secured, description: "Misma forma que la lectura pública.", responses: { "200": response, "404": { description: "STORE_NOT_FOUND" } } }),
  },
  "/api/catalogs/{id}/deletion-preview": {
    get: operation("Resumen de lo que borra «Eliminar catálogo definitivamente». No escribe", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], responses: { "200": response, "404": { description: "Catálogo no encontrado" } } }),
  },
  "/api/catalogs/{id}/delete-permanently": {
    post: operation("Eliminar definitivamente el catálogo con sus pedidos, productos e imágenes. Idempotente por operationId", { security: secured, parameters: [{ $ref: "#/components/parameters/id" }], requestBody: jsonBody("DeleteCatalogPermanently"),
      responses: { "200": response, "400": { description: "Solicitud inválida" }, "404": { description: "Catálogo no encontrado" }, "409": { description: "CATALOG_NAME_MISMATCH, CATALOG_HAS_SALES o IDEMPOTENCY_CONFLICT" } } }),
  },
  "/api/admin/storage/orphans": {
    get: operation("Administrador: imágenes de Storage que ninguna fila usa. No escribe", { security: secured, responses: { "200": response, "404": { description: "Sin permiso" }, "503": { description: "No se pudo revisar el almacenamiento" } } }),
  },
  "/api/admin/storage/orphans/delete": {
    post: operation("Administrador: encolar el borrado de la lista recién vista (máximo 200 archivos)", { security: secured, requestBody: jsonBody("DeleteStorageOrphans"),
      responses: { "200": response, "400": { description: "Falta la confirmación" }, "404": { description: "Sin permiso" }, "409": { description: "ORPHAN_LIST_EXPIRED u ORPHAN_LIST_CHANGED" }, "503": { description: "No se pudo revisar el almacenamiento" } } }),
  },
  "/api/orders/catalog/{catalogId}": { get: operation("Listar pedidos del catálogo", { security: secured, parameters: [{ $ref: "#/components/parameters/catalogId" }] }) },
  "/api/orders/{orderId}": { patch: operation("Actualizar estado del pedido", { security: secured, parameters: [{ $ref: "#/components/parameters/orderId" }], requestBody: jsonBody("UpdateOrder") }) },
  "/api/public/catalogs/{publicId}/orders": { post: operation("Crear pedido público", { parameters: [{ $ref: "#/components/parameters/publicId" }], requestBody: jsonBody("CreatePublicOrder"),
    description: "C-4: items son variantes {inventoryItemId, quantity, unitPrice}; unitPrice es el precio que vio el cliente, en texto. Idempotente por idempotencyKey. No reserva ni mueve existencias. Una línea {productId, quantity} (página abierta antes de C-4) responde STORE_UPDATED.",
    responses: { "201": response, "400": { description: "Datos inválidos" }, "404": { description: "Tienda no encontrada o VARIANT_NOT_FOUND, con inventoryItemIds" }, "409": { description: "PRICE_CHANGED y VARIANT_UNAVAILABLE, con quote; STORE_UPDATED; pedido eliminado" } } }) },
  "/api/public/catalogs/{publicId}/quote": { post: operation("Cotizar el carrito", { parameters: [{ $ref: "#/components/parameters/publicId" }], requestBody: jsonBody("StoreQuote"),
    description: "C-4: variantes y cantidades; unitPrice es opcional. {success, quote: {available, priceChanged, total, lines: [{inventoryItemId, quantity, priceChanged, subtotal, variant}]}}. Una variante que ya no está en la tienda llega con variant null.",
    responses: { "200": response, "400": { description: "Datos inválidos" }, "404": { description: "Tienda no encontrada o VARIANT_NOT_FOUND, con inventoryItemIds" }, "409": { description: "PRICE_CHANGED, con quote; STORE_UPDATED" } } }) },
  "/api/public/catalogs/{publicId}": { get: operation("Leer la tienda pública", { parameters: [{ $ref: "#/components/parameters/publicId" }],
    description: "C-4: {success, catalog: {source: INVENTORY, negocio y diseño, categories, products, featuredProductIds, banners}}. Solo referencias elegibles, con el precio vigente y el estado de existencias, nunca el número. Con ?view=store, solo el negocio y el diseño.",
    responses: { "200": response, "404": { description: "Tienda no encontrada" } } }) },
  "/api/public/catalogs/{publicId}/products/{id}": { get: operation("Leer un producto de la tienda con sus variantes", { parameters: [{ $ref: "#/components/parameters/publicId" }, { $ref: "#/components/parameters/id" }],
    description: "C-4: id es el de la referencia. {success, catalog: negocio y diseño, product: {…, variants: [{id, label, images, price, listPrice, offerEndsOn, availability}]}}.",
    responses: { "200": response, "404": { description: "Tienda o producto no encontrado" } } }) },
};

const components = {
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
  parameters: Object.fromEntries(["id", "catalogId", "orderId", "publicId"].map((name) => [name, {
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
  }])),
  schemas: Object.fromEntries(Object.entries(schemas).map(([name, schema]) => {
    const jsonSchema = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    delete jsonSchema.$schema;
    return [name, jsonSchema];
  })),
};

const document = {
  openapi: "3.1.0",
  info: {
    title: "Catálogo API",
    version: "1.0.0",
    description: "Contrato generado desde los esquemas Zod que validan las solicitudes de la API.",
  },
  paths,
  components,
};

const outputPath = resolve(process.cwd(), "openapi.json");
async function main() {
  await mkdir(process.cwd(), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  console.log(`OpenAPI generado en ${outputPath}`);
}

void main();
