-- Inventario v2, I-4: buckets in the movement ledger (docs/inventory-v2-contract.md 1.2 #1, 3.6 and 4). Additive, one transaction.
--   1 enum InventoryBucket (AVAILABLE, DAMAGED, AT_SUPPLIER); in inventory_items the counters damagedStock and atSupplierStock (0);
--   in inventory_movements bucket (AVAILABLE for every existing and every old-API row), transferId, the loss copy of a write-off
--   (lossUnitCost, lossTotal) and the supplier text (supplierName, supplierNote).
--   Replaced CHECKs: type (adds TRANSFER), balance (each row balances against its own bucket; IN/OUT/ADJUSTMENT keep their meaning)
--   and sale role (SALE_RETURN_DAMAGED enters the damaged bucket). New CHECKs: bucket, transfer, loss, supplier, item counters.
--   inventory_versions raises stockVersion when any of the three counters changes. A deferred constraint trigger requires every
--   TRANSFER to be exactly two rows of the same item and quantity, one out of a bucket and one into another.
-- No row is rewritten: the new columns are nullable or have a constant default (metadata only).
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "InventoryBucket" AS ENUM ('AVAILABLE', 'DAMAGED', 'AT_SUPPLIER');

-- AlterTable: the item's counters of the damaged and at-supplier buckets (stock stays the available bucket).
ALTER TABLE "inventory_items" ADD COLUMN "damagedStock" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "atSupplierStock" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: the ledger's bucket, the transfer link, the loss of a write-off and the supplier text.
ALTER TABLE "inventory_movements" ADD COLUMN "bucket" "InventoryBucket" NOT NULL DEFAULT 'AVAILABLE',
ADD COLUMN "transferId" TEXT,
ADD COLUMN "lossUnitCost" BIGINT,
ADD COLUMN "lossTotal" BIGINT,
ADD COLUMN "supplierName" VARCHAR(120),
ADD COLUMN "supplierNote" VARCHAR(300);

-- CreateIndex: the two rows of a transfer.
CREATE INDEX "inventory_movements_transferId_idx" ON "inventory_movements"("transferId");

-- ---- CHECKs ----

ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_buckets_check" CHECK ("damagedStock" >= 0 AND "atSupplierStock" >= 0);

-- Type: TRANSFER joins IN, OUT and ADJUSTMENT (the inline CHECK of 20261117000000_inventory).
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_type_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK ("type" IN ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER'));

-- Balance (replaces 20261118000000): every row balances against its own bucket. IN, OUT and ADJUSTMENT keep their meaning;
-- ADJUSTMENT (a count) only in the available bucket; a TRANSFER row leaves or enters its bucket by its quantity and has a transferId.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_balance_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_balance_check" CHECK (
  ("type" = 'IN' AND "quantity" > 0 AND "transferId" IS NULL AND "resultingStock"::bigint = "previousStock"::bigint + "quantity"::bigint)
  OR ("type" = 'OUT' AND "quantity" > 0 AND "transferId" IS NULL AND "resultingStock"::bigint = "previousStock"::bigint - "quantity"::bigint)
  OR ("type" = 'ADJUSTMENT' AND "transferId" IS NULL AND "bucket" = 'AVAILABLE' AND "resultingStock" = "quantity")
  OR ("type" = 'TRANSFER' AND "quantity" > 0 AND "transferId" IS NOT NULL
      AND ("resultingStock"::bigint = "previousStock"::bigint - "quantity"::bigint OR "resultingStock"::bigint = "previousStock"::bigint + "quantity"::bigint))
);

-- Sale roles (replaces 20261124210000): SALE_RETURN_DAMAGED, never written before, now enters the damaged bucket.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_sale_role_type_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sale_role_type_check" CHECK (
  "saleMovementRole" IS NULL
  OR ("saleMovementRole" = 'SALE_CONFIRMATION' AND "type" = 'OUT' AND "bucket" = 'AVAILABLE')
  OR ("saleMovementRole" IN ('SALE_CANCELLATION', 'SALE_RETURN_RESELLABLE') AND "type" = 'IN' AND "bucket" = 'AVAILABLE')
  OR ("saleMovementRole" = 'SALE_RETURN_DAMAGED' AND "type" = 'IN' AND "bucket" = 'DAMAGED')
);

-- Bucket: outside AVAILABLE only manual transfers and write-offs (OUT), and a damaged sale return.
-- Batches (INV1) and the published API write AVAILABLE, the default.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_bucket_check" CHECK (
  "bucket" = 'AVAILABLE'
  OR ("origin" = 'MANUAL' AND "type" IN ('TRANSFER', 'OUT'))
  OR ("origin" = 'SALE' AND "saleMovementRole" = 'SALE_RETURN_DAMAGED')
);

-- Transfer: manual only.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_transfer_check" CHECK ("type" <> 'TRANSFER' OR "origin" = 'MANUAL');

-- Loss: only a write-off (OUT of the damaged or at-supplier bucket) copies it: unit cost and total = unit cost × quantity.
-- Without a cost both are NULL («baja sin costo»).
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_loss_check" CHECK (
  ("lossUnitCost" IS NULL AND "lossTotal" IS NULL)
  OR ("type" = 'OUT' AND "bucket" <> 'AVAILABLE' AND "lossUnitCost" >= 0 AND "lossTotal" >= 0
      AND "lossTotal"::numeric = "lossUnitCost"::numeric * "quantity"::numeric)
);

-- Supplier (free text until F2c): only on rows of the at-supplier bucket, not blank.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplier_check" CHECK (
  ("supplierName" IS NULL AND "supplierNote" IS NULL)
  OR ("bucket" = 'AT_SUPPLIER'
      AND ("supplierName" IS NULL OR length(btrim("supplierName")) BETWEEN 1 AND 120)
      AND ("supplierNote" IS NULL OR length(btrim("supplierNote")) BETWEEN 1 AND 300))
);

-- ---- Triggers ----

-- stockVersion follows any of the three counters (contract 3.6); dataVersion as in I-1.
CREATE OR REPLACE FUNCTION inventory_versions() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  NEW."dataVersion" := OLD."dataVersion" + CASE WHEN (NEW.name, NEW.sku, NEW."minimumStock", NEW."attribute1Name", NEW."attribute1Value", NEW."attribute2Name", NEW."attribute2Value",
      NEW."attribute3Name", NEW."attribute3Value", NEW."condition", NEW."barcode", NEW."warrantyDays")
    IS DISTINCT FROM (OLD.name, OLD.sku, OLD."minimumStock", OLD."attribute1Name", OLD."attribute1Value", OLD."attribute2Name", OLD."attribute2Value",
      OLD."attribute3Name", OLD."attribute3Value", OLD."condition", OLD."barcode", OLD."warrantyDays") THEN 1 ELSE 0 END;
  NEW."stockVersion" := OLD."stockVersion" + CASE WHEN (NEW.stock, NEW."damagedStock", NEW."atSupplierStock") IS DISTINCT FROM (OLD.stock, OLD."damagedStock", OLD."atSupplierStock")
    OR NEW."stockVersion" IS DISTINCT FROM OLD."stockVersion" THEN 1 ELSE 0 END;
  RETURN NEW;
END $$;

-- A TRANSFER is exactly two rows with its transferId: same item and quantity, two different buckets, one out and one in.
-- Checked at commit (deferred), when both rows exist.
CREATE FUNCTION inventory_transfer_pair() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rows_count INTEGER; items_count INTEGER; quantities INTEGER; buckets INTEGER; outs INTEGER; ins INTEGER;
BEGIN
  SELECT count(*), count(DISTINCT "itemId"), count(DISTINCT "quantity"), count(DISTINCT "bucket"),
         count(*) FILTER (WHERE "delta" < 0), count(*) FILTER (WHERE "delta" > 0)
    INTO rows_count, items_count, quantities, buckets, outs, ins
    FROM inventory_movements WHERE "transferId" = NEW."transferId";
  IF rows_count <> 2 OR items_count <> 1 OR quantities <> 1 OR buckets <> 2 OR outs <> 1 OR ins <> 1 OR EXISTS (
      SELECT 1 FROM inventory_movements WHERE "transferId" = NEW."transferId" AND "type" <> 'TRANSFER') THEN
    RAISE EXCEPTION 'INVENTORY_TRANSFER_UNPAIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_transfer_pair AFTER INSERT ON "inventory_movements" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."transferId" IS NOT NULL) EXECUTE FUNCTION inventory_transfer_pair();

COMMIT;
