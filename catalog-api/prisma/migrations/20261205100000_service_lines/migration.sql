-- Inventario v2, I-7: services in Vender (docs/inventory-v2-contract.md 1.1, 1.2 #3 and #4, 3.5 and 9.8). Additive, one transaction.
--   "SaleLine"."listPrice": the list price copied from the service's terms when its line was priced; the charged price stays in
--   unitPrice (editable only for services, a whole number from 0 to 1e12). NULL on every other line (products keep a fixed price).
--   A SERVICE variant has no stock and no movements: the movement guard rejects them and the counters check keeps its three counters
--   at 0 (the two functions of 20261203100000_inventory_units are replaced, their earlier rules unchanged).
-- No row is rewritten: the new column is nullable; there are no services before this phase.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- AlterTable (nullable: metadata only, no table rewrite)
ALTER TABLE "SaleLine" ADD COLUMN "listPrice" BIGINT;

-- A service line: its list price and its charged price are whole pesos from 0 to 1e12.
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_list_price_check" CHECK (
  "listPrice" IS NULL OR ("listPrice" BETWEEN 0 AND 1000000000000 AND "unitPrice" BETWEEN 0 AND 1000000000000));

-- Movements: a SERVICE variant never moves stock (contract 3.5); the I-5a rules of units stay as they were.
CREATE OR REPLACE FUNCTION inventory_movement_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind TEXT;
BEGIN
  SELECT p."kind"::text INTO kind FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId" WHERE i."id" = NEW."itemId";
  IF kind = 'SERVICE' THEN RAISE EXCEPTION 'INVENTORY_SERVICE_NO_STOCK' USING ERRCODE = '23514'; END IF;
  IF kind = 'UNIT' AND NEW."unitId" IS NULL THEN RAISE EXCEPTION 'INVENTORY_UNIT_REQUIRED' USING ERRCODE = '23514'; END IF;
  IF kind IS DISTINCT FROM 'UNIT' AND NEW."unitId" IS NOT NULL THEN RAISE EXCEPTION 'INVENTORY_UNIT_KIND' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

-- Counters (checked at commit): a UNIT variant equals its units (I-5a); a SERVICE variant holds nothing in any bucket; any other has no units.
CREATE OR REPLACE FUNCTION inventory_unit_counters_check(p_item_id TEXT) RETURNS void LANGUAGE plpgsql AS $$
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
  ELSIF kind = 'SERVICE' AND (available, damaged, supplier) IS DISTINCT FROM (0, 0, 0) THEN
    RAISE EXCEPTION 'INVENTORY_SERVICE_NO_STOCK' USING ERRCODE = '23514';
  END IF;
END $$;

COMMIT;
