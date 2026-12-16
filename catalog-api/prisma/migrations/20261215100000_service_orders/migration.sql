-- Servicio técnico, F4-1 (docs/service-contract.md, docs/f4-diagnostico.md; runbook docs/despliegue-f4-1.md). Aditiva, una transacción.
--   6 tablas vacías: service_settings (contador y ajustes), service_orders, service_order_events y service_order_notes (inmutables),
--   service_order_photos (hasta 8) y service_order_costs (repuesto o colega). 5 enums.
--   inventory_products."internalUse" (repuesto, false) e inventory_movements."serviceOrderId" / "serviceOrderCostId" (nulas).
--   CHECK ampliados (solo admiten valores nuevos): origen y referencias de movimientos (SERVICE_ORDER), acciones de unidades, liberación de
--   una unidad vendida y acciones de reclamos. warranty_claim_guard gana las salidas de IN_SERVICE. privacy_update_ok gana las tablas nuevas.
-- No copia, cambia ni borra ninguna fila. Ninguna ruta ni pantalla usa estas tablas hasta F4-2.
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ServiceOrderType" AS ENUM ('REPAIR', 'QUICK', 'WARRANTY');

-- CreateEnum
CREATE TYPE "ServiceOrderStatus" AS ENUM ('RECEIVED', 'DIAGNOSING', 'QUOTED', 'APPROVED', 'REJECTED', 'IN_REPAIR', 'AT_COLLEAGUE', 'NOT_REPAIRABLE', 'READY', 'DELIVERED', 'ABANDONED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ServiceOrderOutcome" AS ENUM ('REPAIRED', 'NOT_REPAIRED');

-- CreateEnum
CREATE TYPE "ServiceNoteVisibility" AS ENUM ('INTERNAL', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "ServiceCostKind" AS ENUM ('PART', 'COLLEAGUE');

-- AlterTable
ALTER TABLE "inventory_products" ADD COLUMN     "internalUse" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "serviceOrderCostId" TEXT,
ADD COLUMN     "serviceOrderId" TEXT;

-- CreateTable
CREATE TABLE "service_settings" (
    "ownerId" TEXT NOT NULL,
    "lastOrderNumber" INTEGER NOT NULL DEFAULT 0,
    "allowCredit" BOOLEAN NOT NULL DEFAULT false,
    "reminderDays" INTEGER NOT NULL DEFAULT 15,
    "abandonDays" INTEGER NOT NULL DEFAULT 90,
    "printedTerms" VARCHAR(4000),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_settings_pkey" PRIMARY KEY ("ownerId")
);

-- CreateTable
CREATE TABLE "service_orders" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "type" "ServiceOrderType" NOT NULL,
    "status" "ServiceOrderStatus" NOT NULL DEFAULT 'RECEIVED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "statusVersion" INTEGER NOT NULL DEFAULT 1,
    "customerId" TEXT,
    "customerNameSnapshot" VARCHAR(160),
    "customerPhoneSnapshot" VARCHAR(24),
    "deviceBrandId" TEXT,
    "deviceModelId" TEXT,
    "deviceBrandLabel" VARCHAR(100),
    "deviceModelLabel" VARCHAR(160),
    "deviceColor" VARCHAR(40),
    "deviceImei" VARCHAR(16),
    "deviceSerial" VARCHAR(64),
    "reportedFault" VARCHAR(1000),
    "intakeNotes" VARCHAR(2000),
    "accessories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "accessoriesNote" VARCHAR(300),
    "intakeChecklist" JSONB NOT NULL DEFAULT '{}',
    "workDescription" VARCHAR(1000),
    "unlockSecret" VARCHAR(1000),
    "diagnosticPrice" BIGINT,
    "repairPrice" BIGINT,
    "approvalMethod" VARCHAR(20),
    "approvedAt" TIMESTAMP(3),
    "approvalNote" VARCHAR(300),
    "outcome" "ServiceOrderOutcome",
    "total" BIGINT,
    "warrantyDays" INTEGER NOT NULL DEFAULT 0,
    "warrantyNote" VARCHAR(300),
    "warrantyEndsOn" DATE,
    "originOrderId" TEXT,
    "warrantyClaimId" TEXT,
    "outOfWarranty" BOOLEAN NOT NULL DEFAULT false,
    "outOfWarrantyReason" VARCHAR(300),
    "cancelReason" VARCHAR(300),
    "abandonDays" INTEGER NOT NULL DEFAULT 90,
    "lastReminderAt" TIMESTAMP(3),
    "stockItemId" TEXT,
    "stockUnitId" TEXT,
    "sellerNameSnapshot" VARCHAR(100),
    "sellerPhoneSnapshot" VARCHAR(30),
    "sellerAddressSnapshot" VARCHAR(250),
    "sellerNitSnapshot" VARCHAR(30),
    "termsSnapshot" VARCHAR(4000),
    "createdById" TEXT NOT NULL,
    "readyAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "abandonedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_events" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "statusVersion" INTEGER,
    "orderVersion" INTEGER,
    "fromStatus" "ServiceOrderStatus",
    "toStatus" "ServiceOrderStatus",
    "diagnosticPrice" BIGINT,
    "repairPrice" BIGINT,
    "reason" VARCHAR(300),
    "operationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_notes" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "visibility" "ServiceNoteVisibility" NOT NULL DEFAULT 'INTERNAL',
    "body" VARCHAR(1000) NOT NULL,
    "authorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_order_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_photos" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_order_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_costs" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "ServiceCostKind" NOT NULL,
    "itemId" TEXT,
    "quantity" INTEGER,
    "unitCost" BIGINT,
    "restockedAt" TIMESTAMP(3),
    "restockReason" VARCHAR(300),
    "colleagueName" VARCHAR(120),
    "sentAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "amount" BIGINT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_order_costs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_orders_ownerId_status_createdAt_idx" ON "service_orders"("ownerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "service_orders_ownerId_customerId_idx" ON "service_orders"("ownerId", "customerId");

-- CreateIndex
CREATE INDEX "service_orders_ownerId_deviceImei_idx" ON "service_orders"("ownerId", "deviceImei");

-- CreateIndex
CREATE INDEX "service_orders_ownerId_deviceSerial_idx" ON "service_orders"("ownerId", "deviceSerial");

-- CreateIndex
CREATE INDEX "service_orders_originOrderId_idx" ON "service_orders"("originOrderId");

-- CreateIndex
CREATE INDEX "service_orders_warrantyClaimId_idx" ON "service_orders"("warrantyClaimId");

-- CreateIndex
CREATE UNIQUE INDEX "service_orders_id_ownerId_key" ON "service_orders"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "service_orders_ownerId_number_key" ON "service_orders"("ownerId", "number");

-- CreateIndex
CREATE INDEX "service_order_events_orderId_createdAt_idx" ON "service_order_events"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "service_order_events_orderId_statusVersion_key" ON "service_order_events"("orderId", "statusVersion");

-- CreateIndex
CREATE UNIQUE INDEX "service_order_events_orderId_orderVersion_key" ON "service_order_events"("orderId", "orderVersion");

-- CreateIndex
CREATE INDEX "service_order_notes_orderId_createdAt_idx" ON "service_order_notes"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "service_order_photos_storagePath_key" ON "service_order_photos"("storagePath");

-- CreateIndex
CREATE INDEX "service_order_photos_ownerId_idx" ON "service_order_photos"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "service_order_photos_orderId_position_key" ON "service_order_photos"("orderId", "position");

-- CreateIndex
CREATE INDEX "service_order_costs_orderId_idx" ON "service_order_costs"("orderId");

-- CreateIndex
CREATE INDEX "service_order_costs_itemId_idx" ON "service_order_costs"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "service_order_costs_id_orderId_key" ON "service_order_costs"("id", "orderId");

-- CreateIndex
CREATE INDEX "inventory_movements_serviceOrderId_idx" ON "inventory_movements"("serviceOrderId");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_serviceOrderId_fkey" FOREIGN KEY ("serviceOrderId") REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_serviceOrderCostId_serviceOrderId_fkey" FOREIGN KEY ("serviceOrderCostId", "serviceOrderId") REFERENCES "service_order_costs"("id", "orderId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_settings" ADD CONSTRAINT "service_settings_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_customerId_ownerId_fkey" FOREIGN KEY ("customerId", "ownerId") REFERENCES "customers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_deviceBrandId_ownerId_fkey" FOREIGN KEY ("deviceBrandId", "ownerId") REFERENCES "device_brands"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_deviceModelId_ownerId_deviceBrandId_fkey" FOREIGN KEY ("deviceModelId", "ownerId", "deviceBrandId") REFERENCES "device_models"("id", "ownerId", "brandId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_originOrderId_ownerId_fkey" FOREIGN KEY ("originOrderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_warrantyClaimId_ownerId_fkey" FOREIGN KEY ("warrantyClaimId", "ownerId") REFERENCES "warranty_claims"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_stockItemId_ownerId_fkey" FOREIGN KEY ("stockItemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_stockUnitId_ownerId_fkey" FOREIGN KEY ("stockUnitId", "ownerId") REFERENCES "inventory_units"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_orderId_ownerId_fkey" FOREIGN KEY ("orderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_notes" ADD CONSTRAINT "service_order_notes_orderId_ownerId_fkey" FOREIGN KEY ("orderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_notes" ADD CONSTRAINT "service_order_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_photos" ADD CONSTRAINT "service_order_photos_orderId_ownerId_fkey" FOREIGN KEY ("orderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_photos" ADD CONSTRAINT "service_order_photos_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_orderId_ownerId_fkey" FOREIGN KEY ("orderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_itemId_ownerId_fkey" FOREIGN KEY ("itemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Reglas que Prisma no representa ----

-- Ajustes: plazos de 1 a 3650 días; el contador no baja y avanza de uno en uno; la fila solo se borra con la cuenta cerrada.
ALTER TABLE "service_settings" ADD CONSTRAINT "service_settings_valid_check" CHECK (
  "lastOrderNumber" >= 0 AND "reminderDays" BETWEEN 1 AND 3650 AND "abandonDays" BETWEEN 1 AND 3650 AND "version" > 0);

-- Repuestos: solo una referencia por cantidad puede ser de uso interno.
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_internal_use_check" CHECK (NOT "internalUse" OR "kind" = 'QUANTITY');

-- Lista de revisión de la recepción: solo claves y valores conocidos, así que no puede llevar texto libre.
CREATE FUNCTION service_checklist_ok(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) IS DISTINCT FROM 'object' THEN false ELSE NOT EXISTS (SELECT 1 FROM jsonb_each(v) AS e(k, val)
    WHERE e.k NOT IN ('powersOn', 'screen', 'touch', 'cameras', 'buttons', 'charging', 'audio', 'signal', 'scratches', 'moisture')
       OR e.val NOT IN ('"OK"'::jsonb, '"FAIL"'::jsonb, '"NOT_TESTED"'::jsonb)) END $$;

-- Orden: cliente, equipo y textos.
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_valid_check" CHECK (
  "number" > 0 AND "version" > 0 AND "statusVersion" > 0
  AND ("type" <> 'REPAIR' OR "customerId" IS NOT NULL)
  AND (("customerId" IS NULL) = ("customerNameSnapshot" IS NULL)) AND ("customerPhoneSnapshot" IS NULL OR "customerId" IS NOT NULL)
  AND (("deviceBrandId" IS NULL) = ("deviceBrandLabel" IS NULL)) AND (("deviceModelId" IS NULL) = ("deviceModelLabel" IS NULL))
  AND ("deviceModelId" IS NULL OR "deviceBrandId" IS NOT NULL)
  AND ("deviceImei" IS NULL OR "deviceImei" ~ '^[0-9]{14,16}$') AND ("deviceSerial" IS NULL OR "deviceSerial" ~ '^[!-~]{1,64}$')
  AND "accessories" IS NOT NULL AND "accessories" <@ ARRAY['CHARGER', 'CASE', 'SIM', 'MEMORY_CARD', 'OTHER']::text[]
  AND service_checklist_ok("intakeChecklist")
  AND ("type" <> 'REPAIR' OR "reportedFault" IS NOT NULL) AND ("type" <> 'QUICK' OR "workDescription" IS NOT NULL)
  AND ("reportedFault" IS NULL OR length(btrim("reportedFault")) >= 3) AND ("workDescription" IS NULL OR length(btrim("workDescription")) >= 3)
  AND ("intakeNotes" IS NULL OR length(btrim("intakeNotes")) >= 1) AND ("accessoriesNote" IS NULL OR length(btrim("accessoriesNote")) >= 1)
  AND "abandonDays" BETWEEN 1 AND 3650
  AND (("cancelReason" IS NOT NULL) = ("status" = 'CANCELLED')) AND ("cancelReason" IS NULL OR length(btrim("cancelReason")) >= 3)
  AND (("deliveredAt" IS NOT NULL) = ("status" = 'DELIVERED')) AND (("abandonedAt" IS NOT NULL) = ("status" = 'ABANDONED'))
  AND (("cancelledAt" IS NOT NULL) = ("status" = 'CANCELLED'))
  AND ("stockItemId" IS NULL OR "status" = 'ABANDONED') AND ("stockUnitId" IS NULL OR "stockItemId" IS NOT NULL));

-- Contraseña o patrón: solo el formato del texto cifrado (src/services/service-secret.ts), nunca texto a la vista; nula en un estado final.
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_unlock_secret_check" CHECK (
  "unlockSecret" IS NULL OR ("unlockSecret" ~ '^v1\.[a-z0-9]{1,16}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{2,}$'
    AND "status" NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED')));

-- Precios en COP, de 0 a 1e12. La garantía no se cobra; el servicio rápido tiene un precio y no tiene diagnóstico. La aprobación (cómo y
-- cuándo) existe solo en una reparación ya aprobada, con su precio.
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_price_check" CHECK (
  ("diagnosticPrice" IS NULL OR "diagnosticPrice" BETWEEN 0 AND 1000000000000) AND ("repairPrice" IS NULL OR "repairPrice" BETWEEN 0 AND 1000000000000)
  AND ("type" = 'REPAIR' OR "diagnosticPrice" IS NULL) AND ("type" <> 'WARRANTY' OR "repairPrice" IS NULL) AND ("type" <> 'QUICK' OR "repairPrice" IS NOT NULL)
  AND (("approvalMethod" IS NULL) = ("approvedAt" IS NULL)) AND ("approvalNote" IS NULL OR "approvedAt" IS NOT NULL)
  AND ("approvalMethod" IS NULL OR "approvalMethod" IN ('IN_PERSON', 'WHATSAPP', 'CALL'))
  AND ("approvedAt" IS NULL OR ("type" = 'REPAIR' AND "repairPrice" IS NOT NULL AND "status" NOT IN ('RECEIVED', 'DIAGNOSING', 'QUOTED', 'REJECTED')))
  AND ("status" NOT IN ('QUOTED', 'REJECTED') OR "repairPrice" IS NOT NULL)
  AND ("type" <> 'REPAIR' OR "approvedAt" IS NOT NULL OR ("status" NOT IN ('APPROVED', 'IN_REPAIR', 'AT_COLLEAGUE') AND "outcome" IS DISTINCT FROM 'REPAIRED')));

-- Total (contrato, sección 5): desde READY. Reparada, el mayor entre diagnóstico y reparación; sin reparar, el diagnóstico; servicio
-- rápido, su precio; garantía, 0.
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_total_check" CHECK (
  (("total" IS NOT NULL) = ("status" IN ('READY', 'DELIVERED', 'ABANDONED'))) AND (("outcome" IS NOT NULL) = ("total" IS NOT NULL))
  AND ("total" IS NULL OR "total" = CASE
    WHEN "type" = 'WARRANTY' THEN 0
    WHEN "type" = 'QUICK' THEN "repairPrice"
    WHEN "outcome" = 'REPAIRED' THEN greatest(coalesce("diagnosticPrice", 0), "repairPrice")
    ELSE coalesce("diagnosticPrice", 0) END));

-- Garantía que da la orden, y de qué nace una orden de garantía: exactamente una orden anterior o un reclamo de I-6.
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_warranty_check" CHECK (
  "warrantyDays" BETWEEN 0 AND 3650 AND ("warrantyNote" IS NULL OR length(btrim("warrantyNote")) >= 1)
  AND (("warrantyEndsOn" IS NOT NULL) = ("status" = 'DELIVERED' AND "warrantyDays" > 0 AND coalesce("outcome" = 'REPAIRED', false)))
  AND CASE "type" WHEN 'WARRANTY' THEN ("originOrderId" IS NULL) <> ("warrantyClaimId" IS NULL) WHEN 'REPAIR' THEN "warrantyClaimId" IS NULL
    ELSE "originOrderId" IS NULL AND "warrantyClaimId" IS NULL END
  AND ("originOrderId" IS NULL OR "originOrderId" <> "id")
  AND ("type" = 'WARRANTY' OR NOT "outOfWarranty") AND ("outOfWarranty" = ("outOfWarrantyReason" IS NOT NULL))
  AND ("outOfWarrantyReason" IS NULL OR length(btrim("outOfWarrantyReason")) >= 3));
-- Una sola orden abierta por reclamo.
CREATE UNIQUE INDEX "service_orders_open_claim_key" ON "service_orders"("warrantyClaimId")
  WHERE "warrantyClaimId" IS NOT NULL AND "status" NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED');

ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_valid_check" CHECK (
  "action" IN ('STATUS', 'PRICE_LOWERED', 'UNLOCK_SAVED', 'UNLOCK_VIEWED') AND length(btrim("operationId")) >= 1
  AND (("action" IN ('STATUS', 'PRICE_LOWERED')) = ("orderVersion" IS NOT NULL))
  AND (("action" = 'STATUS') = ("statusVersion" IS NOT NULL)) AND (("action" = 'STATUS') = ("toStatus" IS NOT NULL))
  AND ("statusVersion" IS NULL OR "statusVersion" > 0) AND (("fromStatus" IS NULL) = (coalesce("statusVersion", 1) = 1))
  AND ("reason" IS NULL OR length(btrim("reason")) >= 1) AND ("toStatus" IS DISTINCT FROM 'CANCELLED' OR "reason" IS NOT NULL));

ALTER TABLE "service_order_notes" ADD CONSTRAINT "service_order_notes_body_check" CHECK (length(btrim("body")) >= 1);

-- Fotos: como mucho 8 (una por posición, índice único) y siempre en la carpeta privada de su orden.
ALTER TABLE "service_order_photos" ADD CONSTRAINT "service_order_photos_valid_check" CHECK (
  "position" BETWEEN 0 AND 7 AND "storagePath" ~ ('^' || "ownerId" || '/service/' || "orderId" || '/[0-9a-f-]{36}\.(jpeg|jpg|png|webp)$'));

-- Costos internos: un repuesto (artículo, cantidad y costo copiado) o un colega (nombre, fechas y lo que cobra).
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_valid_check" CHECK (
  ("amount" IS NULL OR "amount" BETWEEN 0 AND 1000000000000)
  AND CASE "kind" WHEN 'PART' THEN "itemId" IS NOT NULL AND "quantity" IS NOT NULL AND "quantity" > 0 AND ("unitCost" IS NULL OR "unitCost" >= 0)
      AND "amount" IS NOT DISTINCT FROM "quantity" * "unitCost" AND (("restockedAt" IS NULL) = ("restockReason" IS NULL))
      AND ("restockReason" IS NULL OR length(btrim("restockReason")) >= 3) AND "colleagueName" IS NULL AND "sentAt" IS NULL AND "returnedAt" IS NULL
    ELSE "colleagueName" IS NOT NULL AND length(btrim("colleagueName")) >= 1 AND "itemId" IS NULL AND "quantity" IS NULL AND "unitCost" IS NULL
      AND "restockedAt" IS NULL AND "restockReason" IS NULL AND ("returnedAt" IS NULL OR ("sentAt" IS NOT NULL AND "returnedAt" >= "sentAt")) END);

-- Movimientos: origen SERVICE_ORDER con su orden y sin venta, lote ni reclamo; los demás orígenes, sin orden. Siempre en «Disponible»
-- (inventory_movements_bucket_check no cambia). Con costo: salida (uso) o entrada (regreso), una de cada; sin costo: entrada de un abandonado.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_origin_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_origin_check" CHECK ("origin" IN ('MANUAL', 'INVENTORY_BATCH', 'SALE', 'WARRANTY', 'SERVICE_ORDER'));
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_batch_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_batch_check" CHECK (
  ("origin" = 'MANUAL'
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL AND "warrantyClaimId" IS NULL)
  OR ("origin" = 'INVENTORY_BATCH'
    AND "batchId" IS NOT NULL AND "batchRowId" IS NOT NULL AND "batchOperationId" IS NOT NULL
    AND "actorUserId" IS NOT NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL AND "warrantyClaimId" IS NULL)
  OR ("origin" = 'SALE'
    AND "saleId" IS NOT NULL AND "saleLineId" IS NOT NULL AND "saleMovementRole" IS NOT NULL
    AND "actorUserId" IS NOT NULL
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL AND "warrantyClaimId" IS NULL)
  OR ("origin" = 'WARRANTY'
    AND "warrantyClaimId" IS NOT NULL AND "actorUserId" IS NOT NULL
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL)
  OR ("origin" = 'SERVICE_ORDER'
    AND "serviceOrderId" IS NOT NULL AND "actorUserId" IS NOT NULL
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL AND "warrantyClaimId" IS NULL)
);
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_service_check" CHECK (
  CASE WHEN "origin" = 'SERVICE_ORDER' THEN "type" = 'IN' OR ("type" = 'OUT' AND "serviceOrderCostId" IS NOT NULL)
    ELSE "serviceOrderId" IS NULL AND "serviceOrderCostId" IS NULL END);
CREATE UNIQUE INDEX "inventory_movements_service_cost_key" ON "inventory_movements"("serviceOrderCostId", "type") WHERE "serviceOrderCostId" IS NOT NULL;
CREATE UNIQUE INDEX "inventory_movements_service_intake_key" ON "inventory_movements"("serviceOrderId") WHERE "serviceOrderId" IS NOT NULL AND "serviceOrderCostId" IS NULL;

-- Unidades con IMEI (para F4-6, nadie las escribe todavía): un equipo propio va al taller y vuelve (IN_REPAIR ya existe); un equipo vendido
-- por la cuenta y abandonado reingresa (SOLD → AVAILABLE) y cierra su línea de venta con SERVICE_REENTRY.
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_valid_check";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_valid_check" CHECK (
  "unitVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED', 'SALE_CANCELLED',
    'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF',
    'WRITE_OFF', 'REPLACED_BY_SUPPLIER', 'WARRANTY_RETURN', 'WARRANTY_EXCHANGE', 'SEND_TO_SERVICE', 'RETURN_FROM_SERVICE', 'SERVICE_REENTRY')
  AND (("fromStatus" IS NULL) = ("unitVersion" = 1)));
ALTER TABLE "sale_line_units" DROP CONSTRAINT "sale_line_units_valid_check";
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_valid_check" CHECK (
  ("releasedAt" IS NULL) = ("releaseKind" IS NULL)
  AND ("releaseKind" IS NULL OR "releaseKind" IN ('CANCELLED', 'RETURNED_RESELLABLE', 'RETURNED_DAMAGED', 'WARRANTY_EXCHANGED', 'SERVICE_REENTRY'))
  AND (("returnId" IS NOT NULL) = ("releaseKind" IN ('RETURNED_RESELLABLE', 'RETURNED_DAMAGED')))
  AND ("unitCost" IS NULL OR "unitCost" >= 0));

-- Reclamos de I-6: se enviaron al taller, o volvieron de él sin arreglo.
ALTER TABLE "warranty_claim_events" DROP CONSTRAINT "warranty_claim_events_valid_check";
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_valid_check" CHECK (
  "claimVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('OPENED', 'EXCHANGED', 'REJECTED', 'CLOSED', 'SENT_TO_SERVICE', 'RETURNED_FROM_SERVICE')
  AND (("fromStatus" IS NULL) = ("claimVersion" = 1)));

-- ---- Privacidad (S-3): tablas nuevas en la lista de excepciones ----

-- El cliente de una orden: el suyo o, en una garantía de un producto vendido sin cliente en la orden, el de esa venta.
CREATE FUNCTION privacy_service_order_customer("order" text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(o."customerId", privacy_claim_customer(o."warrantyClaimId")) FROM service_orders o WHERE o.id = "order" $$;

-- Mismo cuerpo que en 20261211100000_privacy_cleanup, con las tablas de Servicio técnico y los movimientos de una orden.
CREATE OR REPLACE FUNCTION privacy_update_ok(tbl text, o jsonb, n jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE rid text := o ->> 'id'; anon jsonb; owner text := o ->> 'ownerId'; customer text;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  CASE tbl
    WHEN 'sale_payment_entries' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
      customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_debt_customer(o ->> 'openingDebtId'));
    WHEN 'customer_credit_entries' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'customer_receipts' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'receivable_due_date_changes' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_debt_customer(o ->> 'openingDebtId'));
    WHEN 'customer_opening_debts' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'voidReason', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'warranty_claims' THEN
      anon := jsonb_build_object('customerReason', privacy_text(rid), 'outOfWarrantyReason', privacy_text(rid), 'resolutionReason', privacy_text(rid));
      customer := privacy_sale_customer(o ->> 'saleId');
    WHEN 'warranty_claim_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := privacy_claim_customer(o ->> 'claimId');
    WHEN 'inventory_unit_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := privacy_sale_customer(o ->> 'saleId');
    WHEN 'inventory_movements' THEN
      anon := jsonb_build_object('reason', privacy_text(rid), 'supplierName', privacy_text(rid), 'supplierNote', privacy_text(rid));
      owner := (SELECT "userId" FROM inventory_items WHERE inventory_items.id = o ->> 'itemId');
      -- A customer only reaches the reason of a movement of its own sale or warranty exchange (the supplier is never of a customer).
      IF (o -> 'supplierName') IS NOT DISTINCT FROM (n -> 'supplierName') AND (o -> 'supplierNote') IS NOT DISTINCT FROM (n -> 'supplierNote') THEN
        customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_claim_customer(o ->> 'warrantyClaimId'), privacy_service_order_customer(o ->> 'serviceOrderId'));
      END IF;
    -- IMEI and serial: only the closure of the account. «Anonimizar cliente» keeps them (owner's decision of 10/12/2026, docs/s-1-diagnostico.md 11.4).
    WHEN 'inventory_units' THEN
      -- The new IMEI is accepted when it is an anonymous code of this unit and slot (any probe); otherwise the comparison fails.
      anon := jsonb_build_object('imei1', CASE WHEN privacy_imei_ok(rid, 1, n ->> 'imei1') THEN n -> 'imei1' ELSE to_jsonb(privacy_imei(rid, 1)) END,
        'imei2', CASE WHEN privacy_imei_ok(rid, 2, n ->> 'imei2') THEN n -> 'imei2' ELSE to_jsonb(privacy_imei(rid, 2)) END,
        'serial', privacy_serial(rid), 'note', privacy_text(rid));
    WHEN 'sale_line_units' THEN
      anon := jsonb_build_object('imei1', CASE WHEN privacy_imei_ok(o ->> 'unitId', 1, n ->> 'imei1') THEN n -> 'imei1' ELSE to_jsonb(privacy_imei(o ->> 'unitId', 1)) END,
        'imei2', CASE WHEN privacy_imei_ok(o ->> 'unitId', 2, n ->> 'imei2') THEN n -> 'imei2' ELSE to_jsonb(privacy_imei(o ->> 'unitId', 2)) END,
        'serial', privacy_serial(o ->> 'unitId'));
    WHEN 'expenses' THEN
      -- With the supplier and the payment, the owner's own text (description, reasons to skip or void): only the closure reaches them.
      anon := jsonb_build_object('supplierName', privacy_text(rid), 'paymentReference', privacy_text(rid), 'paymentMethodNote', privacy_text(rid),
        'description', privacy_text(rid), 'skipReason', privacy_text(rid), 'voidReason', privacy_text(rid));
    WHEN 'scheduled_expense_payments' THEN
      anon := jsonb_build_object('supplierName', privacy_text(rid), 'paymentMethodNote', privacy_text(rid), 'description', privacy_text(rid), 'cancelReason', privacy_text(rid));
    -- Servicio técnico (F4-1). IMEI and serial of the customer's device: NULL («Anonimizar cliente», owner's decision of 15/12/2026) or the
    -- anonymous code of S-3 derived from the order (closure). The copy of the seller and the printed terms are the business's: only the closure.
    WHEN 'service_orders' THEN
      anon := jsonb_build_object('customerNameSnapshot', privacy_name(), 'customerPhoneSnapshot', NULL, 'deviceImei', privacy_imei(rid, 1), 'deviceSerial', privacy_serial(rid),
        'unlockSecret', NULL, 'reportedFault', privacy_text(rid), 'intakeNotes', privacy_text(rid), 'accessoriesNote', privacy_text(rid), 'workDescription', privacy_text(rid),
        'approvalNote', privacy_text(rid), 'cancelReason', privacy_text(rid), 'warrantyNote', privacy_text(rid), 'outOfWarrantyReason', privacy_text(rid),
        'sellerNameSnapshot', NULL, 'sellerPhoneSnapshot', NULL, 'sellerAddressSnapshot', NULL, 'sellerNitSnapshot', NULL, 'termsSnapshot', NULL);
      IF (o ->> 'sellerNameSnapshot', o ->> 'sellerPhoneSnapshot', o ->> 'sellerAddressSnapshot', o ->> 'sellerNitSnapshot', o ->> 'termsSnapshot')
         IS NOT DISTINCT FROM (n ->> 'sellerNameSnapshot', n ->> 'sellerPhoneSnapshot', n ->> 'sellerAddressSnapshot', n ->> 'sellerNitSnapshot', n ->> 'termsSnapshot') THEN
        customer := privacy_service_order_customer(rid);
      END IF;
    WHEN 'service_order_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_notes' THEN
      anon := jsonb_build_object('body', privacy_text(rid));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_costs' THEN
      anon := jsonb_build_object('restockReason', privacy_text(rid), 'colleagueName', privacy_text(rid));
      -- The colleague is a third party, not the customer: only the closure reaches that name.
      IF (o -> 'colleagueName') IS NOT DISTINCT FROM (n -> 'colleagueName') THEN customer := privacy_service_order_customer(o ->> 'orderId'); END IF;
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

-- ---- Triggers ----

CREATE FUNCTION service_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RAISE EXCEPTION 'SERVICE_SETTINGS_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF NEW."ownerId" <> OLD."ownerId" OR NEW."lastOrderNumber" - OLD."lastOrderNumber" NOT IN (0, 1) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_NUMBER' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_settings_guard BEFORE UPDATE OR DELETE ON "service_settings" FOR EACH ROW EXECUTE FUNCTION service_settings_guard();

CREATE FUNCTION service_status_final(s "ServiceOrderStatus") RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT s::text IN ('DELIVERED', 'ABANDONED', 'CANCELLED') $$;

-- Transiciones del contrato, sección 4. Una garantía no se cotiza: de diagnóstico pasa a reparación.
CREATE FUNCTION service_transition_ok(t "ServiceOrderType", f "ServiceOrderStatus", n "ServiceOrderStatus") RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT NOT service_status_final(f) AND (
    n::text = 'CANCELLED'
    OR (f::text = 'READY' AND n::text IN ('DELIVERED', 'ABANDONED'))
    OR (t::text = 'QUICK' AND f::text = 'RECEIVED' AND n::text IN ('READY', 'DELIVERED'))
    OR (t::text <> 'QUICK' AND (
      (f::text NOT IN ('READY', 'NOT_REPAIRABLE') AND n::text = 'NOT_REPAIRABLE')
      OR (f::text || '>' || n::text) IN ('RECEIVED>DIAGNOSING', 'IN_REPAIR>AT_COLLEAGUE', 'AT_COLLEAGUE>IN_REPAIR', 'IN_REPAIR>READY', 'AT_COLLEAGUE>READY', 'NOT_REPAIRABLE>READY')))
    OR (t::text = 'REPAIR' AND (f::text || '>' || n::text) IN ('DIAGNOSING>QUOTED', 'QUOTED>APPROVED', 'QUOTED>REJECTED', 'REJECTED>READY', 'APPROVED>IN_REPAIR',
      'APPROVED>QUOTED', 'IN_REPAIR>QUOTED', 'AT_COLLEAGUE>QUOTED'))
    OR (t::text = 'WARRANTY' AND f::text = 'DIAGNOSING' AND n::text = 'IN_REPAIR')) $$;

-- La orden. Alta: RECEIVED, con el número que acaba de dar el contador. Cambios: identidad, origen y copia del vendedor fijos; transiciones
-- del contrato; el precio aprobado se puede bajar sin otra aprobación (con su evento PRICE_LOWERED) y solo sube volviendo a QUOTED, que borra
-- la aprobación (decisión del dueño, 16/12/2026); un estado final ya no cambia, salvo el enlace de «Pasar a inventario». El trigger pone versiones, fechas de estado, resultado y fin de garantía, y borra la contraseña en un estado final.
CREATE FUNCTION service_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE now_utc timestamp(3) := CURRENT_TIMESTAMP AT TIME ZONE 'UTC'; today date := (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date; origin RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SERVICE_ORDER_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'RECEIVED' THEN RAISE EXCEPTION 'SERVICE_ORDER_TRANSITION' USING ERRCODE = '23514'; END IF;
    IF NEW."number" IS DISTINCT FROM (SELECT "lastOrderNumber" FROM service_settings WHERE "ownerId" = NEW."ownerId") THEN
      RAISE EXCEPTION 'SERVICE_ORDER_NUMBER' USING ERRCODE = '23514';
    END IF;
    IF NEW."type" = 'WARRANTY' AND NEW."originOrderId" IS NOT NULL THEN
      SELECT "status", "warrantyEndsOn" INTO origin FROM service_orders WHERE "id" = NEW."originOrderId" AND "ownerId" = NEW."ownerId";
      IF origin."status" IS DISTINCT FROM 'DELIVERED' THEN RAISE EXCEPTION 'SERVICE_ORDER_ORIGIN' USING ERRCODE = '23514'; END IF;
      IF NOT NEW."outOfWarranty" AND (origin."warrantyEndsOn" IS NULL OR origin."warrantyEndsOn" < today) THEN
        RAISE EXCEPTION 'SERVICE_ORDER_OUT_OF_WARRANTY' USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW."version" := 1; NEW."statusVersion" := 1; NEW."readyAt" := NULL; NEW."outcome" := NULL; NEW."warrantyEndsOn" := NULL;
  ELSE
    IF service_status_final(OLD."status") THEN
      IF OLD."status" <> 'ABANDONED' OR OLD."stockItemId" IS NOT NULL OR NEW."stockItemId" IS NULL
         OR (to_jsonb(NEW) - ARRAY['stockItemId', 'stockUnitId', 'updatedAt', 'version']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['stockItemId', 'stockUnitId', 'updatedAt', 'version']) THEN
        RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514';
      END IF;
      NEW."version" := OLD."version" + 1;
      RETURN NEW;
    END IF;
    IF (NEW."id", NEW."ownerId", NEW."number", NEW."type", NEW."originOrderId", NEW."warrantyClaimId", NEW."outOfWarranty", NEW."outOfWarrantyReason", NEW."abandonDays",
        NEW."sellerNameSnapshot", NEW."sellerPhoneSnapshot", NEW."sellerAddressSnapshot", NEW."sellerNitSnapshot", NEW."termsSnapshot", NEW."createdById", NEW."createdAt")
       IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."number", OLD."type", OLD."originOrderId", OLD."warrantyClaimId", OLD."outOfWarranty", OLD."outOfWarrantyReason", OLD."abandonDays",
        OLD."sellerNameSnapshot", OLD."sellerPhoneSnapshot", OLD."sellerAddressSnapshot", OLD."sellerNitSnapshot", OLD."termsSnapshot", OLD."createdById", OLD."createdAt") THEN
      RAISE EXCEPTION 'SERVICE_ORDER_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + 1; NEW."statusVersion" := OLD."statusVersion"; NEW."readyAt" := OLD."readyAt"; NEW."outcome" := OLD."outcome"; NEW."warrantyEndsOn" := NULL;
    IF NEW."status" <> OLD."status" THEN
      IF NOT service_transition_ok(OLD."type", OLD."status", NEW."status") THEN RAISE EXCEPTION 'SERVICE_ORDER_TRANSITION' USING ERRCODE = '23514'; END IF;
      NEW."statusVersion" := OLD."statusVersion" + 1;
      IF NEW."status" = 'READY' THEN NEW."readyAt" := now_utc; END IF;
      IF NEW."status" IN ('READY', 'DELIVERED') AND OLD."status" <> 'READY' THEN
        NEW."outcome" := CASE WHEN OLD."status" IN ('REJECTED', 'NOT_REPAIRABLE') THEN 'NOT_REPAIRED' ELSE 'REPAIRED' END;
      END IF;
      IF NEW."status" = 'ABANDONED' AND now_utc < OLD."readyAt" + make_interval(days => OLD."abandonDays") THEN
        RAISE EXCEPTION 'SERVICE_ORDER_ABANDON_EARLY' USING ERRCODE = '23514';
      END IF;
      IF NEW."status" = 'CANCELLED' THEN NEW."outcome" := NULL; NEW."total" := NULL; END IF;
      -- Back to a quote: the price may change and it has to be approved again.
      IF NEW."status" = 'QUOTED' THEN NEW."approvalMethod" := NULL; NEW."approvedAt" := NULL; NEW."approvalNote" := NULL; END IF;
      IF service_status_final(NEW."status") THEN NEW."unlockSecret" := NULL; END IF;
      IF NEW."status" = 'DELIVERED' AND NEW."warrantyDays" > 0 AND NEW."outcome" = 'REPAIRED' THEN NEW."warrantyEndsOn" := today + NEW."warrantyDays"; END IF;
    END IF;
    IF NOT (OLD."status" = 'QUOTED' AND NEW."status" = 'APPROVED') AND NEW."status" <> 'QUOTED'
       AND (NEW."approvalMethod", NEW."approvedAt", NEW."approvalNote") IS DISTINCT FROM (OLD."approvalMethod", OLD."approvedAt", OLD."approvalNote") THEN
      RAISE EXCEPTION 'SERVICE_ORDER_APPROVAL' USING ERRCODE = '23514';
    END IF;
    -- Prices move freely until the customer answers the quote. Afterwards they only go down, without a new approval and in a change of their own
    -- (never together with a status, so each one has its event); the repair price, only once approved. To go up, back to QUOTED.
    IF OLD."type" = 'REPAIR' AND NEW."status" <> 'QUOTED' AND OLD."status" NOT IN ('RECEIVED', 'DIAGNOSING')
       AND (NEW."repairPrice", coalesce(NEW."diagnosticPrice", 0)) IS DISTINCT FROM (OLD."repairPrice", coalesce(OLD."diagnosticPrice", 0))
       AND (NEW."status" <> OLD."status" OR coalesce(NEW."diagnosticPrice", 0) > coalesce(OLD."diagnosticPrice", 0)
         OR (NEW."repairPrice" IS DISTINCT FROM OLD."repairPrice" AND NOT coalesce(OLD."approvedAt" IS NOT NULL AND NEW."repairPrice" < OLD."repairPrice", false))) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PRICE_APPROVED' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- State dates: only the one of its state, set here.
  NEW."deliveredAt" := CASE WHEN NEW."status" = 'DELIVERED' THEN now_utc END;
  NEW."abandonedAt" := CASE WHEN NEW."status" = 'ABANDONED' THEN now_utc END;
  NEW."cancelledAt" := CASE WHEN NEW."status" = 'CANCELLED' THEN now_utc END;
  IF NEW."customerId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."customerId" IS DISTINCT FROM OLD."customerId")
     AND EXISTS (SELECT 1 FROM customers WHERE id = NEW."customerId" AND "anonymizedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'CUSTOMER_ANONYMIZED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_guard_insert BEFORE INSERT ON "service_orders" FOR EACH ROW EXECUTE FUNCTION service_order_guard();
CREATE TRIGGER service_order_guard BEFORE UPDATE ON "service_orders" FOR EACH ROW
  WHEN (NOT privacy_update_ok('service_orders', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION service_order_guard();
CREATE TRIGGER service_order_guard_delete BEFORE DELETE ON "service_orders" FOR EACH ROW EXECUTE FUNCTION service_order_guard();

-- Eventos: solo inserción, en cadena, con los precios y la versión de la orden en ese momento. PRICE_LOWERED exige una bajada real frente al
-- evento con precio anterior. Ninguno guarda el valor de la contraseña.
CREATE FUNCTION service_order_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "ServiceOrderStatus"; current_order RECORD; priced RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'SERVICE_ORDER_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  SELECT "status", "version", "diagnosticPrice", "repairPrice" INTO current_order FROM service_orders WHERE "id" = NEW."orderId";
  IF NEW."action" = 'STATUS' THEN
    IF NEW."statusVersion" > 1 THEN
      SELECT "toStatus" INTO previous FROM service_order_events WHERE "orderId" = NEW."orderId" AND "statusVersion" = NEW."statusVersion" - 1;
      IF previous IS NULL OR previous IS DISTINCT FROM NEW."fromStatus" THEN RAISE EXCEPTION 'SERVICE_ORDER_HISTORY_GAP' USING ERRCODE = '23514'; END IF;
    ELSIF NEW."toStatus" <> 'RECEIVED' THEN
      RAISE EXCEPTION 'SERVICE_ORDER_TRANSITION' USING ERRCODE = '23514';
    END IF;
  ELSIF service_status_final(current_order."status") THEN
    RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514';
  ELSIF NEW."action" = 'PRICE_LOWERED' THEN
    SELECT "diagnosticPrice", "repairPrice" INTO priced FROM service_order_events
      WHERE "orderId" = NEW."orderId" AND "orderVersion" < current_order."version" ORDER BY "orderVersion" DESC LIMIT 1;
    IF current_order."status" IN ('RECEIVED', 'DIAGNOSING', 'QUOTED')
       OR NOT (coalesce(current_order."repairPrice" < priced."repairPrice", false) OR coalesce(current_order."diagnosticPrice", 0) < coalesce(priced."diagnosticPrice", 0)) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PRICE_NOT_LOWERED' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."action" IN ('STATUS', 'PRICE_LOWERED') THEN
    NEW."orderVersion" := current_order."version"; NEW."diagnosticPrice" := current_order."diagnosticPrice"; NEW."repairPrice" := current_order."repairPrice";
  ELSE
    NEW."orderVersion" := NULL; NEW."diagnosticPrice" := NULL; NEW."repairPrice" := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_event_guard_insert BEFORE INSERT ON "service_order_events" FOR EACH ROW EXECUTE FUNCTION service_order_event_guard();
CREATE TRIGGER service_order_event_guard BEFORE UPDATE ON "service_order_events" FOR EACH ROW
  WHEN (NOT privacy_update_ok('service_order_events', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION service_order_event_guard();
CREATE TRIGGER service_order_event_guard_delete BEFORE DELETE ON "service_order_events" FOR EACH ROW EXECUTE FUNCTION service_order_event_guard();
CREATE TRIGGER service_order_event_no_truncate BEFORE TRUNCATE ON "service_order_events" FOR EACH STATEMENT EXECUTE FUNCTION service_order_event_guard();

-- Al confirmar la transacción: cada versión de estado tiene su evento, y el último es el estado actual.
CREATE FUNCTION service_order_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_status "ServiceOrderStatus"; current_version INTEGER;
BEGIN
  SELECT "status", "statusVersion" INTO current_status, current_version FROM service_orders WHERE "id" = NEW."id";
  IF (SELECT count(*) FROM service_order_events WHERE "orderId" = NEW."id" AND "action" = 'STATUS') <> current_version
     OR NOT EXISTS (SELECT 1 FROM service_order_events WHERE "orderId" = NEW."id" AND "statusVersion" = current_version AND "toStatus" = current_status) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_history AFTER INSERT OR UPDATE OF "status" ON "service_orders" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION service_order_history();

-- Al confirmar la transacción: cada bajada de precio posterior a la respuesta del cliente tiene su evento, con la versión que dejó.
CREATE FUNCTION service_order_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_order_events WHERE "orderId" = NEW."id" AND "orderVersion" = NEW."version" AND "action" = 'PRICE_LOWERED') THEN
    RAISE EXCEPTION 'SERVICE_ORDER_PRICE_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_price_history AFTER UPDATE ON "service_orders" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."type" = 'REPAIR' AND NEW."status" <> 'QUOTED' AND OLD."status" NOT IN ('RECEIVED', 'DIAGNOSING')
    AND (NEW."repairPrice", coalesce(NEW."diagnosticPrice", 0)) IS DISTINCT FROM (OLD."repairPrice", coalesce(OLD."diagnosticPrice", 0)))
  EXECUTE FUNCTION service_order_price_history();

-- Bitácora: solo inserción, y no sobre una orden final (así no entran datos nuevos de un cliente ya anonimizado).
CREATE FUNCTION service_order_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'SERVICE_ORDER_NOTE_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF (SELECT service_status_final("status") FROM service_orders WHERE "id" = NEW."orderId") THEN RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_note_guard_insert BEFORE INSERT ON "service_order_notes" FOR EACH ROW EXECUTE FUNCTION service_order_note_guard();
CREATE TRIGGER service_order_note_guard BEFORE UPDATE ON "service_order_notes" FOR EACH ROW
  WHEN (NOT privacy_update_ok('service_order_notes', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION service_order_note_guard();
CREATE TRIGGER service_order_note_guard_delete BEFORE DELETE ON "service_order_notes" FOR EACH ROW EXECUTE FUNCTION service_order_note_guard();
CREATE TRIGGER service_order_note_no_truncate BEFORE TRUNCATE ON "service_order_notes" FOR EACH STATEMENT EXECUTE FUNCTION service_order_note_guard();

-- Fotos: se agregan mientras la orden está abierta; se pueden quitar siempre (su archivo lo borra la cola de limpieza).
CREATE FUNCTION service_order_photo_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT service_status_final("status") FROM service_orders WHERE "id" = NEW."orderId") THEN RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_photo_guard BEFORE INSERT OR UPDATE ON "service_order_photos" FOR EACH ROW EXECUTE FUNCTION service_order_photo_guard();

-- Costos internos: congelados en un estado final. Un repuesto usado solo puede volver una vez; de un colega cambian nombre, fechas e importe.
CREATE FUNCTION service_order_cost_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF (SELECT service_status_final("status") FROM service_orders WHERE "id" = NEW."orderId") THEN RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."restockedAt" IS NOT NULL THEN RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    IF NEW."kind" = 'PART' AND NOT EXISTS (SELECT 1 FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId"
        WHERE i."id" = NEW."itemId" AND i."userId" = NEW."ownerId" AND p."kind" = 'QUANTITY') THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PART_KIND' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."id", NEW."ownerId", NEW."orderId", NEW."kind", NEW."itemId", NEW."quantity", NEW."unitCost", NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."orderId", OLD."kind", OLD."itemId", OLD."quantity", OLD."unitCost", OLD."createdById", OLD."createdAt")
     OR (OLD."restockedAt" IS NOT NULL AND (NEW."restockedAt", NEW."restockReason") IS DISTINCT FROM (OLD."restockedAt", OLD."restockReason")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_cost_guard_insert BEFORE INSERT ON "service_order_costs" FOR EACH ROW EXECUTE FUNCTION service_order_cost_guard();
CREATE TRIGGER service_order_cost_guard BEFORE UPDATE ON "service_order_costs" FOR EACH ROW
  WHEN (NOT privacy_update_ok('service_order_costs', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION service_order_cost_guard();
CREATE TRIGGER service_order_cost_guard_delete BEFORE DELETE ON "service_order_costs" FOR EACH ROW EXECUTE FUNCTION service_order_cost_guard();

-- Al confirmar la transacción, existencias y órdenes cuadran: un repuesto tiene su salida y, si volvió, su entrada, del mismo artículo, cantidad y
-- cuenta; la entrada de un abandonado es la del artículo (y unidad) que guarda su orden.
CREATE FUNCTION service_order_stock_check(p_cost text, p_order text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c RECORD; o RECORD;
BEGIN
  IF p_cost IS NOT NULL THEN
    SELECT * INTO c FROM service_order_costs WHERE "id" = p_cost;
    IF c."kind" = 'PART' AND ((SELECT count(*) FROM inventory_movements m WHERE m."serviceOrderCostId" = p_cost) <> CASE WHEN c."restockedAt" IS NULL THEN 1 ELSE 2 END
        OR NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderCostId" = p_cost AND m."type" = 'OUT')) OR c."kind" = 'COLLEAGUE' AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderCostId" = p_cost)
       OR EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderCostId" = p_cost AND (m."itemId" <> c."itemId" OR m."quantity" <> c."quantity")) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PART_MOVEMENT' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT "stockItemId", "stockUnitId" INTO o FROM service_orders WHERE "id" = p_order;
    IF (o."stockItemId" IS NOT NULL) IS DISTINCT FROM EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderId" = p_order AND m."serviceOrderCostId" IS NULL)
       OR EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderId" = p_order AND m."serviceOrderCostId" IS NULL
                   AND (m."itemId", m."unitId") IS DISTINCT FROM (o."stockItemId", o."stockUnitId")) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_STOCK_MOVEMENT' USING ERRCODE = '23514';
    END IF;
  END IF;
END $$;
CREATE FUNCTION service_order_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'service_order_costs' THEN PERFORM service_order_stock_check(NEW."id", NEW."orderId");
  ELSIF TG_TABLE_NAME = 'service_orders' THEN PERFORM service_order_stock_check(NULL, NEW."id");
  ELSE PERFORM service_order_stock_check(NEW."serviceOrderCostId", NEW."serviceOrderId");
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_cost_stock AFTER INSERT OR UPDATE OF "restockedAt" ON "service_order_costs" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION service_order_stock();
CREATE CONSTRAINT TRIGGER service_order_intake_stock AFTER UPDATE OF "stockItemId" ON "service_orders" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."stockItemId" IS NOT NULL) EXECUTE FUNCTION service_order_stock();
CREATE CONSTRAINT TRIGGER inventory_movement_service_stock AFTER INSERT ON "inventory_movements" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."serviceOrderId" IS NOT NULL) EXECUTE FUNCTION service_order_stock();

-- Garantías de I-6. Mismo cuerpo que en 20261204100000_warranties, con las salidas de IN_SERVICE: CLOSED (reparado y entregado) u OPEN (sin
-- arreglo u orden cancelada: vuelven el cambio y el rechazo), guardando la resolución al salir.
CREATE OR REPLACE FUNCTION warranty_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'WARRANTY_CLAIM_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."id" = NEW."saleLineId" AND l."saleId" = NEW."saleId" AND l."inventoryItemId" = NEW."itemId") THEN
      RAISE EXCEPTION 'WARRANTY_CLAIM_LINE' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> 'OPEN' THEN RAISE EXCEPTION 'WARRANTY_CLAIM_TRANSITION' USING ERRCODE = '23514'; END IF;
    NEW."version" := 1;
    RETURN NEW;
  END IF;
  IF (NEW."id", NEW."ownerId", NEW."saleId", NEW."saleLineId", NEW."itemId", NEW."unitId", NEW."warrantyId", NEW."customerReason", NEW."outOfWarranty", NEW."outOfWarrantyReason", NEW."openedById", NEW."createdAt")
      IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."saleId", OLD."saleLineId", OLD."itemId", OLD."unitId", OLD."warrantyId", OLD."customerReason", OLD."outOfWarranty", OLD."outOfWarrantyReason", OLD."openedById", OLD."createdAt")
     OR (OLD."status" NOT IN ('OPEN', 'IN_SERVICE') AND (NEW."resolutionReason", NEW."replacementUnitId", NEW."resolvedById", NEW."resolvedAt") IS DISTINCT FROM (OLD."resolutionReason", OLD."replacementUnitId", OLD."resolvedById", OLD."resolvedAt")) THEN
    RAISE EXCEPTION 'WARRANTY_CLAIM_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('EXCHANGED', 'REJECTED', 'IN_SERVICE')) OR (OLD."status" IN ('EXCHANGED', 'REJECTED') AND NEW."status" = 'CLOSED')
            OR (OLD."status" = 'IN_SERVICE' AND NEW."status" IN ('CLOSED', 'OPEN'))) THEN
      RAISE EXCEPTION 'WARRANTY_CLAIM_TRANSITION' USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + 1;
  ELSE
    NEW."version" := OLD."version";
  END IF;
  RETURN NEW;
END $$;

-- Al confirmar la transacción: un reclamo está IN_SERVICE si, y solo si, tiene una orden de garantía abierta.
CREATE FUNCTION service_order_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE claim text := to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'warranty_claims' THEN 'id' ELSE 'warrantyClaimId' END;
BEGIN
  IF (SELECT "status" = 'IN_SERVICE' FROM warranty_claims WHERE "id" = claim)
     IS DISTINCT FROM EXISTS (SELECT 1 FROM service_orders WHERE "warrantyClaimId" = claim AND NOT service_status_final("status")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_CLAIM' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_claim AFTER INSERT OR UPDATE OF "status" ON "service_orders" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."warrantyClaimId" IS NOT NULL) EXECUTE FUNCTION service_order_claim();
CREATE CONSTRAINT TRIGGER warranty_claim_service_order AFTER UPDATE OF "status" ON "warranty_claims" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" = 'IN_SERVICE' OR NEW."status" = 'IN_SERVICE') EXECUTE FUNCTION service_order_claim();

COMMIT;
