-- Inventario v2, I-6: sold warranties and warranty claims (docs/inventory-v2-contract.md 1.2 #5, 5.2 and 9.7). Additive, one transaction.
--   1 enum WarrantyClaimStatus (OPEN, EXCHANGED, REJECTED, CLOSED, IN_SERVICE reserved for F4); 3 tables:
--   sale_line_warranties (one row per delivered line, or per unit of a UNIT line, written in the delivery's transaction: days, start =
--   the Bogotá day of delivery, end = start + days; a phone given in exchange inherits the original end), warranty_claims (a claim on a
--   delivered line or unit: customer reason, status, resolution with reason, the unit given in exchange) and warranty_claim_events
--   (immutable history of each claim, one event per version).
--   inventory_movements gains warrantyClaimId and the origin WARRANTY: an exchange is two movements linked to its claim (the returned
--   item IN to the damaged bucket, the one given OUT of the available bucket); never a sale nor money.
--   Replaced CHECKs: movement origin and its references (WARRANTY added), bucket (a warranty return enters DAMAGED), unit event actions
--   (WARRANTY_RETURN, WARRANTY_EXCHANGE) and sale line units (released by a warranty exchange).
-- No backfill: sales delivered before I-6 have no registered warranty (their variants had 0 days, almost all). No row is rewritten.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "WarrantyClaimStatus" AS ENUM ('OPEN', 'EXCHANGED', 'REJECTED', 'CLOSED', 'IN_SERVICE');

-- CreateTable
CREATE TABLE "warranty_claims" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleLineId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT,
    "warrantyId" TEXT,
    "customerReason" VARCHAR(300) NOT NULL,
    "outOfWarranty" BOOLEAN NOT NULL DEFAULT false,
    "outOfWarrantyReason" VARCHAR(300),
    "status" "WarrantyClaimStatus" NOT NULL DEFAULT 'OPEN',
    "resolutionReason" VARCHAR(300),
    "replacementUnitId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "openedById" TEXT NOT NULL,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "warranty_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_line_warranties" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleLineId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT,
    "days" INTEGER NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "claimId" TEXT,
    "replacesWarrantyId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_line_warranties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warranty_claim_events" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "claimVersion" INTEGER NOT NULL,
    "action" VARCHAR(30) NOT NULL,
    "fromStatus" "WarrantyClaimStatus",
    "toStatus" "WarrantyClaimStatus" NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "operationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warranty_claim_events_pkey" PRIMARY KEY ("id")
);

-- AlterTable (nullable: metadata only, no table rewrite)
ALTER TABLE "inventory_movements" ADD COLUMN "warrantyClaimId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "warranty_claims_id_ownerId_key" ON "warranty_claims"("id", "ownerId");
CREATE INDEX "warranty_claims_saleId_idx" ON "warranty_claims"("saleId");
CREATE INDEX "warranty_claims_ownerId_status_idx" ON "warranty_claims"("ownerId", "status");
CREATE UNIQUE INDEX "sale_line_warranties_id_ownerId_key" ON "sale_line_warranties"("id", "ownerId");
CREATE INDEX "sale_line_warranties_saleId_idx" ON "sale_line_warranties"("saleId");
CREATE INDEX "sale_line_warranties_unitId_idx" ON "sale_line_warranties"("unitId");
CREATE UNIQUE INDEX "warranty_claim_events_claimId_claimVersion_key" ON "warranty_claim_events"("claimId", "claimVersion");
CREATE INDEX "inventory_movements_warrantyClaimId_idx" ON "inventory_movements"("warrantyClaimId");

-- AddForeignKey
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_saleId_ownerId_fkey" FOREIGN KEY ("saleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_saleId_itemId_fkey" FOREIGN KEY ("saleId", "itemId") REFERENCES "SaleLine"("saleId", "inventoryItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_replacementUnitId_itemId_fkey" FOREIGN KEY ("replacementUnitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_warrantyId_ownerId_fkey" FOREIGN KEY ("warrantyId", "ownerId") REFERENCES "sale_line_warranties"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_saleId_ownerId_fkey" FOREIGN KEY ("saleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_saleId_itemId_fkey" FOREIGN KEY ("saleId", "itemId") REFERENCES "SaleLine"("saleId", "inventoryItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_claimId_ownerId_fkey" FOREIGN KEY ("claimId", "ownerId") REFERENCES "warranty_claims"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_replacesWarrantyId_ownerId_fkey" FOREIGN KEY ("replacesWarrantyId", "ownerId") REFERENCES "sale_line_warranties"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_claimId_ownerId_fkey" FOREIGN KEY ("claimId", "ownerId") REFERENCES "warranty_claims"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_warrantyClaimId_fkey" FOREIGN KEY ("warrantyClaimId") REFERENCES "warranty_claims"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Rules Prisma cannot represent ----

-- Warranty: days 1 to 3650 (0 days writes nothing), end = start + days; one row per line, or per unit of the line.
ALTER TABLE "sale_line_warranties" ADD CONSTRAINT "sale_line_warranties_valid_check" CHECK (
  "days" BETWEEN 1 AND 3650 AND "endsOn" = "startsOn" + "days" AND ("replacesWarrantyId" IS NULL) = ("claimId" IS NULL));
CREATE UNIQUE INDEX "sale_line_warranties_line_key" ON "sale_line_warranties"("saleLineId") WHERE "unitId" IS NULL;
CREATE UNIQUE INDEX "sale_line_warranties_unit_key" ON "sale_line_warranties"("saleLineId", "unitId") WHERE "unitId" IS NOT NULL;

-- Claim: reasons not blank; out of warranty only with its reason; a resolution has its reason (an exchange may have none);
-- an exchange of a unit names the unit given; resolved and closed dates follow the status.
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_valid_check" CHECK (
  length(btrim("customerReason")) BETWEEN 3 AND 300
  AND ("outOfWarranty" = ("outOfWarrantyReason" IS NOT NULL))
  AND ("outOfWarrantyReason" IS NULL OR length(btrim("outOfWarrantyReason")) BETWEEN 3 AND 300)
  AND ("resolutionReason" IS NULL OR length(btrim("resolutionReason")) BETWEEN 3 AND 300)
  AND ("status" <> 'REJECTED' OR "resolutionReason" IS NOT NULL)
  AND ("replacementUnitId" IS NULL OR ("unitId" IS NOT NULL AND "status" IN ('EXCHANGED', 'CLOSED')))
  AND ("status" <> 'EXCHANGED' OR "unitId" IS NULL OR "replacementUnitId" IS NOT NULL)
  AND (("resolvedAt" IS NULL) = ("status" IN ('OPEN', 'IN_SERVICE')))
  AND (("resolvedById" IS NULL) = ("resolvedAt" IS NULL))
  AND (("closedAt" IS NOT NULL) = ("status" = 'CLOSED'))
  AND "version" > 0);
-- One claim in progress per line (QUANTITY) or per unit (UNIT).
CREATE UNIQUE INDEX "warranty_claims_open_key" ON "warranty_claims"("saleLineId", coalesce("unitId", '')) WHERE "status" IN ('OPEN', 'IN_SERVICE');

ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_valid_check" CHECK (
  "claimVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('OPENED', 'EXCHANGED', 'REJECTED', 'CLOSED')
  AND (("fromStatus" IS NULL) = ("claimVersion" = 1)));

-- Movements: the origin WARRANTY (an exchange) names its claim and no sale or batch; a claim only on WARRANTY rows.
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_origin_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_origin_check" CHECK ("origin" IN ('MANUAL', 'INVENTORY_BATCH', 'SALE', 'WARRANTY'));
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
);
-- Bucket: a warranty exchange takes the returned item IN to DAMAGED and the one given OUT of AVAILABLE (contract 5.2).
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_bucket_check";
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_bucket_check" CHECK (
  "bucket" = 'AVAILABLE'
  OR ("origin" = 'MANUAL' AND "type" IN ('TRANSFER', 'OUT'))
  OR ("origin" = 'SALE' AND "saleMovementRole" = 'SALE_RETURN_DAMAGED')
  OR ("origin" = 'WARRANTY' AND "type" = 'IN' AND "bucket" = 'DAMAGED')
);
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_warranty_check" CHECK (
  "origin" <> 'WARRANTY' OR ("type" = 'IN' AND "bucket" = 'DAMAGED') OR ("type" = 'OUT' AND "bucket" = 'AVAILABLE'));

-- Unit events: a phone returned under warranty (SOLD → DAMAGED) and the one given in exchange (AVAILABLE → SOLD).
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_valid_check";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_valid_check" CHECK (
  "unitVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED', 'SALE_CANCELLED',
    'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF',
    'WRITE_OFF', 'REPLACED_BY_SUPPLIER', 'WARRANTY_RETURN', 'WARRANTY_EXCHANGE')
  AND (("fromStatus" IS NULL) = ("unitVersion" = 1)));

-- Sale line units: a phone returned under warranty leaves its line (WARRANTY_EXCHANGED, without a sale return); the one given joins it.
ALTER TABLE "sale_line_units" DROP CONSTRAINT "sale_line_units_valid_check";
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_valid_check" CHECK (
  ("releasedAt" IS NULL) = ("releaseKind" IS NULL)
  AND ("releaseKind" IS NULL OR "releaseKind" IN ('CANCELLED', 'RETURNED_RESELLABLE', 'RETURNED_DAMAGED', 'WARRANTY_EXCHANGED'))
  AND (("returnId" IS NOT NULL) = ("releaseKind" IN ('RETURNED_RESELLABLE', 'RETURNED_DAMAGED')))
  AND ("unitCost" IS NULL OR "unitCost" >= 0));

-- ---- Triggers ----

-- Warranties: written once, never updated or deleted; the line belongs to the sale and the item; a unit's warranty is of a unit of
-- the line's item.
CREATE FUNCTION sale_line_warranty_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'SALE_LINE_WARRANTY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."id" = NEW."saleLineId" AND l."saleId" = NEW."saleId" AND l."inventoryItemId" = NEW."itemId") THEN
    RAISE EXCEPTION 'SALE_LINE_WARRANTY_LINE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_line_warranty_guard BEFORE INSERT OR UPDATE OR DELETE ON "sale_line_warranties" FOR EACH ROW EXECUTE FUNCTION sale_line_warranty_guard();
CREATE TRIGGER sale_line_warranty_no_truncate BEFORE TRUNCATE ON "sale_line_warranties" FOR EACH STATEMENT EXECUTE FUNCTION sale_line_warranty_guard();

-- Claims: the line is of the sale and item; identity and opening never change; status follows OPEN → EXCHANGED | REJECTED | IN_SERVICE,
-- EXCHANGED | REJECTED → CLOSED; the version follows the status (one event per version, checked at commit); never deleted.
CREATE FUNCTION warranty_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
     OR (OLD."status" <> 'OPEN' AND (NEW."resolutionReason", NEW."replacementUnitId", NEW."resolvedById", NEW."resolvedAt") IS DISTINCT FROM (OLD."resolutionReason", OLD."replacementUnitId", OLD."resolvedById", OLD."resolvedAt")) THEN
    RAISE EXCEPTION 'WARRANTY_CLAIM_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('EXCHANGED', 'REJECTED', 'IN_SERVICE')) OR (OLD."status" IN ('EXCHANGED', 'REJECTED') AND NEW."status" = 'CLOSED')) THEN
      RAISE EXCEPTION 'WARRANTY_CLAIM_TRANSITION' USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + 1;
  ELSE
    NEW."version" := OLD."version";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER warranty_claim_guard BEFORE INSERT OR UPDATE OR DELETE ON "warranty_claims" FOR EACH ROW EXECUTE FUNCTION warranty_claim_guard();

-- Claim events: append-only, continuing the claim's chain.
CREATE FUNCTION warranty_claim_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "WarrantyClaimStatus";
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'WARRANTY_CLAIM_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NEW."claimVersion" > 1 THEN
    SELECT "toStatus" INTO previous FROM warranty_claim_events WHERE "claimId" = NEW."claimId" AND "claimVersion" = NEW."claimVersion" - 1;
    IF previous IS NULL OR previous IS DISTINCT FROM NEW."fromStatus" THEN RAISE EXCEPTION 'WARRANTY_CLAIM_HISTORY_GAP' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."toStatus" <> 'OPEN' THEN
    RAISE EXCEPTION 'WARRANTY_CLAIM_TRANSITION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER warranty_claim_event_guard BEFORE INSERT OR UPDATE OR DELETE ON "warranty_claim_events" FOR EACH ROW EXECUTE FUNCTION warranty_claim_event_guard();
CREATE TRIGGER warranty_claim_event_no_truncate BEFORE TRUNCATE ON "warranty_claim_events" FOR EACH STATEMENT EXECUTE FUNCTION warranty_claim_event_guard();

-- At commit: the claim's current version and status have their event, and the chain has no gap.
CREATE FUNCTION warranty_claim_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_status "WarrantyClaimStatus"; current_version INTEGER;
BEGIN
  SELECT "status", "version" INTO current_status, current_version FROM warranty_claims WHERE "id" = NEW."id";
  IF (SELECT count(*) FROM warranty_claim_events WHERE "claimId" = NEW."id") <> current_version
     OR NOT EXISTS (SELECT 1 FROM warranty_claim_events WHERE "claimId" = NEW."id" AND "claimVersion" = current_version AND "toStatus" = current_status) THEN
    RAISE EXCEPTION 'WARRANTY_CLAIM_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER warranty_claim_history AFTER INSERT OR UPDATE OF "status" ON "warranty_claims" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION warranty_claim_history();

COMMIT;
