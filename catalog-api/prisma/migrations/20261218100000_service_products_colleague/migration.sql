-- Servicio técnico, F4-6 (docs/service-contract.md, 22; runbook docs/despliegue-f4-6.md). Aditiva, una transacción.
--   service_order_costs, tipo PRODUCT: un producto del inventario entregado con la orden, «Incluido» (regalo: solo costo) o «Cobrar» (con el
--     precio vigente, la rebaja y su motivo del día en que se agregó). Y "colleagueNote", la nota del envío a un colega.
--   "SaleLine"."serviceCostId": la línea de una venta que cobra un producto de una orden. Su existencia ya salió con la orden.
--   Unidades con IMEI: estado IN_SERVICE, el equipo vendido que está en el taller por garantía. No cuenta en ninguna existencia.
--   service_order_events: PRODUCT_KEPT, REMINDER_SENT, COLLEAGUE_COST y PASSED_TO_STOCK.
--   Una sola orden de garantía abierta por orden de origen, y un solo envío a un colega sin regreso por orden.
--   Reemplaza tres CHECK (solo admiten valores nuevos) y seis funciones.
-- No copia, cambia ni borra ninguna fila. Requiere F4-5 (20261217100000_service_charges).
-- PostgreSQL no puede usar un valor de enum en la transacción que lo crea: las reglas comparan con ::text.
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ServiceBilling" AS ENUM ('INCLUDED', 'CHARGED');

-- AlterEnum
ALTER TYPE "ServiceCostKind" ADD VALUE 'PRODUCT';

-- AlterEnum
ALTER TYPE "InventoryUnitStatus" ADD VALUE 'IN_SERVICE';

-- AlterTable
ALTER TABLE "service_order_costs" ADD COLUMN     "billing" "ServiceBilling",
ADD COLUMN     "colleagueNote" VARCHAR(300),
ADD COLUMN     "discountReason" VARCHAR(200),
ADD COLUMN     "discountReasonCode" VARCHAR(30),
ADD COLUMN     "offerApplied" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "termsVersion" INTEGER,
ADD COLUMN     "unitDiscount" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "unitPrice" BIGINT;

-- AlterTable
ALTER TABLE "SaleLine" ADD COLUMN     "serviceCostId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "SaleLine_serviceCostId_key" ON "SaleLine"("serviceCostId");

-- AddForeignKey
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_serviceCostId_fkey" FOREIGN KEY ("serviceCostId") REFERENCES "service_order_costs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Reglas que Prisma no representa ----

-- Una sola garantía abierta por orden entregada, y un solo equipo «donde un colega» por orden.
CREATE UNIQUE INDEX "service_orders_open_origin_key" ON "service_orders"("originOrderId")
  WHERE "originOrderId" IS NOT NULL AND "type" = 'WARRANTY' AND "status" NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED');
CREATE UNIQUE INDEX "service_order_costs_open_colleague_key" ON "service_order_costs"("orderId") WHERE "kind" = 'COLLEAGUE' AND "sentAt" IS NOT NULL AND "returnedAt" IS NULL;

-- La línea de un producto de una orden es la de un artículo, con las reglas de V-1 (rebaja con motivo), nunca la del servicio.
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_service_cost_check" CHECK ("serviceCostId" IS NULL OR ("inventoryItemId" IS NOT NULL AND "serviceOrderId" IS NULL AND "listPrice" IS NULL));

-- Costos internos, como en 20261215100000_service_orders, más el producto: artículo, cantidad y costo como un repuesto; si se cobra, su precio
-- por unidad y su rebaja, con motivo. Solo el producto lleva precio, y solo el colega lleva nota.
ALTER TABLE "service_order_costs" DROP CONSTRAINT "service_order_costs_valid_check";
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_valid_check" CHECK (
  ("amount" IS NULL OR "amount" BETWEEN 0 AND 1000000000000)
  AND (("kind"::text = 'PRODUCT') = ("billing" IS NOT NULL))
  AND CASE WHEN "billing" = 'CHARGED' THEN "unitPrice" IS NOT NULL AND "unitPrice" >= 0 AND "unitDiscount" BETWEEN 0 AND "unitPrice" AND "termsVersion" IS NOT NULL
      AND "unitPrice" * "quantity" <= 1000000000000 AND (("unitDiscount" > 0) = ("discountReason" IS NOT NULL)) AND ("discountReason" IS NULL OR length(btrim("discountReason")) >= 3)
      AND ("discountReasonCode" IS NULL OR ("discountReason" IS NOT NULL AND "discountReasonCode" IN ('NEGOTIATION', 'FREQUENT_CUSTOMER', 'PRODUCT_DETAIL', 'OTHER')))
    ELSE "unitPrice" IS NULL AND "unitDiscount" = 0 AND "discountReason" IS NULL AND "discountReasonCode" IS NULL AND "termsVersion" IS NULL AND NOT "offerApplied" END
  AND CASE WHEN "kind"::text IN ('PART', 'PRODUCT') THEN "itemId" IS NOT NULL AND "quantity" IS NOT NULL AND "quantity" > 0 AND ("unitCost" IS NULL OR "unitCost" >= 0)
      AND "amount" IS NOT DISTINCT FROM "quantity" * "unitCost" AND (("restockedAt" IS NULL) = ("restockReason" IS NULL))
      AND ("restockReason" IS NULL OR length(btrim("restockReason")) >= 3) AND "colleagueName" IS NULL AND "colleagueNote" IS NULL AND "sentAt" IS NULL AND "returnedAt" IS NULL
    ELSE "colleagueName" IS NOT NULL AND length(btrim("colleagueName")) >= 1 AND ("colleagueNote" IS NULL OR length(btrim("colleagueNote")) >= 1) AND "itemId" IS NULL AND "quantity" IS NULL
      AND "unitCost" IS NULL AND "restockedAt" IS NULL AND "restockReason" IS NULL AND ("returnedAt" IS NULL OR ("sentAt" IS NOT NULL AND "returnedAt" >= "sentAt")) END);
ALTER TABLE "service_order_costs" DROP CONSTRAINT "service_order_costs_installed_check";
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_installed_check" CHECK ("installedAt" IS NULL OR "kind"::text IN ('PART', 'PRODUCT'));

ALTER TABLE "service_order_events" DROP CONSTRAINT "service_order_events_valid_check";
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_valid_check" CHECK (
  "action" IN ('STATUS', 'PRICE_LOWERED', 'UNLOCK_SAVED', 'UNLOCK_VIEWED', 'INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED', 'PART_INSTALLED', 'SALE_RETURNED',
    'PRODUCT_KEPT', 'REMINDER_SENT', 'COLLEAGUE_COST', 'PASSED_TO_STOCK')
  AND length(btrim("operationId")) >= 1
  AND (("action" IN ('STATUS', 'PRICE_LOWERED', 'INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED')) = ("orderVersion" IS NOT NULL))
  AND (("action" = 'STATUS') = ("statusVersion" IS NOT NULL)) AND (("action" = 'STATUS') = ("toStatus" IS NOT NULL))
  AND ("statusVersion" IS NULL OR "statusVersion" > 0) AND (("fromStatus" IS NULL) = (coalesce("statusVersion", 1) = 1))
  AND ("reason" IS NULL OR length(btrim("reason")) >= 1) AND ("toStatus" IS DISTINCT FROM 'CANCELLED' OR "reason" IS NOT NULL)
  AND (("action" IN ('INTAKE_EDITED', 'DEVICE_CORRECTED')) = ("changes" IS NOT NULL))
  AND ("action" <> 'INTAKE_EDITED' OR service_intake_changes_ok("changes")) AND ("action" <> 'DEVICE_CORRECTED' OR service_device_changes_ok("changes"))
  AND ("action" <> 'UNLOCK_DELETED' OR "reason" IS NULL) AND ("action" NOT IN ('PART_INSTALLED', 'SALE_RETURNED', 'PRODUCT_KEPT', 'COLLEAGUE_COST', 'PASSED_TO_STOCK') OR "reason" IS NOT NULL)
  AND ("action" <> 'REMINDER_SENT' OR "reason" IS NULL));

-- Mismo cuerpo que en 20261217100000_service_charges, con las cuatro acciones nuevas. La orden abandonada solo admite PASSED_TO_STOCK, y solo
-- si ya guarda el artículo al que entró.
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
    IF NOT EXISTS (SELECT 1 FROM "SaleLine" l JOIN "SaleReturnLine" r ON r."saleLineId" = l."id" LEFT JOIN service_order_costs c ON c."id" = l."serviceCostId"
        WHERE l."serviceOrderId" = NEW."orderId" OR c."orderId" = NEW."orderId") THEN
      RAISE EXCEPTION 'SERVICE_ORDER_SALE_NOT_RETURNED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."action" = 'PASSED_TO_STOCK' THEN
    IF NOT EXISTS (SELECT 1 FROM service_orders WHERE "id" = NEW."orderId" AND "status" = 'ABANDONED' AND "stockItemId" IS NOT NULL) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_NOT_IN_STOCK' USING ERRCODE = '23514';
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
  ELSIF NEW."action" = 'REMINDER_SENT' AND NOT EXISTS (SELECT 1 FROM service_orders WHERE "id" = NEW."orderId" AND "status" = 'READY' AND "lastReminderAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_NO_REMINDER' USING ERRCODE = '23514';
  ELSIF NEW."action" IN ('PART_INSTALLED', 'PRODUCT_KEPT') AND NOT EXISTS (SELECT 1 FROM service_order_costs WHERE "orderId" = NEW."orderId" AND "installedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_PART_NOT_INSTALLED' USING ERRCODE = '23514';
  END IF;
  IF NEW."action" IN ('STATUS', 'PRICE_LOWERED') THEN
    NEW."orderVersion" := current_order."version"; NEW."diagnosticPrice" := current_order."diagnosticPrice"; NEW."repairPrice" := current_order."repairPrice";
  ELSE
    NEW."orderVersion" := CASE WHEN NEW."action" IN ('INTAKE_EDITED', 'UNLOCK_DELETED', 'DEVICE_CORRECTED') THEN current_order."version" END; NEW."diagnosticPrice" := NULL; NEW."repairPrice" := NULL;
  END IF;
  RETURN NEW;
END $$;

-- Mismo cuerpo que en 20261217100000_service_charges, con el producto: lo que se acordó al agregarlo ya no cambia.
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
    -- Un producto se vende: por cantidad, sin IMEI, y no es un repuesto. En una garantía va incluido.
    IF NEW."kind"::text = 'PRODUCT' THEN
      IF NOT EXISTS (SELECT 1 FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId"
          WHERE i."id" = NEW."itemId" AND i."userId" = NEW."ownerId" AND p."kind" = 'QUANTITY' AND NOT p."internalUse") THEN
        RAISE EXCEPTION 'SERVICE_ORDER_PRODUCT_KIND' USING ERRCODE = '23514';
      END IF;
      IF NEW."billing" = 'CHARGED' AND (SELECT "type" FROM service_orders WHERE "id" = NEW."orderId") = 'WARRANTY' THEN
        RAISE EXCEPTION 'SERVICE_ORDER_PRODUCT_WARRANTY' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."id", NEW."ownerId", NEW."orderId", NEW."kind", NEW."itemId", NEW."quantity", NEW."unitCost", NEW."createdById", NEW."createdAt",
      NEW."billing", NEW."unitPrice", NEW."unitDiscount", NEW."discountReason", NEW."discountReasonCode", NEW."offerApplied", NEW."termsVersion")
      IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."orderId", OLD."kind", OLD."itemId", OLD."quantity", OLD."unitCost", OLD."createdById", OLD."createdAt",
      OLD."billing", OLD."unitPrice", OLD."unitDiscount", OLD."discountReason", OLD."discountReasonCode", OLD."offerApplied", OLD."termsVersion")
     OR (OLD."installedAt" IS NOT NULL AND NEW."installedAt" IS DISTINCT FROM OLD."installedAt")
     OR (OLD."restockedAt" IS NOT NULL AND (NEW."restockedAt", NEW."restockReason", NEW."installedAt") IS DISTINCT FROM (OLD."restockedAt", OLD."restockReason", OLD."installedAt")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_COST_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Mismo cuerpo que en 20261215100000_service_orders: un producto mueve existencias como un repuesto.
CREATE OR REPLACE FUNCTION service_order_stock_check(p_cost text, p_order text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c RECORD; o RECORD;
BEGIN
  IF p_cost IS NOT NULL THEN
    SELECT * INTO c FROM service_order_costs WHERE "id" = p_cost;
    IF c."kind"::text IN ('PART', 'PRODUCT') AND ((SELECT count(*) FROM inventory_movements m WHERE m."serviceOrderCostId" = p_cost) <> CASE WHEN c."restockedAt" IS NULL THEN 1 ELSE 2 END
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

-- Mismo cuerpo que en 20261203100000_inventory_units: un equipo vendido va al taller por garantía (IN_SERVICE) y vuelve a estar vendido.
CREATE OR REPLACE FUNCTION inventory_unit_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "InventoryUnitStatus";
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'INVENTORY_UNIT_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NEW."unitVersion" > 1 THEN
    SELECT "toStatus" INTO previous FROM inventory_unit_events WHERE "unitId" = NEW."unitId" AND "unitVersion" = NEW."unitVersion" - 1;
    IF previous IS NULL OR previous IS DISTINCT FROM NEW."fromStatus" THEN RAISE EXCEPTION 'INVENTORY_UNIT_HISTORY_GAP' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."toStatus" <> 'AVAILABLE' THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  IF NEW."fromStatus" IS NOT NULL AND NOT (
       (NEW."fromStatus" = 'AVAILABLE' AND NEW."toStatus" IN ('RESERVED', 'SOLD', 'DAMAGED'))
    OR (NEW."fromStatus" = 'RESERVED' AND NEW."toStatus" IN ('SOLD', 'AVAILABLE'))
    OR (NEW."fromStatus" = 'SOLD' AND NEW."toStatus" IN ('AVAILABLE', 'DAMAGED'))
    OR (NEW."fromStatus"::text || '>' || NEW."toStatus"::text) IN ('SOLD>IN_SERVICE', 'IN_SERVICE>SOLD')
    OR (NEW."fromStatus" IN ('DAMAGED', 'IN_REPAIR') AND NEW."toStatus" IN ('AVAILABLE', 'AT_SUPPLIER', 'WRITTEN_OFF', 'DAMAGED', 'IN_REPAIR') AND NEW."toStatus" <> NEW."fromStatus")
    OR (NEW."fromStatus" = 'AT_SUPPLIER' AND NEW."toStatus" IN ('AVAILABLE', 'WRITTEN_OFF'))) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ---- La venta de una orden ----

-- Como en 20261217100000_service_charges. El total de la venta es el del servicio más los productos cobrados, y el costo de la línea del
-- servicio no lleva el de esos productos: va en su propia línea.
CREATE OR REPLACE FUNCTION sale_line_service_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_orders o JOIN "Sale" s ON s."id" = NEW."saleId" AND s."userId" = o."ownerId" AND s."customerId" IS NOT DISTINCT FROM o."customerId"
      WHERE o."id" = NEW."serviceOrderId" AND o."status" = 'DELIVERED' AND o."total" = NEW."lineTotal" AND s."paymentMode" = 'TRACKED' AND s."status" IN ('DELIVERED', 'RETURNED')
        AND s."total" = NEW."lineTotal" + (SELECT coalesce(sum(p."lineTotal"), 0) FROM "SaleLine" p JOIN service_order_costs c ON c."id" = p."serviceCostId" AND c."orderId" = o."id" WHERE p."saleId" = s."id")
        AND NEW."unitCost" = (SELECT coalesce(sum(c."amount"), 0) FROM service_order_costs c WHERE c."orderId" = o."id" AND c."restockedAt" IS NULL AND c."billing" IS DISTINCT FROM 'CHARGED')) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_SALE_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

-- Al confirmar la transacción: la línea de un producto dice lo que se acordó en la orden, que quedó entregada, y su venta solo tiene líneas de
-- esa orden.
CREATE FUNCTION sale_line_service_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_order_costs c JOIN service_orders o ON o."id" = c."orderId" JOIN "Sale" s ON s."id" = NEW."saleId" AND s."userId" = o."ownerId" AND s."customerId" IS NOT DISTINCT FROM o."customerId"
      WHERE c."id" = NEW."serviceCostId" AND c."billing" = 'CHARGED' AND c."restockedAt" IS NULL AND o."status" = 'DELIVERED' AND s."paymentMode" = 'TRACKED' AND s."status" IN ('DELIVERED', 'RETURNED')
        AND (c."itemId", c."quantity", c."unitPrice", c."unitDiscount", c."unitCost") IS NOT DISTINCT FROM (NEW."inventoryItemId", NEW."quantity", NEW."unitPrice", NEW."unitDiscount", NEW."unitCost")
        AND NOT EXISTS (SELECT 1 FROM "SaleLine" x LEFT JOIN service_order_costs y ON y."id" = x."serviceCostId" WHERE x."saleId" = s."id" AND coalesce(x."serviceOrderId", y."orderId") IS DISTINCT FROM o."id")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_SALE_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sale_line_service_product AFTER INSERT OR UPDATE OF "saleId", "serviceCostId", "inventoryItemId", "quantity", "unitPrice", "unitDiscount", "unitCost" ON "SaleLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."serviceCostId" IS NOT NULL) EXECUTE FUNCTION sale_line_service_product();

-- Al confirmar la transacción: una orden entregada cobró todos sus productos. Sin esto, una API anterior los regalaría sin que nadie lo vea.
CREATE FUNCTION service_order_products_charged() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM service_order_costs c WHERE c."orderId" = NEW."id" AND c."billing" = 'CHARGED' AND c."restockedAt" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."serviceCostId" = c."id")) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_PRODUCT_UNCHARGED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_products_charged AFTER UPDATE OF "status" ON "service_orders" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW."status" = 'DELIVERED' AND OLD."status" <> 'DELIVERED') EXECUTE FUNCTION service_order_products_charged();

-- ---- Privacidad ----

-- Mismo cuerpo que en 20261216200000_service_intake_changes, con las dos columnas de texto nuevas de service_order_costs. La nota del envío puede
-- nombrar al cliente: la alcanzan las dos limpiezas; el nombre del colega, solo el cierre de la cuenta.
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
      anon := jsonb_build_object('reason', privacy_text(rid), 'changes', privacy_service_changes(o -> 'changes'));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_notes' THEN
      anon := jsonb_build_object('body', privacy_text(rid));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_costs' THEN
      anon := jsonb_build_object('restockReason', privacy_text(rid), 'colleagueName', privacy_text(rid), 'discountReason', privacy_text(rid), 'colleagueNote', privacy_text(rid));
      -- The colleague is a third party, not the customer: only the closure reaches that name.
      IF (o -> 'colleagueName') IS NOT DISTINCT FROM (n -> 'colleagueName') THEN customer := privacy_service_order_customer(o ->> 'orderId'); END IF;
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

COMMIT;
