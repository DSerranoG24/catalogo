-- Inventario v2, I-1: base schema (docs/inventory-v2-contract.md sections 3.1-3.3, 6 and 9). Additive, one transaction.
--   3 enums; 2 tables: inventory_products (the reference, 1:1 with every existing item) and inventory_categories (the
--   owner's categories, created empty); in inventory_items: productId (required once backfilled), 3 attribute pairs,
--   condition (NEW), barcode (unique per owner), warrantyDays (0) and searchKey (precomputed, contract section 6).
-- Backfill (the only rows rewritten): one reference per item, kind QUANTITY, same name and id; productId and searchKey.
-- Triggers keep the published API working before the push: an item inserted without productId gets its 1:1
-- reference; the search key follows every change of its parts (item, reference, compatibilities, model names).
-- Not here: offers (Catálogo phase), buckets and TRANSFER (I-4), IMEI units (I-5), sold warranties (I-6), moving
-- compatibilities, catalog changes, routes or screens.
BEGIN;
-- Fail fast instead of queueing behind a long transaction (ALTER TABLE takes ACCESS EXCLUSIVE until COMMIT).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "InventoryProductKind" AS ENUM ('UNIT', 'QUANTITY', 'SERVICE');
CREATE TYPE "InventoryProductStatus" AS ENUM ('ACTIVE', 'ARCHIVED');
CREATE TYPE "InventoryItemCondition" AS ENUM ('NEW', 'USED', 'REFURBISHED');

-- CreateTable
CREATE TABLE "inventory_categories" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "icon" VARCHAR(40),
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_products" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "InventoryProductKind" NOT NULL DEFAULT 'QUANTITY',
    "categoryId" TEXT,
    "brand" VARCHAR(80),
    "description" VARCHAR(2000),
    "primaryImageId" TEXT,
    "status" "InventoryProductStatus" NOT NULL DEFAULT 'ACTIVE',
    "archivedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_products_pkey" PRIMARY KEY ("id")
);

-- AlterTable (nullable or with a constant default: metadata only, no table rewrite)
ALTER TABLE "inventory_items" ADD COLUMN     "productId" TEXT,
ADD COLUMN     "attribute1Name" VARCHAR(40),
ADD COLUMN     "attribute1Value" VARCHAR(80),
ADD COLUMN     "attribute2Name" VARCHAR(40),
ADD COLUMN     "attribute2Value" VARCHAR(80),
ADD COLUMN     "attribute3Name" VARCHAR(40),
ADD COLUMN     "attribute3Value" VARCHAR(80),
ADD COLUMN     "condition" "InventoryItemCondition" NOT NULL DEFAULT 'NEW',
ADD COLUMN     "barcode" VARCHAR(64),
ADD COLUMN     "warrantyDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "searchKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "inventory_categories_id_ownerId_key" ON "inventory_categories"("id", "ownerId");
CREATE INDEX "inventory_categories_ownerId_position_id_idx" ON "inventory_categories"("ownerId", "position", "id");
CREATE UNIQUE INDEX "inventory_products_id_ownerId_key" ON "inventory_products"("id", "ownerId");
CREATE INDEX "inventory_products_ownerId_status_name_idx" ON "inventory_products"("ownerId", "status", "name");
CREATE INDEX "inventory_products_ownerId_categoryId_idx" ON "inventory_products"("ownerId", "categoryId");
CREATE INDEX "inventory_products_primaryImageId_idx" ON "inventory_products"("primaryImageId");
-- Barcode unique per owner; NULLs are distinct, so items without a barcode never collide.
CREATE UNIQUE INDEX "inventory_items_userId_barcode_key" ON "inventory_items"("userId", "barcode");
CREATE INDEX "inventory_items_productId_userId_idx" ON "inventory_items"("productId", "userId");

-- AddForeignKey
ALTER TABLE "inventory_categories" ADD CONSTRAINT "inventory_categories_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_categoryId_ownerId_fkey" FOREIGN KEY ("categoryId", "ownerId") REFERENCES "inventory_categories"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_primaryImageId_fkey" FOREIGN KEY ("primaryImageId") REFERENCES "InventoryItemImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_productId_userId_fkey" FOREIGN KEY ("productId", "userId") REFERENCES "inventory_products"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ---- Rules Prisma cannot represent ----

-- Category: a name per owner, case and surrounding spaces ignored.
CREATE UNIQUE INDEX "inventory_categories_owner_name_key" ON "inventory_categories"("ownerId", lower(btrim("name")));
ALTER TABLE "inventory_categories" ADD CONSTRAINT "inventory_categories_valid_check" CHECK (
  length(btrim("name")) BETWEEN 1 AND 80
  AND ("icon" IS NULL OR length(btrim("icon")) BETWEEN 1 AND 40)
  AND "position" >= 0 AND "version" > 0);

-- Reference: a non-blank name; archived exactly when it has archivedAt.
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_valid_check" CHECK (
  length(btrim("name")) >= 1
  AND ("brand" IS NULL OR length(btrim("brand")) BETWEEN 1 AND 80)
  AND ("description" IS NULL OR length(btrim("description")) BETWEEN 1 AND 2000)
  AND (("status" = 'ARCHIVED') = ("archivedAt" IS NOT NULL))
  AND "version" > 0);

-- Variant: attribute pairs complete and in order (2 only after 1, 3 only after 2); a printable barcode without spaces;
-- a warranty of 0 to 3650 days.
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_v2_check" CHECK (
  ("attribute1Name" IS NULL) = ("attribute1Value" IS NULL)
  AND ("attribute2Name" IS NULL) = ("attribute2Value" IS NULL)
  AND ("attribute3Name" IS NULL) = ("attribute3Value" IS NULL)
  AND ("attribute2Name" IS NULL OR "attribute1Name" IS NOT NULL)
  AND ("attribute3Name" IS NULL OR "attribute2Name" IS NOT NULL)
  AND ("attribute1Name" IS NULL OR (length(btrim("attribute1Name")) >= 1 AND length(btrim("attribute1Value")) >= 1))
  AND ("attribute2Name" IS NULL OR (length(btrim("attribute2Name")) >= 1 AND length(btrim("attribute2Value")) >= 1))
  AND ("attribute3Name" IS NULL OR (length(btrim("attribute3Name")) >= 1 AND length(btrim("attribute3Value")) >= 1))
  AND ("barcode" IS NULL OR "barcode" ~ '^[!-~]{1,64}$')
  AND "warrantyDays" BETWEEN 0 AND 3650);

-- ---- Search key (contract section 6) ----

-- Compact form: no accents (upper or lower case, whatever the database collation), lower case, only a-z and 0-9.
-- «13 Pro» = «13pro» = «13-PRO»; «Mármol» = «marmol».
CREATE FUNCTION inventory_search_normalize(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT regexp_replace(lower(translate(coalesce(value, ''),
    'ÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇáàâäãéèêëíìîïóòôöõúùûüñç',
    'AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc')), '[^a-z0-9]+', '', 'g')
$$;

-- Key of one variant: '|'-separated compact parts, unique and sorted, with separators at both ends so a search never
-- spans two parts. Parts: variant name, reference name and brand, attribute values, SKU, barcode, and every name and
-- alias of its compatible models (PENDING or VERIFIED, set, model and name not retired). IMEI and serial come in I-5.
CREATE FUNCTION inventory_search_key(p_item_id TEXT, p_product_id TEXT, p_name TEXT, p_sku TEXT, p_barcode TEXT, p_value1 TEXT, p_value2 TEXT, p_value3 TEXT)
RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT '|' || string_agg(DISTINCT part, '|' ORDER BY part) || '|'
    FROM (
      SELECT inventory_search_normalize(value) AS part
        FROM unnest(ARRAY[p_name, p_sku, p_barcode, p_value1, p_value2, p_value3]) AS value
      UNION ALL
      SELECT inventory_search_normalize(value)
        FROM inventory_products pr, unnest(ARRAY[pr."name", pr."brand"]) AS value
       WHERE pr."id" = p_product_id
      UNION ALL
      SELECT inventory_search_normalize(n."label")
        FROM compatibility_sets s
        JOIN item_compatibilities c ON c."setId" = s."id" AND c."ownerId" = s."ownerId"
        JOIN device_models m ON m."id" = c."modelId" AND m."ownerId" = c."ownerId"
        JOIN device_model_names n ON n."modelId" = m."id" AND n."ownerId" = m."ownerId"
       WHERE s."inventoryItemId" = p_item_id AND s."retiredAt" IS NULL AND c."status"::text IN ('PENDING', 'VERIFIED')
         AND m."retiredAt" IS NULL AND n."retiredAt" IS NULL
    ) parts
   WHERE part <> ''
$$;

-- Recomputes the key of the given variants, writing only those that change.
CREATE FUNCTION inventory_refresh_search_keys(p_item_ids TEXT[]) RETURNS void LANGUAGE sql AS $$
  UPDATE inventory_items i SET "searchKey" = k.key
    FROM (SELECT x."id", inventory_search_key(x."id", x."productId", x."name", x."sku", x."barcode", x."attribute1Value", x."attribute2Value", x."attribute3Value") AS key
            FROM inventory_items x WHERE x."id" = ANY(p_item_ids)) k
   WHERE i."id" = k."id" AND i."searchKey" IS DISTINCT FROM k.key
$$;

-- ---- Backfill: the only rows this migration rewrites ----

-- One reference per existing item (1:1), with the item's id and name, kind QUANTITY and the item's creation date.
INSERT INTO "inventory_products" ("id", "ownerId", "name", "kind", "status", "createdAt", "updatedAt")
SELECT i."id", i."userId", i."name", 'QUANTITY', 'ACTIVE', i."createdAt", CURRENT_TIMESTAMP FROM "inventory_items" i;
-- productId and searchKey. inventory_versions only raises dataVersion for name, sku and minimumStock, which do not
-- change: open screens see no false conflict. updatedAt is managed by the API and is not touched.
UPDATE "inventory_items" SET "productId" = "id",
  "searchKey" = inventory_search_key("id", "id", "name", "sku", "barcode", "attribute1Value", "attribute2Value", "attribute3Value");
ALTER TABLE "inventory_items" ALTER COLUMN "productId" SET NOT NULL;

-- ---- Triggers ----

-- New descriptive fields of the variant also raise dataVersion (diagnosis 3.9); productId and searchKey do not.
CREATE OR REPLACE FUNCTION inventory_versions() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  NEW."dataVersion" := OLD."dataVersion" + CASE WHEN (NEW.name, NEW.sku, NEW."minimumStock", NEW."attribute1Name", NEW."attribute1Value", NEW."attribute2Name", NEW."attribute2Value",
      NEW."attribute3Name", NEW."attribute3Value", NEW."condition", NEW."barcode", NEW."warrantyDays")
    IS DISTINCT FROM (OLD.name, OLD.sku, OLD."minimumStock", OLD."attribute1Name", OLD."attribute1Value", OLD."attribute2Name", OLD."attribute2Value",
      OLD."attribute3Name", OLD."attribute3Value", OLD."condition", OLD."barcode", OLD."warrantyDays") THEN 1 ELSE 0 END;
  NEW."stockVersion" := OLD."stockVersion" + CASE WHEN NEW.stock IS DISTINCT FROM OLD.stock OR NEW."stockVersion" IS DISTINCT FROM OLD."stockVersion" THEN 1 ELSE 0 END;
  RETURN NEW;
END $$;

-- Variant before insert or update: an item that arrives without a reference (the published API does not know them)
-- gets its 1:1 reference, with the item's id and name, kind QUANTITY; and the search key follows its own parts.
CREATE FUNCTION inventory_item_v2_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW."productId" IS NULL THEN
    INSERT INTO inventory_products ("id", "ownerId", "name", "kind", "status", "createdAt", "updatedAt")
    VALUES (NEW."id", NEW."userId", NEW."name", 'QUANTITY', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    NEW."productId" := NEW."id";
  END IF;
  IF TG_OP = 'INSERT' OR (NEW."productId", NEW."name", NEW."sku", NEW."barcode", NEW."attribute1Value", NEW."attribute2Value", NEW."attribute3Value")
      IS DISTINCT FROM (OLD."productId", OLD."name", OLD."sku", OLD."barcode", OLD."attribute1Value", OLD."attribute2Value", OLD."attribute3Value") THEN
    NEW."searchKey" := inventory_search_key(NEW."id", NEW."productId", NEW."name", NEW."sku", NEW."barcode", NEW."attribute1Value", NEW."attribute2Value", NEW."attribute3Value");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_item_v2_guard BEFORE INSERT OR UPDATE ON "inventory_items" FOR EACH ROW EXECUTE FUNCTION inventory_item_v2_guard();

-- While a reference has a single variant without attributes (every reference until I-3 groups them), renaming the
-- variant (what the published API, INV1 and the workbook do) renames the reference too (diagnosis 3.9).
CREATE FUNCTION inventory_item_name_follows() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."attribute1Name" IS NULL AND NOT EXISTS (SELECT 1 FROM inventory_items o WHERE o."productId" = NEW."productId" AND o."id" <> NEW."id") THEN
    UPDATE inventory_products SET "name" = NEW."name", "version" = "version" + 1, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = NEW."productId" AND "name" IS DISTINCT FROM NEW."name";
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_item_name_follows AFTER UPDATE OF "name" ON "inventory_items" FOR EACH ROW
  WHEN (OLD."name" IS DISTINCT FROM NEW."name") EXECUTE FUNCTION inventory_item_name_follows();

-- Reference: its main photo is an image of one of the owner's items; a new name or brand refreshes its variants' keys.
CREATE FUNCTION inventory_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."primaryImageId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "InventoryItemImage" img JOIN inventory_items i ON i."id" = img."inventoryItemId"
       WHERE img."id" = NEW."primaryImageId" AND i."userId" = NEW."ownerId") THEN
    RAISE EXCEPTION 'INVENTORY_PRODUCT_IMAGE_INVALID' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."id", NEW."ownerId") IS DISTINCT FROM (OLD."id", OLD."ownerId") THEN
    RAISE EXCEPTION 'INVENTORY_PRODUCT_IDENTITY' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_product_guard BEFORE INSERT OR UPDATE ON "inventory_products" FOR EACH ROW EXECUTE FUNCTION inventory_product_guard();
CREATE FUNCTION inventory_product_search_keys() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM inventory_refresh_search_keys(ARRAY(SELECT "id" FROM inventory_items WHERE "productId" = NEW."id"));
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_product_search_keys AFTER UPDATE OF "name", "brand" ON "inventory_products" FOR EACH ROW
  WHEN ((OLD."name", OLD."brand") IS DISTINCT FROM (NEW."name", NEW."brand")) EXECUTE FUNCTION inventory_product_search_keys();

-- Compatibilities (written today by the compatibility API): a new, reviewed or withdrawn compatibility, a retired set,
-- a new or renamed or retired model name (alias) and a retired model refresh the keys of the variants concerned.
CREATE FUNCTION inventory_compatibility_search_keys() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE row_data JSONB := to_jsonb(NEW);
BEGIN
  IF TG_TABLE_NAME = 'item_compatibilities' THEN
    PERFORM inventory_refresh_search_keys(ARRAY(SELECT s."inventoryItemId" FROM compatibility_sets s WHERE s."id" = row_data ->> 'setId'));
  ELSIF TG_TABLE_NAME = 'compatibility_sets' THEN
    PERFORM inventory_refresh_search_keys(ARRAY[row_data ->> 'inventoryItemId']);
  ELSE
    PERFORM inventory_refresh_search_keys(ARRAY(
      SELECT DISTINCT s."inventoryItemId" FROM item_compatibilities c JOIN compatibility_sets s ON s."id" = c."setId"
       WHERE c."modelId" = CASE TG_TABLE_NAME WHEN 'device_models' THEN row_data ->> 'id' ELSE row_data ->> 'modelId' END
         AND c."ownerId" = row_data ->> 'ownerId'));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER item_compatibilities_search_keys AFTER INSERT OR UPDATE OF "status", "modelId", "setId" ON "item_compatibilities"
  FOR EACH ROW EXECUTE FUNCTION inventory_compatibility_search_keys();
CREATE TRIGGER compatibility_sets_search_keys AFTER UPDATE OF "retiredAt" ON "compatibility_sets"
  FOR EACH ROW EXECUTE FUNCTION inventory_compatibility_search_keys();
CREATE TRIGGER device_model_names_search_keys AFTER INSERT OR UPDATE OF "label", "retiredAt" ON "device_model_names"
  FOR EACH ROW EXECUTE FUNCTION inventory_compatibility_search_keys();
CREATE TRIGGER device_models_search_keys AFTER UPDATE OF "retiredAt" ON "device_models"
  FOR EACH ROW EXECUTE FUNCTION inventory_compatibility_search_keys();

COMMIT;
