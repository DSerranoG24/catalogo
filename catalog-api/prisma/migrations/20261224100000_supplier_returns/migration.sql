-- Devoluciones al proveedor, F2c-7 (docs/purchases-contract.md, 23; runbook docs/despliegue-f2c-7.md). Aditiva, una transacción.
--   4 tablas vacías: supplier_returns y supplier_return_lines (inmutables salvo la reversión), supplier_return_units (los equipos con IMEI de una
--   línea) y supplier_credit_entries (el saldo a favor con un proveedor, solo inserción). 3 enums.
--   inventory_movements: "supplierReturnId" y "supplierReturnLineId" (origen SUPPLIER_RETURN) y "supplierId" (el proveedor registrado de «Enviar al
--   proveedor»), nulas. supplier_payments: "fromCredit" (false: pagado con dinero) y "supplierReturnId", nula.
--   CHECK ampliados (solo admiten valores nuevos): origen, referencias, cubo y costo de los movimientos, y acciones de unidades (SUPPLIER_RETURNED,
--   SUPPLIER_RETURN_REVERSED). inventory_unit_event_guard y privacy_update_ok ganan esas acciones y la tabla nueva con textos.
-- No copia, cambia ni borra ninguna fila. Requiere F2c-1 (20261222100000_purchases), F2c-2b (20261223100000) y F2c-5b (20261223200000).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "SupplierReturnStatus" AS ENUM ('REGISTERED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SupplierReturnSettlement" AS ENUM ('CREDIT', 'REFUND');

-- CreateEnum
CREATE TYPE "SupplierCreditKind" AS ENUM ('RETURN', 'RETURN_REVERSED', 'USED', 'USE_REVERSED');

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "supplierId" TEXT,
ADD COLUMN     "supplierReturnId" TEXT,
ADD COLUMN     "supplierReturnLineId" TEXT;

-- AlterTable
ALTER TABLE "supplier_payments" ADD COLUMN     "fromCredit" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "supplierReturnId" TEXT;

-- CreateTable
CREATE TABLE "supplier_returns" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "supplierId" TEXT NOT NULL,
    "purchaseId" TEXT,
    "returnedOn" DATE NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "settlement" "SupplierReturnSettlement" NOT NULL,
    "value" BIGINT NOT NULL,
    "amount" BIGINT NOT NULL,
    "refundMethod" "SalePaymentMethod",
    "refundMethodNote" VARCHAR(80),
    "refundReference" VARCHAR(100),
    "status" "SupplierReturnStatus" NOT NULL DEFAULT 'REGISTERED',
    "reversedAt" TIMESTAMP(3),
    "reversalReason" VARCHAR(300),
    "reversalOperationId" TEXT,
    "operationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "actorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_return_lines" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "purchaseId" TEXT,
    "purchaseLineId" TEXT,
    "position" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemNameSnapshot" TEXT NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "availableQuantity" INTEGER NOT NULL,
    "supplierQuantity" INTEGER NOT NULL,
    "costTotal" BIGINT NOT NULL,
    "stockBefore" INTEGER NOT NULL,
    "costBefore" BIGINT,
    "costAfter" BIGINT,
    "costOutcome" VARCHAR(20) NOT NULL,

    CONSTRAINT "supplier_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_return_units" (
    "lineId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "bucket" "InventoryBucket" NOT NULL,
    "landedUnitCost" BIGINT NOT NULL,

    CONSTRAINT "supplier_return_units_pkey" PRIMARY KEY ("lineId","unitId")
);

-- CreateTable
CREATE TABLE "supplier_credit_entries" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "kind" "SupplierCreditKind" NOT NULL,
    "amount" BIGINT NOT NULL,
    "returnId" TEXT,
    "paymentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_credit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_returns_ownerId_supplierId_returnedOn_idx" ON "supplier_returns"("ownerId", "supplierId", "returnedOn");

-- CreateIndex
CREATE INDEX "supplier_returns_ownerId_purchaseId_idx" ON "supplier_returns"("ownerId", "purchaseId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_id_ownerId_key" ON "supplier_returns"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_id_ownerId_supplierId_key" ON "supplier_returns"("id", "ownerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_ownerId_number_key" ON "supplier_returns"("ownerId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_returns_ownerId_operationId_key" ON "supplier_returns"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "supplier_return_lines_purchaseLineId_idx" ON "supplier_return_lines"("purchaseLineId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_return_lines_id_ownerId_itemId_key" ON "supplier_return_lines"("id", "ownerId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_return_lines_id_returnId_itemId_key" ON "supplier_return_lines"("id", "returnId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_return_lines_returnId_position_key" ON "supplier_return_lines"("returnId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_return_lines_returnId_itemId_key" ON "supplier_return_lines"("returnId", "itemId");

-- CreateIndex
CREATE INDEX "supplier_return_units_unitId_idx" ON "supplier_return_units"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_return_units_lineId_position_key" ON "supplier_return_units"("lineId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_credit_entries_paymentId_key" ON "supplier_credit_entries"("paymentId");

-- CreateIndex
CREATE INDEX "supplier_credit_entries_ownerId_supplierId_createdAt_idx" ON "supplier_credit_entries"("ownerId", "supplierId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_credit_entries_returnId_kind_key" ON "supplier_credit_entries"("returnId", "kind");

-- CreateIndex
CREATE INDEX "inventory_movements_supplierReturnId_idx" ON "inventory_movements"("supplierReturnId");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplierReturnId_fkey" FOREIGN KEY ("supplierReturnId") REFERENCES "supplier_returns"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplierReturnLineId_supplierReturnId__fkey" FOREIGN KEY ("supplierReturnLineId", "supplierReturnId", "itemId") REFERENCES "supplier_return_lines"("id", "returnId", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplierReturnId_ownerId_supplierId_fkey" FOREIGN KEY ("supplierReturnId", "ownerId", "supplierId") REFERENCES "supplier_returns"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_purchaseId_ownerId_supplierId_fkey" FOREIGN KEY ("purchaseId", "ownerId", "supplierId") REFERENCES "purchases"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_returnId_ownerId_fkey" FOREIGN KEY ("returnId", "ownerId") REFERENCES "supplier_returns"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_purchaseLineId_purchaseId_itemId_fkey" FOREIGN KEY ("purchaseLineId", "purchaseId", "itemId") REFERENCES "purchase_lines"("id", "purchaseId", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_itemId_ownerId_fkey" FOREIGN KEY ("itemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_return_units" ADD CONSTRAINT "supplier_return_units_lineId_ownerId_itemId_fkey" FOREIGN KEY ("lineId", "ownerId", "itemId") REFERENCES "supplier_return_lines"("id", "ownerId", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_return_units" ADD CONSTRAINT "supplier_return_units_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_returnId_ownerId_supplierId_fkey" FOREIGN KEY ("returnId", "ownerId", "supplierId") REFERENCES "supplier_returns"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_paymentId_ownerId_supplierId_fkey" FOREIGN KEY ("paymentId", "ownerId", "supplierId") REFERENCES "supplier_payments"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Reglas que Prisma no representa ----

-- Devolución: motivo de 3 a 300; vale lo que salió y el proveedor reconoce de 0 a eso; el medio, su nota y su referencia, solo en un reembolso;
-- revertida exactamente con su fecha, su motivo y su operación.
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_valid_check" CHECK (
  "number" > 0 AND "version" > 0 AND length(btrim("reason")) BETWEEN 3 AND 300 AND length(btrim("operationId")) >= 1
  AND "value" BETWEEN 0 AND 1000000000000000 AND "amount" BETWEEN 0 AND "value");
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_refund_check" CHECK (
  ("refundMethod" IS NOT NULL) = ("settlement" = 'REFUND' AND "amount" > 0)
  AND ("refundMethodNote" IS NULL OR ("refundMethod" IS NOT NULL AND length(btrim("refundMethodNote")) >= 1))
  AND ("refundReference" IS NULL OR ("refundMethod" IS NOT NULL AND length(btrim("refundReference")) >= 1)));
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_reversal_check" CHECK (
  (("status" = 'REVERSED') = ("reversedAt" IS NOT NULL)) AND (("reversedAt" IS NULL) = ("reversalReason" IS NULL)) AND (("reversedAt" IS NULL) = ("reversalOperationId" IS NULL))
  AND ("reversalReason" IS NULL OR length(btrim("reversalReason")) BETWEEN 3 AND 300) AND ("reversalOperationId" IS NULL OR length(btrim("reversalOperationId")) >= 1));

-- Línea: cuántas salieron de cada lado, su costo exacto y el promedio de antes y después (nulo: sin costo).
ALTER TABLE "supplier_return_lines" ADD CONSTRAINT "supplier_return_lines_valid_check" CHECK (
  "position" BETWEEN 0 AND 199 AND "quantity" BETWEEN 1 AND 100000 AND "availableQuantity" >= 0 AND "supplierQuantity" >= 0
  AND "quantity" = "availableQuantity" + "supplierQuantity" AND "costTotal" BETWEEN 0 AND 1000000000000000
  AND length(btrim("itemNameSnapshot")) >= 1 AND length(btrim("skuSnapshot")) >= 1 AND "stockBefore" >= "quantity"
  AND ("costBefore" IS NULL OR "costBefore" >= 0) AND ("costAfter" IS NULL OR "costAfter" >= 0)
  AND "costOutcome" IN ('RESTORED', 'AVERAGED', 'KEPT_NEGATIVE', 'KEPT_BLANK', 'KEPT_EMPTY')
  AND ("purchaseId" IS NULL) = ("purchaseLineId" IS NULL));
ALTER TABLE "supplier_return_units" ADD CONSTRAINT "supplier_return_units_valid_check" CHECK (
  "position" BETWEEN 0 AND 99999 AND "bucket" IN ('AVAILABLE', 'AT_SUPPLIER') AND "landedUnitCost" BETWEEN 0 AND 1000000000000000);

-- Saldo a favor: una devolución lo suma y su reversión lo resta; usarlo lo resta y revertir ese abono lo devuelve.
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_valid_check" CHECK (
  "amount" <> 0 AND "amount" BETWEEN -1000000000000000 AND 1000000000000000
  AND (("kind" IN ('RETURN', 'USE_REVERSED')) = ("amount" > 0))
  AND (("kind" IN ('RETURN', 'RETURN_REVERSED')) = ("returnId" IS NOT NULL)) AND (("returnId" IS NULL) = ("paymentId" IS NOT NULL)));

-- Un abono con saldo a favor no lleva medio de pago propio (OTHER, con su nota) y solo él puede venir de una devolución.
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_credit_check" CHECK (
  (NOT "fromCredit" OR "method" = 'OTHER') AND ("supplierReturnId" IS NULL OR ("fromCredit" AND "reversesPaymentId" IS NULL)));

-- ---- El libro de movimientos: origen SUPPLIER_RETURN ----

-- Mismos cuerpos que en 20261222100000_purchases, con el origen nuevo. Los demás no cambian.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_origin_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_origin_check" CHECK ("origin" IN ('MANUAL', 'INVENTORY_BATCH', 'SALE', 'WARRANTY', 'SERVICE_ORDER', 'PURCHASE', 'SUPPLIER_RETURN'));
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
  OR ("origin" = 'PURCHASE'
    AND "actorUserId" IS NOT NULL
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL AND "warrantyClaimId" IS NULL)
  OR ("origin" = 'SUPPLIER_RETURN'
    AND "actorUserId" IS NOT NULL
    AND "batchId" IS NULL AND "batchRowId" IS NULL AND "batchOperationId" IS NULL
    AND "saleId" IS NULL AND "saleLineId" IS NULL AND "saleMovementRole" IS NULL AND "warrantyClaimId" IS NULL)
);
-- Una devolución sale (OUT) o se revierte (IN), siempre con su devolución, su línea (la misma variante: llave foránea) y su costo; ningún otro
-- origen la lleva.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplier_return_check" CHECK (
  CASE WHEN "origin" = 'SUPPLIER_RETURN' THEN "supplierReturnId" IS NOT NULL AND "supplierReturnLineId" IS NOT NULL AND "type" IN ('IN', 'OUT') AND "unitCost" IS NOT NULL
      AND "bucket" IN ('AVAILABLE', 'AT_SUPPLIER')
    ELSE "supplierReturnId" IS NULL AND "supplierReturnLineId" IS NULL END);
-- El proveedor registrado: solo en lo que va, está o vuelve de donde el proveedor, y con su nombre copiado.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplier_id_check" CHECK ("supplierId" IS NULL OR ("bucket" = 'AT_SUPPLIER' AND "supplierName" IS NOT NULL));
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_bucket_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_bucket_check" CHECK (
  "bucket" = 'AVAILABLE'
  OR ("origin" = 'MANUAL' AND "type" IN ('TRANSFER', 'OUT'))
  OR ("origin" = 'SALE' AND "saleMovementRole" = 'SALE_RETURN_DAMAGED')
  OR ("origin" = 'WARRANTY' AND "type" = 'IN' AND "bucket" = 'DAMAGED')
  OR ("origin" = 'PURCHASE' AND "type" = 'OUT')
  OR ("origin" = 'SUPPLIER_RETURN' AND "bucket" = 'AT_SUPPLIER')
);
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_cost_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_cost_check" CHECK (
  ("unitCost" IS NULL) = ("costTotal" IS NULL)
  AND ("unitCost" IS NULL OR ("costTotal" BETWEEN 0 AND 1000000000000000 AND "quantity" > 0
    AND "unitCost" = (2 * "costTotal" + "quantity") / (2 * "quantity"::bigint)
    AND ("type" = 'IN' OR ("type" = 'OUT' AND "origin" IN ('PURCHASE', 'SUPPLIER_RETURN'))))));

-- Unidades con IMEI: un equipo devuelto se da de baja (SUPPLIER_RETURNED) y vuelve a donde estaba si la devolución se revierte
-- (SUPPLIER_RETURN_REVERSED, la única acción que revive un equipo dado de baja, y solo si salió por una devolución). Mismos cuerpos que en
-- 20261222100000_purchases, con las dos acciones. Un equipo devuelto sigue ocupando su IMEI: puede volver con la reversión.
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_valid_check";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_valid_check" CHECK (
  "unitVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED', 'SALE_CANCELLED',
    'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF',
    'WRITE_OFF', 'REPLACED_BY_SUPPLIER', 'WARRANTY_RETURN', 'WARRANTY_EXCHANGE', 'SEND_TO_SERVICE', 'RETURN_FROM_SERVICE', 'SERVICE_REENTRY', 'PURCHASE_VOIDED',
    'SUPPLIER_RETURNED', 'SUPPLIER_RETURN_REVERSED')
  AND (("fromStatus" IS NULL) = ("unitVersion" = 1)));
CREATE OR REPLACE FUNCTION inventory_unit_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "InventoryUnitStatus"; previous_action text; previous_from "InventoryUnitStatus";
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'INVENTORY_UNIT_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NEW."unitVersion" > 1 THEN
    SELECT "toStatus", "action", "fromStatus" INTO previous, previous_action, previous_from FROM inventory_unit_events WHERE "unitId" = NEW."unitId" AND "unitVersion" = NEW."unitVersion" - 1;
    IF previous IS NULL OR previous IS DISTINCT FROM NEW."fromStatus" THEN RAISE EXCEPTION 'INVENTORY_UNIT_HISTORY_GAP' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."toStatus" <> 'AVAILABLE' THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  IF NEW."action" = 'SUPPLIER_RETURN_REVERSED' THEN
    IF NEW."fromStatus" IS DISTINCT FROM 'WRITTEN_OFF' OR previous_action IS DISTINCT FROM 'SUPPLIER_RETURNED' OR NEW."toStatus" IS DISTINCT FROM previous_from THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."action" = 'SUPPLIER_RETURNED' THEN
    IF NEW."fromStatus" IS NULL OR NEW."fromStatus" NOT IN ('AVAILABLE', 'AT_SUPPLIER') OR NEW."toStatus" <> 'WRITTEN_OFF' THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."fromStatus" IS NOT NULL AND NOT (
       (NEW."fromStatus" = 'AVAILABLE' AND NEW."toStatus" IN ('RESERVED', 'SOLD', 'DAMAGED'))
    OR (NEW."fromStatus" = 'RESERVED' AND NEW."toStatus" IN ('SOLD', 'AVAILABLE'))
    OR (NEW."fromStatus" = 'SOLD' AND NEW."toStatus" IN ('AVAILABLE', 'DAMAGED'))
    OR (NEW."fromStatus"::text || '>' || NEW."toStatus"::text) IN ('SOLD>IN_SERVICE', 'IN_SERVICE>SOLD')
    OR (NEW."fromStatus" IN ('DAMAGED', 'IN_REPAIR') AND NEW."toStatus" IN ('AVAILABLE', 'AT_SUPPLIER', 'WRITTEN_OFF', 'DAMAGED', 'IN_REPAIR') AND NEW."toStatus" <> NEW."fromStatus")
    OR (NEW."fromStatus" = 'AT_SUPPLIER' AND NEW."toStatus" IN ('AVAILABLE', 'WRITTEN_OFF'))
    OR (NEW."fromStatus" = 'AVAILABLE' AND NEW."toStatus" = 'WRITTEN_OFF' AND NEW."action" = 'PURCHASE_VOIDED'))
    OR (NEW."action" = 'PURCHASE_VOIDED' AND NOT (NEW."fromStatus" IS NOT DISTINCT FROM 'AVAILABLE' AND NEW."toStatus" = 'WRITTEN_OFF')) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ---- Triggers: devoluciones inmutables ----

-- Entra REGISTERED (versión 1), en un día válido que no es anterior a su compra; después solo pasa a REVERSED, una vez, con sus tres campos.
CREATE FUNCTION supplier_return_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fixed text[] := ARRAY['status', 'reversedAt', 'reversalReason', 'reversalOperationId', 'version'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'REGISTERED' THEN RAISE EXCEPTION 'SUPPLIER_RETURN_INITIAL_STATUS' USING ERRCODE = '23514'; END IF;
    IF NOT purchase_business_day_ok(NEW."returnedOn") OR EXISTS (SELECT 1 FROM purchases WHERE "id" = NEW."purchaseId" AND "purchasedOn" > NEW."returnedOn") THEN
      RAISE EXCEPTION 'INVALID_RETURN_DATE' USING ERRCODE = '23514';
    END IF;
    NEW."version" := 1;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'REVERSED' THEN RAISE EXCEPTION 'SUPPLIER_RETURN_FINAL' USING ERRCODE = '23514'; END IF;
  IF NEW."status" <> 'REVERSED' OR (to_jsonb(NEW) - fixed) IS DISTINCT FROM (to_jsonb(OLD) - fixed) THEN
    RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER "supplier_returns_guard_insert" BEFORE INSERT ON "supplier_returns" FOR EACH ROW EXECUTE FUNCTION supplier_return_guard();
CREATE TRIGGER "supplier_returns_guard" BEFORE UPDATE ON "supplier_returns" FOR EACH ROW
  WHEN (NOT privacy_update_ok('supplier_returns', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION supplier_return_guard();
CREATE TRIGGER "supplier_returns_guard_delete" BEFORE DELETE ON "supplier_returns" FOR EACH ROW EXECUTE FUNCTION supplier_return_guard();
CREATE TRIGGER "supplier_return_lines_immutable" BEFORE UPDATE OR DELETE ON "supplier_return_lines" FOR EACH ROW EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_return_units_immutable" BEFORE UPDATE OR DELETE ON "supplier_return_units" FOR EACH ROW EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_credit_entries_append_only" BEFORE UPDATE OR DELETE ON "supplier_credit_entries" FOR EACH ROW EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_returns_no_truncate" BEFORE TRUNCATE ON "supplier_returns" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_return_lines_no_truncate" BEFORE TRUNCATE ON "supplier_return_lines" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_return_units_no_truncate" BEFORE TRUNCATE ON "supplier_return_units" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_credit_entries_no_truncate" BEFORE TRUNCATE ON "supplier_credit_entries" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();

-- ---- Al confirmar la transacción: la devolución cuadra con sus líneas, sus movimientos, sus equipos, su compra y su saldo a favor ----

CREATE FUNCTION supplier_return_check(p_return text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r RECORD; l RECORD; m RECORD; u RECORD; t RECORD; unit_kind boolean; reversed boolean; given numeric; taken numeric;
BEGIN
  SELECT * INTO r FROM supplier_returns WHERE "id" = p_return;
  reversed := r."status" = 'REVERSED';
  SELECT count(*) AS n, coalesce(sum("costTotal"), 0) AS value INTO t FROM supplier_return_lines WHERE "returnId" = p_return;
  IF t.n = 0 OR t.value <> r."value" THEN RAISE EXCEPTION 'SUPPLIER_RETURN_TOTALS' USING ERRCODE = '23514'; END IF;
  -- Una compra anulada no tiene devoluciones vigentes.
  IF NOT reversed AND EXISTS (SELECT 1 FROM purchases WHERE "id" = r."purchaseId" AND "status" <> 'REGISTERED') THEN RAISE EXCEPTION 'PURCHASE_HAS_RETURNS' USING ERRCODE = '23514'; END IF;
  FOR l IN SELECT * FROM supplier_return_lines WHERE "returnId" = p_return LOOP
    IF l."purchaseId" IS DISTINCT FROM r."purchaseId" THEN RAISE EXCEPTION 'SUPPLIER_RETURN_PURCHASE' USING ERRCODE = '23514'; END IF;
    SELECT coalesce(sum("quantity") FILTER (WHERE "type" = 'OUT' AND "bucket" = 'AVAILABLE'), 0) AS out_available, coalesce(sum("quantity") FILTER (WHERE "type" = 'OUT' AND "bucket" = 'AT_SUPPLIER'), 0) AS out_supplier,
           coalesce(sum("costTotal") FILTER (WHERE "type" = 'OUT'), 0) AS out_cost,
           coalesce(sum("quantity") FILTER (WHERE "type" = 'IN' AND "bucket" = 'AVAILABLE'), 0) AS in_available, coalesce(sum("quantity") FILTER (WHERE "type" = 'IN' AND "bucket" = 'AT_SUPPLIER'), 0) AS in_supplier,
           coalesce(sum("costTotal") FILTER (WHERE "type" = 'IN'), 0) AS in_cost
      INTO m FROM inventory_movements WHERE "supplierReturnLineId" = l."id";
    IF (m.out_available, m.out_supplier, m.out_cost) IS DISTINCT FROM (l."availableQuantity"::bigint, l."supplierQuantity"::bigint, l."costTotal"::numeric)
       OR (m.in_available, m.in_supplier, m.in_cost) IS DISTINCT FROM (CASE WHEN reversed THEN l."availableQuantity" ELSE 0 END::bigint, CASE WHEN reversed THEN l."supplierQuantity" ELSE 0 END::bigint,
         CASE WHEN reversed THEN l."costTotal" ELSE 0 END::numeric) THEN
      RAISE EXCEPTION 'SUPPLIER_RETURN_STOCK' USING ERRCODE = '23514';
    END IF;
    SELECT p."kind" = 'UNIT' INTO unit_kind FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId" WHERE i."id" = l."itemId";
    SELECT count(*) AS n, coalesce(sum("landedUnitCost"), 0) AS cost INTO u FROM supplier_return_units WHERE "lineId" = l."id";
    IF (unit_kind AND (u.n <> l."quantity" OR u.cost <> l."costTotal")) OR (NOT unit_kind AND u.n <> 0)
       OR EXISTS (SELECT 1 FROM inventory_movements x LEFT JOIN supplier_return_units y ON y."lineId" = l."id" AND y."unitId" = x."unitId"
                   WHERE x."supplierReturnLineId" = l."id" AND x."unitId" IS NOT NULL AND (y."unitId" IS NULL OR y."bucket" <> x."bucket" OR y."landedUnitCost" <> x."costTotal"))
       -- Un equipo de una compra solo se devuelve en una línea de esa misma compra.
       OR (l."purchaseLineId" IS NOT NULL AND EXISTS (SELECT 1 FROM supplier_return_units x LEFT JOIN purchase_line_units y ON y."unitId" = x."unitId"
                   WHERE x."lineId" = l."id" AND y."lineId" IS DISTINCT FROM l."purchaseLineId")) THEN
      RAISE EXCEPTION 'SUPPLIER_RETURN_UNITS' USING ERRCODE = '23514';
    END IF;
    -- De una línea de compra nunca vuelve más de lo que entró, ni en cantidad ni en costo.
    IF l."purchaseLineId" IS NOT NULL AND EXISTS (SELECT 1 FROM purchase_lines b WHERE b."id" = l."purchaseLineId" AND (
         (SELECT coalesce(sum(x."quantity"), 0) FROM supplier_return_lines x JOIN supplier_returns y ON y."id" = x."returnId" AND y."status" = 'REGISTERED' WHERE x."purchaseLineId" = b."id") > b."quantity"
      OR (SELECT coalesce(sum(x."costTotal"), 0) FROM supplier_return_lines x JOIN supplier_returns y ON y."id" = x."returnId" AND y."status" = 'REGISTERED' WHERE x."purchaseLineId" = b."id") > b."landedTotal")) THEN
      RAISE EXCEPTION 'SUPPLIER_RETURN_EXCEEDS_PURCHASE' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  SELECT coalesce(sum("amount") FILTER (WHERE "kind" = 'RETURN'), 0), coalesce(sum("amount") FILTER (WHERE "kind" = 'RETURN_REVERSED'), 0) INTO given, taken FROM supplier_credit_entries WHERE "returnId" = p_return;
  IF given <> (CASE WHEN r."settlement" = 'CREDIT' THEN r."amount" ELSE 0 END) OR taken <> (CASE WHEN r."settlement" = 'CREDIT' AND reversed THEN -r."amount" ELSE 0 END) THEN
    RAISE EXCEPTION 'SUPPLIER_RETURN_CREDIT' USING ERRCODE = '23514';
  END IF;
END $$;

-- El saldo a favor con un proveedor nunca es negativo.
CREATE FUNCTION supplier_credit_check(p_owner text, p_supplier text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT coalesce(sum("amount"), 0) FROM supplier_credit_entries WHERE "ownerId" = p_owner AND "supplierId" = p_supplier) < 0 THEN
    RAISE EXCEPTION 'SUPPLIER_CREDIT_NEGATIVE' USING ERRCODE = '23514';
  END IF;
END $$;

-- Un abono con saldo a favor gasta exactamente su monto y su reverso lo devuelve; uno con dinero no toca el saldo. Un reverso es del mismo tipo.
CREATE FUNCTION supplier_payment_credit_check(p_payment text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p RECORD; entries numeric;
BEGIN
  SELECT * INTO p FROM supplier_payments WHERE "id" = p_payment;
  SELECT coalesce(sum("amount"), 0) INTO entries FROM supplier_credit_entries WHERE "paymentId" = p_payment;
  IF entries <> (CASE WHEN NOT p."fromCredit" THEN 0 WHEN p."reversesPaymentId" IS NULL THEN -p."amount" ELSE p."amount" END)
     OR EXISTS (SELECT 1 FROM supplier_payments o WHERE o."id" = p."reversesPaymentId" AND o."fromCredit" <> p."fromCredit") THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_CREDIT' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION supplier_return_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'supplier_returns' THEN PERFORM supplier_return_check(NEW."id");
  ELSIF TG_TABLE_NAME = 'supplier_return_lines' THEN PERFORM supplier_return_check(NEW."returnId");
  ELSIF TG_TABLE_NAME = 'supplier_return_units' THEN PERFORM supplier_return_check(l."returnId") FROM supplier_return_lines l WHERE l."id" = NEW."lineId";
  ELSIF TG_TABLE_NAME = 'inventory_movements' THEN PERFORM supplier_return_check(NEW."supplierReturnId");
  ELSIF TG_TABLE_NAME = 'purchases' THEN
    IF EXISTS (SELECT 1 FROM supplier_returns WHERE "purchaseId" = NEW."id" AND "status" = 'REGISTERED') THEN RAISE EXCEPTION 'PURCHASE_HAS_RETURNS' USING ERRCODE = '23514'; END IF;
  ELSIF TG_TABLE_NAME = 'supplier_payments' THEN PERFORM supplier_payment_credit_check(NEW."id");
  ELSE
    PERFORM supplier_credit_check(NEW."ownerId", NEW."supplierId");
    IF NEW."returnId" IS NOT NULL THEN PERFORM supplier_return_check(NEW."returnId"); ELSE PERFORM supplier_payment_credit_check(NEW."paymentId"); END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER supplier_return_consistency AFTER INSERT OR UPDATE OF "status" ON "supplier_returns" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER supplier_return_line_consistency AFTER INSERT ON "supplier_return_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER supplier_return_unit_consistency AFTER INSERT ON "supplier_return_units" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER inventory_movement_supplier_return AFTER INSERT ON "inventory_movements" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."supplierReturnId" IS NOT NULL) EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER purchase_void_returns AFTER UPDATE OF "status" ON "purchases" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."status" = 'VOIDED') EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER supplier_payment_credit AFTER INSERT ON "supplier_payments" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_return_consistency();
CREATE CONSTRAINT TRIGGER supplier_credit_entry_consistency AFTER INSERT ON "supplier_credit_entries" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION supplier_return_consistency();
CREATE INDEX "inventory_movements_supplierReturnLineId_idx" ON "inventory_movements"("supplierReturnLineId") WHERE "supplierReturnLineId" IS NOT NULL;

-- ---- Privacidad (S-3) ----

-- Mismo cuerpo que en 20261222100000_purchases, con las devoluciones: el motivo, el medio y la referencia del reembolso y el motivo de la reversión.
-- Las líneas, los equipos de una línea y el saldo a favor no tienen datos personales: nunca cambian.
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
    -- Compras (F2c-1): the supplier's name copied in the purchase, the invoice and the notes; only the closure of the account.
    WHEN 'purchases' THEN
      anon := jsonb_build_object('supplierNameSnapshot', privacy_text(rid), 'invoiceReference', privacy_text(rid), 'note', privacy_text(rid),
        'paidMethodNote', privacy_text(rid), 'voidReason', privacy_text(rid));
    WHEN 'supplier_payments' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
    WHEN 'supplier_returns' THEN
      anon := jsonb_build_object('reason', privacy_text(rid), 'refundMethodNote', privacy_text(rid), 'refundReference', privacy_text(rid), 'reversalReason', privacy_text(rid));
    WHEN 'supplier_opening_debts' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'voidReason', privacy_text(rid));
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

COMMIT;
