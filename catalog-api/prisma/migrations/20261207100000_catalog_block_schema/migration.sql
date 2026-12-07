-- Catálogo, C-2: schema of the store block (docs/catalog-contract.md 4.2, 4.4, 4.6, 4.7, 4.7b and 4.8). One transaction.
--   inventory_products: "storeHidden" (existing references hidden, D7; new ones visible, D6) and "featuredAt".
--   item_commercial_terms: the offer of a variant (price and first and last day in Bogotá).
--   "SaleLine" and order_items: "offerApplied". order_items: the variant, its reference and the variant's label.
--   store_category_settings and business_profiles: new and empty.
--   catalogs: one store per owner. orders and order_items: amounts widened to BIGINT.
-- Nothing reads or writes the new columns yet (C-3 onwards). Old columns stay (products.*, "InventoryPublication").
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- ---- Reference: visibility and highlight ----

-- Added with DEFAULT true so every existing row reads true without being rewritten: no trigger runs and neither "version" nor
-- "updatedAt" change. The default for new references is then false (visible).
ALTER TABLE "inventory_products" ADD COLUMN "storeHidden" BOOLEAN NOT NULL DEFAULT true, ADD COLUMN "featuredAt" TIMESTAMPTZ(3);
ALTER TABLE "inventory_products" ALTER COLUMN "storeHidden" SET DEFAULT false;

-- ---- Variant: offer ----

-- AlterTable (nullable: metadata only)
ALTER TABLE "item_commercial_terms" ADD COLUMN "offerPrice" BIGINT, ADD COLUMN "offerStartsOn" DATE, ADD COLUMN "offerEndsOn" DATE;
-- The three columns together or none; a positive price; the last day is not before the first.
ALTER TABLE "item_commercial_terms" ADD CONSTRAINT "item_commercial_terms_offer_check" CHECK (
  num_nonnulls("offerPrice", "offerStartsOn", "offerEndsOn") IN (0, 3)
  AND ("offerPrice" IS NULL OR ("offerPrice" > 0 AND "offerEndsOn" >= "offerStartsOn")));
-- An offer is below the list price when it is created or changed. A trigger and not a CHECK (owner's decision, contract 4.2): the list
-- price can go down to the offer or below; the offer is kept and stops applying. Sending the same offer again is not a change.
CREATE FUNCTION item_offer_below_list_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."offerPrice" >= NEW."unitSalePrice" AND (TG_OP = 'INSERT'
      OR (NEW."offerPrice", NEW."offerStartsOn", NEW."offerEndsOn") IS DISTINCT FROM (OLD."offerPrice", OLD."offerStartsOn", OLD."offerEndsOn")) THEN
    RAISE EXCEPTION 'ITEM_OFFER_NOT_BELOW_LIST_PRICE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_commercial_terms_offer_guard BEFORE INSERT OR UPDATE OF "offerPrice", "offerStartsOn", "offerEndsOn" ON "item_commercial_terms"
  FOR EACH ROW WHEN (NEW."offerPrice" IS NOT NULL) EXECUTE FUNCTION item_offer_below_list_guard();
-- A changed offer is a changed price: it raises the terms version, like the list price and the cost.
CREATE OR REPLACE FUNCTION inventory_terms_version() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  NEW.version := OLD.version + CASE WHEN (NEW.currency,NEW."unitSalePrice",NEW."referenceUnitCost",NEW."offerPrice",NEW."offerStartsOn",NEW."offerEndsOn")
    IS DISTINCT FROM (OLD.currency,OLD."unitSalePrice",OLD."referenceUnitCost",OLD."offerPrice",OLD."offerStartsOn",OLD."offerEndsOn") THEN 1 ELSE 0 END;
  RETURN NEW;
END $$;

-- ---- Sale line ----

-- AlterTable (constant default: metadata only)
ALTER TABLE "SaleLine" ADD COLUMN "offerApplied" BOOLEAN NOT NULL DEFAULT false;

-- ---- Store settings per inventory category ----

-- CreateTable
CREATE TABLE "store_category_settings" (
    "ownerId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "store_category_settings_pkey" PRIMARY KEY ("ownerId", "categoryId")
);
ALTER TABLE "store_category_settings" ADD CONSTRAINT "store_category_settings_position_check" CHECK ("position" >= 0);
-- CASCADE: deleting an empty category in Inventario keeps working and takes its store settings with it.
ALTER TABLE "store_category_settings" ADD CONSTRAINT "store_category_settings_categoryId_ownerId_fkey" FOREIGN KEY ("categoryId", "ownerId") REFERENCES "inventory_categories"("id", "ownerId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- ---- «Mi negocio» ----

-- CreateTable (the lengths are those the API accepts today for a catalog)
CREATE TABLE "business_profiles" (
    "ownerId" TEXT NOT NULL,
    "businessName" VARCHAR(100),
    "logoUrl" VARCHAR(2048),
    "description" VARCHAR(500),
    "whatsappPhone" VARCHAR(16),
    "whatsappMessage" VARCHAR(500),
    "phone" VARCHAR(30),
    "email" VARCHAR(254),
    "address" VARCHAR(250),
    "businessHours" VARCHAR(500),
    "mapUrl" VARCHAR(2048),
    "instagramUrl" VARCHAR(2048),
    "facebookUrl" VARCHAR(2048),
    "tiktokUrl" VARCHAR(2048),
    "nit" VARCHAR(30),
    "quotationTerms" VARCHAR(4000),
    "country" VARCHAR(2) NOT NULL DEFAULT 'CO',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("ownerId")
);
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_valid_check" CHECK ("country" ~ '^[A-Z]{2}$' AND "version" > 0);
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- One store per owner (archived catalogs count) ----

CREATE UNIQUE INDEX "catalogs_userId_key" ON "catalogs"("userId");

-- ---- Orders ----

-- INTEGER to BIGINT keeps every value. It rewrites both tables, which are expected to be empty (preflight 1).
ALTER TABLE "orders" ALTER COLUMN "total" SET DATA TYPE BIGINT;
ALTER TABLE "order_items" ALTER COLUMN "unitPrice" SET DATA TYPE BIGINT, ALTER COLUMN "subtotal" SET DATA TYPE BIGINT,
  ADD COLUMN "inventoryItemId" TEXT, ADD COLUMN "productRefId" TEXT, ADD COLUMN "variantLabel" VARCHAR(500),
  ADD COLUMN "offerApplied" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "order_items_inventoryItemId_idx" ON "order_items"("inventoryItemId");
CREATE INDEX "order_items_productRefId_idx" ON "order_items"("productRefId");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_productRefId_fkey" FOREIGN KEY ("productRefId") REFERENCES "inventory_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An order line has no owner of its own (it comes from the order's catalog), so a composite key cannot compare owners: this guard
-- does. It only runs when the line names a variant or a reference; regrouping a variant later does not touch saved orders.
CREATE FUNCTION order_item_inventory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id TEXT;
BEGIN
  SELECT c."userId" INTO owner_id FROM orders o JOIN catalogs c ON c."id" = o."catalogId" WHERE o."id" = NEW."orderId";
  IF (NEW."inventoryItemId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM inventory_items i WHERE i."id" = NEW."inventoryItemId" AND i."userId" = owner_id
           AND (NEW."productRefId" IS NULL OR i."productId" = NEW."productRefId")))
     OR (NEW."productRefId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM inventory_products p WHERE p."id" = NEW."productRefId" AND p."ownerId" = owner_id)) THEN
    RAISE EXCEPTION 'ORDER_ITEM_INVENTORY_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_inventory_guard BEFORE INSERT OR UPDATE OF "orderId", "inventoryItemId", "productRefId" ON "order_items"
  FOR EACH ROW WHEN (NEW."inventoryItemId" IS NOT NULL OR NEW."productRefId" IS NOT NULL) EXECUTE FUNCTION order_item_inventory_guard();

COMMIT;
