-- Catálogo C-8b, despliegue 2 (docs/despliegue-c-8b.md, 5): drops the tables of the old catalog. One transaction.
--   Needs the API of C-8b despliegue 1 (3dbab4b or later) live: no code reads or writes these tables since then.
--   Fails whole, without touching anything, if any of the five tables has a row or an order line still names an old product.
--   Drops: order_items."productId" (its FK and index), "InventoryPublication", product_reviews, product_images, products,
--   categories and the enums "ReviewStatus" and "InventoryPublicationStatus". guard_closed_catalog_write() loses the branches of
--   those tables; the triggers of catalogs, orders, catalog_banners and order_items keep it unchanged.
-- Stays: catalogs, catalog_banners, orders, order_items (with their copy: name, quantity, price, variant), product_image_cleanup_tasks
--   (the queue of every file), inventory_workbooks and inventory_workbook_saves.
BEGIN;
-- Fail fast instead of queueing behind a long transaction.
SET LOCAL lock_timeout = '5s';

-- Nobody writes them while they are checked and dropped.
LOCK TABLE "products", "product_images", "product_reviews", "categories", "InventoryPublication", "order_items" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  counts TEXT;
BEGIN
  SELECT concat_ws(', ',
    CASE WHEN EXISTS (SELECT 1 FROM "products") THEN 'products' END,
    CASE WHEN EXISTS (SELECT 1 FROM "product_images") THEN 'product_images' END,
    CASE WHEN EXISTS (SELECT 1 FROM "product_reviews") THEN 'product_reviews' END,
    CASE WHEN EXISTS (SELECT 1 FROM "categories") THEN 'categories' END,
    CASE WHEN EXISTS (SELECT 1 FROM "InventoryPublication") THEN 'InventoryPublication' END,
    CASE WHEN EXISTS (SELECT 1 FROM "order_items" WHERE "productId" IS NOT NULL) THEN 'order_items.productId' END)
  INTO counts;
  IF counts <> '' THEN
    RAISE EXCEPTION 'C8B_LEGACY_NOT_EMPTY: %', counts USING ERRCODE = '23514';
  END IF;
END $$;

-- 1. The order lines keep their copy; the link to the old product goes.
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_productId_fkey";
DROP INDEX "order_items_productId_idx";
ALTER TABLE "order_items" DROP COLUMN "productId";

-- 2. The publications (keys to products, catalogs, users and inventory_items go with the table).
DROP TABLE "InventoryPublication";

-- 3. Reviews and photos, then the products and their categories. Their privacy triggers go with them.
DROP TABLE "product_reviews";
DROP TABLE "product_images";
DROP TABLE "products";
DROP TABLE "categories";

-- 4. Enums only those tables used.
DROP TYPE "ReviewStatus";
DROP TYPE "InventoryPublicationStatus";

-- 5. The guard of a closed account, without the tables that no longer exist. Same rule for the ones that stay.
CREATE OR REPLACE FUNCTION guard_closed_catalog_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE catalog_id TEXT; owner_id TEXT; row_data RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
  IF current_setting('app.account_closure_worker', true) = 'on' THEN RETURN row_data; END IF;
  IF TG_TABLE_NAME = 'catalogs' THEN
    catalog_id := row_data.id;
    owner_id := row_data."userId";
  ELSIF TG_TABLE_NAME IN ('orders', 'catalog_banners') THEN
    catalog_id := row_data."catalogId";
  ELSIF TG_TABLE_NAME = 'order_items' THEN
    SELECT "catalogId" INTO catalog_id FROM orders WHERE id = row_data."orderId";
  END IF;
  IF owner_id IS NULL THEN
    SELECT "userId" INTO owner_id FROM catalogs WHERE id = catalog_id FOR SHARE;
  END IF;
  -- User lock also prevents creation of a new catalog during closure.
  PERFORM id FROM users WHERE id = owner_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM account_closure_jobs WHERE "userId" = owner_id) THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSED' USING ERRCODE = '23514';
  END IF;
  RETURN row_data;
END;
$$;

COMMIT;
