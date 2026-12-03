-- Inventario v2, I-5a: units with IMEI (docs/inventory-v2-contract.md 1.2 #2, 3.4, 4, 5.1, 7, 8 and 9.5). Additive, one transaction.
--   1 enum InventoryUnitStatus; 3 tables: inventory_units (one phone, IMEI 1 and 2, serial, condition, purchase cost, note, status),
--   inventory_unit_events (immutable history: from which status to which, action, reason, sale or operation, actor) and
--   sale_line_units (which units each sale line carries, with a copy of their IMEI and serial); in inventory_movements the
--   column unitId, with the composite FK (unitId, itemId) → inventory_units(id, itemId) (diagnosis 3.10).
-- Rules the database keeps:
--   * IMEI (either slot) and serial unique per owner; identity of a unit never changes; a unit only for a UNIT reference.
--   * Every status change bumps the unit's version and has its event (gapless, deferred check); events follow the allowed
--     transitions and are never updated or deleted.
--   * A movement of a UNIT variant names its unit (quantity 1); a unit's movement is of its own item.
--   * For a UNIT variant: stock = AVAILABLE units, damagedStock = DAMAGED + IN_REPAIR, atSupplierStock = AT_SUPPLIER (deferred).
--   * A unit is in at most one open sale line.
-- No row is rewritten: the new column is nullable; existing references are QUANTITY and have no units.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "InventoryUnitStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'SOLD', 'DAMAGED', 'IN_REPAIR', 'AT_SUPPLIER', 'WRITTEN_OFF');

-- CreateTable
CREATE TABLE "inventory_units" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "imei1" VARCHAR(16) NOT NULL,
    "imei2" VARCHAR(16),
    "serial" VARCHAR(64),
    "condition" "InventoryItemCondition" NOT NULL,
    "purchaseCost" BIGINT,
    "note" VARCHAR(300),
    "status" "InventoryUnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_unit_events" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "unitVersion" INTEGER NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "fromStatus" "InventoryUnitStatus",
    "toStatus" "InventoryUnitStatus" NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "operationId" TEXT NOT NULL,
    "saleId" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_unit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_line_units" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleLineId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "imei1" VARCHAR(16) NOT NULL,
    "imei2" VARCHAR(16),
    "serial" VARCHAR(64),
    "unitCost" BIGINT,
    "releasedAt" TIMESTAMP(3),
    "releaseKind" VARCHAR(30),
    "returnId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_line_units_pkey" PRIMARY KEY ("id")
);

-- AlterTable (nullable: metadata only, no table rewrite)
ALTER TABLE "inventory_movements" ADD COLUMN "unitId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "inventory_units_id_ownerId_key" ON "inventory_units"("id", "ownerId");
CREATE UNIQUE INDEX "inventory_units_id_itemId_key" ON "inventory_units"("id", "itemId");
CREATE UNIQUE INDEX "inventory_units_ownerId_imei1_key" ON "inventory_units"("ownerId", "imei1");
CREATE UNIQUE INDEX "inventory_units_ownerId_imei2_key" ON "inventory_units"("ownerId", "imei2");
CREATE UNIQUE INDEX "inventory_units_ownerId_serial_key" ON "inventory_units"("ownerId", "serial");
CREATE INDEX "inventory_units_itemId_status_idx" ON "inventory_units"("itemId", "status");
CREATE UNIQUE INDEX "inventory_unit_events_unitId_unitVersion_key" ON "inventory_unit_events"("unitId", "unitVersion");
CREATE INDEX "inventory_unit_events_saleId_idx" ON "inventory_unit_events"("saleId");
CREATE INDEX "inventory_unit_events_ownerId_createdAt_idx" ON "inventory_unit_events"("ownerId", "createdAt");
CREATE UNIQUE INDEX "sale_line_units_saleLineId_unitId_key" ON "sale_line_units"("saleLineId", "unitId");
CREATE INDEX "sale_line_units_saleId_idx" ON "sale_line_units"("saleId");
CREATE INDEX "sale_line_units_unitId_idx" ON "sale_line_units"("unitId");
CREATE INDEX "inventory_movements_unitId_idx" ON "inventory_movements"("unitId");

-- AddForeignKey
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_itemId_ownerId_fkey" FOREIGN KEY ("itemId", "ownerId") REFERENCES "inventory_items"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_unitId_ownerId_fkey" FOREIGN KEY ("unitId", "ownerId") REFERENCES "inventory_units"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_saleId_ownerId_fkey" FOREIGN KEY ("saleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_saleId_ownerId_fkey" FOREIGN KEY ("saleId", "ownerId") REFERENCES "Sale"("id", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_saleId_itemId_fkey" FOREIGN KEY ("saleId", "itemId") REFERENCES "SaleLine"("saleId", "inventoryItemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_unitId_ownerId_fkey" FOREIGN KEY ("unitId", "ownerId") REFERENCES "inventory_units"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "SaleReturn"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
-- A movement's unit is a unit of the same item (and through it, of the same owner): diagnosis 3.10.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_unitId_itemId_fkey" FOREIGN KEY ("unitId", "itemId") REFERENCES "inventory_units"("id", "itemId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Rules Prisma cannot represent ----

-- Unit: IMEI of 14 to 16 digits (15 = IMEI with its Luhn digit, which the API only warns about), a second one different from the
-- first, a printable serial without spaces, a cost ≥ 0 and a non-blank note.
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_valid_check" CHECK (
  "imei1" ~ '^[0-9]{14,16}$'
  AND ("imei2" IS NULL OR ("imei2" ~ '^[0-9]{14,16}$' AND "imei2" <> "imei1"))
  AND ("serial" IS NULL OR "serial" ~ '^[!-~]{1,64}$')
  AND ("purchaseCost" IS NULL OR "purchaseCost" >= 0)
  AND ("note" IS NULL OR length(btrim("note")) BETWEEN 1 AND 300)
  AND "version" > 0);

ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_valid_check" CHECK (
  "unitVersion" > 0 AND length(btrim("reason")) BETWEEN 1 AND 300 AND length(btrim("operationId")) >= 1
  AND "action" IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED', 'SALE_CANCELLED',
    'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF',
    'WRITE_OFF', 'REPLACED_BY_SUPPLIER')
  AND (("fromStatus" IS NULL) = ("unitVersion" = 1)));

-- A sale line unit is open until the sale is cancelled or the unit comes back in a return.
ALTER TABLE "sale_line_units" ADD CONSTRAINT "sale_line_units_valid_check" CHECK (
  ("releasedAt" IS NULL) = ("releaseKind" IS NULL)
  AND ("releaseKind" IS NULL OR "releaseKind" IN ('CANCELLED', 'RETURNED_RESELLABLE', 'RETURNED_DAMAGED'))
  AND (("returnId" IS NOT NULL) = ("releaseKind" IS NOT NULL AND "releaseKind" <> 'CANCELLED'))
  AND ("unitCost" IS NULL OR "unitCost" >= 0));
-- A unit is in at most one open sale line (never sold twice).
CREATE UNIQUE INDEX "sale_line_units_open_unit_key" ON "sale_line_units"("unitId") WHERE "releasedAt" IS NULL;

-- A unit's movement moves exactly that unit: quantity 1, never a count.
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_unit_check" CHECK ("unitId" IS NULL OR ("quantity" = 1 AND "type" IN ('IN', 'OUT', 'TRANSFER')));

-- ---- Triggers ----

-- Unit before insert or update: only for a variant of a UNIT reference; it enters AVAILABLE with version 1; an IMEI is unique per
-- owner in either slot (the unique indexes cover each slot, this covers one against the other); identity never changes; the
-- version follows the status (one step per change, matched by one event).
CREATE FUNCTION inventory_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId"
                    WHERE i."id" = NEW."itemId" AND i."userId" = NEW."ownerId" AND p."kind" = 'UNIT') THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_KIND' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> 'AVAILABLE' THEN RAISE EXCEPTION 'INVENTORY_UNIT_INITIAL_STATUS' USING ERRCODE = '23514'; END IF;
    NEW."version" := 1;
  ELSE
    IF (NEW."id", NEW."ownerId", NEW."itemId", NEW."imei1", NEW."imei2", NEW."serial", NEW."createdAt")
        IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."itemId", OLD."imei1", OLD."imei2", OLD."serial", OLD."createdAt") THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_IDENTITY' USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + CASE WHEN NEW."status" IS DISTINCT FROM OLD."status" THEN 1 ELSE 0 END;
  END IF;
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM inventory_units u WHERE u."ownerId" = NEW."ownerId" AND u."id" <> NEW."id"
      AND (u."imei1" IN (NEW."imei1", NEW."imei2") OR u."imei2" IN (NEW."imei1", NEW."imei2"))) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_IMEI_TAKEN' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_unit_guard BEFORE INSERT OR UPDATE ON "inventory_units" FOR EACH ROW EXECUTE FUNCTION inventory_unit_guard();

-- Events: append-only; each one continues the unit's chain (version n follows n - 1, from = the previous to) along an allowed
-- transition (contract 3.4, 4 and 5.1).
CREATE FUNCTION inventory_unit_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
    OR (NEW."fromStatus" IN ('DAMAGED', 'IN_REPAIR') AND NEW."toStatus" IN ('AVAILABLE', 'AT_SUPPLIER', 'WRITTEN_OFF', 'DAMAGED', 'IN_REPAIR') AND NEW."toStatus" <> NEW."fromStatus")
    OR (NEW."fromStatus" = 'AT_SUPPLIER' AND NEW."toStatus" IN ('AVAILABLE', 'WRITTEN_OFF'))) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_TRANSITION' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_unit_event_guard BEFORE INSERT OR UPDATE OR DELETE ON "inventory_unit_events" FOR EACH ROW EXECUTE FUNCTION inventory_unit_event_guard();
CREATE TRIGGER inventory_unit_event_no_truncate BEFORE TRUNCATE ON "inventory_unit_events" FOR EACH STATEMENT EXECUTE FUNCTION inventory_unit_event_guard();

-- At commit: the unit's current version and status have their event, and the chain has no gap (one event per version).
CREATE FUNCTION inventory_unit_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_status "InventoryUnitStatus"; current_version INTEGER;
BEGIN
  SELECT "status", "version" INTO current_status, current_version FROM inventory_units WHERE "id" = NEW."id";
  IF (SELECT count(*) FROM inventory_unit_events WHERE "unitId" = NEW."id") <> current_version
     OR NOT EXISTS (SELECT 1 FROM inventory_unit_events WHERE "unitId" = NEW."id" AND "unitVersion" = current_version AND "toStatus" = current_status) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_unit_history AFTER INSERT OR UPDATE OF "status" ON "inventory_units" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_unit_history();

-- Counters of a UNIT variant follow its units: stock = AVAILABLE, damagedStock = DAMAGED + IN_REPAIR, atSupplierStock = AT_SUPPLIER.
-- An item that is not of a UNIT reference has no units. Checked at commit, when the counters, the units and the kind settled.
CREATE FUNCTION inventory_unit_counters_check(p_item_id TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE kind TEXT; available INTEGER; damaged INTEGER; supplier INTEGER; units_available BIGINT; units_damaged BIGINT; units_supplier BIGINT; units_any BIGINT;
BEGIN
  SELECT p."kind"::text, i."stock", i."damagedStock", i."atSupplierStock" INTO kind, available, damaged, supplier
    FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId" WHERE i."id" = p_item_id;
  IF kind IS NULL THEN RETURN; END IF;
  SELECT count(*) FILTER (WHERE "status" = 'AVAILABLE'), count(*) FILTER (WHERE "status" IN ('DAMAGED', 'IN_REPAIR')),
         count(*) FILTER (WHERE "status" = 'AT_SUPPLIER'), count(*)
    INTO units_available, units_damaged, units_supplier, units_any FROM inventory_units WHERE "itemId" = p_item_id;
  IF kind = 'UNIT' THEN
    IF (available, damaged, supplier) IS DISTINCT FROM (units_available::int, units_damaged::int, units_supplier::int) THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_COUNTERS' USING ERRCODE = '23514';
    END IF;
  ELSIF units_any > 0 THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_KIND' USING ERRCODE = '23514';
  END IF;
END $$;
CREATE FUNCTION inventory_unit_counters() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'inventory_units' THEN PERFORM inventory_unit_counters_check(NEW."itemId");
  ELSIF TG_TABLE_NAME = 'inventory_items' THEN PERFORM inventory_unit_counters_check(NEW."id");
  ELSE PERFORM inventory_unit_counters_check(i."id") FROM inventory_items i WHERE i."productId" = NEW."id" AND i."userId" = NEW."ownerId";
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_unit_counters AFTER INSERT OR UPDATE OF "status" ON "inventory_units" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_unit_counters();
CREATE CONSTRAINT TRIGGER inventory_item_unit_counters AFTER UPDATE OF "stock", "damagedStock", "atSupplierStock", "productId" ON "inventory_items" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION inventory_unit_counters();
CREATE CONSTRAINT TRIGGER inventory_product_unit_counters AFTER UPDATE OF "kind" ON "inventory_products" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."kind" IS DISTINCT FROM NEW."kind") EXECUTE FUNCTION inventory_unit_counters();

-- Movements: one of a UNIT variant names its unit (contract 3.4); a unit's movement is of a UNIT variant. The published API, the
-- batches and the workbook write QUANTITY items only, without unitId, as before.
CREATE FUNCTION inventory_movement_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind TEXT;
BEGIN
  SELECT p."kind"::text INTO kind FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId" WHERE i."id" = NEW."itemId";
  IF kind = 'UNIT' AND NEW."unitId" IS NULL THEN RAISE EXCEPTION 'INVENTORY_UNIT_REQUIRED' USING ERRCODE = '23514'; END IF;
  IF kind IS DISTINCT FROM 'UNIT' AND NEW."unitId" IS NOT NULL THEN RAISE EXCEPTION 'INVENTORY_UNIT_KIND' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_movement_unit_guard BEFORE INSERT ON "inventory_movements" FOR EACH ROW EXECUTE FUNCTION inventory_movement_unit_guard();

-- Reference: once UNIT with units, it stays UNIT (a conversion back is not offered).
CREATE FUNCTION inventory_product_kind_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."kind" = 'UNIT' AND NEW."kind" <> 'UNIT' AND EXISTS (
      SELECT 1 FROM inventory_units u JOIN inventory_items i ON i."id" = u."itemId" WHERE i."productId" = OLD."id" AND i."userId" = OLD."ownerId") THEN
    RAISE EXCEPTION 'INVENTORY_PRODUCT_KIND_LOCKED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_product_kind_guard BEFORE UPDATE OF "kind" ON "inventory_products" FOR EACH ROW
  WHEN (OLD."kind" IS DISTINCT FROM NEW."kind") EXECUTE FUNCTION inventory_product_kind_guard();

-- Sale line units: the line is of that sale and item; the IMEI and serial are copied from the unit; only the release (once, from
-- open to cancelled or returned) changes afterwards; nothing is deleted.
CREATE FUNCTION sale_line_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE unit RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SALE_LINE_UNIT_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."id" = NEW."saleLineId" AND l."saleId" = NEW."saleId" AND l."inventoryItemId" = NEW."itemId") THEN
      RAISE EXCEPTION 'SALE_LINE_UNIT_LINE' USING ERRCODE = '23514';
    END IF;
    IF NEW."releasedAt" IS NOT NULL THEN RAISE EXCEPTION 'SALE_LINE_UNIT_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    SELECT "imei1", "imei2", "serial" INTO unit FROM inventory_units WHERE "id" = NEW."unitId";
    NEW."imei1" := unit."imei1"; NEW."imei2" := unit."imei2"; NEW."serial" := unit."serial";
    RETURN NEW;
  END IF;
  IF OLD."releasedAt" IS NOT NULL OR (NEW."id", NEW."ownerId", NEW."saleId", NEW."saleLineId", NEW."itemId", NEW."unitId", NEW."imei1", NEW."imei2", NEW."serial", NEW."unitCost", NEW."createdAt")
      IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."saleId", OLD."saleLineId", OLD."itemId", OLD."unitId", OLD."imei1", OLD."imei2", OLD."serial", OLD."unitCost", OLD."createdAt") THEN
    RAISE EXCEPTION 'SALE_LINE_UNIT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_line_unit_guard BEFORE INSERT OR UPDATE OR DELETE ON "sale_line_units" FOR EACH ROW EXECUTE FUNCTION sale_line_unit_guard();

COMMIT;
