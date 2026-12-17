-- Servicio técnico, F4-5 (docs/service-contract.md, 21; runbook docs/despliegue-f4-5.md). Aditiva, una transacción.
--   "SaleLine"."serviceOrderId": la línea de una venta que cobra una orden de servicio, sin artículo de inventario. "inventoryItemId" pasa a
--     aceptar NULL, solo para esas líneas. Una orden tiene como mucho una venta.
--   customer_credit_entries."serviceOrderId" y el tipo SERVICE_ADVANCE: el anticipo de una orden, que es saldo a favor del cliente. Mientras la
--     orden está abierta queda reservado para ella: la base no deja usarlo en otra cosa.
--   service_order_costs."installedAt": el repuesto «quedó instalado».
--   service_order_events: DEVICE_CORRECTED (marca y modelo, con antes y después), PART_INSTALLED y SALE_RETURNED.
--   Reemplaza dos CHECK (solo admiten valores nuevos) y cuatro funciones.
-- No copia, cambia ni borra ninguna fila. El fiado (service_settings."allowCredit") ya existe desde F4-1. Requiere F4-2b.
-- PostgreSQL no puede usar un valor de enum en la transacción que lo crea: las reglas comparan "kind"::text.
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "CustomerCreditEntryKind" ADD VALUE 'SERVICE_ADVANCE';

-- AlterTable
ALTER TABLE "SaleLine" ADD COLUMN     "serviceOrderId" TEXT,
ALTER COLUMN "inventoryItemId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "customer_credit_entries" ADD COLUMN     "serviceOrderId" TEXT;

-- AlterTable
ALTER TABLE "service_order_costs" ADD COLUMN     "installedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "SaleLine_serviceOrderId_key" ON "SaleLine"("serviceOrderId");

-- CreateIndex
CREATE INDEX "customer_credit_entries_serviceOrderId_ownerId_idx" ON "customer_credit_entries"("serviceOrderId", "ownerId");

-- AddForeignKey
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_serviceOrderId_fkey" FOREIGN KEY ("serviceOrderId") REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_serviceOrderId_ownerId_fkey" FOREIGN KEY ("serviceOrderId", "ownerId") REFERENCES "service_orders"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Reglas que Prisma no representa ----

-- Una línea vende un artículo o cobra una orden, nunca las dos cosas ni ninguna. La de una orden: una unidad, sin rebaja, precio de lista ni
-- oferta, y con su costo. Las líneas de artículos conservan sus reglas.
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_service_order_check" CHECK (
  ("inventoryItemId" IS NULL) = ("serviceOrderId" IS NOT NULL)
  AND ("serviceOrderId" IS NULL OR ("quantity" = 1 AND "unitDiscount" = 0 AND "unitPrice" > 0 AND "unitCost" IS NOT NULL AND "listPrice" IS NULL
    AND "discountReason" IS NULL AND NOT "offerApplied" AND "commercialTermsVersion" = 0)));

ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_installed_check" CHECK ("installedAt" IS NULL OR "kind" = 'PART');

-- Saldo a favor: como en 20261130100000_receivables_portfolio, más el anticipo de una orden (con medio de pago) y su reverso.
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_kind_check";
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_kind_check" CHECK (
     ("kind"::text IN ('FROM_SALE', 'USED') AND ("saleId" IS NULL) <> ("openingDebtId" IS NULL) AND "method" IS NULL AND "reference" IS NULL
      AND "reversesEntryId" IS NULL AND "reason" IS NULL AND "serviceOrderId" IS NULL)
  OR ("kind"::text = 'REFUND' AND "saleId" IS NULL AND "openingDebtId" IS NULL AND "method" IS NOT NULL AND "reversesEntryId" IS NULL AND "serviceOrderId" IS NULL)
  OR ("kind"::text = 'SERVICE_ADVANCE' AND "serviceOrderId" IS NOT NULL AND "saleId" IS NULL AND "openingDebtId" IS NULL AND "method" IS NOT NULL
      AND "reversesEntryId" IS NULL AND "reason" IS NULL)
  OR ("kind"::text = 'REVERSAL' AND num_nonnulls("saleId", "openingDebtId", "serviceOrderId") <= 1 AND "method" IS NULL AND "reference" IS NULL
      AND "reversesEntryId" IS NOT NULL AND "reason" IS NOT NULL));

-- Mismo cuerpo que en 20261130100000_receivables_portfolio. El anticipo se recibe y se anula con la orden abierta, y es del cliente de la orden.
CREATE OR REPLACE FUNCTION customer_credit_entry_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE reversed RECORD; ordered RECORD;
BEGIN
  IF NEW."kind" = 'REVERSAL' THEN
    SELECT "kind", "amount", "saleId", "openingDebtId", "serviceOrderId" INTO reversed FROM "customer_credit_entries" WHERE "id" = NEW."reversesEntryId";
    IF reversed."kind" = 'REVERSAL' OR reversed."amount" <> NEW."amount" OR NEW."saleId" IS DISTINCT FROM reversed."saleId"
       OR NEW."openingDebtId" IS DISTINCT FROM reversed."openingDebtId" OR NEW."serviceOrderId" IS DISTINCT FROM reversed."serviceOrderId" THEN
      RAISE EXCEPTION 'CUSTOMER_CREDIT_REVERSAL_INVALID' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."serviceOrderId" IS NOT NULL THEN
    SELECT "customerId", service_status_final("status") AS final INTO ordered FROM service_orders WHERE "id" = NEW."serviceOrderId";
    IF ordered.final OR ordered."customerId" IS DISTINCT FROM NEW."customerId" THEN RAISE EXCEPTION 'SERVICE_ADVANCE_ORDER' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- Anticipos de las órdenes abiertas de un cliente: la parte de su saldo a favor que está reservada. Al terminar la orden deja de estarlo.
CREATE FUNCTION customer_credit_reserved("customer" TEXT) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(c."amount"), 0) FROM customer_credit_entries c JOIN service_orders s ON s."id" = c."serviceOrderId"
   WHERE c."customerId" = "customer" AND c."kind"::text = 'SERVICE_ADVANCE' AND NOT service_status_final(s."status")
     AND NOT EXISTS (SELECT 1 FROM customer_credit_entries r WHERE r."reversesEntryId" = c."id") $$;

-- Mismo cuerpo que en 20261130100000_receivables_portfolio. El anticipo suma, y al confirmar la transacción el saldo nunca baja de lo reservado.
CREATE OR REPLACE FUNCTION customer_credit_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE balance NUMERIC;
BEGIN
  SELECT coalesce(sum(CASE
      WHEN c."kind"::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN c."amount"
      WHEN c."kind" IN ('USED', 'REFUND') THEN -c."amount"
      WHEN o."kind"::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN -c."amount"
      ELSE c."amount" END), 0) INTO balance
    FROM "customer_credit_entries" c LEFT JOIN "customer_credit_entries" o ON o."id" = c."reversesEntryId"
   WHERE c."customerId" = NEW."customerId";
  IF balance < 0 THEN RAISE EXCEPTION 'CUSTOMER_CREDIT_NEGATIVE' USING ERRCODE = '23514'; END IF;
  IF balance < customer_credit_reserved(NEW."customerId") THEN RAISE EXCEPTION 'CUSTOMER_CREDIT_RESERVED' USING ERRCODE = '23514'; END IF;
  IF (NEW."saleId" IS NOT NULL OR NEW."openingDebtId" IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM "sale_payment_entries" e WHERE e."creditEntryId" = NEW."id") THEN
    RAISE EXCEPTION 'CUSTOMER_CREDIT_UNPAIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- Al confirmar la transacción: la venta de una orden es de su misma cuenta y cliente, la orden quedó entregada, se cobró su total y el costo es
-- la suma de sus costos internos (los repuestos devueltos no cuentan).
CREATE FUNCTION sale_line_service_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_orders o JOIN "Sale" s ON s."id" = NEW."saleId" AND s."userId" = o."ownerId" AND s."customerId" IS NOT DISTINCT FROM o."customerId"
      WHERE o."id" = NEW."serviceOrderId" AND o."status" = 'DELIVERED' AND o."total" = NEW."lineTotal" AND s."total" = NEW."lineTotal" AND s."paymentMode" = 'TRACKED'
        AND s."status" IN ('DELIVERED', 'RETURNED')
        AND NEW."unitCost" = (SELECT coalesce(sum(c."amount"), 0) FROM service_order_costs c WHERE c."orderId" = o."id" AND c."restockedAt" IS NULL)) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_SALE_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sale_line_service_order AFTER INSERT OR UPDATE OF "saleId", "serviceOrderId", "unitPrice", "unitCost", "lineTotal" ON "SaleLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."serviceOrderId" IS NOT NULL) EXECUTE FUNCTION sale_line_service_order();

-- ---- Historial de la orden ----

-- Marca y modelo: los dos datos del diccionario con su copia del nombre.
CREATE FUNCTION service_device_changes(o jsonb, n jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('from', o -> k, 'to', n -> k)), '{}'::jsonb)
    FROM unnest(ARRAY['deviceBrandId', 'deviceBrandLabel', 'deviceModelId', 'deviceModelLabel']) AS k WHERE (o -> k) IS DISTINCT FROM (n -> k) $$;
CREATE FUNCTION service_device_changes_ok(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) IS DISTINCT FROM 'object' THEN false ELSE v <> '{}'::jsonb AND NOT EXISTS (SELECT 1 FROM jsonb_each(v) AS e(k, val)
    WHERE e.k NOT IN ('deviceBrandId', 'deviceBrandLabel', 'deviceModelId', 'deviceModelLabel')
       OR CASE WHEN jsonb_typeof(e.val) = 'object' THEN NOT (e.val ? 'from' AND e.val ? 'to' AND (e.val - 'from' - 'to') = '{}'::jsonb) ELSE true END) END $$;

ALTER TABLE "service_order_events" DROP CONSTRAINT "service_order_events_valid_check";
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_valid_check" CHECK (
  "action" IN ('STATUS', 'PRICE_LOWERED', 'UNLOCK_SAVED', 'UNLOCK_VIEWED', 'INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED', 'PART_INSTALLED', 'SALE_RETURNED')
  AND length(btrim("operationId")) >= 1
  AND (("action" IN ('STATUS', 'PRICE_LOWERED', 'INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED')) = ("orderVersion" IS NOT NULL))
  AND (("action" = 'STATUS') = ("statusVersion" IS NOT NULL)) AND (("action" = 'STATUS') = ("toStatus" IS NOT NULL))
  AND ("statusVersion" IS NULL OR "statusVersion" > 0) AND (("fromStatus" IS NULL) = (coalesce("statusVersion", 1) = 1))
  AND ("reason" IS NULL OR length(btrim("reason")) >= 1) AND ("toStatus" IS DISTINCT FROM 'CANCELLED' OR "reason" IS NOT NULL)
  AND (("action" IN ('INTAKE_EDITED', 'DEVICE_CORRECTED')) = ("changes" IS NOT NULL))
  AND ("action" <> 'INTAKE_EDITED' OR service_intake_changes_ok("changes")) AND ("action" <> 'DEVICE_CORRECTED' OR service_device_changes_ok("changes"))
  AND ("action" <> 'UNLOCK_DELETED' OR "reason" IS NULL) AND ("action" NOT IN ('PART_INSTALLED', 'SALE_RETURNED') OR "reason" IS NOT NULL));

-- Mismo cuerpo que en 20261216200000_service_intake_changes, con las tres acciones nuevas. La orden terminada solo admite SALE_RETURNED, y solo si
-- su venta tiene una devolución.
CREATE OR REPLACE FUNCTION service_order_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "ServiceOrderStatus"; current_order RECORD; priced RECORD; intake jsonb;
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
  ELSIF NEW."action" = 'SALE_RETURNED' THEN
    IF NOT EXISTS (SELECT 1 FROM "SaleLine" l JOIN "SaleReturnLine" r ON r."saleLineId" = l."id" WHERE l."serviceOrderId" = NEW."orderId") THEN
      RAISE EXCEPTION 'SERVICE_ORDER_SALE_NOT_RETURNED' USING ERRCODE = '23514';
    END IF;
  ELSIF service_status_final(current_order."status") THEN
    RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514';
  ELSIF NEW."action" = 'PRICE_LOWERED' THEN
    SELECT "diagnosticPrice", "repairPrice" INTO priced FROM service_order_events
      WHERE "orderId" = NEW."orderId" AND "orderVersion" < current_order."version" AND "action" IN ('STATUS', 'PRICE_LOWERED') ORDER BY "orderVersion" DESC LIMIT 1;
    IF current_order."status" IN ('RECEIVED', 'DIAGNOSING', 'QUOTED')
       OR NOT (coalesce(current_order."repairPrice" < priced."repairPrice", false) OR coalesce(current_order."diagnosticPrice", 0) < coalesce(priced."diagnosticPrice", 0)) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PRICE_NOT_LOWERED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."action" IN ('INTAKE_EDITED', 'DEVICE_CORRECTED') THEN
    SELECT to_jsonb(s) INTO intake FROM service_orders s WHERE "id" = NEW."orderId";
    IF EXISTS (SELECT 1 FROM jsonb_each(NEW."changes") AS e(k, val) WHERE val -> 'to' IS DISTINCT FROM intake -> k OR val -> 'from' = val -> 'to') THEN
      RAISE EXCEPTION 'SERVICE_ORDER_INTAKE_CHANGES' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."action" = 'PART_INSTALLED' AND NOT EXISTS (SELECT 1 FROM service_order_costs WHERE "orderId" = NEW."orderId" AND "installedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_PART_NOT_INSTALLED' USING ERRCODE = '23514';
  END IF;
  IF NEW."action" IN ('STATUS', 'PRICE_LOWERED') THEN
    NEW."orderVersion" := current_order."version"; NEW."diagnosticPrice" := current_order."diagnosticPrice"; NEW."repairPrice" := current_order."repairPrice";
  ELSE
    NEW."orderVersion" := CASE WHEN NEW."action" IN ('INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED') THEN current_order."version" END; NEW."diagnosticPrice" := NULL; NEW."repairPrice" := NULL;
  END IF;
  RETURN NEW;
END $$;

-- Mismo cuerpo que en 20261215100000_service_orders: «quedó instalado» se escribe una vez y ya no cambia.
CREATE OR REPLACE FUNCTION service_order_cost_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF (SELECT service_status_final("status") FROM service_orders WHERE "id" = NEW."orderId") THEN RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."restockedAt" IS NOT NULL OR NEW."installedAt" IS NOT NULL THEN RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    IF NEW."kind" = 'PART' AND NOT EXISTS (SELECT 1 FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId"
        WHERE i."id" = NEW."itemId" AND i."userId" = NEW."ownerId" AND p."kind" = 'QUANTITY') THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PART_KIND' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."id", NEW."ownerId", NEW."orderId", NEW."kind", NEW."itemId", NEW."quantity", NEW."unitCost", NEW."createdById", NEW."createdAt")
      IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."orderId", OLD."kind", OLD."itemId", OLD."quantity", OLD."unitCost", OLD."createdById", OLD."createdAt")
     OR (OLD."installedAt" IS NOT NULL AND NEW."installedAt" IS DISTINCT FROM OLD."installedAt")
     OR (OLD."restockedAt" IS NOT NULL AND (NEW."restockedAt", NEW."restockReason", NEW."installedAt") IS DISTINCT FROM (OLD."restockedAt", OLD."restockReason", OLD."installedAt")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Al confirmar la transacción: la marca y el modelo no cambian sin su evento, con los valores de antes y de después.
CREATE FUNCTION service_order_device_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_order_events WHERE "orderId" = NEW."id" AND "orderVersion" = NEW."version" AND "action" = 'DEVICE_CORRECTED'
      AND "changes" = service_device_changes(to_jsonb(OLD), to_jsonb(NEW))) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_DEVICE_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_device_history AFTER UPDATE ON "service_orders" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (service_device_changes(to_jsonb(OLD), to_jsonb(NEW)) <> '{}'::jsonb) EXECUTE FUNCTION service_order_device_history();

COMMIT;
