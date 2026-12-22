-- Compras y proveedores, F2c-1 (docs/purchases-contract.md; runbook docs/despliegue-f2c-1.md). Aditiva, una transacción.
--   9 tablas vacías: suppliers, supplier_items (proveedor ↔ variante), purchases y purchase_lines (inmutables salvo la anulación),
--   purchase_line_units (equipos con IMEI de una línea), supplier_opening_debts, supplier_payments y supplier_payment_allocations (abonos,
--   solo inserción) y purchase_operations (recibos de idempotencia). 2 enums.
--   inventory_movements: "unitCost" y "costTotal" (costo de una entrada) y "purchaseId" / "purchaseLineId" (origen PURCHASE), todas nulas.
--   CHECK ampliados (solo admiten valores nuevos): origen, referencias y cubo de los movimientos, y acciones de unidades (PURCHASE_VOIDED).
--   inventory_unit_event_guard gana AVAILABLE → WRITTEN_OFF solo para esa acción. privacy_update_ok y privacy_delete_ok ganan las tablas nuevas.
-- No copia, cambia ni borra ninguna fila. Ninguna ruta ni pantalla usa estas tablas hasta F2c-2. Requiere I-12 (20261219100000_inventory_item_archive).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';
-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('REGISTERED', 'VOIDED');

-- CreateEnum
CREATE TYPE "SupplierItemSource" AS ENUM ('PURCHASE', 'MANUAL');

-- AlterTable
ALTER TABLE "inventory_movements" ADD COLUMN     "costTotal" BIGINT,
ADD COLUMN     "purchaseId" TEXT,
ADD COLUMN     "purchaseLineId" TEXT,
ADD COLUMN     "unitCost" BIGINT;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "normalizedKey" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(20),
    "note" VARCHAR(300),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_items" (
    "ownerId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "source" "SupplierItemSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_items_pkey" PRIMARY KEY ("ownerId","supplierId","itemId")
);

-- CreateTable
CREATE TABLE "purchases" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "supplierId" TEXT NOT NULL,
    "supplierNameSnapshot" VARCHAR(120) NOT NULL,
    "purchasedOn" DATE NOT NULL,
    "invoiceReference" VARCHAR(60),
    "note" VARCHAR(300),
    "subtotal" BIGINT NOT NULL,
    "freight" BIGINT NOT NULL DEFAULT 0,
    "total" BIGINT NOT NULL,
    "paidAmount" BIGINT NOT NULL,
    "paidMethod" "SalePaymentMethod",
    "paidMethodNote" VARCHAR(80),
    "creditAmount" BIGINT NOT NULL,
    "dueDate" DATE,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'REGISTERED',
    "voidedAt" TIMESTAMP(3),
    "voidReason" VARCHAR(300),
    "voidOperationId" TEXT,
    "operationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "actorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_lines" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "purchasedOn" DATE NOT NULL,
    "position" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemNameSnapshot" TEXT NOT NULL,
    "skuSnapshot" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" BIGINT NOT NULL,
    "lineValue" BIGINT NOT NULL,
    "freightShare" BIGINT NOT NULL,
    "landedTotal" BIGINT NOT NULL,
    "stockBefore" INTEGER NOT NULL,
    "costBefore" BIGINT,
    "costAfter" BIGINT NOT NULL,
    "newSalePrice" BIGINT,
    "voidStockBefore" INTEGER,
    "voidCostBefore" BIGINT,
    "voidCostAfter" BIGINT,

    CONSTRAINT "purchase_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_line_units" (
    "unitId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "landedUnitCost" BIGINT NOT NULL,

    CONSTRAINT "purchase_line_units_pkey" PRIMARY KEY ("unitId")
);

-- CreateTable
CREATE TABLE "supplier_opening_debts" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "dueDate" DATE,
    "note" VARCHAR(300),
    "status" "OpeningDebtStatus" NOT NULL DEFAULT 'ACTIVE',
    "voidedAt" TIMESTAMP(3),
    "voidReason" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "operationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_opening_debts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "method" "SalePaymentMethod" NOT NULL,
    "methodNote" VARCHAR(80),
    "reference" VARCHAR(100),
    "paidOn" DATE NOT NULL,
    "targetPurchaseId" TEXT,
    "targetOpeningDebtId" TEXT,
    "reversesPaymentId" TEXT,
    "reason" VARCHAR(300),
    "operationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payment_allocations" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "purchaseId" TEXT,
    "openingDebtId" TEXT,
    "amount" BIGINT NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_operations" (
    "ownerId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "resourceId" TEXT NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "responseSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_operations_pkey" PRIMARY KEY ("ownerId","operationId")
);

-- CreateIndex
CREATE INDEX "suppliers_ownerId_active_idx" ON "suppliers"("ownerId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_id_ownerId_key" ON "suppliers"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_ownerId_normalizedKey_key" ON "suppliers"("ownerId", "normalizedKey");

-- CreateIndex
CREATE INDEX "supplier_items_ownerId_itemId_idx" ON "supplier_items"("ownerId", "itemId");

-- CreateIndex
CREATE INDEX "purchases_ownerId_purchasedOn_idx" ON "purchases"("ownerId", "purchasedOn");

-- CreateIndex
CREATE INDEX "purchases_ownerId_supplierId_purchasedOn_idx" ON "purchases"("ownerId", "supplierId", "purchasedOn");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_id_ownerId_key" ON "purchases"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_id_ownerId_supplierId_key" ON "purchases"("id", "ownerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_id_ownerId_supplierId_purchasedOn_key" ON "purchases"("id", "ownerId", "supplierId", "purchasedOn");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_ownerId_number_key" ON "purchases"("ownerId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_ownerId_operationId_key" ON "purchases"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "purchase_lines_ownerId_itemId_supplierId_purchasedOn_idx" ON "purchase_lines"("ownerId", "itemId", "supplierId", "purchasedOn" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_id_ownerId_key" ON "purchase_lines"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_id_ownerId_itemId_key" ON "purchase_lines"("id", "ownerId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_id_purchaseId_itemId_key" ON "purchase_lines"("id", "purchaseId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_purchaseId_position_key" ON "purchase_lines"("purchaseId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_lines_purchaseId_itemId_key" ON "purchase_lines"("purchaseId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_line_units_lineId_position_key" ON "purchase_line_units"("lineId", "position");

-- CreateIndex
CREATE INDEX "supplier_opening_debts_ownerId_supplierId_idx" ON "supplier_opening_debts"("ownerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_opening_debts_id_ownerId_key" ON "supplier_opening_debts"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_opening_debts_id_ownerId_supplierId_key" ON "supplier_opening_debts"("id", "ownerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_opening_debts_ownerId_operationId_key" ON "supplier_opening_debts"("ownerId", "operationId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_reversesPaymentId_key" ON "supplier_payments"("reversesPaymentId");

-- CreateIndex
CREATE INDEX "supplier_payments_ownerId_supplierId_paidOn_idx" ON "supplier_payments"("ownerId", "supplierId", "paidOn");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_id_ownerId_key" ON "supplier_payments"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_id_ownerId_supplierId_key" ON "supplier_payments"("id", "ownerId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_ownerId_operationId_key" ON "supplier_payments"("ownerId", "operationId");

-- CreateIndex
CREATE INDEX "supplier_payment_allocations_ownerId_purchaseId_idx" ON "supplier_payment_allocations"("ownerId", "purchaseId");

-- CreateIndex
CREATE INDEX "supplier_payment_allocations_ownerId_openingDebtId_idx" ON "supplier_payment_allocations"("ownerId", "openingDebtId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payment_allocations_paymentId_position_key" ON "supplier_payment_allocations"("paymentId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_operations_ownerId_requestId_key" ON "purchase_operations"("ownerId", "requestId");

-- CreateIndex
CREATE INDEX "inventory_movements_purchaseId_idx" ON "inventory_movements"("purchaseId");

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_purchaseLineId_purchaseId_itemId_fkey" FOREIGN KEY ("purchaseLineId", "purchaseId", "itemId") REFERENCES "purchase_lines"("id", "purchaseId", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_items" ADD CONSTRAINT "supplier_items_itemId_ownerId_fkey" FOREIGN KEY ("itemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_purchaseId_ownerId_supplierId_purchasedOn_fkey" FOREIGN KEY ("purchaseId", "ownerId", "supplierId", "purchasedOn") REFERENCES "purchases"("id", "ownerId", "supplierId", "purchasedOn") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_itemId_ownerId_fkey" FOREIGN KEY ("itemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_line_units" ADD CONSTRAINT "purchase_line_units_lineId_ownerId_itemId_fkey" FOREIGN KEY ("lineId", "ownerId", "itemId") REFERENCES "purchase_lines"("id", "ownerId", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_line_units" ADD CONSTRAINT "purchase_line_units_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_opening_debts" ADD CONSTRAINT "supplier_opening_debts_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_targetPurchaseId_ownerId_supplierId_fkey" FOREIGN KEY ("targetPurchaseId", "ownerId", "supplierId") REFERENCES "purchases"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_targetOpeningDebtId_ownerId_supplierId_fkey" FOREIGN KEY ("targetOpeningDebtId", "ownerId", "supplierId") REFERENCES "supplier_opening_debts"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_reversesPaymentId_ownerId_supplierId_fkey" FOREIGN KEY ("reversesPaymentId", "ownerId", "supplierId") REFERENCES "supplier_payments"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_supplierId_ownerId_fkey" FOREIGN KEY ("supplierId", "ownerId") REFERENCES "suppliers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_paymentId_ownerId_supplierId_fkey" FOREIGN KEY ("paymentId", "ownerId", "supplierId") REFERENCES "supplier_payments"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_purchaseId_ownerId_supplierId_fkey" FOREIGN KEY ("purchaseId", "ownerId", "supplierId") REFERENCES "purchases"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_openingDebtId_ownerId_supplie_fkey" FOREIGN KEY ("openingDebtId", "ownerId", "supplierId") REFERENCES "supplier_opening_debts"("id", "ownerId", "supplierId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Reglas que Prisma no representa ----

-- Importes: pesos enteros, de 0 a 1e15 (contrato 10, AMOUNT_TOO_LARGE).

-- Proveedor: nombre de 2 a 120 sin espacios dobles ni a los lados; clave normalizada, única por cuenta (índice).
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_valid_check" CHECK (
  length("name") BETWEEN 2 AND 120 AND "name" = btrim("name") AND "name" !~ '\s\s' AND length(btrim("normalizedKey")) >= 1
  AND ("phone" IS NULL OR length(btrim("phone")) BETWEEN 7 AND 20) AND ("note" IS NULL OR length(btrim("note")) BETWEEN 1 AND 300) AND "version" > 0);

-- Compra: textos no vacíos; total = subtotal + flete; lo fiado = total − pagado; medio de pago solo si se pagó algo; vencimiento solo con
-- crédito, desde el día de la compra; anulada exactamente con su fecha, su motivo (3 a 300) y su operación.
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_valid_check" CHECK (
  "number" > 0 AND "version" > 0 AND length(btrim("supplierNameSnapshot")) >= 1 AND length(btrim("operationId")) >= 1
  AND ("invoiceReference" IS NULL OR length(btrim("invoiceReference")) >= 1) AND ("note" IS NULL OR length(btrim("note")) >= 1));
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_amounts_check" CHECK (
  "subtotal" BETWEEN 0 AND 1000000000000000 AND "freight" BETWEEN 0 AND 1000000000000000
  AND "total" = "subtotal" + "freight" AND "total" <= 1000000000000000
  AND "paidAmount" BETWEEN 0 AND "total" AND "creditAmount" = "total" - "paidAmount"
  AND (("paidMethod" IS NOT NULL) = ("paidAmount" > 0)) AND ("paidMethodNote" IS NULL OR ("paidMethod" IS NOT NULL AND length(btrim("paidMethodNote")) >= 1))
  AND ("dueDate" IS NULL OR ("creditAmount" > 0 AND "dueDate" >= "purchasedOn")));
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_void_check" CHECK (
  (("status" = 'VOIDED') = ("voidedAt" IS NOT NULL)) AND (("voidedAt" IS NULL) = ("voidReason" IS NULL)) AND (("voidedAt" IS NULL) = ("voidOperationId" IS NULL))
  AND ("voidReason" IS NULL OR length(btrim("voidReason")) BETWEEN 3 AND 300) AND ("voidOperationId" IS NULL OR length(btrim("voidOperationId")) >= 1));

-- Línea: posición 0 a 199 (máximo 200 líneas), cantidad 1 a 100.000; valor = cantidad × costo; con flete = valor + su parte; el promedio
-- auditado (antes y después) y, solo al anular, sus tres valores juntos.
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_valid_check" CHECK (
  "position" BETWEEN 0 AND 199 AND "quantity" BETWEEN 1 AND 100000
  AND length(btrim("itemNameSnapshot")) >= 1 AND length(btrim("skuSnapshot")) >= 1
  AND "unitCost" BETWEEN 0 AND 1000000000000000 AND "lineValue"::numeric = "quantity"::numeric * "unitCost"::numeric
  AND "freightShare" >= 0 AND "landedTotal" = "lineValue" + "freightShare" AND "landedTotal" <= 1000000000000000
  AND "stockBefore" >= 0 AND ("costBefore" IS NULL OR "costBefore" >= 0) AND "costAfter" >= 0 AND ("newSalePrice" IS NULL OR "newSalePrice" >= 0)
  AND (("voidStockBefore" IS NULL) = ("voidCostAfter" IS NULL)) AND ("voidCostBefore" IS NULL OR "voidStockBefore" IS NOT NULL)
  AND ("voidStockBefore" IS NULL OR "voidStockBefore" >= 0) AND ("voidCostBefore" IS NULL OR "voidCostBefore" >= 0) AND ("voidCostAfter" IS NULL OR "voidCostAfter" >= 0));

ALTER TABLE "purchase_line_units" ADD CONSTRAINT "purchase_line_units_valid_check" CHECK ("position" BETWEEN 0 AND 99999 AND "landedUnitCost" BETWEEN 0 AND 1000000000000000);

-- Deuda inicial con un proveedor: más de 0; anulada exactamente con su fecha y su motivo.
ALTER TABLE "supplier_opening_debts" ADD CONSTRAINT "supplier_opening_debts_valid_check" CHECK (
  "amount" BETWEEN 1 AND 1000000000000000 AND "version" > 0 AND length(btrim("operationId")) >= 1 AND ("note" IS NULL OR length(btrim("note")) >= 1)
  AND (("status" = 'VOIDED') = ("voidedAt" IS NOT NULL)) AND (("voidedAt" IS NULL) = ("voidReason" IS NULL))
  AND ("voidReason" IS NULL OR length(btrim("voidReason")) BETWEEN 3 AND 300));

-- Abono: más de 0; a lo sumo un documento elegido; un reverso lleva motivo y ningún documento, y nunca se revierte a sí mismo.
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_valid_check" CHECK (
  "amount" BETWEEN 1 AND 1000000000000000 AND length(btrim("operationId")) >= 1
  AND ("methodNote" IS NULL OR length(btrim("methodNote")) >= 1) AND ("reference" IS NULL OR length(btrim("reference")) >= 1)
  AND NOT ("targetPurchaseId" IS NOT NULL AND "targetOpeningDebtId" IS NOT NULL)
  AND (("reversesPaymentId" IS NOT NULL) = ("reason" IS NOT NULL)) AND ("reason" IS NULL OR length(btrim("reason")) BETWEEN 3 AND 300)
  AND ("reversesPaymentId" IS NULL OR ("targetPurchaseId" IS NULL AND "targetOpeningDebtId" IS NULL AND "reversesPaymentId" <> "id")));

-- Parte de un abono: exactamente una compra o una deuda inicial, y nunca 0.
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_valid_check" CHECK (
  ("purchaseId" IS NULL) <> ("openingDebtId" IS NULL) AND "amount" <> 0 AND "amount" BETWEEN -1000000000000000 AND 1000000000000000 AND "position" >= 0);

ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_valid_check" CHECK (
  length(btrim("kind")) >= 1 AND length(btrim("requestId")) >= 1 AND length(btrim("resourceId")) >= 1 AND "requestHash" ~ '^[0-9a-f]{64}$');

-- ---- El libro de movimientos: origen PURCHASE y costo de las entradas (contrato 4.8) ----

-- Origen: PURCHASE se suma; los demás no cambian.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_origin_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_origin_check" CHECK ("origin" IN ('MANUAL', 'INVENTORY_BATCH', 'SALE', 'WARRANTY', 'SERVICE_ORDER', 'PURCHASE'));
-- Mismo cuerpo que en 20261215100000_service_orders, con PURCHASE: su autor y ninguna venta, lote ni reclamo.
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
);
-- Una compra entra (IN) o se anula (OUT), siempre con su compra, su línea (la misma variante: llave foránea) y su costo; ningún otro
-- origen lleva compra.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_purchase_check" CHECK (
  CASE WHEN "origin" = 'PURCHASE' THEN "purchaseId" IS NOT NULL AND "purchaseLineId" IS NOT NULL AND "type" IN ('IN', 'OUT') AND "unitCost" IS NOT NULL
    ELSE "purchaseId" IS NULL AND "purchaseLineId" IS NULL END);
-- Mismo cuerpo que en 20261204100000_warranties, con la salida de una compra anulada, que puede salir de cualquier cubo (contrato 6.5).
-- La entrada de una compra va a «Disponible», como todo lo demás.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_bucket_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_bucket_check" CHECK (
  "bucket" = 'AVAILABLE'
  OR ("origin" = 'MANUAL' AND "type" IN ('TRANSFER', 'OUT'))
  OR ("origin" = 'SALE' AND "saleMovementRole" = 'SALE_RETURN_DAMAGED')
  OR ("origin" = 'WARRANTY' AND "type" = 'IN' AND "bucket" = 'DAMAGED')
  OR ("origin" = 'PURCHASE' AND "type" = 'OUT')
);
-- Costo: los dos o ninguno. costTotal es exacto y unitCost es costTotal ÷ cantidad, redondeado al peso y la mitad hacia arriba. Solo en
-- una entrada (cualquier origen: compra, alta inicial, repuestos, Excel o manual, desde F2c-2) o en la salida de una compra anulada.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_cost_check" CHECK (
  ("unitCost" IS NULL) = ("costTotal" IS NULL)
  AND ("unitCost" IS NULL OR ("costTotal" BETWEEN 0 AND 1000000000000000 AND "quantity" > 0
    AND "unitCost" = (2 * "costTotal" + "quantity") / (2 * "quantity"::bigint)
    AND ("type" = 'IN' OR ("type" = 'OUT' AND "origin" = 'PURCHASE')))));
CREATE INDEX "inventory_movements_purchaseLineId_idx" ON "inventory_movements"("purchaseLineId") WHERE "purchaseLineId" IS NOT NULL;

-- Unidades con IMEI: un equipo de una compra anulada sale de «Disponible» (PURCHASE_VOIDED, solo AVAILABLE → WRITTEN_OFF). Mismo cuerpo
-- que en 20261215100000_service_orders, con la acción nueva.
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_valid_check";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_valid_check" CHECK (
  "unitVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED', 'SALE_CANCELLED',
    'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF',
    'WRITE_OFF', 'REPLACED_BY_SUPPLIER', 'WARRANTY_RETURN', 'WARRANTY_EXCHANGE', 'SEND_TO_SERVICE', 'RETURN_FROM_SERVICE', 'SERVICE_REENTRY', 'PURCHASE_VOIDED')
  AND (("fromStatus" IS NULL) = ("unitVersion" = 1)));
-- Mismo cuerpo que en 20261218100000_service_products_colleague, con AVAILABLE → WRITTEN_OFF solo para PURCHASE_VOIDED (y esa acción solo para eso).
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
    OR (NEW."fromStatus" = 'AT_SUPPLIER' AND NEW."toStatus" IN ('AVAILABLE', 'WRITTEN_OFF'))
    OR (NEW."fromStatus" = 'AVAILABLE' AND NEW."toStatus" = 'WRITTEN_OFF' AND NEW."action" = 'PURCHASE_VOIDED'))
    OR (NEW."action" = 'PURCHASE_VOIDED' AND NOT (NEW."fromStatus" IS NOT DISTINCT FROM 'AVAILABLE' AND NEW."toStatus" = 'WRITTEN_OFF')) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ---- Triggers: compras inmutables ----

CREATE FUNCTION purchase_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
END $$;

-- Día de negocio de Bogotá: nunca futuro ni de más de 5 años atrás (contrato 4.3 y 6.11).
CREATE FUNCTION purchase_business_day_ok(day date) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT day <= (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date AND day >= ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date - INTERVAL '5 years')::date $$;

-- Compra: entra REGISTERED (versión 1), de un proveedor activo y en un día válido; después solo pasa a VOIDED, una vez, con sus tres campos,
-- y sube la versión. Nunca se borra.
CREATE FUNCTION purchase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fixed text[] := ARRAY['status', 'voidedAt', 'voidReason', 'voidOperationId', 'version'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'REGISTERED' THEN RAISE EXCEPTION 'PURCHASE_INITIAL_STATUS' USING ERRCODE = '23514'; END IF;
    IF NOT purchase_business_day_ok(NEW."purchasedOn") THEN RAISE EXCEPTION 'INVALID_PURCHASE_DATE' USING ERRCODE = '23514'; END IF;
    IF NOT EXISTS (SELECT 1 FROM suppliers WHERE "id" = NEW."supplierId" AND "ownerId" = NEW."ownerId" AND "active") THEN
      RAISE EXCEPTION 'SUPPLIER_INACTIVE' USING ERRCODE = '23514';
    END IF;
    NEW."version" := 1;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'VOIDED' THEN RAISE EXCEPTION 'PURCHASE_FINAL' USING ERRCODE = '23514'; END IF;
  IF NEW."status" <> 'VOIDED' OR (to_jsonb(NEW) - fixed) IS DISTINCT FROM (to_jsonb(OLD) - fixed) THEN
    RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END $$;

-- Línea: se añade a una compra registrada, de una variante que no está archivada (I-12); después solo recibe, una vez y con la compra ya
-- anulada, los valores de la anulación. Nunca se borra.
CREATE FUNCTION purchase_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fixed text[] := ARRAY['voidStockBefore', 'voidCostBefore', 'voidCostAfter'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM purchases WHERE "id" = NEW."purchaseId" AND "status" = 'REGISTERED') THEN RAISE EXCEPTION 'PURCHASE_FINAL' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM inventory_items WHERE "id" = NEW."itemId" AND "archivedAt" IS NOT NULL) THEN RAISE EXCEPTION 'VARIANT_ARCHIVED' USING ERRCODE = '23514'; END IF;
    IF NEW."voidStockBefore" IS NOT NULL OR NEW."voidCostBefore" IS NOT NULL OR NEW."voidCostAfter" IS NOT NULL THEN
      RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - fixed) IS DISTINCT FROM (to_jsonb(OLD) - fixed) OR OLD."voidStockBefore" IS NOT NULL OR NEW."voidStockBefore" IS NULL
     OR NOT EXISTS (SELECT 1 FROM purchases WHERE "id" = NEW."purchaseId" AND "status" = 'VOIDED') THEN
    RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Equipo de una línea: su costo es el purchaseCost del equipo (contrato 4.5). Nunca cambia.
CREATE FUNCTION purchase_line_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM inventory_units WHERE "id" = NEW."unitId" AND "purchaseCost" IS NOT DISTINCT FROM NEW."landedUnitCost") THEN
    RAISE EXCEPTION 'PURCHASE_UNIT_COST' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Deuda inicial: entra ACTIVE (versión 1); después solo pasa a VOIDED, una vez, con su fecha y su motivo. Nunca se borra.
CREATE FUNCTION supplier_opening_debt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fixed text[] := ARRAY['status', 'voidedAt', 'voidReason', 'version'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'ACTIVE' THEN RAISE EXCEPTION 'SUPPLIER_DEBT_INITIAL_STATUS' USING ERRCODE = '23514'; END IF;
    NEW."version" := 1;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'VOIDED' THEN RAISE EXCEPTION 'SUPPLIER_DEBT_FINAL' USING ERRCODE = '23514'; END IF;
  IF NEW."status" <> 'VOIDED' OR (to_jsonb(NEW) - fixed) IS DISTINCT FROM (to_jsonb(OLD) - fixed) THEN
    RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END $$;

-- Abono: de un día que no es futuro. Un reverso deshace un abono que no es un reverso, por el mismo monto y medio.
CREATE FUNCTION supplier_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'PURCHASE_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NEW."paidOn" > (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date THEN RAISE EXCEPTION 'INVALID_PAYMENT_DATE' USING ERRCODE = '23514'; END IF;
  IF NEW."reversesPaymentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM supplier_payments p WHERE p."id" = NEW."reversesPaymentId"
      AND p."reversesPaymentId" IS NULL AND p."amount" = NEW."amount" AND p."method" = NEW."method") THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_REVERSAL' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Recibos: nunca cambian; solo el cierre de su cuenta los borra (privacy_delete_ok).
CREATE TRIGGER "purchases_guard_insert" BEFORE INSERT ON "purchases" FOR EACH ROW EXECUTE FUNCTION purchase_guard();
CREATE TRIGGER "purchases_guard" BEFORE UPDATE ON "purchases" FOR EACH ROW
  WHEN (NOT privacy_update_ok('purchases', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION purchase_guard();
CREATE TRIGGER "purchases_guard_delete" BEFORE DELETE ON "purchases" FOR EACH ROW EXECUTE FUNCTION purchase_guard();
CREATE TRIGGER "purchase_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_lines" FOR EACH ROW EXECUTE FUNCTION purchase_line_guard();
CREATE TRIGGER "purchase_line_units_guard" BEFORE INSERT OR UPDATE OR DELETE ON "purchase_line_units" FOR EACH ROW EXECUTE FUNCTION purchase_line_unit_guard();
CREATE TRIGGER "supplier_opening_debts_guard_insert" BEFORE INSERT ON "supplier_opening_debts" FOR EACH ROW EXECUTE FUNCTION supplier_opening_debt_guard();
CREATE TRIGGER "supplier_opening_debts_guard" BEFORE UPDATE ON "supplier_opening_debts" FOR EACH ROW
  WHEN (NOT privacy_update_ok('supplier_opening_debts', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION supplier_opening_debt_guard();
CREATE TRIGGER "supplier_opening_debts_guard_delete" BEFORE DELETE ON "supplier_opening_debts" FOR EACH ROW EXECUTE FUNCTION supplier_opening_debt_guard();
CREATE TRIGGER "supplier_payments_guard_insert" BEFORE INSERT ON "supplier_payments" FOR EACH ROW EXECUTE FUNCTION supplier_payment_guard();
CREATE TRIGGER "supplier_payments_append_only" BEFORE UPDATE ON "supplier_payments" FOR EACH ROW
  WHEN (NOT privacy_update_ok('supplier_payments', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION supplier_payment_guard();
CREATE TRIGGER "supplier_payments_append_only_delete" BEFORE DELETE ON "supplier_payments" FOR EACH ROW EXECUTE FUNCTION supplier_payment_guard();
CREATE TRIGGER "supplier_payment_allocations_append_only" BEFORE UPDATE OR DELETE ON "supplier_payment_allocations" FOR EACH ROW EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchase_operations_immutable" BEFORE UPDATE ON "purchase_operations" FOR EACH ROW EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchase_operations_immutable_delete" BEFORE DELETE ON "purchase_operations" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('purchase_operations', to_jsonb(OLD))) EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchases_no_truncate" BEFORE TRUNCATE ON "purchases" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchase_lines_no_truncate" BEFORE TRUNCATE ON "purchase_lines" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchase_line_units_no_truncate" BEFORE TRUNCATE ON "purchase_line_units" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_opening_debts_no_truncate" BEFORE TRUNCATE ON "supplier_opening_debts" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_payments_no_truncate" BEFORE TRUNCATE ON "supplier_payments" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "supplier_payment_allocations_no_truncate" BEFORE TRUNCATE ON "supplier_payment_allocations" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();
CREATE TRIGGER "purchase_operations_no_truncate" BEFORE TRUNCATE ON "purchase_operations" FOR EACH STATEMENT EXECUTE FUNCTION purchase_history_immutable();

-- ---- Al confirmar la transacción: la compra cuadra con sus líneas, sus entradas y sus equipos ----

-- Una línea: entró exactamente su cantidad, con su costo con flete exacto; si la compra está anulada, salió lo mismo, y si no, nada.
-- Una variante por unidad tiene tantos equipos como la cantidad (posiciones 0…), con costos que suman el de la línea, y cada entrada es la
-- de uno de ellos, con su costo.
CREATE FUNCTION purchase_line_check(p_line text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l RECORD; voided boolean; unit_kind boolean; m RECORD; u RECORD;
BEGIN
  SELECT * INTO l FROM purchase_lines WHERE "id" = p_line;
  IF l IS NULL THEN RETURN; END IF;
  SELECT "status" = 'VOIDED' INTO voided FROM purchases WHERE "id" = l."purchaseId";
  SELECT p."kind" = 'UNIT' INTO unit_kind FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId" WHERE i."id" = l."itemId";
  SELECT coalesce(sum("quantity") FILTER (WHERE "type" = 'IN'), 0) AS q_in, coalesce(sum("costTotal") FILTER (WHERE "type" = 'IN'), 0) AS c_in,
         coalesce(sum("quantity") FILTER (WHERE "type" = 'OUT'), 0) AS q_out, coalesce(sum("costTotal") FILTER (WHERE "type" = 'OUT'), 0) AS c_out
    INTO m FROM inventory_movements WHERE "purchaseLineId" = p_line;
  IF m.q_in <> l."quantity" OR m.c_in <> l."landedTotal"
     OR m.q_out <> (CASE WHEN voided THEN l."quantity" ELSE 0 END) OR m.c_out <> (CASE WHEN voided THEN l."landedTotal" ELSE 0 END)
     OR (l."voidStockBefore" IS NOT NULL) <> voided THEN
    RAISE EXCEPTION 'PURCHASE_LINE_STOCK' USING ERRCODE = '23514';
  END IF;
  SELECT count(*) AS n, coalesce(sum("landedUnitCost"), 0) AS cost, coalesce(max("position"), -1) AS last INTO u FROM purchase_line_units WHERE "lineId" = p_line;
  IF (unit_kind AND (u.n <> l."quantity" OR u.cost <> l."landedTotal" OR u.last <> l."quantity" - 1)) OR (NOT unit_kind AND u.n <> 0)
     OR EXISTS (SELECT 1 FROM inventory_movements x LEFT JOIN purchase_line_units y ON y."lineId" = p_line AND y."unitId" = x."unitId"
                 WHERE x."purchaseLineId" = p_line AND x."type" = 'IN' AND unit_kind AND (y."unitId" IS NULL OR x."costTotal" <> y."landedUnitCost")) THEN
    RAISE EXCEPTION 'PURCHASE_LINE_UNITS' USING ERRCODE = '23514';
  END IF;
END $$;

-- La compra: al menos una línea y el subtotal y el flete son la suma de sus líneas. Al registrarla o anularla, además, cada línea cuadra y,
-- anulada, no tiene abonos netos (PURCHASE_HAS_PAYMENTS).
CREATE FUNCTION purchase_totals_check(p_purchase text, with_lines boolean) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p RECORD; t RECORD; line_id text;
BEGIN
  SELECT * INTO p FROM purchases WHERE "id" = p_purchase;
  SELECT count(*) AS n, coalesce(sum("lineValue"), 0) AS value, coalesce(sum("freightShare"), 0) AS freight INTO t FROM purchase_lines WHERE "purchaseId" = p_purchase;
  IF t.n = 0 OR t.value <> p."subtotal" OR t.freight <> p."freight" THEN RAISE EXCEPTION 'PURCHASE_TOTALS' USING ERRCODE = '23514'; END IF;
  IF NOT with_lines THEN RETURN; END IF;
  FOR line_id IN SELECT "id" FROM purchase_lines WHERE "purchaseId" = p_purchase LOOP PERFORM purchase_line_check(line_id); END LOOP;
  IF p."status" = 'VOIDED' AND (SELECT coalesce(sum("amount"), 0) FROM supplier_payment_allocations WHERE "purchaseId" = p_purchase) <> 0 THEN
    RAISE EXCEPTION 'PURCHASE_HAS_PAYMENTS' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION purchase_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'purchases' THEN PERFORM purchase_totals_check(NEW."id", true);
  ELSIF TG_TABLE_NAME = 'purchase_lines' THEN PERFORM purchase_totals_check(NEW."purchaseId", false); PERFORM purchase_line_check(NEW."id");
  ELSIF TG_TABLE_NAME = 'purchase_line_units' THEN PERFORM purchase_line_check(NEW."lineId");
  ELSE PERFORM purchase_line_check(NEW."purchaseLineId");
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_consistency AFTER INSERT OR UPDATE OF "status" ON "purchases" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION purchase_consistency();
CREATE CONSTRAINT TRIGGER purchase_line_consistency AFTER INSERT ON "purchase_lines" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION purchase_consistency();
CREATE CONSTRAINT TRIGGER purchase_line_unit_consistency AFTER INSERT ON "purchase_line_units" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION purchase_consistency();
CREATE CONSTRAINT TRIGGER inventory_movement_purchase_consistency AFTER INSERT ON "inventory_movements" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."purchaseLineId" IS NOT NULL) EXECUTE FUNCTION purchase_consistency();

-- ---- Al confirmar la transacción: ningún saldo con un proveedor es negativo y cada abono suma sus partes (contrato 4.10) ----

-- Un documento: lo abonado neto va de 0 a lo fiado (compra registrada) o al monto (deuda inicial activa); anulado, 0.
CREATE FUNCTION supplier_debt_check(p_purchase text, p_debt text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE paid numeric; owed numeric;
BEGIN
  IF p_purchase IS NOT NULL THEN
    SELECT CASE WHEN "status" = 'REGISTERED' THEN "creditAmount" ELSE 0 END INTO owed FROM purchases WHERE "id" = p_purchase;
    SELECT coalesce(sum("amount"), 0) INTO paid FROM supplier_payment_allocations WHERE "purchaseId" = p_purchase;
  ELSE
    SELECT CASE WHEN "status" = 'ACTIVE' THEN "amount" ELSE 0 END INTO owed FROM supplier_opening_debts WHERE "id" = p_debt;
    SELECT coalesce(sum("amount"), 0) INTO paid FROM supplier_payment_allocations WHERE "openingDebtId" = p_debt;
  END IF;
  IF paid < 0 OR paid > owed THEN RAISE EXCEPTION 'SUPPLIER_DEBT_NEGATIVE' USING ERRCODE = '23514'; END IF;
END $$;

-- Un abono: sus partes suman su monto, todas positivas y, si eligió un documento, todas a ese documento. Un reverso: sus partes suman
-- menos el monto, todas negativas, y deshacen exactamente cada parte del abono revertido.
CREATE FUNCTION supplier_payment_check(p_payment text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p RECORD; total numeric;
BEGIN
  SELECT * INTO p FROM supplier_payments WHERE "id" = p_payment;
  SELECT coalesce(sum("amount"), 0) INTO total FROM supplier_payment_allocations WHERE "paymentId" = p_payment;
  IF p."reversesPaymentId" IS NULL THEN
    IF total <> p."amount" OR EXISTS (SELECT 1 FROM supplier_payment_allocations a WHERE a."paymentId" = p_payment AND (a."amount" < 0
        OR (p."targetPurchaseId" IS NOT NULL AND a."purchaseId" IS DISTINCT FROM p."targetPurchaseId")
        OR (p."targetOpeningDebtId" IS NOT NULL AND a."openingDebtId" IS DISTINCT FROM p."targetOpeningDebtId"))) THEN
      RAISE EXCEPTION 'SUPPLIER_PAYMENT_PARTS' USING ERRCODE = '23514';
    END IF;
  ELSIF total <> -p."amount" OR EXISTS (SELECT 1 FROM supplier_payment_allocations a WHERE a."paymentId" = p_payment AND a."amount" > 0)
     OR EXISTS (SELECT 1 FROM supplier_payment_allocations WHERE "paymentId" IN (p_payment, p."reversesPaymentId")
                 GROUP BY "purchaseId", "openingDebtId" HAVING sum("amount") <> 0) THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_PARTS' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION supplier_debt_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'supplier_payments' THEN PERFORM supplier_payment_check(NEW."id");
  ELSIF TG_TABLE_NAME = 'supplier_payment_allocations' THEN
    PERFORM supplier_payment_check(NEW."paymentId"); PERFORM supplier_debt_check(NEW."purchaseId", NEW."openingDebtId");
  ELSIF TG_TABLE_NAME = 'supplier_opening_debts' THEN PERFORM supplier_debt_check(NULL, NEW."id");
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER supplier_payment_consistency AFTER INSERT ON "supplier_payments" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION supplier_debt_consistency();
CREATE CONSTRAINT TRIGGER supplier_payment_allocation_consistency AFTER INSERT ON "supplier_payment_allocations" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION supplier_debt_consistency();
CREATE CONSTRAINT TRIGGER supplier_opening_debt_consistency AFTER UPDATE OF "status" ON "supplier_opening_debts" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION supplier_debt_consistency();

-- ---- Privacidad (S-3): las tablas nuevas en la lista de excepciones ----

-- Mismo cuerpo que en 20261218100000_service_products_colleague, con Compras. Un proveedor no es un cliente: solo el cierre de la cuenta
-- alcanza estos textos («Anonimizar cliente» no aplica, contrato 9.3). Las líneas, los equipos de una línea y las partes de un abono no
-- tienen datos personales: nunca cambian.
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
    WHEN 'supplier_opening_debts' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'voidReason', privacy_text(rid));
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

-- Mismo cuerpo que en 20261211100000_privacy_cleanup, con los recibos de Compras: solo el cierre de su cuenta los borra (no son de un cliente).
CREATE OR REPLACE FUNCTION privacy_delete_ok(tbl text, o jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE owner text := o ->> 'ownerId'; customer text; legacy boolean;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  IF tbl NOT IN ('sale_money_operations', 'expense_operations', 'expense_events', 'compatibility_operations', 'compatibility_events', 'purchase_operations') THEN RETURN false; END IF;
  IF privacy_scope_allows(owner, NULL) THEN RETURN true; END IF;
  legacy := (o -> 'responseSnapshot' ->> 'receiptFormat') IS DISTINCT FROM '2';
  IF tbl = 'sale_money_operations' THEN customer := privacy_resource_customer(owner, o ->> 'resourceId');
  ELSIF tbl = 'compatibility_operations' AND o ->> 'resourceKind' LIKE 'WARRANTY_CLAIM%' THEN customer := privacy_claim_customer(o ->> 'resourceId');
  END IF;
  RETURN customer IS NOT NULL AND legacy AND privacy_scope_allows(owner, customer);
END $$;

COMMIT;
